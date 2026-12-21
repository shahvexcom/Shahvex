'use strict';

const assert = require('node:assert/strict');
const { execFile, execFileSync, spawn } = require('node:child_process');
const { createHmac, randomUUID } = require('node:crypto');
const { createSocket } = require('node:dgram');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { test } = require('node:test');
const { openCallingRegistry } = require('../gateway/calling-registry.cjs');
const { createCallingAdapter } = require('../gateway/calling-adapter.cjs');
const { createBackend } = require('../qaiser-gateway/backend.cjs');
const { qaiserConnection } = require('../qaiser-gateway/sip-pools.cjs');
const office = require('../qaiser-gateway/office/inventory.json');

const core = 'Goal: Synthetic fixture\nTask: Answer\nBehaviour: Listen\nPitch: On connection, say only “Welcome to Office.”\nDisclosure: Voice test\nStrict agent instructions: Honor opt-outs.\nFAQs: None\nRestrictions: No transfers';
const route = {connection:office.connection,campaign:office.campaign,extension:'9040',integration:'sip-groq'};
const configFor = (agent, enabled) => ({...route,reservation:agent.reservation,remote:agent.remote,enabled,
  budget:{mandatoryBytes:16000,referenceBytes:10000},
  session:{name:agent.name,first:'ai',voice:'lauren',laurenSpeed:1.10,goal:'',task:'',instructions:'',knowledge:'',style:''},
  media:{adaptiveSpeech:false}, recording:true});
const enroll = (registry, id, config, expectedRevision=null) =>
  registry.change({id,actor:'fixture',expectedRevision,config,script:core,verifiedRoute:{...config,verified:true}});

test('Office and Qaiser use separate persistent allocations, connections, revisions and drains', async t => {
  const registry = openCallingRegistry(':memory:');
  t.after(() => registry.close());
  for (const agent of office.agents) enroll(registry,agent.id,configFor(agent,true));
  const qaiser = {...configFor(office.agents[0],true),connection:qaiserConnection,campaign:'204',extension:'9030'};
  for (let i=0;i<5;i++) enroll(registry,'qaiser-sip-'+(2026+i),{...qaiser,remote:String(2026+i),reservation:String(9030+i)});
  assert.throws(() => enroll(registry,'extra',{...qaiser,remote:'2099',reservation:'9035'}),/capacity/);
  assert.throws(() => enroll(registry,'extra',{...configFor(office.agents[0],true),remote:'78699',reservation:'9050'}),/capacity/);
  let revision = 'office-v1';
  const adapter = createCallingAdapter({registry,integration:'sip-groq',
    loadPublication: async (connection,campaign) => ({connection,campaign,revision,source:core})});
  assert.equal(adapter.candidates(route).length,10);
  assert.equal(adapter.candidates({...route,campaign:'204'}).length,0);
  assert.equal(adapter.candidates({...route,connection:qaiserConnection}).length,0);
  const agent = office.agents[0];
  const callRoute = {...configFor(agent,true),id:agent.id};
  const call = await adapter.admit({...callRoute,dialog:'fixture-one'});
  revision = 'office-v2';
  assert.equal(call.revision,'office-v1');
  await assert.rejects(() => adapter.admit({...callRoute,dialog:'fixture-two'}),/unavailable/);
  assert.equal(call.release(),true);
  registry.drain(office.connection+':sip-groq',true);
  await assert.rejects(() => adapter.admit({...callRoute,dialog:'fixture-two'}),/unavailable/);
  registry.drain(office.connection+':sip-groq',false);
  const next = await adapter.admit({...callRoute,dialog:'fixture-two'});
  assert.equal(next.revision,'office-v2');
  next.release();
  enroll(registry,agent.id,configFor(agent,false),registry.binding(agent.id).revision);
  await assert.rejects(() => adapter.admit({...callRoute,dialog:'fixture-three'}),/No active binding/);
});

test('Office native SIP validates routing, plays the pinned opening, sends BYE on AI hangup and finalizes recording', {
  skip: process.env.SHAHVEX_TEST_NATIVE_SIP !== '1', timeout: 30000,
}, async t => {
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(),'office-native-sip-'));
  t.after(() => fs.rmSync(runtime,{recursive:true,force:true}));
  const registry = openCallingRegistry(path.join(runtime,'bindings.sqlite'));
  t.after(() => registry.close());
  const agent = office.agents[0];
  enroll(registry,agent.id,configFor(agent,true));
  enroll(registry,office.agents[1].id,configFor(office.agents[1],true));
  const longLine = 'Q: What is fixture reference ';
  const appendix = '\n## Reference FAQ (optional, non-binding)\n' + Array.from({length:200},(_,i)=>
    longLine + i + '?\nA: ' + 'x'.repeat(950)).join('\n');
  const source = core + appendix + 'x'.repeat(200000 - [...(core+appendix)].length);
  assert.equal([...source].length,200000);
  const adapter = createCallingAdapter({registry,integration:'sip-groq',
    loadPublication:async (connection,campaign) => ({connection,campaign,revision:'pinned-office',source})});
  const key = Buffer.alloc(32,77);
  const dashboardKey = Buffer.alloc(32,78);
  const tester = require('../gateway/tester-service.cjs');
  const originalTester = tester.createTesterService;
  const originalFetch = global.fetch;
  const oldKey=process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY='synthetic-fixture';
  let workerScript;
  tester.createTesterService = () => ({dispatch:async request => {
    const action = new URL(request.url).pathname.split('/').at(-1);
    if (action === 'start') {
      workerScript = (await request.json()).config.script;
      return Response.json({id:randomUUID()});
    }
    if (action === 'turn') {
      const turnId = request.headers.get('x-shahvex-turn');
      const pcm = Buffer.alloc(48000);
      for (let i=0;i<pcm.length;i+=2) pcm.writeInt16LE(Math.round(3200*Math.sin(i/15)),i);
      return new Response([
        {type:'delta',text:'Welcome to Office.'},{type:'pcm',turnId,sampleRate:24000,data:pcm.toString('base64')},
        {type:'end_call',reason:'script_end'},{type:'done',turnId},
      ].map(item=>JSON.stringify(item)+'\n').join(''));
    }
    return Response.json({});
  }});
  global.fetch = (url,opts) => /^http:\/\/127\.0\.0\.1:(8766|8780)\/health$/.test(String(url))
    ? Promise.resolve(Response.json({status:'ready'})) : originalFetch(url,opts);

  execFileSync('python3',['qaiser-gateway/prepare.py',runtime]);
  const cfgFile=path.join(runtime,'agents.json');
  const config={connection:'office-sip',capacity:1,agents:[]};
  const backend=createBackend({config,key,dashboardKey,runtime,configFile:cfgFile,callingAdapter:adapter,
    verifiedInboundRoute:{connection:office.connection,extension:'9040',campaigns:[office.campaign]}});
  let asterisk;
  try {
    const ports=await backend.start(0,0);
    const udp=createSocket('udp4');
    udp.bind(0,'127.0.0.1');
    await once(udp,'listening');
    const sipPort=udp.address().port;
    await new Promise(resolve=>udp.close(resolve));
    const rtpMin=24000+(sipPort%100)*20;
    const rtpMax=rtpMin+19;
    fs.writeFileSync(path.join(runtime,'rtp.conf'),`[general]\nrtpstart=${rtpMin}\nrtpend=${rtpMax}\n`);
    fs.writeFileSync(path.join(runtime,'pjsip.conf'),fs.readFileSync('qaiser-gateway/pjsip.conf','utf8')
      .replace('127.0.0.1:15060','127.0.0.1:'+sipPort).replace('context=from-qaiser-vicidial','context=from-office-vicidial'));
    fs.writeFileSync(path.join(runtime,'extensions.conf'),fs.readFileSync('qaiser-gateway/office/gateway-extensions.conf','utf8')
      .replace('127.0.0.1:19160','127.0.0.1:'+ports.media));
    fs.writeFileSync(path.join(runtime,'admission.key'),key);
    fs.writeFileSync(path.join(runtime,'agi/office-admit.py'),fs.readFileSync('qaiser-gateway/admit.py','utf8')
      .replace('19161 if office',ports.control+' if office'),{mode:0o700});
    const conf=path.join(runtime,'asterisk.conf');
    asterisk=spawn('/usr/sbin/asterisk',['-f','-C',conf],{stdio:'ignore'});
    const cli=promisify(execFile);
    for (let attempt=0;;attempt++) {
      try { await cli('/usr/sbin/asterisk',['-C',conf,'-rx','core waitfullybooted'],{timeout:1000}); break; }
      catch(error) { if (attempt===30 || asterisk.exitCode!==null) throw error; await delay(100); }
    }
    const request = (action,extra={}) => {
      const raw=JSON.stringify({action,actor:'fixture-admin',timestamp:Math.floor(Date.now()/1000),nonce:randomUUID(),...extra});
      return fetch('http://127.0.0.1:'+ports.control+'/dashboard',{method:'POST',body:raw,
        headers:{'x-shahvex-signature':createHmac('sha256',dashboardKey).update('dashboard:v1\n').update(raw).digest('hex')}});
    };
    const smoke=cli('python3',['qaiser-gateway/sip-smoke.py','--office','--port',String(sipPort),'--admitted','--expect-greeting',
      '--rtp-min',String(rtpMin),'--rtp-max',String(rtpMax),'--history',path.join(runtime,'history'),'--expect-ai-hangup'],{timeout:15000});
    let smokeResult;
    let smokeError;
    void smoke.then(value=>{smokeResult=value;},error=>{smokeError=error;});
    let active;
    for(let i=0;i<100 && !active && !smokeError;i++) {
      const response=await request('status');
      const snapshot=await response.json();
      active=snapshot.profiles?.[0]?.activeCall;
      if (!active) await delay(30);
    }
    if (smokeError) throw Error(smokeError.stdout+'\n'+smokeError.stderr);
    assert.ok(active, 'Office live dashboard did not expose the synthetic call. '+(smokeResult?.stdout ?? ''));
    assert.equal((await request('listen',{id:active.id})).status,403);
    const live=await request('listen',{id:active.id,consent:true});
    assert.equal(live.status,200);
    const reader=live.body.getReader();
    assert.ok((await reader.read()).value.length>=640);
    await reader.cancel();
    const smokeOutput=(await smoke).stdout;
    assert.match(smokeOutput,/Received PCMU RTP/);
    assert.match(smokeOutput,/peer BYE: True/);
    assert.equal(workerScript,core);
    let summary;
    for (let i=0;i<100;i++) {
      const response=await request('call',{id:active.id});
      if (response.ok) { summary=await response.json(); if (summary.recording) break; }
      await delay(30);
    }
    assert.equal(summary?.recording,true);
    assert.ok(summary.transcript.some(turn=>turn.text==='Welcome to Office.'));
    const history=JSON.parse(fs.readFileSync(path.join(runtime,'history',active.id+'.json'),'utf8'));
    assert.equal(history.scriptRevision,'pinned-office');
    assert.equal(registry.busy().length,0);
    assert.equal((await (await request('status')).json()).profiles[0].state,'READY');
  } finally {
    if (asterisk && asterisk.exitCode===null) {
      const exit=once(asterisk,'exit');
      asterisk.kill('SIGTERM');
      await exit;
    }
    await backend.stop();
    tester.createTesterService=originalTester;
    global.fetch=originalFetch;
    if (oldKey===undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY=oldKey;
  }
});

test('ordinary script preparation leaves the source intact and requires explicit missing policies', () => {
  const {prepareExecution,validateExecution}=require('../qaiser-gateway/office/script-compatibility.cjs');
  const source='Instructions\r\nListen carefully.\r\n\r\nGoals\r\nCheck existing coverage options.\r\n\r\nTasks\r\nAsk one question.\r\n\r\nConversation Flow\r\nStep 1: "What is your age?"';
  const draft=prepareExecution(source);
  assert.equal(draft.requiresApproval,true);
  assert.match(draft.execution,/Goal:\nCheck existing coverage options\./);
  assert.match(draft.execution,/Step 1: "What is your age\?"/);
  assert.doesNotMatch(draft.execution,/On connection, say only "What is your age\?"/);
  assert.match(draft.execution,/\[\[REVIEW: Confirm the disclosure\.\]\]/);
  assert.throws(()=>validateExecution(draft.execution),/Complete each REVIEW item/);
  assert.equal(prepareExecution(core).execution,core);
  assert.equal(prepareExecution('🙂'.repeat(200000)).requiresApproval,true);
  assert.throws(()=>prepareExecution('🙂'.repeat(200001)),/200,000/);
});

test('Office SIP pins approved execution while an original ordinary script remains unmodified', async t => {
  const registry = openCallingRegistry(':memory:');
  t.after(()=>registry.close());
  const agent=office.agents[0];
  const config=configFor(agent,true);
  enroll(registry,agent.id,config);
  const original='Ordinary campaign source\r\nPreserve original formatting exactly.\r\n';
  let publication={connection:office.connection,campaign:office.campaign,revision:'approved-one',source:original,executionSource:core};
  const adapter=createCallingAdapter({registry,integration:'sip-groq',loadPublication:async()=>publication});
  const input={...config,id:agent.id};
  const active=await adapter.admit({...input,dialog:'approved-one'});
  const updated=core.replace('Welcome to Office.','Welcome back.');
  publication={...publication,revision:'approved-two',executionSource:updated};
  assert.equal(publication.source,original);
  assert.equal(active.revision,'approved-one');
  assert.equal(active.workerConfig.script,core);
  active.release();
  const next=await adapter.admit({...input,dialog:'approved-two'});
  assert.equal(next.revision,'approved-two');
  assert.equal(next.workerConfig.script,updated);
  next.release();
});

test('shared editor publications stay scoped and pin script, controls and revision per SIP call', async t => {
  const {unifiedCampaignReader}=require('../qaiser-gateway/unified-campaign.cjs');
  const registry=openCallingRegistry(':memory:');
  t.after(()=>registry.close());
  const alpha=office.agents[0];
  const beta=office.agents[1];
  const first=configFor(alpha,true);
  const second={...configFor(beta,true),campaign:'SECOND'};
  enroll(registry,alpha.id,first);enroll(registry,beta.id,second);
  const text=(opening,question,answer,closing)=>core
    .replace('Welcome to Office.',opening)
    .replace('FAQs: None',`FAQs:\nQ: ${question}\nA: ${answer}\nHangup: End the call by saying "${closing}" when asked.`);
  const one=text('Alpha speaking.','What is your alpha question?','The alpha answer.','Alpha goodbye.');
  const two=text('Beta speaking.','What is your beta question?','The beta answer.','Beta goodbye.');
  const rows=new Map([[first.campaign,{script:one,settings:{callControls:{maxDurationSeconds:77,silenceSeconds:31}}}],
    [second.campaign,{script:two,settings:{callControls:{maxDurationSeconds:120,silenceSeconds:12}}}]]);
  const loadPublication=unifiedCampaignReader({query:async(_, [connection,campaign])=>({
    rows:connection===office.connection&&rows.has(campaign)?[rows.get(campaign)]:[],
  })});
  const adapter=createCallingAdapter({registry,integration:'sip-groq',loadPublication});
  const a=await adapter.admit({...first,id:alpha.id,dialog:'alpha-one'});
  const b=await adapter.admit({...second,id:beta.id,dialog:'beta-one'});
  assert.match(a.workerConfig.script,/Alpha speaking.*[\s\S]*The alpha answer[\s\S]*Alpha goodbye/);
  assert.match(b.workerConfig.script,/Beta speaking.*[\s\S]*The beta answer[\s\S]*Beta goodbye/);
  assert.doesNotMatch(a.workerConfig.script,/Beta speaking/);
  assert.doesNotMatch(b.workerConfig.script,/Alpha speaking/);
  assert.deepEqual(a.callControls,{maxCallDurationSeconds:77,silenceSeconds:31});
  assert.deepEqual(b.callControls,{maxCallDurationSeconds:120,silenceSeconds:12});
  rows.set(first.campaign,{script:one.replace('Alpha speaking.','Alpha revision two.'),settings:{}});
  assert.match(a.workerConfig.script,/Alpha speaking/);
  const revision=a.revision;
  a.release();b.release();
  const next=await adapter.admit({...first,id:alpha.id,dialog:'alpha-two'});
  assert.notEqual(next.revision,revision);
  assert.match(next.workerConfig.script,/Alpha revision two/);
  next.release();
  assert.equal(await loadPublication('other-dialer',first.campaign),undefined);
});
