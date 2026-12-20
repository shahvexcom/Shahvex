'use strict';
// Standalone AI-only Node service. Reuses the existing tester; never loads DB/auth.
const http = require('node:http');
const {FLOW_REVISION}=require('./conversation-resume.cjs');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const allowed = new Set(['agent-context-answer', 'agent-test', 'agent-test-session', 'agent-test-stream', 'agent-test-audio', 'agent-test-speculative', 'agent-script-extraction', 'agent-script-details', 'campaign-config', 'script-length']);
function loader() {
  const cache = new Map();
  function load(name) {
    const key = name.replace(/^@\/lib\//, '').replace(/^\.\//, '').replace(/\.ts$/, '');
    if (name === 'server-only') return {};
    if (!allowed.has(key)) return require(name);
    if (cache.has(key)) return cache.get(key).exports;
    const mod = { exports: {} }; cache.set(key, mod);
    const source = fs.readFileSync(path.join(root, 'lib', key + '.ts'), 'utf8');
    const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    new Function('require', 'module', 'exports', code)(load, mod, mod.exports);
    return mod.exports;
  }
  return load;
}
function createTesterService({ secret, maxSessions = 1, leaseMs = 90000, now = Date.now, load = loader(), testHooks = false, capacityControl } = {}) {
  if (typeof secret !== 'string' || secret.length < 32) throw Error('PC AI secret of at least 32 characters required');
  maxSessions = Math.max(1, Math.min(300, Number(maxSessions) || 1));
  const ai = load('agent-test');
  const { handleTestSession } = load('agent-test-speculative');
  const json = (status, body) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
  let capacityChanging=false;
  async function startBoundSession({adapter, route, owner, groqKey}) {
    if (typeof owner!=='string' || !owner.startsWith('vici-')) throw Error('Invalid transport session owner.');
    const admission=await adapter.admit(route);
    try {
      if (capacityChanging || ai.sessions.size>=maxSessions || [...ai.sessions.values()].some(session=>session.owner===owner))
        throw Error('Voice worker capacity unavailable.');
      const config=ai.vicidialTestConfig.parse(admission.workerConfig);
      const id=ai.newTest(owner,route.id,config,groqKey,admission.provider);
      const session=ai.sessions.get(id);
      session.requirePlaybackAck=true;
      session.callingReferences=admission.context;
      return { id, revision:admission.revision, callId:admission.callId,
        async dispatchTurn(action,body,signal,completedTurn) {
          if (!['listen','turn','ping','playback-complete','interrupt'].includes(action)) throw Error('Unsupported bound-session operation.');
          const url=new URL('http://127.0.0.1/tester');
          url.searchParams.set('action',action);
          url.searchParams.set('id',id);
          url.searchParams.set('turnId',crypto.randomUUID());
          return handleTestSession(new Request(url,{method:'POST',body,signal,headers:{...(typeof body==='string' && {'content-type':'application/json'}),...(completedTurn && {'x-shahvex-completed-turn':completedTurn})}}),owner,true);
        },
        async close() {
          const current=ai.sessions.get(id);
          current?.abort?.abort();
          if(current?.busy) await current.finished;
          ai.sessions.delete(id);
          return admission.release();
        },
      };
    } catch(error) {admission.release();throw error;}
  }
  async function dispatch(request) {
    const got = Buffer.from(request.headers.get('x-shahvex-ai-key') || '');
    const expected = Buffer.from(secret);
    if (got.length !== expected.length || !crypto.timingSafeEqual(got, expected)) return json(401, { error: 'Unauthorized' });
    const url = new URL(request.url);
    if(url.pathname==='/internal/status'&&request.method==='GET')return json(200,{sessions:ai.sessions.size,busy:[...ai.sessions.values()].filter(s=>s.busy).length,capacity:maxSessions,flowRevision:FLOW_REVISION,groqPilotRevision:4});
    if(url.pathname==='/internal/capacity'&&!url.search){
      if(!capacityControl)return json(503,{error:'Capacity management is not configured'});
      if(request.method==='GET'){try{return json(200,await capacityControl.read(maxSessions));}catch{return json(503,{error:'Cannot read live call capacity; check the audio bridges'});}}
      if(request.method!=='POST')return json(405,{error:'Method not allowed'});
      const text=await request.text();if(text.length>100)return json(413,{error:'Too large'});
      let value;try{value=JSON.parse(text).limit;}catch{return json(400,{error:'Invalid capacity'});}
      if(!Number.isInteger(value)||value<1||value>300)return json(400,{error:'Choose a whole number from 1 to 300'});
      if(capacityChanging)return json(409,{error:'Another capacity update is in progress'});
      if(ai.sessions.size>value)return json(409,{error:'Finish active sessions before lowering the limit below current usage'});
      capacityChanging=true;
      try{const state=await capacityControl.set(value,maxSessions);maxSessions=value;return json(200,{...state,limit:value});}
      catch(error){return json(error.status===409?409:503,{error:error.publicMessage||'Capacity update was not confirmed; check the audio bridges'});}
      finally{capacityChanging=false;}
    }
    const match = /^\/tester\/(start|prepare-opening|extract|listen|turn|draft|commit|cancel|interrupt|stop|ping|playback-complete)$/.exec(url.pathname);
    const engineMatch = /^\/engine\/(11434\/api\/chat|8766\/transcribe|8767\/(?:voices|health|synthesize|stream)|8780\/health)$/.exec(url.pathname);
    if (url.search || (!match && !engineMatch)) return json(404, { error: 'Unsupported operation' });
    if (engineMatch) {
      const operation = engineMatch[1];
      const method = /\/(voices|health)$/.test(operation) ? 'GET' : 'POST';
      if (request.method !== method) return json(404, { error: 'Unsupported operation' });
      const chunks = []; let size = 0;
      if (request.body) for await (const chunk of request.body) {
        size += chunk.length; if (size > 2_100_000) return json(413, { error: 'Request too large' }); chunks.push(chunk);
      }
      const slash = operation.indexOf('/');
      let upstream;
      try { upstream = await ai.engine(Number(operation.slice(0, slash)), operation.slice(slash), {
        method, signal: request.signal,
        headers: request.headers.has('content-type') ? { 'content-type': request.headers.get('content-type') } : {},
        ...(method === 'POST' ? { body: Buffer.concat(chunks) } : {}),
      }); } catch { return json(503, { error: 'AI service unavailable' }); }
      if (!upstream.ok) { await upstream.body?.cancel(); return json([400,404,409,413,422,429].includes(upstream.status) ? upstream.status : 502, { error: 'AI operation failed' }); }
      const headers = new Headers({ 'cache-control': 'no-store' });
      for (const name of ['content-type','x-audio-format','x-sample-rate','x-channels']) if(upstream.headers.has(name))headers.set(name,upstream.headers.get(name));
      return new Response(upstream.body, {headers});
    }
    if (request.method !== 'POST') return json(404, { error: 'Unsupported operation' });
    const owner = request.headers.get('x-shahvex-owner');
    if (!owner || !/^[a-zA-Z0-9_-]{1,128}$/.test(owner)) return json(400, { error: 'Invalid owner' });
    const chunks = []; let size = 0;
    if (request.body) for await (const chunk of request.body) {
      size += chunk.length; if (size > 2_000_000) return json(413, { error: 'Request too large' }); chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    ai.pruneSessions();
    // Reclaim abandoned tabs, never a worker that is still running.
    for(const [id,s] of ai.sessions)if(!s.busy && now()-(s.lastSeen || 0)>leaseMs){s.abort?.abort();ai.sessions.delete(id);}
    if (match[1] === 'extract') {
      if (body.length > 1_500_000) return json(413, { error: 'Script too large' });
      let input; try { input = JSON.parse(body.toString()); } catch { return json(400, { error: 'Invalid JSON' }); }
      try {require('./script-budget.cjs').validateScript(input.script);} catch(error) {return json(400,{error:error.message});}
      try { return json(200, await load('agent-script-extraction').extractAgentScript(owner, input.script, request.signal)); }
      catch { return json(503, { error: 'Script extraction unavailable' }); }
    }
    if (match[1] === 'prepare-opening') {
      let input;
      try { input = JSON.parse(body.toString()); } catch { return json(400, {error:'Invalid JSON'}); }
      const parsed = (ai.vicidialTestConfig || ai.testConfig).safeParse(input);
      if (!parsed.success) return json(400, {error:'Invalid configuration'});
      try {
        const {briefAgentOpening, dialerIntroduction, rephrasedAgentOpening} = load('agent-context-answer');
        const cacheRevision = parsed.data.replyProvider === 'groq' ? require('./dialer-reply-provider.cjs').dialerScriptRevision(parsed.data) : undefined;
        const openings = cacheRevision ? [dialerIntroduction(parsed.data)] : [briefAgentOpening(parsed.data), rephrasedAgentOpening(parsed.data)];
        if (parsed.data.replyProvider === 'groq' && parsed.data.first === 'ai') openings.push('Hello.');
        for (const text of openings.filter(Boolean)) await load('agent-test-stream').streamAgentReply({
          messages:[], fixedSpeech:text, voice:parsed.data.voice, openingAudio:true, cacheAudio:true, cacheRevision,
          signal:request.signal, engine:ai.engine, send:async()=>{}, timing:async()=>{}, onText:()=>{},
        });
        if (cacheRevision) {
          const {strictCampaign, scriptedAgeAction} = require('./strict-campaign.cjs');
          const sections = strictCampaign(parsed.data.script);
          const transfer = sections && scriptedAgeAction(sections);
          if (transfer?.speech) {
            const {liveScriptPlayback} = require('./lauren-playback.cjs');
            await load('agent-test-stream').streamAgentReply({
              ...liveScriptPlayback(ai.engine, transfer.speech, true),
              messages:[],voice:'lauren',signal:request.signal,send:async()=>{},timing:async()=>{},onText:()=>{},
            });
          }
        }
        if (parsed.data.voice === 'lauren' && input.prepareScript === true) {
          const {scriptQuestionProgress} = require('./reply-integrity.cjs');
          const {rephraseQuestion,questionContinuation} = require('./conversation-resume.cjs');
          const questions = scriptQuestionProgress(parsed.data.script, {completed:[]}, parsed.data).slice(0,6);
          const phrases = new Set(questions.flatMap(({speech}) => [
            speech, 'Great, '+speech, 'Got it, '+speech,
            'Of course, '+rephraseQuestion(speech), questionContinuation(speech),
          ]));
          if (cacheRevision) {
            phrases.add('Thank you for your time. Goodbye.');
            const {campaignFaqs, preparedReplies} = require('./dialer-qualification.cjs');
            for (const line of Object.values(preparedReplies)) phrases.add(line);
            for (const {answer} of campaignFaqs(parsed.data)) phrases.add(answer);
          }
          phrases.add('It helps me understand which part of the review applies to you.');
          for (const reply of require('./health-side-topic.cjs').preparedSideReplies) phrases.add(reply);
          const purpose = require('./conversation-flow.cjs').scriptPurpose(parsed.data);
          if (purpose) {
            if (cacheRevision) phrases.add(purpose);
            phrases.add('Great, '+purpose);
            phrases.add("I'm doing well, thank you for asking. "+purpose);
          }
          const {configuredTransferOffer,configuredTransferAnnouncement,requestedTransferAnnouncement} = require('./handoff-intent.cjs');
          for (const line of [configuredTransferOffer(parsed.data.script), configuredTransferAnnouncement(parsed.data.script),
            requestedTransferAnnouncement(parsed.data.script)].filter(Boolean)) phrases.add(line);
          for (const text of phrases) await load('agent-test-stream').streamAgentReply({
            messages:[],fixedSpeech:text,voice:'lauren',preparedAudio:true,cacheRevision,signal:request.signal,
            engine:ai.engine,send:async()=>{},timing:async()=>{},onText:()=>{},
          });
          return json(200, {cached:openings.some(Boolean),preparedScriptPhrases:phrases.size});
        }
        return json(200, {cached:openings.some(Boolean)});
      } catch { return json(503, {error:'Opening audio preparation failed'}); }
    }
    if (match[1] === 'start') {
      if(capacityChanging)return json(409,{error:'Call capacity is updating; retry shortly'});
      const vicidialOwner = owner.startsWith('vici-') && !owner.startsWith('vici-console-');
      if (body.length > 1_500_000) return json(413, { error: 'Configuration too large' });
      let input; try { input = JSON.parse(body.toString()); } catch { return json(400, { error: 'Invalid JSON' }); }
      const configSchema = vicidialOwner && input.requirePlaybackAck === true && ai.vicidialTestConfig ? ai.vicidialTestConfig : ai.testConfig;
      const parsed = configSchema.safeParse(input.config);
      if (!parsed.success || typeof input.agentId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(input.agentId)) return json(400, { error: 'Invalid configuration' });
      let config=parsed.data;
      if(input.deriveFromScript===true){
        if([...ai.sessions.values()].filter(s=>s.owner!==owner).length>=maxSessions)return json(429,{error:'Another test session is active. End that session and try again.',code:'CAPACITY'});
        try{
          const details=await load('agent-script-extraction').extractAgentScript(owner,config.script,request.signal);
          config=ai.testConfig.parse(load('agent-script-details').scriptTestConfig(config,details));
          await ai.warmSelectedVoice(config.voice);
        }catch{return json(503,{error:'Script extraction or selected voice is unavailable'});}
      }
      // No awaits between admission and allocation; single-process admission is atomic.
      const others = [...ai.sessions.values()].filter(s => s.owner !== owner).length;
      if (others >= maxSessions) return json(429, { error: 'Another test session is active. End that session and try again.', code:'CAPACITY' });
      const groqKey = input.groqKey;
      if (groqKey !== undefined &&
          (typeof groqKey !== 'string' || groqKey.length < 8 || groqKey.length > 2000 || /[\r\n]/.test(groqKey) ||
           require('./dialer-reply-provider.cjs').dialerReplyProvider(owner,input.agentId,config.replyProvider) !== 'groq')) {
        return json(400, { error: 'Invalid conversation credential' });
      }
      const sessionId=ai.newTest(owner,input.agentId,config,groqKey);
      const session=ai.sessions.get(sessionId);
      if(session)session.requirePlaybackAck=input.requirePlaybackAck===true;
      return json(200, { id:sessionId,flowRevision:FLOW_REVISION,...(input.deriveFromScript===true?{derivedFromScript:true}:{}) });
    }
    const id = request.headers.get('x-shahvex-session') || '';
    const turn = request.headers.get('x-shahvex-turn') || crypto.randomUUID();
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id) || !/^[a-zA-Z0-9_-]{1,80}$/.test(turn)) return json(400, { error: 'Invalid session or turn' });
    const target = new URL('http://127.0.0.1/tester');
    target.searchParams.set('action', match[1]); target.searchParams.set('id', id); target.searchParams.set('turnId', turn);
    return handleTestSession(new Request(target, { method: 'POST', headers: { 'content-type': request.headers.get('content-type') || 'application/json', 'x-shahvex-completed-turn':request.headers.get('x-shahvex-completed-turn')||'', 'x-shahvex-turn-final':request.headers.get('x-shahvex-turn-final')||'0', ...(request.headers.get('x-shahvex-stt-confirmation') === '1' && {'x-shahvex-stt-confirmation':'1'}) }, body, signal: request.signal }), owner, true);
  }
  const server = http.createServer(async (req, res) => {
    const abort = new AbortController();
    res.once('close', () => { if (!res.writableFinished) abort.abort(); });
    try {
      const request = new Request(new URL(req.url, 'http://127.0.0.1'), { method: req.method, headers: req.headers,
        ...(req.method !== 'GET' && req.method !== 'HEAD' ? { body: Readable.toWeb(req), duplex: 'half' } : {}), signal: abort.signal });
      const response = await dispatch(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) await pipeline(Readable.fromWeb(response.body), res); else res.end();
    } catch { if (!res.headersSent) res.writeHead(503, { 'cache-control': 'no-store' }); res.end(); }
  });
  server.requestTimeout = 130000;
  return { server, dispatch, startBoundSession, ...(testHooks ? { sessionStore: ai.sessions } : {}) };
}
if (require.main === module) {
  // A transport flag on this process would recursively send inference upstream.
  if (process.env.SHAHVEX_PC_AI_URL) throw Error('Unset SHAHVEX_PC_AI_URL on the PC tester service');
  const { server } = createTesterService({ secret: process.env.SHAHVEX_PC_AI_SECRET, maxSessions: process.env.SHAHVEX_PC_AI_MAX_SESSIONS, capacityControl: require('./call-capacity.cjs').createCapacityControl({root}) });
  server.listen(Number(process.env.SHAHVEX_PC_TESTER_PORT || 8774), '127.0.0.1', () => process.stdout.write('PC AI adapter listening on loopback\n'));
}
module.exports = { createTesterService };

