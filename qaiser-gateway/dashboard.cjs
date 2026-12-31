'use strict';

const fs = require('node:fs');
const { Readable } = require('node:stream');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { z } = require('zod');
const { strictCampaign, scriptedOpening } = require('../gateway/strict-campaign.cjs');
const { campaignIdValid, activeRoutingCampaign, openCampaignScripts } = require('./campaign-scripts.cjs');
const { configureMediaProfile } = require('./media-profile.cjs');
const qaiserRoster = require('./qaiser-204-roster.json');

const qaiserAgentId = /^qaiser-sip-202[6-9]$|^qaiser-sip-2030$/;
const qaiserCallId = /^(?:903[0-4]|905[0-9])[a-f0-9]{4}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const text = max => z.string().trim().min(1).max(max);
const patchSchema = z.strictObject({
  name: text(80).optional(), enabled: z.boolean().optional(), script: z.string().refine(source => {
    try {require('../gateway/script-budget.cjs').validateScript(source);return true;} catch {return false;}
  }, 'Enter 1–200,000 Unicode characters.').optional(),
  campaignId: z.string().refine(campaignIdValid).optional(), scriptMode: z.enum(['inherited','override']).optional(),
  scriptId: z.uuid().nullable().optional(), greeting: text(500).regex(/^[^\r\n"“”]+$/u).optional(),
  voice: z.literal('lauren').optional(), speed: z.number().min(0.5).max(2).optional(),
  playbackGainDb: z.number().min(0).max(6).optional(), adaptiveSpeech: z.boolean().optional(),
  minimumConfidence: z.number().min(0.15).max(0.55).optional(),
  initialSpeechSeconds: z.number().int().min(20).max(25).optional(),
  silenceSeconds: z.number().int().min(5).max(600).nullable().optional(),
  interruptionMs: z.number().int().min(400).max(3000).optional(),
  interruptionWords: z.number().int().min(2).max(8).optional(),
  recording: z.boolean().optional(), recordingConsent: z.boolean().optional(),
});
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const revision = config => createHash('sha256').update(JSON.stringify(config)).digest('hex');
const fail = (status, error) => ({ status, body: { error } });

function createDashboard({ config, configFile, runtime, assignments, sessions, reservations, status, runtimeBridge, registeredProfiles, syncNative, manifestProvider, campaignScripts = openCampaignScripts(runtime, structuredClone(config.agents)) }) {
  const office = config.connection === 'office-sip';
  const officeIds = office ? new Set(require('./office/inventory.json').agents.map(agent => agent.id)) : null;
  const validAgent = id => office ? officeIds.has(id) || Boolean(registeredProfiles?.().some(profile=>profile.id===id))
    : qaiserAgentId.test(id) || (config.expandedReservations === true && qaiserRoster.agents.some(agent => agent.id === id));
  const callId = office ? /^(?:904[0-9]|91[0-9]{2})[a-f0-9]{4}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/ : qaiserCallId;
  const auditDir = path.join(runtime, 'dashboard-revisions');
  const historyDir = path.join(runtime, 'history');
  function liveInfo(call) {
    if (!office || !call?.history || call.history.endedAt) return {};
    const digits=String(call.metadata?.phoneNumber||'').replace(/\D/g,'');
    const phase=call.transferState && call.transferState!=='rejected' ? 'Transferring'
      : call.hangupTask || call.adminHangup || call.closing ? 'Hanging up' : 'In call';
    return {phase, customer:digits.length>=4 ? '•••• '+digits.slice(-4) : undefined,lead:call.metadata?.leadId};
  }
  const profileView = (agent, presence) => {
    const call = sessions.get(reservations.get(agent.destination));
    const source = registeredProfiles ? call?.compiled?.core : agent.scriptMode === 'inherited'
      ? campaignScripts.resolve(agent, agent.campaignId || activeRoutingCampaign)?.agent.session?.script
      : agent.session?.script;
    return ({
    id: agent.id, connection:agent.connectionId, type: 'SIP', provider:agent.provider ?? manifestProvider, remoteAgent: agent.remoteAgent, name: agent.session?.name || agent.id, enabled: agent.enabled,
    campaignId: registeredProfiles ? agent.campaignId ?? null : agent.campaignId || activeRoutingCampaign,
    routeEligible: registeredProfiles ? Boolean(agent.campaignId) : (agent.campaignId || activeRoutingCampaign) === activeRoutingCampaign,
    scriptMode: agent.scriptMode || (agent.session?.script ? 'override' : 'inherited'),
    script: agent.session?.script || '', scriptId: agent.scriptId || null, greeting: scriptedOpening(strictCampaign(source)) || '',
    voice: agent.session?.voice || 'lauren', speed: agent.session?.laurenSpeed ?? 1.10, recording: agent.recording === true,
    silenceSeconds: agent.silenceSeconds ?? null, interruptionMs: agent.interruptionMs ?? config.speech?.interruptionMs ?? 800,
    interruptionWords: agent.interruptionWords ?? config.speech?.interruptionWords ?? 2,
    ...configureMediaProfile(agent.media), stt: 'Parakeet', model: manifestProvider === 'Cerebras' ? require('../gateway/cerebras-reply.cjs').model
      : agent.provider === 'Cerebras' ? 'qwen-3.8-27b' : 'openai/gpt-oss-20b', endpointMs: 220,
    normalConfidence: config.speech?.minConfidence ?? 0.55, leadInMs: agent.session?.laurenSpeed === undefined ? 100 : 40,
    state: status(agent, presence), startedAt: call?.history?.startedAt ?? null,
    activeCall: call?.history && !call.history.endedAt ? { id: call.token, recording: !!call.recorder?.active, ...liveInfo(call) } : null,
    rollback: Boolean(agent.management?.snapshot),
    });
  };

  function readCall(id) {
    if (typeof id !== 'string' || !callId.test(id)) return;
    try {
      const entry = readJson(path.join(historyDir, id + '.json'));
      const expandedIdentity = config.expandedReservations===true &&
        /^[A-Za-z0-9_-]{1,128}$/.test(entry.agentId) && entry.connection===config.connection;
      if (entry.callId === id && (validAgent(entry.agentId) || expandedIdentity) && entry.endedAt) return entry;
    } catch { /* Absent, incomplete, or invalid history. */ }
  }

  const recordingPath = call => callId.test(call?.recordingId || '') && call.recordingId === call.callId
    ? path.join(runtime, 'bridge', 'recordings', call.recordingId + '.wav') : undefined;
  const recordingExists = call => {
    const file = recordingPath(call);
    if (!file) return false;
    try { return fs.statSync(file).size > 44; } catch { return false; }
  };
  const callView = call => ({
    id: call.callId, agentId: call.agentId, startedAt: call.startedAt, endedAt: call.endedAt,
    duration: call.durationSeconds, campaignId: call.campaignId || null, inputTokens: call.inputTokens ?? null, outputTokens: call.outputTokens ?? null, reason: call.endReason, requests: call.providerRequests ?? call.groqRequests,
    ...(call.provider && {provider:call.provider,cachedInputTokens:call.cachedInputTokens ?? null}),
    recording: recordingExists(call), latency: call.latency || [],
  });

  function recording(id, range, download, res) {
    const call = readCall(id);
    if (!recordingExists(call)) return fail(404, 'Recording unavailable');
    const file = recordingPath(call);
    const { size } = fs.statSync(file);
    let start = 0, end = size - 1;
    if (range) {
      const match = typeof range === 'string' && /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match || (!match[1] && !match[2])) return fail(416, 'Unsupported range');
      start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
      if (match[1] && match[2]) end = Math.min(end, Number(match[2]));
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${size}`, 'Cache-Control': 'private, no-store' });
        res.end();
        return;
      }
    }
    res.writeHead(range ? 206 : 200, {
      'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1,
      'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="SIP-${call.callId}.wav"`,
      'Cache-Control': 'private, no-store', ...(range && { 'Content-Range': `bytes ${start}-${end}/${size}` }),
    });
    const stream = fs.createReadStream(file, { start, end });
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  function update(data) {
    const agent = [...assignments.values()].find(item => item.id === data.id);
    if (!agent) return fail(404, 'SIP profile not found');
    if (reservations.has(agent.destination)) return fail(409, 'The SIP profile has an active reservation');
    if (revision(config) !== data.revision) return fail(409, 'Profile changed. Refresh and try again.');
    if (revision(readJson(configFile)) !== data.revision) return fail(409, 'Profile file changed outside the dashboard');
    const patch = patchSchema.safeParse(data.patch);
    let next;
    if (data.action === 'rollback') {
      if (!z.uuid().safeParse(agent.management?.snapshot).success) return fail(409, 'No saved profile to restore');
      next = readJson(path.join(auditDir, agent.management.snapshot + '.json')).previous;
      if (next.id !== agent.id || next.destination !== agent.destination) return fail(409, 'Invalid rollback profile');
      if (next.recording && data.recordingConsent !== true) return fail(400, 'Confirm participant consent before restoring recording');
    } else {
      if (!patch.success) return fail(400, 'Invalid SIP settings');
      const p = patch.data;
      if (p.recording === true && p.recordingConsent !== true) return fail(400, 'Confirm participant consent before enabling recording');
      next = structuredClone(agent);
      for (const field of ['enabled', 'recording', 'silenceSeconds', 'interruptionMs', 'interruptionWords', 'scriptId', 'campaignId', 'scriptMode']) {
        if (Object.hasOwn(p, field)) next[field] = p[field];
      }
      let script = p.script ?? agent.session?.script ?? '';
      if (next.scriptMode === 'inherited' && (p.script !== undefined || p.greeting !== undefined))
        return fail(400, 'Edit the campaign script in VoIP or select an individual override');
      if (p.greeting !== undefined) {
        const openingLine = /(^|\n)([ \t]*(?:#{1,6}\s*)?Pitch\s*:\s*)On connection, say only [“"][^”"\n]+[”"]/i;
        if (!openingLine.test(script)) return fail(400, 'Use a strict script with an explicit opening in its Pitch section');
        script = script.replace(openingLine, (_, newline, heading) => `${newline}${heading}On connection, say only “${p.greeting}”`);
      }
      if (script && (!strictCampaign(script) || !scriptedOpening(strictCampaign(script))))
        return fail(400, 'A strict SIP script and an explicit opening are required');
      if (p.script !== undefined && p.scriptId === undefined) next.scriptId = null;
      if (agent.session || p.name !== undefined || script || next.scriptMode === 'inherited') next.session = {
        first: 'ai', goal: '', task: '', style: '', instructions: '', knowledge: '', name: agent.id, voice: 'lauren',
        ...agent.session, ...(p.name !== undefined && { name: p.name }),
        ...(p.voice !== undefined && { voice: p.voice }), script,
        ...(p.speed !== undefined && { laurenSpeed: p.speed }), replyProvider: 'groq',
      };
      next.media = { ...agent.media };
      for (const field of ['playbackGainDb', 'adaptiveSpeech', 'minimumConfidence', 'initialSpeechSeconds']) {
        if (Object.hasOwn(p, field)) next.media[field] = p[field];
      }
    }
    if (next.enabled && agent.id !== 'qaiser-sip-2026') return fail(409, 'This pilot permits activation of 2026 only');
    if (config.expandedReservations && (next.campaignId !== qaiserRoster.campaign || next.scriptMode !== 'inherited'))
      return fail(409, 'Use the synchronized VoIP campaign to edit the shared script.');
    if (next.enabled && !campaignScripts.resolve(next, activeRoutingCampaign))
      return fail(400, 'Enabled profiles need a valid script and the verified campaign 204 route');
    if (next.media?.adaptiveSpeech && !process.env.SHAHVEX_SIP_SILERO_MODEL) return fail(409, 'Adaptive speech model is unavailable');
    const snapshot = randomUUID();
    next.management = { snapshot };
    const updated = { ...config, agents: config.agents.map(item => item.id === next.id ? next : item) };
    fs.mkdirSync(auditDir, { recursive: true, mode: 0o700 });
    const auditFile = path.join(auditDir, snapshot + '.json');
    fs.writeFileSync(auditFile, JSON.stringify({
      actor: data.actor, action: data.action, at: new Date().toISOString(), agentId: agent.id,
      fields: data.action === 'update' ? Object.keys(patch.data) : [], previous: agent, revision: revision(updated),
    }), { flag: 'wx', mode: 0o600, flush: true });
    const temporary = configFile + '.' + snapshot + '.tmp';
    try {
      fs.writeFileSync(temporary, JSON.stringify(updated, null, 2) + '\n', { flag: 'wx', mode: 0o600, flush: true });
      fs.renameSync(temporary, configFile);
    } catch (error) {
      fs.rmSync(temporary, { force: true });
      fs.rmSync(auditFile, { force: true });
      throw error;
    }
    config.agents = updated.agents;
    assignments.set(next.destination, next);
    return { body: { profile: profileView(next), revision: revision(config) } };
  }

  // A full Office history scan must not block media and admission callbacks.
  // Recheck the current profile set per request, including cache hits.
  let summaryCache = new Map(), pendingScan;
  async function officeHistory() {
    const next = new Map();
    const files = await fs.promises.readdir(historyDir);
    let start = performance.now();
    for (const file of files) {
      if (performance.now()-start >= 4) {
        await new Promise(resolve=>setImmediate(resolve));
        start = performance.now();
      }
      if (!file.endsWith('.json')) continue;
      const id = file.slice(0,-5);
      if (!callId.test(id)) continue;
      try {
        const full = path.join(historyDir,file);
        const stat = fs.statSync(full);
        const prior = summaryCache.get(file);
        if (prior && prior.ino===stat.ino && prior.mtime===stat.mtimeMs && prior.size===stat.size) {
          next.set(file, prior);
          continue;
        }
        const {callId:actual, agentId, startedAt, endedAt, durationSeconds, campaignId,
          inputTokens, outputTokens, endReason, providerRequests, groqRequests, provider,
          cachedInputTokens, recordingId, latency} = readJson(full);
        if (actual!==id || !endedAt) continue;
        next.set(file,{ino:stat.ino,mtime:stat.mtimeMs,size:stat.size,entry:{
          callId:id,agentId,startedAt,endedAt,durationSeconds,campaignId,inputTokens,
          outputTokens,endReason,providerRequests,groqRequests,provider,cachedInputTokens,
          recordingId,latency}});
      } catch { /* Missing or partial write. Retry on next refresh. */ }
    }
    summaryCache = next;
    return Array.from(next.values(),v=>v.entry);
  }

  return (data, res, presence) => {
    if (typeof data.actor !== 'string' || !/^[\w-]{1,100}$/.test(data.actor)) return fail(400, 'Invalid administrator');
    if (data.action === 'update' || data.action === 'rollback')
      return syncNative ? fail(409, 'Qaiser availability is managed by VICIdial')
        : registeredProfiles ? fail(409, 'Manage this binding in the runtime registry') : update(data);
    if (data.action === 'script-status' || ['script-draft','script-publish','script-restore'].includes(data.action)) {
      if (registeredProfiles) return fail(409, 'Manage published scripts in the synchronized campaign');
      try {
        return { body: data.action === 'script-status' ? campaignScripts.view(data.campaignId) : campaignScripts.save(data) };
      } catch (error) { return fail(400, error instanceof Error && !error.code ? error.message : 'Could not access campaign scripts'); }
    }
    if (data.action === 'live-call' || data.action === 'listen' || data.action === 'hangup') {
      if (typeof data.id !== 'string' || !callId.test(data.id)) return fail(400, 'Invalid call ID');
      const active = sessions.get(data.id);
      const complete = readCall(data.id);
      if (data.action === 'live-call') {
        const history = active?.history || complete;
        if (!history) return fail(404, 'Call unavailable');
        return { body: { ...callView(history), ...liveInfo(active), active: !history.endedAt,
          recording: history.endedAt ? recordingExists(history) : !!active.recorder?.active,
          transcript: history.transcript || [] } };
      }
      if (data.action === 'hangup' && complete?.endReason === 'administrator_hangup')
        return { body: { ended: true } };
      if (!active?.history || active.history.endedAt || active.closing || !runtimeBridge) return fail(409, 'Call is no longer active');
      if (data.action === 'listen') {
        if (data.consent !== true || !active.recorder?.active) return fail(403, 'Live monitoring requires consent and active recording');
        const abort = new AbortController();
        res.on('close', () => abort.abort());
        return runtimeBridge.listen(active, abort.signal).then(upstream => {
          if (!upstream.ok || !upstream.body) { void upstream.body?.cancel(); return fail(upstream.status, 'Live audio unavailable'); }
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream', 'Cache-Control': 'private, no-store, no-transform',
            'X-Accel-Buffering': 'no', 'X-Audio-Sample-Rate': '8000', 'X-Audio-Channels': '2',
          });
          const stream = Readable.fromWeb(upstream.body);
          stream.on('error', () => res.destroy());
          stream.pipe(res);
        }).catch(() => fail(503, 'Live audio unavailable'));
      }
      if (active.adminHangup) return { body: { pending: true } };
      fs.mkdirSync(auditDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(auditDir, randomUUID() + '.json'), JSON.stringify({
        actor: data.actor, action: 'administrator_hangup', callId: active.token, agentId: active.agent.id, at: new Date().toISOString(),
      }), { flag: 'wx', mode: 0o600, flush: true });
      active.adminHangup = true;
      const previous = active.history.endReason;
      active.history.endReason = 'administrator_hangup';
      return runtimeBridge.endMedia(active).then(() => ({ body: { pending: true } }), () => {
        active.adminHangup = false;
        if (!active.history.endedAt) active.history.endReason = previous;
        return fail(503, 'Call termination was not confirmed');
      });
    }
    if (data.action === 'recording') return recording(data.id, data.range, data.download, res);
    if (data.action === 'call') {
      const call = readCall(data.id);
      return call ? { body: { ...callView(call), transcript: call.transcript || [] } } : fail(404, 'Call not found');
    }
    if (data.action !== 'status') return fail(400, 'Unsupported request');
    if (office && registeredProfiles) {
      pendingScan ??= officeHistory().finally(()=>{pendingScan=undefined;});
      return pendingScan.then(entries=>{
        const agents = registeredProfiles();
        const allowed = new Set([...officeIds,...agents.map(a=>a.id)]);
        return renderStatus(data,presence,entries.filter(e=>allowed.has(e.agentId)),agents);
      });
    }
    const calls = fs.readdirSync(historyDir).filter(file => file.endsWith('.json')).map(file => readCall(file.slice(0, -5))).filter(Boolean);
    return renderStatus(data,presence,calls,registeredProfiles?.() ?? [...assignments.values()]);
  };

  function renderStatus(data,presence,calls,agents) {
    calls.sort((a,b)=>String(b.startedAt).localeCompare(String(a.startedAt)));
    const historyPage = data.historyPage;
    if (historyPage !== undefined && (!Number.isSafeInteger(historyPage) || historyPage < 1 || historyPage > 100000))
      return fail(400, 'Invalid history page');
    const historyOffset = historyPage ? (historyPage - 1) * 10 : 0;
    const profiles = agents.map(agent => profileView(agent, presence && reservations.has(agent.destination) ? "BUSY" : presence?.get(agent.id)));
    if(office){
      const previous=new Map();
      for(const call of calls)if(!previous.has(call.agentId))previous.set(call.agentId,call.endReason);
      for(const profile of profiles)profile.previous=previous.get(profile.id);
    }
    const count = state => profiles.filter(p => p.state === state).length;
    const daily = new Map();
    const campaigns = new Map();
    const totals = { duration: 0, durations: 0, latency: 0, samples: 0, failed: 0, inputTokens: 0, outputTokens: 0, tokenCalls: 0 };
    for (const call of calls) {
      const duration = call.durationSeconds;
      if (Number.isFinite(duration)) { totals.duration += duration; totals.durations++; }
      if (/^(?:voice_start_failed|audio_bridge_failure|audio_link_timeout|media_pipeline_failure|bridge_recovery|groq_rate_limit)$/.test(call.endReason)) totals.failed++;
      if (Number.isSafeInteger(call.inputTokens) && Number.isSafeInteger(call.outputTokens)) {
        totals.inputTokens += call.inputTokens;
        totals.outputTokens += call.outputTokens;
        totals.tokenCalls++;
      }
      const key = call.campaignId || 'Unassigned';
      campaigns.set(key, (campaigns.get(key) || 0) + 1);
      const day = String(call.startedAt).slice(0,10);
      const bucket = daily.get(day) || { sum: 0, count: 0 };
      for (const sample of call.latency || []) {
        const value = sample.firstAudioSocketWriteMs;
        if (!Number.isFinite(value)) continue;
        totals.latency += value; totals.samples++; bucket.sum += value; bucket.count++;
      }
      if (bucket.count) daily.set(day, bucket);
    }
    const analytics = {
      failed: totals.failed, averageDuration: totals.durations ? totals.duration / totals.durations : null,
      averageLatency: totals.samples ? totals.latency / totals.samples : null,
      tokens: totals.tokenCalls ? { input: totals.inputTokens, output: totals.outputTokens, calls: totals.tokenCalls } : null,
      campaigns: [...campaigns].map(([label,value])=>({ label,value })),
      latencyTrend: [...daily].sort(([a],[b])=>a.localeCompare(b)).slice(-14)
        .map(([label, {sum,count}])=>({label,value:Math.round(sum/count)})),
    };
    return { body: {
      profiles, analytics, ...(syncNative && {syncNative:true}), revision: revision(config), calls: calls.slice(historyOffset, historyOffset + (historyPage ? 10 : 50)).map(callView),
      historyPage: historyPage || 1, historyPages: Math.max(1, Math.ceil(calls.length / 10)),
      capacity: { total: config.expandedReservations ? profiles.length : config.capacity, enabled: profiles.filter(p => p.enabled).length, ready: count('READY'),
        busy: count('BUSY'), disabled: count('DISABLED'), concurrent: sessions.size,
        available: Math.min(count('READY'), Math.max(0, (config.liveCapacity?require('../gateway/sip-capacity.cjs').savedCapacity():config.capacity) - sessions.size)), completed: calls.length },
    } };
  };
}

module.exports = { createDashboard, patchSchema };
