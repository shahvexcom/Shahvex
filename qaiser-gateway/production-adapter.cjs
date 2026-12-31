'use strict';

const fs = require('node:fs');
const { pin, unpin } = require('./campaign-scripts.cjs');
const path = require('node:path');
const net = require('node:net');
const { randomUUID, timingSafeEqual } = require('node:crypto');
const { parseEnv } = require('node:util');
const { applyPlaybackGain, configureMediaProfile, corroborate, hasIndependentSpeech, loadSpeechScorer } = require('./media-profile.cjs');
const { strictCampaign, scriptedOpening } = require('../gateway/strict-campaign.cjs');

function createProductionAdapter({ shared=false, assignments, capacity, key, runtime, sessions, finish, speech, suppress, connectionId = 'qaiser-sip', vaultCredentials = false, cerebrasVault = false, nativeHandoff, syncNative = false, profiles = () => [...assignments.values()] }) {
  if (process.env.SHAHVEX_PC_AI_URL) throw Error('The SIP worker must use local inference');
  const recognitionPort = Number(process.env.SHAHVEX_QAISER_STT_PORT ?? 8766);
  if (!Number.isInteger(recognitionPort) || recognitionPort < 1024 || recognitionPort > 65535 ||
      (recognitionPort !== 8766 && connectionId !== 'qaiser-sip' &&
       !(shared && connectionId === 'office-sip' && recognitionPort === 18766)))
    throw Error('Invalid dedicated Qaiser STT configuration');
  const officeControl = shared && connectionId === 'office-sip' && Boolean(nativeHandoff?.hangup);
  const startHandoffOnAudio = officeControl || connectionId === "qaiser-sip" && syncNative && process.env.SHAHVEX_QAISER_HYBRID === "1";
  const tts = process.env.SHAHVEX_QAISER_TTS;
  const pocket = tts === 'pocket';
  const synthesisPort = pocket ? Number(process.env.SHAHVEX_QAISER_POCKET_PORT ?? 8782) : 8780;
  const expectedWorkers = Number(process.env.SHAHVEX_QAISER_POCKET_WORKERS ?? 4);
  if ((tts && tts !== 'pocket' && tts !== 'cosyvoice') ||
      (pocket && ((!shared && connectionId !== 'qaiser-sip') || !Number.isInteger(synthesisPort) ||
        synthesisPort < 1024 || synthesisPort > 65535 || synthesisPort === 8780 ||
        !Number.isInteger(expectedWorkers) || expectedWorkers < 1 || expectedWorkers > 20)))
    throw Error('Invalid dedicated Qaiser TTS configuration');

  const scorer = process.env.SHAHVEX_SIP_SILERO_MODEL || [...assignments.values()].some(agent => agent.enabled && agent.media?.adaptiveSpeech)
    ? loadSpeechScorer(process.env.SHAHVEX_SIP_SILERO_MODEL, process.env.SHAHVEX_SIP_ONNX_RUNTIME)
      .then(create => {
        for (const agent of assignments.values()) {
          const profile = configureMediaProfile(agent.media);
          if (agent.enabled && profile.adaptiveSpeech) {
            console.info('SIP adaptive media ready', { agentId: agent.id,
              normalConfidence: speech?.minConfidence ?? 0.55, ...profile, recording: agent.recording === true });
          }
        }
        return { create };
      }, error => { console.error('SIP speech evidence unavailable:', error.message); return {}; })
    : undefined;
  const routes = require('../gateway/dialer-reply-provider.cjs');
  const originalProvider = routes.dialerReplyProvider;
  // This module is loaded only in the dedicated worker process. Extend the
  // production allowlist here, before the bridge or tester imports it.
  routes.dialerReplyProvider = (owner, id, provider) =>
    /^vici-sip-[a-f0-9-]{36}$/.test(owner) && sessions.get(owner.slice('vici-sip-'.length))?.agent.id === id && provider === 'groq'
      ? 'groq' : originalProvider(owner, id, provider);
  routes.groqDialerRoutes = [...routes.groqDialerRoutes, ...[...assignments.values()].map(agent => ({
    agentId: agent.id, remoteUser: agent.remoteAgent || agent.id.slice(-4), prefix: agent.destination,
  }))];

  const { createAiRecording } = require('../deployment/vicidial-bridge/ai-recording.cjs');
  function recordCall(directory, token) {
    const call = sessions.get(token);
    if (!call?.agent.recording) return null;
    call.recorder = createAiRecording(directory, token);
    return call.recorder;
  }

  const { createTesterService } = require('../gateway/tester-service.cjs');
  const { createBridge, signature } = require('../deployment/vicidial-bridge/server.cjs');
  const secret = key.toString('hex');
  const adapter = createTesterService({ secret, maxSessions: capacity });
  const histories = path.join(runtime, 'history');
  fs.mkdirSync(histories, { recursive: true, mode: 0o700 });
  const spoolDir = path.join(runtime, 'bridge');
  const callbackPath = '/api/telephony/vicidial';
  const site = `https://${connectionId}.invalid`;
  const json = (status, data = {}) => Response.json(data, { status });
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  const historyPath = id => path.join(histories, `${id}.json`);
  const persist = call => {
    const file = historyPath(call.token);
    fs.writeFileSync(file + '.tmp', JSON.stringify(call.history), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
  };

  function requestWorker(call, action, turn, body, signal, headers = {}) {
    return adapter.dispatch(new Request(`http://127.0.0.1/tester/${action}`, {
      method: 'POST', body, signal,
      headers: {
        'x-shahvex-ai-key': secret, 'x-shahvex-owner': `vici-sip-${call.token}`,
        'x-shahvex-session': call.voiceSession || '', 'x-shahvex-turn': turn,
        'content-type': 'application/json', ...headers,
      },
    }));
  }

  // Keep terminal events attached to their original call while VICIdial
  // publishes history, without occupying a live agent for read-only polling.
  const finalizing = new Map();
  async function release(call, reason) {
    if (call.closing) return call.closing;
    call.mediaEndedAt = new Date().toISOString();
    let freed = false;
    function freeSlot() {
      if (freed) return;
      freed = true;
      unpin(`vici-sip-${call.token}`);
      finish(call);
    }
    call.closing = (async () => {
      clearTimeout(call.expiration);
      try {
        await call.starting?.catch(() => {});
        if (call.voiceSession) {
          await requestWorker(call, 'stop', randomUUID(), '{}', AbortSignal.timeout(2500));
        }
      } finally {
        try {
          if (call.history) {
            if (officeControl && call.hangupTask && !call.transferTask && call.nativeCompletion) {
              // Wait for the command, never release on an in-flight or ambiguous write.
              await call.hangupTask.catch(()=>{});
              const accepted = call.history.nativeActions?.some(e=>e.stage==='HANGUP' && e.phase==='accepted');
              if (accepted && sessions.get(call.token)===call) {
                call.history.endedAt = call.mediaEndedAt;
                call.history.durationSeconds = Math.round((Date.parse(call.mediaEndedAt)-Date.parse(call.history.startedAt))/1000);
                call.history.endReason ||= 'hangup_unconfirmed';
                persist(call);
                finalizing.set(call.token,call);
                freeSlot();
              }
            }
            if(call.nativeCompletion)await call.nativeCompletion.catch(()=>{call.history.endReason='native_unconfirmed';});
            call.history.endedAt = call.mediaEndedAt || new Date().toISOString();
            call.history.durationSeconds = Math.round((Date.parse(call.history.endedAt) - Date.parse(call.history.startedAt)) / 1000);
            call.history.endReason ||= reason || 'sip_leg_closed';
            persist(call);
            if(officeControl&&call.history.endReason==='transfer_unconfirmed'){
              const {token,history}=call;
              nativeHandoff.reconcileLater?.(history,update=>{
                const latest=JSON.parse(fs.readFileSync(historyPath(token),'utf8'));
                if(latest.callId!==token||latest.endReason!=='transfer_unconfirmed')return true;
                if(!update(latest))return false;
                persist({token,history:latest});
                return true;
              });
            }
          }
        } finally {
          finalizing.delete(call.token);
          freeSlot();
        }
      }
    })();
    return call.closing;
  }

  async function startVoice(call, signal) {
    const groqKey = cerebrasVault ? undefined : vaultCredentials ? call.groqKey : call.agent.groqKeyFile
      ? parseEnv(fs.readFileSync(call.agent.groqKeyFile, 'utf8')).GROQ_API_KEY : undefined;
    if (!cerebrasVault && (vaultCredentials || call.agent.groqKeyFile) && !groqKey) throw Error('SIP voice credential missing');
    pin(`vici-sip-${call.token}`, call.compiled && {...call.compiled,connection:call.agent.connectionId,cerebrasKey:call.cerebrasKey,campaign:call.agent.campaignId,revision:call.scriptRevision});
    const response = await requestWorker(call, 'start', randomUUID(), JSON.stringify({
      agentId: call.agent.id, config: call.agent.session, requirePlaybackAck: true, groqKey,
    }), signal);
    if (!response.ok) {
      console.error(`SIP voice worker rejected session start (HTTP ${response.status})`);
      throw Error('SIP voice configuration rejected');
    }
    const { id } = await response.json();
    if (!uuid.test(id)) throw Error('Invalid voice session');
    call.voiceSession = id;
    call.history = {
      callId: call.token, connection: connectionId, dialerId:call.agent.connectionId, agentId: call.agent.id,
      campaignId: call.agent.campaignId, scriptRevision: call.scriptRevision, metadata: call.metadata,
      startedAt: new Date().toISOString(), transcript: [],
      ...(call.cerebrasKey || call.compiled?.officeCerebras ? {provider:'Cerebras',providerRequests:0} : {groqRequests:0}),
    };
    if(officeControl)call.saveNative=()=>persist(call);
    persist(call);
    clearTimeout(call.expiration);
    call.expiration = setTimeout(() => {
      void endMedia(call).catch(() => {}).finally(() => release(call, 'max_duration').catch(() => {}));
    }, 905000);
  }

  function trackTurn(call, response, event) {
    if (!response.ok || !response.body) return response;
    const decoder = new TextDecoder();
    let pending = '', answer = '', customer = event.text || '';
    let callerCommitted = false;
    const tap = new TransformStream({
      transform(chunk, controller) {
        pending += decoder.decode(chunk, { stream: true });
        let newline;
        while ((newline = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, newline);
          pending = pending.slice(newline + 1);
          if (!line.trim()) continue;
          const item = JSON.parse(line);
          if(call.compiled?.officeBots && ['office-state','dnc-request','end_call','handoff-announcement'].includes(item.type)){
            (call.history.actions??=[]).push({...item,at:new Date().toISOString()});
            persist(call);
            if(item.type==='office-state'&&item.action==='transfer'&&nativeHandoff?.prepare&&!call.handoffPreparation){
              // Resolve the group before the first audible frame. Recheck caller identity at dispatch.
              call.handoffPreparation={turn:item.turnId,ready:nativeHandoff.prepare(call,item.turnId).catch(()=>undefined)};
            }
            if(item.type==='dnc-request'&&!call.suppression){
              call.suppression=Promise.resolve().then(()=>suppress(call)).then(()=> 'saved',()=> 'failed').then(status=>{
                call.history.suppression=status;
                persist(call);
                console.info('Office DNC',call.token,status);
              });
            }
          }
          if (item.type === 'user' && item.text && !callerCommitted) {
            customer = item.text;
            call.history.transcript.push({ role: 'user', text: customer, at: new Date().toISOString() });
            callerCommitted = true;
            persist(call);
          }
          if (syncNative && item.type === 'timing' &&
              ['tts-synthesis-dispatched', 'tts-synthesis-first-chunk'].includes(item.stage) && uuid.test(item.requestId ?? '')) {
            console.info('Qaiser TTS timing', JSON.stringify({ callId: call.token, turnId: event.eventId, stage: item.stage,
              requestId: item.requestId, sentenceIndex: item.sentenceIndex,
              ...(Number.isFinite(item.queueMs) && { queueMs: item.queueMs }), at: Date.now() }));
          }
          if (item.type === 'delta') answer += item.text || '';
          if (item.type === 'groq-usage' && Array.isArray(item.samples)) {
            const cerebras = call.history.provider === 'Cerebras';
            const samples = cerebras ? item.samples.filter(sample => sample.provider === 'cerebras') : item.samples;
            const requestMetric = cerebras ? 'providerRequests' : 'groqRequests';
            call.history[requestMetric] += samples.filter(sample => sample.status >= 200 && sample.status < 300).length;
            for (const [field, metric] of [['prompt', 'inputTokens'], ['completion', 'outputTokens'], ...(cerebras ? [['cached','cachedInputTokens']] : [])]) {
              const values = samples.map(sample => sample[field]).filter(Number.isSafeInteger);
              if (values.length) call.history[metric] = (call.history[metric] || 0) + values.reduce((a,b) => a+b, 0);
            }
            persist(call);
          }
          if (item.type === 'handoff-announcement') call.handoffTurn = item.turnId;
          if (item.type === 'done') {
            if (customer && !callerCommitted) call.history.transcript.push({ role: 'user', text: customer, at: new Date().toISOString() });
            if (answer) call.history.transcript.push({ role: 'assistant', text: answer, at: new Date().toISOString() });
            persist(call);
          }
        }
        controller.enqueue(chunk);
      },
    });
    return new Response(response.body.pipeThrough(tap), { status: response.status, headers: response.headers });
  }

  async function endMedia(call) {
    if (!bridge.control.listening) return;
    if(officeControl&&call.history&&!call.closing){
      call.history.hangupRequested??={at:new Date().toISOString(),reason:call.adminHangup?'administrator_hangup':'max_duration'};
      const result=await nativeHandoff.hangup(call);
      if(result.protectedTransfer)throw Error('Native transfer in progress');
    }
    const stamp = String(Date.now());
    const body = JSON.stringify({ callId: call.token, action: 'close-audio' });
    const response = await fetch(`http://127.0.0.1:${bridge.control.address().port}/command`, {
      method: 'POST', body, signal: AbortSignal.timeout(2000), redirect: 'error',
      headers: {
        'x-shahvex-timestamp': stamp,
        'x-shahvex-signature': signature(secret, stamp, 'POST', '/command', Buffer.from(body)),
      },
    });
    await response.body?.cancel();
    if (!response.ok) throw Error('Media close was not accepted');
  }

  async function callback(url, init) {
    const stamp = init.headers['x-shahvex-timestamp'];
    const mac = init.headers['x-shahvex-signature'];
    const expected = signature(secret, stamp, 'POST', callbackPath, init.body);
    if (url.href !== site + callbackPath || init.headers['x-shahvex-connection'] !== connectionId ||
        !/^\d{13}$/.test(stamp) || Math.abs(Date.now() - Number(stamp)) > 60000 ||
        !/^[a-f0-9]{64}$/.test(mac) ||
        !timingSafeEqual(Buffer.from(mac, 'hex'), Buffer.from(expected, 'hex'))) return json(401);

    const event = JSON.parse(init.body);
    if (['heartbeat', 'maintenance', 'retry-sync'].includes(event.action)) return json(200);
    const token = event.callId;
    if (!uuid.test(token || '') && event.action !== 'connected') return json(404);
    const terminal = ['ended', 'recover', 'recording'].includes(event.action);
    const call = event.action === 'connected'
      ? sessions.get(event.audioUuid) : sessions.get(token) ?? (terminal ? finalizing.get(token) : undefined);
    if (terminal && !call) {
      if (!fs.existsSync(historyPath(token))) return json(200, { ended: true });
      const history = JSON.parse(fs.readFileSync(historyPath(token), 'utf8'));
      if (event.action === 'recording' && /^[a-f0-9-]{36}$/.test(event.aiRecordingId || '')) {
        history.recordingId = event.aiRecordingId;
      } else if (!history.endedAt) {
        history.endedAt = new Date().toISOString();
        history.endReason = 'bridge_recovery';
        history.durationSeconds = Math.round((Date.now() - Date.parse(history.startedAt)) / 1000);
      }
      persist({ token, history });
      return json(200, { ended: true });
    }
    if (!call || event.externalCallId !== `direct-${call.token.replaceAll('-', '')}`) return json(404);

    switch (event.action) {
      case 'connected': {
        if (call.closing) return json(409);
        if (!call.starting) call.starting = startVoice(call, init.signal);
        try { await call.starting; }
        catch (error) {
          console.error('SIP voice session start failed:', error.name);
          await release(call, 'voice_start_failed');
          return json(503);
        }
        const profile = call.agent.session;
        const strict = strictCampaign(profile.script);
        const first = !call.compiled?.plain && strict && !scriptedOpening(strict) && profile.first === 'customer' ? 'customer' : 'ai';
        return json(200, { callId: call.token, first, status: 'ANSWERED', mediaReady: true,
          maxCallDurationSeconds: call.agent.maxCallDurationSeconds || 0,
          silenceSeconds: call.agent.silenceSeconds });
      }
      case 'hangup':
        if(officeControl&&call.history){
          call.history.hangupRequested??={at:new Date().toISOString(),reason:event.endInitiation?.reason||'ai_hangup',
            ...(['ringback','dial_tone','busy','fax','greeting_beep','no_opening_reply','no_outcome_deadline','repeated_unclear_audio','language_barrier'].includes(event.endInitiation?.evidence)?{evidence:event.endInitiation.evidence}:{})};
          const result=await nativeHandoff.hangup(call);
          // Acknowledge local detach independently of the verified native disposition.
          return json(200,{...result,detachOffice:true});
        }
        if (call.history) {
          call.history.endReason = event.endInitiation?.reason || 'ai_hangup';
          persist(call);
        }
        // The existing bridge ends its direct media leg when it gets this confirmation.
        return json(200, { ended: true });
      case 'ended':
      case 'recover':
        await release(call, event.endInitiation?.reason);
        return json(200, { ended: true });
      case 'recording':
        if (call.history && /^[a-f0-9-]{36}$/.test(event.aiRecordingId || '')) {
          call.history.recordingId = event.aiRecordingId;
          persist(call);
        }
        return json(200);
      case 'call-state':
        return json(200, { status: 'ANSWERED', customerEnded: Boolean(call.closing), ...(officeControl&&call.transferTask&&call.transferState!=='rejected'?{awaitingTransfer:true}:{}) });
      case 'interrupt':
      case 'playback-complete':
      case 'listen':
      case 'turn': {
        if (!call.voiceSession || call.closing) return json(409);
        const body = event.audio ? Buffer.from(event.audio, 'base64') : JSON.stringify({
          text: event.text || '', opening: event.opening === true, silenceOpening: event.silenceOpening === true,
          bargeIn: call.compiled?.faqInterruptions ? event.bargeIn : undefined,
          unclearSpeech: event.unclearSpeech, interruptedHandoff: event.interruptedHandoff,
          retryFailedSpeech: event.retryFailedSpeech, silenceStep: event.silenceStep,
          completedTurnId: event.completedTurnId,
          handoffFailed: event.handoffFailed === true && call.handoffUnavailable === true,
        });
        const headers = {
          'content-type': event.audio ? 'audio/wav' : 'application/json',
          ...(recognitionPort !== 8766 && event.action === 'listen' && event.confirmation === true &&
            { 'x-shahvex-stt-confirmation': '1' }),
          ...(event.completedTurnId ? { 'x-shahvex-completed-turn': event.completedTurnId } : {}),
          ...(event.turnFinal ? { 'x-shahvex-turn-final': '1' } : {}),
        };
        try {
          const earlyHandoff = event.action === 'playback-complete' && event.startedOnAudio === true;
          if (officeControl && event.action==='playback-complete' && call.transferTask &&
              event.completedTurnId===call.handoffPreparation?.turn){
            if(!earlyHandoff){
              await (await requestWorker(call,event.action,event.eventId,body,init.signal,headers)).body?.cancel();
              call.history.announcementFinishedAt=new Date().toISOString();
              persist(call);
            }
            return json(200);
          }
          if (earlyHandoff && (!startHandoffOnAudio || event.completedTurnId !== call.handoffTurn)) return json(409);
          const response = earlyHandoff ? json(200) : await requestWorker(call, event.action, event.eventId, body, init.signal, headers);
          if (event.action === 'playback-complete' && response.ok &&
              call.handoffTurn && event.completedTurnId === call.handoffTurn) {
            await response.body?.cancel();
            if(officeControl)call.history.announcementTrigger={firstAudio:earlyHandoff,at:new Date().toISOString()};
            const result=call.compiled?.nativeHandoff && nativeHandoff
              ? await nativeHandoff(call,event.completedTurnId) : {resumeVoice:true};
            if (result.transferUncertain && call.transferState === "checking") return json(200, result);
            if(call.compiled?.officeBots){
              (call.history.actions??=[]).push({type:'handoff-result',at:new Date().toISOString(),...result});
              persist(call);
            }
            call.handoffTurn = undefined;
            call.handoffUnavailable = result.resumeVoice === true;
            if(officeControl && !result.resumeVoice){
              const verified=await call.nativeCompletion;
              return json(200,{...verified,detachOffice:true});
            }
            if(result.transferSubmitted && call.history){
              call.history.endReason='transfer_submitted';
              persist(call);
            }
            return json(200,result);
          }
          if (!response.ok) console.error(`SIP voice worker ${event.action} returned HTTP ${response.status}`);
          return event.action === 'turn' ? trackTurn(call, response, event) : response;
        } catch (error) {
          if (!init.signal.aborted) console.error(`SIP voice worker ${event.action} failed (${error.name})`);
          return json(503);
        }
      }
      default:
        return json(404);
    }
  }

  const bridge = createBridge({
    siteUrl: site, connectionId, secret, spoolDir, maxCalls: capacity, fetchImpl: callback, recordCall,
    callAnswerOptions: {}, speech: { ...speech, debug: process.env.SHAHVEX_SIP_SPEECH_DIAGNOSTICS === "1" },
    resolveMediaPolicy(token) {
      const call = sessions.get(token);
      const agent = call?.agent;
      if (!agent) return undefined;
      const profile = configureMediaProfile(agent.media);
      const plan=call.compiled?.officeBots?require('./office/bots.cjs').campaignPlan(call.compiled.mandatory,agent.campaignId,agent.connectionId,call.compiled.faqInterruptions):undefined;
      const awaitingOpeningReply = () => (connectionId === 'qaiser-sip' || call.compiled?.officeBots) && call.compiled?.plain === true &&
        !call.history?.transcript.some(turn => turn.role === 'user');
      return {
        groqIntroduction: true,
        diagnosticSilence: connectionId === "diagnostic-sip" || call.compiled?.officeDiagnostic === true,
        officeDiagnostic: call.compiled?.officeDiagnostic === true,
        officeBots:call.compiled?.officeBots===true,
        guardStalledCall:officeControl && agent.campaignId==='BOTS2',
        faqInterruptions:call.compiled?.faqInterruptions===true,
        scriptOpeningCheck:Boolean(plan?.pitchRules),
        bots2HearingCheck:officeControl && agent.campaignId==='BOTS2' &&
          call.compiled?.officeBots===true && call.compiled.faqInterruptions===false,
        silenceWaits:plan?.pitchRules?[6,...plan.waits.slice(1)]:plan?.waits,
        ...(call.compiled?.officeBots && {
          recognitionAudio:require('./office/listening.cjs').recognitionAudio,
          clarificationAudio:require('./office/listening.cjs').clarificationAudio,
          speechEndpoint:require('./office/listening.cjs').endpoint,
          declinesConversation:require('./office/listening.cjs').declinesConversation,
          replyPauseMs:3200,
          directStop:require('./office/listening.cjs').directStop}),
        allowEngagedScriptOverrun: connectionId === "office-sip",
        startHandoffOnAudio,
        uninterruptedScript: call.compiled?.officeBots===true&&require('./office/bots.cjs').uninterrupted(agent.campaignId,call.compiled.faqInterruptions),
        bots1AbuseHangup: call.compiled?.officeBots === true && agent.campaignId === "BOTS1",
        qaiserImmediateAbuse: (connectionId === "qaiser-sip" && syncNative) || Boolean(plan?.pitchRules),
        ...(syncNative && {queuedSynthesisWaitMs:26000}),
        earlyRecognition: Boolean(call.compiled?.officeBots) || connectionId === 'qaiser-sip' && recognitionPort !== 8766 &&
          process.env.SHAHVEX_QAISER_EARLY_STT === '1',
        ...(call.compiled?.officeCerebras && {immediateCallerHangup:!plan?.pitchRules}),
        acceptTestTranscript: connectionId === 'qaiser-sip' && call.compiled?.plain === true &&
          agent.remoteAgent === process.env.SHAHVEX_SIP_TEST_TRANSCRIPT_USER,
        awaitingOpeningReply,
        interruptionMs: agent.interruptionMs, interruptionWords: agent.interruptionWords,
        initialSpeechTimeoutMs: profile.initialSpeechSeconds ? profile.initialSpeechSeconds * 1000 : undefined,
        playback: profile.playbackGainDb ? pcm => applyPlaybackGain(pcm, profile.playbackGainDb) : undefined,
        recoverOpening: plan?.pitchRules && scorer && require('./office/bots.cjs').isQaiser204(agent.campaignId,agent.connectionId)
          ? async (pcm, strongVoice, offset) => {
              const {create}=await scorer;
              return Boolean(create && await hasIndependentSpeech(pcm,create(),strongVoice?4:5,offset));
            } : undefined,
        clarifySpeech: (call.compiled?.officeBots || connectionId === 'qaiser-sip' && call.compiled?.unclearSpeechPrompt) && scorer ? async pcm => {
          const { create } = await scorer;
          return Boolean(create && await hasIndependentSpeech(pcm, create()));
        } : undefined,
        corroborate: profile.adaptiveSpeech && scorer ? async input => {
          const { create } = await scorer;
          if (!create) { input.report('silero_unavailable'); return false; }
          if(call.compiled?.officeBots){
            const listening=require('./office/listening.cjs');
            const bots1Age=require('./office/bots.cjs').usesPitchFlow(agent.campaignId,agent.connectionId)&&input.ageTurn;
            if(await listening.recover({...input,bots1Age},create))return true;
            if(bots1Age&&listening.ageReply(input.heard?.text))return false;
            if(input.directStop)return false;
          }
          return corroborate(input, create, profile.minimumConfidence, awaitingOpeningReply(),
            connectionId === 'qaiser-sip' && call.compiled?.plain === true);
        } : undefined,
      };
    },
    createMediaObserver: officeControl ? require('./office/transfer-media.cjs').transferMedia : undefined,
    resolveRegistration(token, _signal, _connection, media) {
      const call = sessions.get(token);
      if (!call || call.closing || call.claimed) return null;
      if (officeControl) call.transferBlocked = media.blocked;
      call.claimed = true;
      return {
        uuid: token, audioUuid: token, agentUser: call.agent.remoteAgent || call.agent.id.slice(-4),
        externalCallId: `direct-${token.replaceAll('-', '')}`,
      };
    },
    logger: message => {
      if (/^Audio admission failed: [a-z_]+$/.test(message)) console.error(message);
      const playback = /^Playback complete call ([a-f0-9-]{36}) turn ([a-f0-9-]{36}) epoch \d+: (\d+) PCM bytes$/.exec(message);
      if (playback) {
        const [, callId, turnId, pcmBytes] = playback;
        console.info('SIP playback complete', { callId, turnId, pcmBytes: Number(pcmBytes) });
        const call = syncNative && sessions.get(callId);
        if (call?.history && Number(pcmBytes) > 0) {
          call.history.completedPlaybacks = (call.history.completedPlaybacks ?? 0) + 1;
          try { persist(call); }
          catch { console.error('SIP playback measurement could not be persisted', { callId, turnId }); }
        }
      }
      const latency = /^Voice latency call ([a-f0-9-]{36}) turn [a-f0-9-]{36}: (.+)$/.exec(message);
      if (latency) {
        console.info(message);
        const history = sessions.get(latency[1])?.history;
        if (history) (history.latency ??= []).push(JSON.parse(latency[2]));
      }
      if (message.startsWith('Speech decision ')) {
        const decision=JSON.parse(message.slice(16));
        const { callId, reason, accepted, dbfs, voicedMs, confidence, retryConfidence, marginMs } = decision;
        const active=sessions.get(callId);
        if(active?.compiled?.officeBots&&active.history&&decision.speechEndAt){
          (active.history.speechDecisions??=[]).push({
            reason,accepted,dbfs,voicedMs,confidence,retryConfidence,speechEndAt:decision.speechEndAt,
            endpointMs:decision.endpointMs,primaryRecognitionMs:decision.primaryRecognitionMs,
            decisionMs:Date.now()-decision.speechEndAt
          });
        }
        console.info('SIP speech decision', { callId, reason, accepted, dbfs, voicedMs, confidence, retryConfidence, marginMs });
      }
    },
  });

  const sockets = new Set();
  const audio = net.createServer(client => {
    if (sockets.size >= capacity || !bridge.audio.listening) return client.destroy();
    sockets.add(client);
    const upstream = net.connect(bridge.audio.address().port, '127.0.0.1');
    let lastOutput = Date.now();
    let awaitingBytes = 0;
    let header = Buffer.alloc(0);
    // app_audiosocket times out after two seconds without a frame.
    // Silence travels only toward Asterisk, never into the speech recognizer.
    const silence = Buffer.alloc(323);
    silence.set([0x10, 1, 64]);
    const tick = setInterval(() => {
      if (!awaitingBytes && !header.length && Date.now() - lastOutput >= 500 &&
          !client.write(silence)) client.destroy();
    }, 500);
    upstream.on('data', chunk => {
      lastOutput = Date.now();
      let offset = 0;
      while (offset < chunk.length) {
        if (awaitingBytes) {
          const consumed = Math.min(awaitingBytes, chunk.length - offset);
          awaitingBytes -= consumed;
          offset += consumed;
        } else {
          const consumed = Math.min(3 - header.length, chunk.length - offset);
          header = Buffer.concat([header, chunk.subarray(offset, offset + consumed)]);
          offset += consumed;
          if (header.length === 3) {
            awaitingBytes = header.readUInt16BE(1);
            header = Buffer.alloc(0);
          }
        }
      }
      if (!client.write(chunk)) client.destroy();
    });
    if(shared && connectionId==='office-sip'){
      const gate=require('./office/inbound-media.cjs').inboundMedia({
        report:(state,ms,bytes)=>console.info('Office inbound media',state,ms,bytes)
      });
      gate.once('error',()=>client.destroy());
      client.once('close',()=>gate.destroy());
      client.pipe(gate).pipe(upstream);
    }else client.pipe(upstream);
    upstream.on('end', () => client.end());
    upstream.on('error', () => client.destroy());
    upstream.on('close', () => client.destroy());
    client.on('error', () => upstream.destroy());
    client.on('close', () => {
      clearInterval(tick);
      sockets.delete(client);
      console.info('SIP AudioSocket totals', {
        bytesFromGateway: client.bytesRead,
        bytesToGateway: client.bytesWritten,
        bytesFromBridge: upstream.bytesRead,
        bytesToBridge: upstream.bytesWritten,
      });
      upstream.destroy();
    });
  });

  async function start() {
    await Promise.all([bridge.control, bridge.audio].map(server => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve();
      });
    })));
  }

  return {
    audio,
    start,
    async close() {
      for (const socket of sockets) socket.destroy();
      bridge.close();
      await Promise.allSettled([...finalizing.values()].map(c=>c.closing));
      await new Promise(resolve => audio.close(resolve));
    },
    release,
    endMedia,
    listen(call, signal) {
      const route = `/listen/${call.token}.pcm`;
      const stamp = String(Date.now());
      return fetch(`http://127.0.0.1:${bridge.control.address().port}${route}`, {
        signal, redirect: 'error',
        headers: { 'x-shahvex-timestamp': stamp, 'x-shahvex-signature': signature(secret, stamp, 'GET', route, Buffer.alloc(0)) },
      });
    },
    async ready() {
      const enabled = syncNative ? [...assignments.values()] : profiles().filter(agent => agent.enabled || (shared && connectionId==="office-sip"));
      if (!enabled.length) return false;
      if ((shared || syncNative || connectionId === 'office-sip') && enabled.some(agent => configureMediaProfile(agent.media).adaptiveSpeech) &&
          !(await scorer)?.create) return false;
      const credentialsReady = (process.env.SHAHVEX_SIP_TEXT_PROVIDER==='cerebras'&&Boolean(process.env.CEREBRAS_API_KEY)) ||
        cerebrasVault || vaultCredentials || enabled.every(agent => agent.groqKeyFile
        ? Boolean(parseEnv(fs.readFileSync(agent.groqKeyFile, 'utf8')).GROQ_API_KEY)
        : Boolean(process.env.GROQ_API_KEY || parseEnv(fs.readFileSync(
          process.env.SHAHVEX_GROQ_KEY_FILE || '.env', 'utf8')).GROQ_API_KEY));
      if (!credentialsReady) return false;
      const results = await Promise.all([recognitionPort, synthesisPort].map(port => fetch(`http://127.0.0.1:${port}/health`, {
        signal: AbortSignal.timeout(1800), redirect: 'error',
      })));
      if ((syncNative || pocket) && results.every(response => response.ok)) {
        const [recognition, synthesis] = await Promise.all(results.map(response => response.json()));
        return recognition.status === 'ready' && synthesis.status === 'ready' &&
          synthesis.cached_voice_ids?.includes('lauren') === true &&
          (!pocket || (synthesis.device === 'cpu' && synthesis.readyWorkers === expectedWorkers));
      }
      for (const response of results) await response.body?.cancel();
      return results.every(response => response.ok);
    },
  };
}

module.exports = { createProductionAdapter };
