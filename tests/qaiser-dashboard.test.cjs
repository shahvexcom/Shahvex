'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHmac, randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { createDashboard } = require('../qaiser-gateway/dashboard.cjs');

const script = 'Goal: Pilot\nTask: Answer\nBehaviour: Listen\nPitch: On connection, say only “Hello.”\nDisclosure: Voice test\nStrict agent instructions: Follow the script\nFAQs: None\nRestrictions: No transfers';
const callId = '9030' + randomUUID().slice(4);

function fixture(t) {
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'qaiser-dashboard-'));
  t.after(() => fs.rmSync(runtime, { recursive: true, force: true }));
  const configFile = path.join(runtime, 'agents.json');
  const config = { connection: 'qaiser-sip', capacity: 5, agents: Array.from({ length: 5 }, (_, i) => ({
    id: 'qaiser-sip-' + (2026 + i), destination: '903' + i, enabled: i === 0,
    ...(i === 0 && { session: { name: 'Pilot', script, voice: 'lauren', replyProvider: 'groq', laurenSpeed: 1.1 },
      recording: true, media: { playbackGainDb: 3, initialSpeechSeconds: 22 } }),
  })) };
  fs.writeFileSync(configFile, JSON.stringify(config));
  fs.mkdirSync(path.join(runtime, 'history'));
  fs.mkdirSync(path.join(runtime, 'bridge', 'recordings'), { recursive: true });
  const assignments = new Map(config.agents.map(agent => [agent.destination, agent]));
  const reservations = new Map();
  const sessions = new Map();
  const dashboard = createDashboard({ config, configFile, runtime, assignments, reservations, sessions,
    status: agent => reservations.has(agent.destination) ? 'BUSY' : agent.enabled ? 'READY' : 'DISABLED' });
  const execute = data => dashboard({ actor: 'super-admin', ...data });
  return { runtime, configFile, execute, assignments, reservations, sessions };
}

test('links the existing five slots, prevents stale and busy edits, audits and rolls back the SIP profile', t => {
  const { runtime, configFile, execute, reservations, assignments } = fixture(t);
  const { body: first } = execute({ action: 'status' });
  assert.deepEqual(first.profiles.map(agent => agent.state), ['READY','DISABLED','DISABLED','DISABLED','DISABLED']);
  assert.deepEqual(first.capacity, { total: 5, enabled: 1, ready: 1, busy: 0, disabled: 4, concurrent: 0, available: 1, completed: 0 });
  const update = { action: 'update', id: 'qaiser-sip-2026', revision: first.revision, patch: { name: 'Pilot updated', greeting: 'Hello again.' } };
  reservations.set('9030', callId);
  assert.equal(execute(update).status, 409);
  reservations.clear();
  assert.equal(execute({ ...update, id: 'qaiser-sip-2027', patch: { enabled: true } }).status, 409);
  assert.equal(execute({ ...update, patch: { destination: '9035' } }).status, 400);
  assert.equal(execute({ ...update, patch: { recording: true } }).status, 400);
  assert.equal(execute({ ...update, patch: { script: 'Free text' } }).status, 400);
  const scriptId = randomUUID();
  const result = execute({ ...update, patch: { ...update.patch, script, scriptId } }).body;
  assert.equal(result.profile.scriptId, scriptId);
  assert.equal(result.profile.greeting, 'Hello again.');
  assert.equal(result.profile.playbackGainDb, 3);
  assert.equal(assignments.get('9030').session.laurenSpeed, 1.1);
  assert.deepEqual(JSON.parse(fs.readFileSync(configFile)).agents.slice(1).map(x => x.enabled), [false,false,false,false]);
  assert.equal(execute(update).status, 409);
  const rollback = { action: 'rollback', id: update.id, revision: result.revision };
  assert.equal(execute(rollback).status, 400);
  assert.equal(execute({ ...rollback, recordingConsent: true }).body.profile.name, 'Pilot');
  assert.equal(fs.readdirSync(path.join(runtime,'dashboard-revisions')).length, 2);
});

test('SIP history paginates newest first without changing the total call count', t => {
  const { runtime, execute } = fixture(t);
  for (let index = 0; index < 12; index++) {
    const id = '90301234-1234-4321-8321-' + String(index).padStart(12, '0');
    const startedAt = new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
    fs.writeFileSync(path.join(runtime, 'history', id + '.json'), JSON.stringify({
      callId: id, agentId: 'qaiser-sip-2026', campaignId: '204', startedAt, endedAt: startedAt,
    }));
  }
  const first = execute({ action: 'status', historyPage: 1 }).body;
  const second = execute({ action: 'status', historyPage: 2 }).body;
  assert.equal(first.historyPages, 2);
  assert.equal(second.historyPage, 2);
  assert.equal(first.capacity.completed, 12);
  assert.equal(first.calls.length, 10);
  assert.equal(second.calls.length, 2);
  assert.ok(first.calls.at(-1).startedAt > second.calls[0].startedAt);
  assert.equal(second.calls[0].campaignId, '204');
  assert.equal(execute({ action: 'status', historyPage: 0 }).status, 400);
});

test('only a completed SIP history can expose its associated recording and transcript', t => {
  const { runtime, execute } = fixture(t);
  fs.writeFileSync(path.join(runtime, 'history', callId + '.json'), JSON.stringify({
    callId, agentId: 'qaiser-sip-2026', startedAt: '2026-01-01T00:00:00Z', endedAt: '2026-01-01T00:00:02Z',
    recordingId: callId, transcript: [{ role: 'assistant', text: 'Hello.' }], metadata: { phone: 'private' },
  }));
  fs.writeFileSync(path.join(runtime, 'bridge', 'recordings', callId + '.wav'), Buffer.alloc(100));
  const { body } = execute({ action: 'call', id: callId });
  assert.equal(body.recording, true);
  assert.equal(body.transcript[0].text, 'Hello.');
  assert.equal(body.metadata, undefined);
  assert.equal(execute({ action: 'recording', id: '../agents.json' }).status, 404);
  assert.equal(execute({ action: 'status' }).body.capacity.completed, 1);
});

test('dedicated loopback management rejects unsigned, admission-domain and replayed requests and streams byte ranges', async t => {
  const { runtime, configFile } = fixture(t);
  const key = Buffer.alloc(32, 42);
  const dashboardKey = Buffer.alloc(32, 43);
  const backend = require('../qaiser-gateway/backend.cjs').createBackend({
    config: JSON.parse(fs.readFileSync(configFile)), key, runtime, configFile, dashboardKey,
  });
  const ports = await backend.start(0, 0);
  t.after(() => backend.stop());
  const address = 'http://127.0.0.1:' + ports.control;
  const body = JSON.stringify({ actor: 'super-admin', nonce: randomUUID(), timestamp: Math.floor(Date.now()/1000), action: 'status' });
  const send = (payload, domain) => fetch(address + '/dashboard', { method: 'POST', body: payload, headers: domain === undefined ? {} : {
    'x-shahvex-signature': createHmac('sha256', domain ? dashboardKey : key).update(domain).update(payload).digest('hex'),
  } });
  assert.equal((await send(body)).status, 401);
  assert.equal((await send(body, '')).status, 401);
  assert.equal((await send(body, 'dashboard:v1\n')).status, 200);
  assert.equal((await send(body, 'dashboard:v1\n')).status, 409);
  fs.writeFileSync(path.join(runtime,'history',callId+'.json'),JSON.stringify({
    callId, agentId: 'qaiser-sip-2026', endedAt: '2026-01-01T00:00:02Z', recordingId: callId,
  }));
  fs.writeFileSync(path.join(runtime,'bridge','recordings',callId+'.wav'),Buffer.alloc(100));
  const ranged = await send(JSON.stringify({ ...JSON.parse(body), nonce: randomUUID(), action: 'recording', id: callId, range: 'bytes=0-15' }), 'dashboard:v1\n');
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get('content-range'), 'bytes 0-15/100');
  assert.equal((await ranged.arrayBuffer()).byteLength, 16);
  const manage = (action, data) => send(JSON.stringify({
    ...JSON.parse(body), nonce: randomUUID(), action, campaignId: '204', ...data,
  }), 'dashboard:v1\n');
  const prior = await (await manage('script-status')).json();
  const prefix = script + '\n## Reference FAQ (optional, non-binding)\n' +
    ('Q: Solar panel\nA: ' + 'a'.repeat(1990) + '\n').repeat(99) + 'Q: Lunar eclipse\nA: ';
  const source = prefix + '🌙'.repeat(200000 - [...prefix].length);
  const draft = await manage('script-draft', { source, revision: prior.revision });
  assert.equal(draft.status, 200);
  const result = await draft.json();
  assert.equal(result.draft.source, source);
  const publish = await manage('script-publish', { source, revision: result.revision });
  assert.equal(publish.status, 200);
  assert.equal((await (await manage('script-status')).json()).published.source, source);
});

test('website route denies anonymous, scoped, and cross-origin requests before reading private data', async () => {
  const source = fs.readFileSync('app/api/admin/groq-console/sip/route.ts', 'utf8');
  const compiler = require('typescript');
  const code = compiler.transpileModule(source, { compilerOptions: {
    module: compiler.ModuleKind.CommonJS, target: compiler.ScriptTarget.ES2022,
  }}).outputText;
  let admin;
  const module = { exports: {} };
  let forwarded;
  const scriptId = randomUUID();
  const imports = {
    '@/qaiser-gateway/office/inventory.json': require('../qaiser-gateway/office/inventory.json'),
    '@/lib/credential-crypto': {},
    'node:fs/promises': { readFile: async () => Buffer.alloc(32, 43) },
    '@/lib/verified-sip-campaign': {isVerifiedSipCampaign:()=>true,sipPilot:{externalId:'204'}},
    '@/lib/script-length': {nonEmptyScriptText:require('zod').string().min(1),scriptText:require('zod').string()},
    '@/lib/sip-history-overview': { qaiserBulkDashboardEnabled:()=>false, sipHistoryOverview: async filters => {
      assert.equal(admin?.superAdmin,true);
      assert.deepEqual(filters,{page:2,size:25,outcome:'failed',search:'lauren',actor:'approved-admin',connection:undefined});
      return {calls:[],total:1};
    } },
    '@/lib/groq-console': { groqConsoleAdmin: async () => admin },
    '@/lib/database': { db: async () => {
      assert.equal(admin?.superAdmin, true);
      return { query: async (_query, params) => {
        assert.deepEqual(params, [scriptId]);
        return { rows: [{ script }] };
      }};
    } },
    '@/lib/request-origin': { isSameRequestOrigin: request => request.headers.get('origin') === 'https://dashboard.example' },
  };
  new Function('require', 'module', 'exports', 'fetch', code)(
    name => imports[name] ?? require(name), module, module.exports,
    async (url, options) => {
      assert.equal(url, 'http://127.0.0.1:19061/dashboard');
      assert.match(options.headers['x-shahvex-signature'], /^[a-f0-9]{64}$/);
      forwarded = JSON.parse(options.body);
      return Response.json({ saved: true });
    },
  );
  const route = module.exports;
  const request = new Request('https://dashboard.example/api/admin/groq-console/sip?view=scripts');
  assert.equal((await route.GET(request)).status, 403);
  admin = { superAdmin: false, console: true };
  assert.equal((await route.GET(request)).status, 403);
  admin = { id: "approved-admin", superAdmin: true, console: true };
  assert.equal((await route.PATCH(new Request(request.url, {
    method: 'PATCH', headers: { origin: 'https://other.example' }, body: '{}',
  }))).status, 403);
  const history = new Request(request.url.replace("view=scripts","view=history&page=2&pageSize=25&outcome=failed&search=Lauren"));
  assert.equal((await (await route.GET(history)).json()).total,1);
  assert.equal((await route.GET(new Request(history.url.replace("pageSize=25","pageSize=99")))).status,400);
  const approved = await route.PATCH(new Request(request.url, {
    method: 'PATCH', headers: { origin: 'https://dashboard.example' },
    body: JSON.stringify({ action: 'update', id: 'qaiser-sip-2026', revision: 'a'.repeat(64),
      patch: { scriptId, script: 'Untrusted browser content' } }),
  }));
  assert.equal(approved.status, 200);
  assert.equal(forwarded.actor, 'approved-admin');
  assert.equal(forwarded.patch.script, script);
});

test('SIP management receives call-scoped PCM and closes the exact synthetic media session', async t => {
  const { once } = require('node:events');
  const net = require('node:net');
  const { setTimeout: delay } = require('node:timers/promises');
  const tester = require('../gateway/tester-service.cjs');
  const originalTester = tester.createTesterService;
  const originalFetch = global.fetch;
  const { runtime, configFile } = fixture(t);
  const config = JSON.parse(fs.readFileSync(configFile));
  config.agents[0].session.first = 'customer';
  config.agents[0].groqKeyFile = path.join(runtime, 'fixture.env');
  fs.writeFileSync(config.agents[0].groqKeyFile, 'GROQ_API_KEY=fixture-only\n');
  tester.createTesterService = () => ({ dispatch: async request => {
    const action = new URL(request.url).pathname.split('/').at(-1);
    if (action === 'start') return Response.json({ id: randomUUID() });
    if (action === 'listen') return Response.json({ text:'Fixture speech.', confidence:0.9 });
    if (action === 'turn') {
      const turnId = request.headers.get('x-shahvex-turn');
      const audio = Buffer.alloc(24000);
      for(let i=0;i<audio.length;i+=2) audio.writeInt16LE(i%4 ? 4000 : -4000,i);
      return new Response([
        {type:'delta',text:'Fixture response.'},{type:'pcm',turnId,sampleRate:24000,data:audio.toString('base64')},{type:'done',turnId},
      ].map(item=>JSON.stringify(item)+'\n').join(''));
    }
    return Response.json({});
  } });
  global.fetch = (url, opts) => /^http:\/\/127\.0\.0\.1:(8766|8780)\/health$/.test(String(url))
    ? Promise.resolve(Response.json({status:'ready'})) : originalFetch(url,opts);
  const key=Buffer.alloc(32,53), dashboardKey=Buffer.alloc(32,54);
  const backend = require('../qaiser-gateway/backend.cjs').createBackend({ config,key,dashboardKey,runtime,configFile });
  const { packet } = require('../deployment/vicidial-bridge/server.cjs');
  let socket, audio;
  try {
    const ports = await backend.start(0,0);
    const base = 'http://127.0.0.1:'+ports.control;
    const post = (route, input, secret, domain='') => {
      const body = JSON.stringify({...input,timestamp:Math.floor(Date.now()/1000)});
      return fetch(base+route,{method:'POST',body,headers:{'x-shahvex-signature':createHmac('sha256',secret).update(domain).update(body).digest('hex')}});
    };
    const admin = (action, extra={}) => post('/dashboard',{action,actor:'fixture-admin',nonce:randomUUID(),...extra},dashboardKey,'dashboard:v1\n');
    const admitted = await post('/admit',{dialog:'fixture-call',destination:'9030'},key);
    assert.equal(admitted.status,201);
    const {session:id}=await admitted.json();
    socket=net.connect(ports.media,'127.0.0.1');
    const ended=once(socket,'end');
    socket.resume();
    await once(socket,'connect');
    socket.write(packet(1,Buffer.from(id.replaceAll('-',''),'hex')));
    async function until(check) {
      for(let i=0;i<90;i++){const value=await check();if(value)return value;await delay(30);}
      throw Error('Fixture did not reach expected state');
    }
    await until(async()=>{const r=await admin('live-call',{id});return r.ok&&(await r.json()).recording;});
    assert.equal((await admin('listen',{id})).status,403);
    const wrong='9030'+randomUUID().slice(4);
    assert.equal((await admin('hangup',{id:wrong})).status,409);
    audio=await admin('listen',{id,consent:true});
    assert.equal(audio.status,200);
    const reader=audio.body.getReader();
    const frame=Buffer.alloc(320);
    for(let i=0;i<frame.length;i+=2)frame.writeInt16LE(i%4 ? 6000 : -6000,i);
    for(let i=0;i<45;i++){socket.write(packet(16,i<27 ? frame : Buffer.alloc(320)));await delay(20);}
    const payload=await reader.read();
    assert.ok(payload.value.length>=640);
    await until(async()=>{const r=await admin('live-call',{id});return (await r.json()).transcript?.some(turn=>turn.text==='Fixture response.');});
    assert.equal((await admin('hangup',{id})).status,200);
    await ended;
    const history=await until(async()=>{const r=await admin('live-call',{id});const v=await r.json();return !v.active&&v.recording&&v;});
    assert.equal(history.reason,'administrator_hangup');
    assert.equal((await admin('hangup',{id})).status,200);
    assert.equal((await (await fetch(base+'/status')).json())['9030'],'READY');
    await reader.cancel();
  } finally {
    socket?.destroy();
    if (!audio?.body?.locked) await audio?.body?.cancel();
    await delay(600);
    await backend.stop();
    tester.createTesterService=originalTester;
    global.fetch=originalFetch;
  }
});

test('Office history refresh scopes cached summaries to current profiles and notices deletion',async t=>{
  const {runtime}=fixture(t);
  const id='9100'+randomUUID().slice(4);
  const target=path.join(runtime,'history',id+'.json');
  const profile={id:'dynamic-only',destination:'9100'};
  let agents=[profile];
  const dashboard=createDashboard({runtime,config:{connection:'office-sip',agents:[],capacity:2},
    registeredProfiles:()=>agents,status:()=> 'READY',sessions:new Map(),reservations:new Map(),campaignScripts:{}});
  const load=async()=> (await dashboard({actor:'admin',action:'status'})).body.calls;
  fs.writeFileSync(target,JSON.stringify({callId:id,agentId:profile.id,endedAt:'now',transcript:['private']}));
  const [a,b]=await Promise.all([load(),load()]);
  assert.deepEqual(a,b);
  assert.equal(a[0].id,id);
  assert.equal(a[0].transcript,undefined);
  agents=[];
  assert.equal((await load()).length,0);
  agents=[profile];
  fs.unlinkSync(target);
  assert.equal((await load()).length,0);
});
