'use strict';

const { createHmac, createHash, timingSafeEqual, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const officeInventory = require('./office/inventory.json');
const { sipPool, eligibleReservation, qaiserConnection } = require('./sip-pools.cjs');
const loopback = '127.0.0.1';
const digits = /^[0-9]{1,12}$/;
const phone = /^\+?[0-9]{3,20}$/;
const qaiserRoster = require('./qaiser-204-roster.json');
const { nativeId } = require('./qaiser-native-identity.cjs');

function createBackend({ config, key, runtime, configFile, dashboardKey, callingAdapter, verifiedInboundRoute, pilotAdmission, loadUnifiedCampaign, loadAssignments, loadGroqKey, loadCerebrasKey, isLegacyBindingReady, resolveNativeRemote, nativeHandoff, officeCerebras = false, officeDiagnosticPreAnswer = false }) {
  const currentLimit=config.liveCapacity ? require('../gateway/sip-capacity.cjs').savedCapacity : ()=>config.capacity;
  const capacity=config.liveCapacity?300:config.capacity;
  const {agents}=config;
  const expanded=config.expandedReservations===true;
  const basePool = sipPool(config.connection,expanded);
  const pool=config.sharedVault&&config.connection==="office-sip"?{...basePool,destination:verifiedInboundRoute?.extension}:basePool;
  const office = config.connection === 'office-sip';
  const shared=config.sharedVault===true;
  if(config.connection==="diagnostic-sip" && (!shared || !pilotAdmission || capacity!==1 || !callingAdapter)) throw Error("Diagnostic intake requires a single-use permit validator.");
  if (officeDiagnosticPreAnswer && (!office || !shared || !pilotAdmission || !callingAdapter))
    throw Error('Office diagnostic pre-answer requires a verified worker and single-use permit.');
  if(shared && ((!office && config.connection!=="diagnostic-sip") || config.pilot!==false || !loadCerebrasKey || !loadAssignments || !resolveNativeRemote || officeCerebras ||
     !inboundValid(verifiedInboundRoute))) throw Error('Incomplete verified SIP worker dependencies');
  function inboundValid(r){return !!r && /^[a-f0-9-]{36}$/.test(r.connection) && r.connection===config.connectionId;}
  const officePilot = office && config.pilot !== false && !officeCerebras;
  const cerebrasPilot = officeCerebras && config.pilot !== false;
  if (cerebrasPilot && !pilotAdmission) throw Error('Missing Office Cerebras one-call permit validation.');
  if (officeCerebras && (!office || !loadUnifiedCampaign || !loadCerebrasKey || capacity !== 1))
    throw Error('Office Cerebras requires a dedicated one-call SIP worker.');
  const inbound = verifiedInboundRoute;
  const dynamic = Boolean(loadAssignments);
  const expandedManifest = expanded && !callingAdapter && config.connection === 'qaiser-sip';
  const controlledBatch = expandedManifest && config.controlledBatch === true;
  const syncNative = expandedManifest && config.syncNative === true;
  if (syncNative && (!resolveNativeRemote?.presence || controlledBatch || config.pilot === true))
    throw Error('Qaiser synchronization requires authenticated native readback on the unified worker.');
  if ((expanded&&!dynamic&&!expandedManifest) || (dynamic && (!callingAdapter || officePilot))) throw Error('Dynamic assignments require a registered non-pilot transport.');
  if (expandedManifest && (!loadUnifiedCampaign || !loadCerebrasKey))
    throw Error('Expanded Qaiser intake requires synchronized campaigns and Cerebras vault credentials.');
  if (expandedManifest && config.pilot === true && (!resolveNativeRemote || !pilotAdmission || capacity !== 1))
    throw Error('The Qaiser pilot needs native identity readback, a one-call permit and capacity one.');
  if (controlledBatch && (!resolveNativeRemote || !pilotAdmission || capacity > 2 || agents.some(agent => agent.id === 'qaiser-sip-2026' && agent.enabled)))
    throw Error('Controlled batch needs native readback, per-call permits, and at most two calls alongside 2026.');
  let verifiedAssignments = new Map();
  async function refreshAssignments() {
    if (!dynamic) return;
    verifiedAssignments = new Map((await loadAssignments()).map(row => [row.agent_id,row]));
  }
  function effectiveRow(row) {
    const route=verifiedAssignments.get(row.id);
    if (!route || route.destination!==row.extension || route.remote_agent!==row.remote || route.reservation!==row.reservation)
      return {...row,enabled:0,campaign:null};
    return {...row,campaign:route.external_campaign_id};
  }
  if (!pool || key.length !== 32 || !Number.isInteger(capacity) || capacity < 1 || capacity > (config.liveCapacity?300:pool.slots) ||
      !Array.isArray(agents) || agents.length !== (office || shared ? 0 : expandedManifest ? pool.slots : pool.legacySlots??pool.slots) ||
      (office && !callingAdapter) || (callingAdapter && (!shared && inbound?.connection !== (office ? officeInventory.connection : qaiserConnection) ||
        inbound.extension !== pool.destination || (!dynamic && (office
          ? !Array.isArray(inbound.campaigns) || !inbound.campaigns.length ||
            inbound.campaigns.some(campaign => campaign !== officeInventory.campaign)
          : inbound.campaign !== '204'))))) {
    throw Error('Invalid SIP backend configuration');
  }

  const assignments = new Map();
  const remoteAssignments = new Map();
  const profileIds = new Set();
  for (const agent of agents) {
    const { id, destination, enabled, session } = agent;
    const rosterEntry = expandedManifest && qaiserRoster.agents.find(item => item.reservation === destination);
    if (typeof destination !== 'string' || (expandedManifest
      ? !rosterEntry || agent.remoteAgent !== rosterEntry.remote || id !== rosterEntry.id ||
        agent.campaignId !== qaiserRoster.campaign || agent.scriptMode !== 'inherited'
      : !/^903[0-4]$/.test(destination) ||
        (callingAdapter ? !/^[a-zA-Z0-9_-]{1,128}$/.test(id) : id !== `qaiser-sip-${2026 + Number(destination.slice(-1))}`)) ||
        assignments.has(destination) || profileIds.has(id) ||
        typeof enabled !== 'boolean' || ((enabled || syncNative) && session?.replyProvider !== 'groq')) {
      throw Error('Invalid SIP agent assignment');
    }
    profileIds.add(id);
    assignments.set(destination, agent);
    if (expandedManifest) remoteAssignments.set(agent.remoteAgent, destination);
  }

  const { activeRoutingCampaign, openCampaignScripts, compile } = require('./campaign-scripts.cjs');
  const campaignScripts = openCampaignScripts(runtime, structuredClone(config.agents));
  const sessions = new Map();
  const reservations = new Map();
  const dialogs = new Map();
  function registeredProfiles() {
    if (!callingAdapter) return [...assignments.values()].map(agent => syncNative
      ? { ...agent, enabled: reservations.has(agent.destination) ||
        (Date.now() < nativeUntil && nativePresence?.has(agent.remoteAgent) === true) }
      : agent);
    if (dynamic) return (callingAdapter.allCandidates?.()??callingAdapter.transportCandidates(inbound.connection,pool.destination))
      .filter(row=>eligibleReservation(pool,row,true))
      .map(row=>registeredAgent(effectiveRow(row),JSON.parse(row.config)));
    const campaigns = office ? inbound.campaigns : [activeRoutingCampaign];
    return campaigns.flatMap(campaign =>
      callingAdapter.candidates({ connection: inbound.connection, extension: pool.destination, campaign })
        .filter(row => eligibleReservation(pool, row)).map(row => registeredAgent(row, JSON.parse(row.config))));
  }

  function registeredAgent(row, settings) {
    const legacy = assignments.get(row.reservation);
    return { ...legacy, id: row.id, destination: row.reservation, remoteAgent: row.remote, connectionId:row.connection,
      provider: officeCerebras || shared ? 'Cerebras' : undefined,
      enabled: Boolean(row.enabled) && (!cerebrasPilot || row.remote==='78601') && (dynamic || (office ? !officePilot || row.remote === '78601' : row.reservation === '9030')), campaignId: row.campaign,
      session: { name: row.id, voice: 'lauren', laurenSpeed: 1.10, ...settings.session, ...(office && {laurenSpeed:require('./office/bots.cjs').speed}) },
      scriptMode: settings.override === undefined ? 'inherited' : 'override',
      media: { ...((office || shared) && { adaptiveSpeech: true, minimumConfidence: 0.15,
        playbackGainDb: 3, initialSpeechSeconds: 22 }), ...legacy?.media, ...settings.media, ...(officeCerebras && {playbackGainDb:3}) },
      maxCallDurationSeconds: settings.maxCallDurationSeconds ?? legacy?.maxCallDurationSeconds,
      recording: settings.recording === undefined ? legacy?.recording : settings.recording === true,
      silenceSeconds: settings.media?.silenceSeconds ?? legacy?.silenceSeconds,
      interruptionMs: settings.media?.interruptionMs ?? legacy?.interruptionMs };
  }

  const runtimeBridge = require('./production-adapter.cjs').createProductionAdapter({
    assignments, capacity, key, runtime, sessions, finish, speech: config.speech, suppress:callingAdapter?.suppress,
    shared, connectionId: config.connection, profiles: registeredProfiles, syncNative, vaultCredentials: Boolean(loadGroqKey), cerebrasVault: Boolean(loadCerebrasKey), nativeHandoff,
  });
  const { audio: media } = runtimeBridge;
  let healthy = false;
  let healthyUntil = 0;
  let healthTimer;
  let stopping = false;
  let readyProfiles = new Set();
  let nativePresence;
  let nativeUntil = 0;
  let updatingHealth = false;

  async function updateNativePresence() {
    try {
      nativePresence = await resolveNativeRemote.presence();
      nativeUntil = Date.now() + 10000;
    } catch {
      nativePresence = undefined;
      nativeUntil = 0;
    }
  }

  async function updateHealth() {
    if (updatingHealth) return;
    updatingHealth = true;
    try {
      await Promise.all([refreshHealth(), syncNative && updateNativePresence()]);
    } finally {
      updatingHealth = false;
    }
  }

  let warmingRevision;
  let warmedUntil = 0;
  let warmedRevision;
  async function refreshHealth() {
    if(shared) { try { await refreshAssignments(); } catch { healthy=false; return; } }
    healthy = await runtimeBridge.ready().catch(() => false);
    if (expandedManifest && healthy) {
      readyProfiles = await (async () => {
        const publication = await loadUnifiedCampaign(qaiserConnection, qaiserRoster.campaign);
        if (!publication) return new Set();
        const hybrid = require('./hybrid-reply.cjs');
        if (hybrid.enabled() && !officeCerebras && !warmingRevision && (warmedRevision !== publication.revision || Date.now() >= warmedUntil)) {
          warmingRevision = publication.revision;
          void hybrid.warmHybrid(publication.compiled, Number(process.env.SHAHVEX_QAISER_POCKET_PORT ?? 8782),
            1.10, qaiserRoster.campaign, publication.revision)
            .then(() => { warmedRevision = publication.revision; warmedUntil = Date.now() + 480000; })
            .catch(error => { console.warn('Qaiser approved audio warm-up failed:', error.message); })
            .finally(() => { warmingRevision = undefined; });
        }
        const results = await Promise.all([...assignments.values()].filter(agent => syncNative || agent.enabled).map(async agent => {
          try {
            if (await isLegacyBindingReady?.(agent.id, agent.remoteAgent)) return;
            await loadCerebrasKey({agentId:agent.id, connection:qaiserConnection, campaign:qaiserRoster.campaign});
            return agent.id;
          } catch { return undefined; }
        }));
        return new Set(results.filter(Boolean));
      })().catch(() => new Set());
    }
    healthyUntil = Date.now() + 15000;
  }

  function finish(call) {
    if (!sessions.delete(call.token)) return;
    clearTimeout(call.expiration);
    try {
      call.binding?.release();
    } finally {
      reservations.delete(call.agent.destination);
      dialogs.set(call.dialog, Date.now() + 60000);
    }
  }

  const status = (agent, presence) => {
    if (officeDiagnosticPreAnswer && reservations.has(agent.destination)) return 'BUSY';
    if (syncNative) {
      if (reservations.has(agent.destination)) return 'BUSY';
      if (!nativePresence || Date.now() >= nativeUntil) return 'OFFLINE';
      const nativeState = nativePresence.get(agent.remoteAgent);
      if (nativeState === undefined) return 'DISABLED';
      if (nativeState === 'QUEUE' || nativeState === 'INCALL') return 'BUSY';
      return nativeState === 'READY' && !stopping && healthy && Date.now() < healthyUntil &&
        readyProfiles.has(agent.id) ? 'READY' : 'OFFLINE';
    }
    const state = callingAdapter ? presence ?? callingAdapter.status(agent.id)
      : !agent.enabled ? 'DISABLED' : reservations.has(agent.destination) ? 'BUSY' : 'READY';
    if (!agent.enabled) return 'DISABLED';
    return state === 'READY' && (stopping || !healthy || Date.now() >= healthyUntil ||
      (expandedManifest && !readyProfiles.has(agent.id))) ? 'ERROR' : state;
  };
  const dashboard = configFile && dashboardKey?.length === 32 && require('./dashboard.cjs').createDashboard({
    config, configFile, runtime, assignments, sessions, reservations, status, campaignScripts, runtimeBridge,
    manifestProvider: loadCerebrasKey && !callingAdapter ? 'Cerebras' : undefined,
    registeredProfiles: callingAdapter || syncNative ? registeredProfiles : undefined,
    syncNative,
  });
  const dashboardNonces = new Map();
  const control = http.createServer({ requestTimeout: 2500 }, async (req, res) => {
    let stage='signature';
    const receivedAt=Date.now();
    const trace=config.connection==='diagnostic-sip' && req.url==='/admit';
    const officeTrace=officeDiagnosticPreAnswer && req.url==='/admit';
    const respond = (status, body = {}) => {
      if(trace)console.info('diagnostic admission',stage,status,body.session??'');
      if(office&&shared&&req.url==='/admit')
        console.info('Office gate',stage,status,Date.now()-receivedAt,'ms',sessions.size,'active');
      if(officeTrace)console.info('Office test admission',stage,status);
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if(req.method==='GET'&&req.url==='/capacity'){
      try{return respond(200,{limit:currentLimit(),active:sessions.size})}catch{return respond(503)}
    }
    if (req.method === 'GET' && req.url === '/status') {
      try { await refreshAssignments(); } catch { return respond(503); }
      if (config.connection==='diagnostic-sip' && callingAdapter.nativeStatus) {
        const [agent]=registeredProfiles();
        if(!agent)return respond(503);
        const live=agent.enabled ? await callingAdapter.nativeStatus(agent) : undefined;
        const state=reservations.has(agent.destination)?'BUSY':status(agent,live);
        return respond(200,{[agent.destination]:state==='ERROR'?'UNAVAILABLE':state});
      }
      const profiles=registeredProfiles();
      const presence=office&&shared&&callingAdapter.nativeStatuses
        ? await callingAdapter.nativeStatuses(profiles).catch(()=>new Map()) : undefined;
      return respond(200, Object.fromEntries(profiles.map(agent => {
        const state = reservations.has(agent.destination)?'BUSY':status(agent,presence?.get(agent.id));
        return [agent.destination, state === 'ERROR' || (state === 'READY' && sessions.size >= currentLimit())
          ? 'UNAVAILABLE' : state];
      })));
    }
    const manage = req.url === '/dashboard' && dashboard;
    if (req.method !== 'POST' || (!manage && !['/admit', '/release'].includes(req.url))) return respond(404);
    const signature = req.headers['x-shahvex-signature'];
    if (typeof signature !== 'string' || !/^[a-f0-9]{64}$/.test(signature)) return respond(401);

    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > (manage ? 1250000 : 2048)) return respond(413);
        chunks.push(chunk);
      }
      const raw = Buffer.concat(chunks);
      const expected = createHmac('sha256', manage ? dashboardKey : key).update(manage ? 'dashboard:v1\n' : '').update(raw).digest();
      if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return respond(401);
      stage='payload';
      const data = JSON.parse(raw);
      const now = Date.now();
      if (!Number.isInteger(data.timestamp) || Math.abs(now / 1000 - data.timestamp) > 15) return respond(400);
      if (office && shared && req.url==='/admit') {
        // Cover binding lookup as well as identity verification. Keep the
        // server deadline inside the AGI client's 4s/16s deadlines.
        res.setTimeout(data.preAnswer===true ? 3750 : 15300);
      }
      if (manage) {
        for (const [nonce, expires] of dashboardNonces) if (expires <= now) dashboardNonces.delete(nonce);
        if (typeof data.nonce !== 'string' || !/^[a-f0-9-]{36}$/.test(data.nonce) || dashboardNonces.has(data.nonce)) return respond(409);
        if (dashboardNonces.size >= 4096) return respond(503);
        dashboardNonces.set(data.nonce, now + 31000);
        await refreshAssignments();
        const presence = data.action === "status" && shared && office && callingAdapter?.nativeStatuses
          ? await callingAdapter.nativeStatuses(registeredProfiles()).catch(() => new Map()) : undefined;
        const result = await dashboard(data, res, presence);
        if(result?.body && data.action==='status' && shared && office){
          result.body.healthy=healthy&&!stopping&&Date.now()<healthyUntil;
          result.body.intakeEnabled=process.env.SHAHVEX_SIP_ALLOW_INTAKE==='1';
        }
        if (result) respond(result.status ?? 200, result.body);
        return;
      }
      if (req.url === '/release') {
        const call = sessions.get(data.session);
        if (call) await runtimeBridge.release(call);
        return respond(200);
      }
      if (typeof data.dialog !== 'string' || !/^[!-~]{1,255}$/.test(data.dialog)) return respond(400);
      const metadata = {};
      for (const [field, pattern] of [['leadId', digits], ['listId', digits], ['phoneNumber', phone]]) {
        const value = data[field];
        if (value === '' || value === undefined) continue;
        if (typeof value !== 'string' || !pattern.test(value)) return respond(400);
        metadata[field] = value;
      }
      if((nativeHandoff || resolveNativeRemote) && typeof data.nativeCallId==='string' && nativeId.test(data.nativeCallId)){
        metadata.nativeCallId=data.nativeCallId;
        if(typeof data.remote==='string' && /^[a-zA-Z0-9_-]{2,20}$/.test(data.remote))metadata.remote=data.remote;
      }
      stage='route';
      const bindingScope=callingAdapter?.binding?await callingAdapter.binding(data.destination):inbound;
      if (callingAdapter?.binding?!bindingScope:data.destination!==pool.destination)return respond(404);
      const campaign = office || dynamic ? data.campaign : activeRoutingCampaign;
      const officeLookup = office && shared && data.remote === '' && metadata.nativeCallId &&
        metadata.leadId && metadata.listId && metadata.phoneNumber;
      if(office && shared && (!metadata.nativeCallId||!metadata.leadId||!metadata.listId||!metadata.phoneNumber))return respond(403);
      if (dynamic ? typeof campaign !== 'string' || !/^[A-Za-z0-9_-]{2,80}$/.test(campaign) ||
          (!officeLookup && (typeof data.remote !== 'string' || !/^[a-zA-Z0-9_-]{2,20}$/.test(data.remote))) : office ? typeof campaign !== 'string' || !inbound.campaigns.includes(campaign) :
          Boolean(data.campaign && data.campaign !== campaign)) return respond(403);
      if (office && (!metadata.leadId || (!dynamic && (typeof data.remote !== 'string' || !/^786(?:0[1-9]|10)$/.test(data.remote))))) return respond(403);
      stage='health';
      if (stopping || !healthy || now >= healthyUntil) return respond(503);
      stage='capacity_or_replay';
      const dialog = createHash('sha256').update(resolveNativeRemote && metadata.nativeCallId
        ? `native:${bindingScope?.connection}:${metadata.nativeCallId}` : data.dialog).digest('hex');
      for (const [id, expires] of dialogs) if (expires <= now) dialogs.delete(id);
      if (dialogs.has(dialog)) return respond(409);
      if (sessions.size >= currentLimit() || dialogs.size >= 4096) return respond(503);
      let resolved, binding, credentialRead;
      // Claim the dialog before any publication or vault read can yield.
      if (dialogs.has(dialog)) return respond(409);
      dialogs.set(dialog, Infinity);
      let admitted = false;
      try {
        stage='identity';
        const preAnswer = data.preAnswer === true &&
          (trace || (office && shared));
        if (office && data.preAnswer === true && !preAnswer) return respond(403);
        // Start the scoped assignment read during identity verification. A lease
        // still locks and validates the exact live assignment before admission.
        const assignmentsReady=office&&shared&&!preAnswer&&dynamic
          ? refreshAssignments().then(()=>true,()=>false) : undefined;
        let remote = data.remote;
        if(shared && (!metadata.nativeCallId || (!metadata.remote && !officeLookup) || !metadata.leadId))return respond(403);
        if ((expandedManifest || shared) && resolveNativeRemote) {
          try { remote = await resolveNativeRemote({ metadata, campaign:data.campaign, binding:bindingScope, preAnswer, valid:()=>!res.destroyed&&!stopping }); }
          catch { return respond(503); }
          if (office && shared && res.destroyed) {stage='peer_closed';return respond(499);}
          if (!remote || (data.remote && data.remote !== remote)) return respond(403);
          metadata.remote = remote;
        }
        const target = expandedManifest ? remoteAssignments.get(remote) : undefined;
        if (expandedManifest && (!target || data.campaign !== qaiserRoster.campaign)) return respond(403);
        const eligible = [...assignments.values()].filter(entry => (syncNative || entry.enabled) && !reservations.has(entry.destination) &&
          (!expandedManifest || (entry.destination === target && readyProfiles.has(entry.id))));
        stage='permit';
        const consumePermit = pilotAdmission ? await pilotAdmission({metadata,remote,campaign}) : undefined;
        if (pilotAdmission && !consumePermit) return respond(403);
        if(preAnswer) return respond(204);
        // The live 2026 worker still owns this reservation during the controlled rollout.
        if (controlledBatch && remote === '2026') {
          if (res.destroyed || !consumePermit?.()) return respond(403);
          return respond(200, { primaryRemote:'2026' });
        }
        if (callingAdapter) {
          stage='assignment';
          const route = { connection: bindingScope.connection, extension: data.destination, campaign };
          if(assignmentsReady){if(!await assignmentsReady)return respond(503);}
          else await refreshAssignments();
          const candidates=dynamic ? callingAdapter.transportCandidates(route.connection,route.extension).map(effectiveRow)
            .filter(row=>row.campaign===campaign && row.remote===remote) : callingAdapter.candidates(route);
          if(office&&shared&&res.destroyed){stage='peer_closed';return respond(499);}
          for (const row of candidates) {
            if (!row.enabled || (cerebrasPilot && row.remote!=='78601') || (!dynamic && ((office && (row.remote !== data.remote || (officePilot && row.remote !== '78601'))) ||
                (!office && row.reservation !== '9030'))) || !eligibleReservation(pool, row, dynamic) || reservations.has(row.reservation)) continue;
            try {
              stage='reservation';
              // Exact native identity is already confirmed. Overlap the scoped
              // credential read with the lease transaction, never across calls.
              credentialRead=office&&shared&&loadCerebrasKey
                ? Promise.resolve().then(()=>loadCerebrasKey({agentId:row.id,connection:row.connection,campaign:row.campaign}))
                  .then(key=>({key}),error=>({error}))
                : undefined;
              binding = await callingAdapter.admit({ ...route, id: row.id, reservation: row.reservation,
                remote: row.remote, dialog, ...(shared && {nativeCallId:metadata.nativeCallId}) });
              if (!binding) continue;
              const compiled = binding.campaignExecution ?? (loadUnifiedCampaign
                ? require('./unified-campaign.cjs').compileApprovedCampaign(binding.source, undefined, officeCerebras) : compile(binding.source));
              const agent = registeredAgent(row, binding.config);
              resolved = { agent: { ...agent, ...binding.callControls, session: { ...agent.session, ...binding.workerConfig, script: compiled.core } },
                revision: binding.revision, compiled };
              break;
             } catch (error) {
              if(office&&shared)console.info('Office reservation failure',
                ['Capacity or verified binding unavailable','No compatible active SIP campaign assignment.','Unavailable publication or profile'].includes(error.message)?error.message:error.name);
              if(trace)console.info('diagnostic reservation failure',['Test mapping unavailable','Test revision changed'].includes(error.message)?error.message:error.name);
              binding?.release();
              binding=undefined;
            }
          }
          if (!resolved || stopping || sessions.size>=currentLimit()) {
            binding?.release();
            return respond(503);
          }
        } else {
          if(loadUnifiedCampaign) {
            const entry=eligible.find(item=>(item.campaignId||campaign)===campaign);
            const published=entry && await loadUnifiedCampaign(qaiserConnection,campaign);
            if(published&&entry) {
              const override=entry.scriptMode==='override' ? entry.session?.script : undefined;
              const compiled=override ? require('./unified-campaign.cjs').compileApprovedCampaign(override) : published.compiled;
              resolved={agent:{...entry,...published.callControls,campaignId:campaign,connectionId:qaiserConnection,
                remoteAgent:entry.remoteAgent??entry.id.slice(-4),
                media: syncNative ? {...entry.media,playbackGainDb:3} : entry.media,
                session:{...entry.session,script:compiled.core,replyProvider:'groq',
                  ...(syncNative && {voice:'lauren',laurenSpeed:1.10})}},
                revision:override ? createHash('sha256').update(override).digest('hex') : published.revision,compiled};
            }
          } else {
            resolved=eligible.map(entry => campaignScripts.resolve({...entry,connectionId:qaiserConnection}, activeRoutingCampaign)).find(Boolean);
          }
        }
        if (!resolved || stopping || sessions.size >= currentLimit() || reservations.has(resolved.agent.destination)) {
          binding?.release();
          return respond(503);
        }
        const { agent, revision: scriptRevision, compiled } = resolved;
        // A legacy single-slot Qaiser INVITE may omit the remote header. Use only
        // the routed profile as a lookup candidate; handoff still requires an exact INCALL readback.
        if(nativeHandoff&&!dynamic&&!office&&metadata.nativeCallId&&data.campaign===campaign&&
            !data.remote&&!metadata.remote&&agent.remoteAgent)metadata.remote=agent.remoteAgent;
        stage='credential';
        let groqKey,cerebrasKey;
        if(loadGroqKey || loadCerebrasKey){
          try{
            if (expandedManifest && await isLegacyBindingReady?.(agent.id, agent.remoteAgent)) return respond(503);
            const scope={agentId:agent.id,connection:agent.connectionId,campaign:agent.campaignId};
            if(credentialRead){
              const result=await credentialRead;
              if(!result.key)throw Error('Office credential unavailable');
              cerebrasKey=result.key;
            }else if(loadCerebrasKey)cerebrasKey=await loadCerebrasKey(scope);
            else groqKey=await loadGroqKey(scope);
          }catch{
            binding?.release();
            return respond(503);
          }
          if(office&&shared){
            if(res.destroyed)stage='peer_closed';
            else if(stopping||!healthy||Date.now()>=healthyUntil)stage='health_changed';
            else if(sessions.size>=currentLimit())stage='capacity_changed';
            else if(reservations.has(agent.destination))stage='slot_busy';
            if(stage!=='credential'){
              binding?.release();
              return respond(res.destroyed?499:503);
            }
          }else if(stopping||!healthy||Date.now()>=healthyUntil||res.destroyed||sessions.size>=currentLimit()||reservations.has(agent.destination)||
             (expandedManifest && (!readyProfiles.has(agent.id) || (!syncNative && !assignments.get(agent.destination)?.enabled)))){
            binding?.release();
            return respond(503);
          }
        }
        stage='consume';
        if(consumePermit) {
          try {
            if(!consumePermit()) throw Error('Pilot permit changed');
          } catch {
            binding?.release();
            return respond(403);
          }
        }
        const token = shared ? binding.callId : agent.destination + randomUUID().slice(4);
        const call = { agent, dialog, metadata, token, scriptRevision, compiled:compiled&&{...compiled,
          ...(office && shared && {officeBots:true,officeDiagnostic:true,diagnosticSilence:true}),
          ...(config.connection==="diagnostic-sip" && {diagnosticSilence:true,diagnosticGreeting: /^Opening: "([^"\r\n]{1,500})"$/m.exec(compiled.mandatory)?.[1]}),
          ...(expandedManifest && {expandedQaiser:true}), ...(shared && {sharedVault:true}), officeCerebras,
          nativeHandoff:!!(nativeHandoff && (!shared || !office || /^[\w-]{2,20}$/.test(compiled.transferGroup||'')) && (!officeCerebras || nativeHandoff.supportsCampaign?.(campaign)) && data.campaign===campaign && metadata.nativeCallId && agent.remoteAgent===metadata.remote)}, binding, groqKey, cerebrasKey };
        sessions.set(token, call);
        reservations.set(agent.destination, token);
        dialogs.set(dialog, Infinity);
        call.expiration = setTimeout(() => void runtimeBridge.release(call).catch(() => finish(call)), 5000);
        stage='admitted';
        admitted = true;
        respond(201, { session: token });
      } finally {
        if (!admitted) dialogs.delete(dialog);
      }
    } catch {
      respond(400);
    }
  });
  control.setTimeout(3000, socket => socket.destroy());

  return {
    async start(controlPort = pool.control, mediaPort = pool.media) {
      await runtimeBridge.start();
      for (const [server, port] of [[control, controlPort], [media, mediaPort]]) {
        await new Promise((resolve, reject) => {
          server.once('error', reject);
          server.listen(port, loopback, () => {
            server.removeListener('error', reject);
            resolve();
          });
        });
      }
      await updateHealth();
      healthTimer = setInterval(updateHealth, 5000);
      return { control: control.address().port, media: media.address().port };
    },
    async stop() {
      stopping = true;
      clearInterval(healthTimer);
      const closed = new Promise(resolve => control.close(resolve));
      await Promise.allSettled([...sessions.values()].map(runtimeBridge.release));
      await runtimeBridge.close();
      await closed;
    },
  };
}

if (require.main === module) void (async()=>{
  try {
    const config=JSON.parse(fs.readFileSync(process.env.SHAHVEX_SIP_AGENTS, 'utf8'));
    const registryPath=process.env.SHAHVEX_SIP_RUNTIME_REGISTRY;
    if (config.connection === 'qaiser-sip' && config.syncNative === true &&
        (registryPath || process.env.SHAHVEX_SIP_QAISER_NATIVE_READBACK !== '1' ||
         process.env.SHAHVEX_SIP_TEXT_PROVIDER !== 'cerebras' || process.env.SHAHVEX_SIP_CEREBRAS_VAULT !== '1' ||
         process.env.SHAHVEX_QAISER_TTS !== 'pocket' || Number(process.env.SHAHVEX_QAISER_STT_PORT ?? 8766) !== 8766))
      throw Error('Native Qaiser migration requires VICIdial readback, the Cerebras vault, production Parakeet and Pocket TTS.');
    let registry, publicationPool, callingAdapter, verifiedInboundRoute, pilotAdmission, loadUnifiedCampaign, loadAssignments, loadGroqKey, loadCerebrasKey, nativeHandoff;
    const officeCerebras=process.env.SHAHVEX_OFFICE_SIP_CEREBRAS==='1';
    if (officeCerebras) {
      const key=process.env.SHAHVEX_OFFICE_CEREBRAS_API_KEY;
      if(config.connection!=='office-sip' || !registryPath || process.env.SHAHVEX_SIP_DYNAMIC_ASSIGNMENTS!=='1' ||
          process.env.SHAHVEX_SIP_TEXT_PROVIDER==='cerebras' ||
          process.env.SHAHVEX_SIP_UNIFIED_CAMPAIGNS!=='1' || !/^[!-~]{8,2000}$/.test(key??''))
        throw Error('Missing dedicated Office Cerebras runtime configuration.');
      loadCerebrasKey=async()=>key;
    }
    const dynamic=process.env.SHAHVEX_SIP_DYNAMIC_ASSIGNMENTS==='1';
    if(dynamic && (!registryPath || process.env.SHAHVEX_SIP_UNIFIED_CAMPAIGNS!=='1')) throw Error('Dynamic SIP assignments need the registry and unified publications.');
    if(process.env.SHAHVEX_SIP_UNIFIED_CAMPAIGNS==='1') {
      if(!process.env.SHAHVEX_CANONICAL_SCRIPT_DATABASE_URL) throw Error('Missing campaign database');
      publicationPool=new(require('pg').Pool)({connectionString:process.env.SHAHVEX_CANONICAL_SCRIPT_DATABASE_URL,
        max:2,connectionTimeoutMillis:1500,statement_timeout:1500});
      loadUnifiedCampaign=require('./unified-campaign.cjs').unifiedCampaignReader(publicationPool, officeCerebras);
    }
    if (registryPath) {
      verifiedInboundRoute=JSON.parse(fs.readFileSync(process.env.SHAHVEX_SIP_VERIFIED_ROUTE,'utf8'));
      if (![verifiedInboundRoute.connection,verifiedInboundRoute.extension].every(value=>typeof value==='string' && value))
        throw Error('Missing verified SIP route.');
      if (!process.env.SHAHVEX_CANONICAL_SCRIPT_DATABASE_URL) throw Error('Missing canonical script database.');
      registry=require('../gateway/calling-registry.cjs').openCallingRegistry(registryPath);
      publicationPool??=new(require('pg').Pool)({connectionString:process.env.SHAHVEX_CANONICAL_SCRIPT_DATABASE_URL,
        max:2,connectionTimeoutMillis:1500,statement_timeout:1500});
      let loadPublication=loadUnifiedCampaign??require('../gateway/canonical-publication.cjs').publicationReader(publicationPool);
      if(officeCerebras && config.pilot!==false) {
        pilotAdmission=require('./office/pilot-admission.cjs').createPilotAdmission(publicationPool,path.dirname(process.env.SHAHVEX_SIP_AGENTS));
      } else if(config.connection==='office-sip' && config.pilot!==false) {
        const pilot=JSON.parse(fs.readFileSync(path.join(path.dirname(process.env.SHAHVEX_SIP_AGENTS),'pilot-publication.json'),'utf8'));
        if(pilot.connection!==officeInventory.connection || pilot.campaign!==officeInventory.campaign) throw Error('Invalid Office pilot revision');
        loadPublication=async(connection,campaign)=>{
          if(connection!==pilot.connection || campaign!==pilot.campaign) return;
          const {rows:[record]}=await publicationPool.query(
            'SELECT source,execution_source AS "executionSource" FROM canonical_calling_script_versions WHERE id=$1 AND campaign_id=$2',
            [pilot.revision,officeInventory.campaignDefinitionId]);
          return record && {...record,connection,campaign,revision:pilot.revision};
        };
        pilotAdmission=require('./office/pilot-admission.cjs').createPilotAdmission(publicationPool,path.dirname(process.env.SHAHVEX_SIP_AGENTS));
      }
      const assignmentStore=dynamic ? require('../gateway/sip-campaign-assignment.cjs') : undefined;
      if(dynamic)loadAssignments=()=>assignmentStore.currentSipRoutes(publicationPool,verifiedInboundRoute.connection);
      const canonicalAssignment=dynamic ? (route,pin)=>assignmentStore.withSipAdmission(publicationPool,route,pin) : undefined;
      const validateAssignment=!dynamic && config.connection==='office-sip'
        ? route=>require('./office/campaign-assignment.cjs').hasOfficeAssignment(publicationPool,route.id)
        : undefined;
      callingAdapter=require('../gateway/calling-adapter.cjs').createCallingAdapter({registry,loadPublication,integration:officeCerebras ? 'sip-cerebras' : 'sip-groq',validateAssignment,canonicalAssignment});
    }
    if(process.env.SHAHVEX_SIP_TEXT_PROVIDER==='cerebras' && process.env.SHAHVEX_SIP_CEREBRAS_VAULT==='1'){
      if(!publicationPool)throw Error('Cerebras vault requires the unified campaign database.');
      loadCerebrasKey=require('./cerebras-credential.cjs').readSipCerebrasKey(publicationPool,
        process.env.CREDENTIAL_ENCRYPTION_KEY||process.env.AUTH_SECRET);
    }
    if(process.env.SHAHVEX_SIP_TEXT_PROVIDER==='cerebras' && !loadCerebrasKey && !process.env.CEREBRAS_API_KEY){
      const file=path.join(path.dirname(process.env.SHAHVEX_SIP_AGENTS),'cerebras.env');
      const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
      try{
        if((fs.fstatSync(fd).mode&0o077)!==0)throw Error('Cerebras credential file must be private.');
        process.env.CEREBRAS_API_KEY=require('node:util').parseEnv(fs.readFileSync(fd,'utf8')).CEREBRAS_API_KEY??'';
      }finally{fs.closeSync(fd);}
    }
    if(process.env.SHAHVEX_SIP_TEXT_PROVIDER==='cerebras' &&
        (!loadUnifiedCampaign || config.connection!=='qaiser-sip' ||
          (!loadCerebrasKey && !/^[!-~]{8,2000}$/.test(process.env.CEREBRAS_API_KEY||''))))
      throw Error('Cerebras requires a private API key and the unified Qaiser-only SIP runtime.');
    if(process.env.SHAHVEX_SIP_AGENT_GROQ_KEYS==='1' && process.env.SHAHVEX_SIP_TEXT_PROVIDER!=='cerebras'){
      if(!process.env.SHAHVEX_CANONICAL_SCRIPT_DATABASE_URL) throw Error('Missing SIP credential database.');
      publicationPool??=new(require('pg').Pool)({connectionString:process.env.SHAHVEX_CANONICAL_SCRIPT_DATABASE_URL,
        max:2,connectionTimeoutMillis:1500,statement_timeout:1500});
      loadGroqKey=require('./agent-credential.cjs').readAgentGroqKey(publicationPool,
        process.env.CREDENTIAL_ENCRYPTION_KEY || process.env.AUTH_SECRET);
    }
    if(process.env.SHAHVEX_SIP_NATIVE_HANDOFF_ROUTE){
      if(!loadUnifiedCampaign) throw Error('Native handoff requires the unified SIP runtime.');
      const verified=JSON.parse(fs.readFileSync(process.env.SHAHVEX_SIP_NATIVE_HANDOFF_ROUTE,'utf8'));
      const office=config.connection==='office-sip';
      const routes=officeCerebras && Array.isArray(verified) ? verified : [verified];
      const handlers=new Map();
      for (const route of routes) {
        if(route.connection!==(office?officeInventory.connection:qaiserConnection) || handlers.has(route.campaign))
          throw Error('Invalid or duplicate native handoff scope.');
        if(office&&config.pilot!==false&&(!pilotAdmission||route.campaign!==officeInventory.campaign||
            route.pilotTransferApproved!==true))throw Error('Office pilot handoff requires explicit transfer approval.');
        handlers.set(route.campaign,await require('./vicidial-handoff-client.cjs').loadVerifiedNativeHandoff(publicationPool,route,
          process.env.CREDENTIAL_ENCRYPTION_KEY||process.env.AUTH_SECRET));
      }
      nativeHandoff=officeCerebras
        ? Object.assign((call,turn)=>handlers.get(call.agent.campaignId)?.(call,turn) ?? {resumeVoice:true},
          {supportsCampaign:campaign=>handlers.has(campaign)})
        : handlers.get(verified.campaign);
    }
    const qaiserNative = config.expandedReservations && config.connection === 'qaiser-sip' && !callingAdapter &&
      process.env.SHAHVEX_SIP_QAISER_NATIVE_READBACK === '1' ? require('./qaiser-native-identity.cjs') : undefined;
    const runtime = path.dirname(process.env.SHAHVEX_SIP_AGENTS);
    if (qaiserNative && (config.pilot === true || config.controlledBatch === true))
      pilotAdmission = qaiserNative.createQaiserPilotPermit(runtime, config.controlledBatch === true);
    const backend = createBackend({
      callingAdapter,verifiedInboundRoute,pilotAdmission,loadUnifiedCampaign,loadAssignments,loadGroqKey,loadCerebrasKey,nativeHandoff,officeCerebras,
      isLegacyBindingReady: config.expandedReservations && config.connection === 'qaiser-sip' && !callingAdapter
        ? async (id, remote) => Boolean((await publicationPool.query(
          `SELECT 1 FROM vicidial_pool_agents q JOIN vicidial_pools p ON p.id=q.pool_id
           WHERE p.connection_id=$1 AND (q.agent_id=$2 OR q.remote_user=$3)
             AND (q.ready OR EXISTS (
               SELECT 1 FROM ai_agent_runtime_states r WHERE r.agent_id=q.agent_id AND r.call_id IS NOT NULL
             )) LIMIT 1`,
          [qaiserConnection, id, remote])).rowCount)
        : undefined,
      resolveNativeRemote: qaiserNative
        ? await qaiserNative.loadQaiserNativeResolver(publicationPool,
          process.env.CREDENTIAL_ENCRYPTION_KEY || process.env.AUTH_SECRET)
        : undefined,
      config,
      runtime,
      key: fs.readFileSync(process.env.SHAHVEX_SIP_KEY),
      configFile: process.env.SHAHVEX_SIP_AGENTS,
      dashboardKey: fs.existsSync(path.join(path.dirname(process.env.SHAHVEX_SIP_AGENTS), 'dashboard.key'))
        ? fs.readFileSync(path.join(path.dirname(process.env.SHAHVEX_SIP_AGENTS), 'dashboard.key')) : undefined,
    });
    for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
      void backend.stop().finally(async()=>{registry?.close();await publicationPool?.end();});
    });
    if (officeCerebras && process.env.SHAHVEX_OFFICE_SIP_PREFLIGHT==='1') {
      if (registry.transportCandidates(officeInventory.connection,'9040').some(row=>row.enabled))
        throw Error('Office preflight requires every reservation disabled.');
      try {
        const {control}=await backend.start(0,0);
        const response=await fetch(`http://127.0.0.1:${control}/status`,{signal:AbortSignal.timeout(3000)});
        const states=Object.values(await response.json());
        if (!response.ok || !states.length || states.some(state=>state!=='DISABLED'))
          throw Error('Office candidate status check failed.');
        console.log(`Office SIP preflight passed with ${states.length} disabled reservations.`);
      } finally {
        await backend.stop();
        registry.close();
        await publicationPool.end();
      }
      return;
    }
    const parallelPilot = process.env.SHAHVEX_SIP_QAISER_PARALLEL_PILOT === '1';
    if (parallelPilot && (!qaiserNative || !(config.pilot === true || config.controlledBatch === true)))
      throw Error('Parallel Qaiser service requires the controlled admission gate.');
    (parallelPilot ? backend.start(19361, 19360) : backend.start()).catch(() => {
      console.error('SIP backend listener failed to start');
      process.exit(1);
    });
  } catch {
    console.error('SIP backend configuration is invalid');
    process.exit(1);
  }
})();

module.exports = { createBackend };
