'use strict';

const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {sipPool,eligibleReservation,qaiserConnection}=require('../qaiser-gateway/sip-pools.cjs');
const {openCallingRegistry}=require('../gateway/calling-registry.cjs');
const inventory=require('../qaiser-gateway/qaiser-204-roster.json');
const {resolveQaiserUser,createQaiserPilotPermit}=require('../qaiser-gateway/qaiser-native-identity.cjs');

test('native identity requires one exact live caller, lead, campaign and external extension',()=>{
  const header='user|campaign_id|session_id|status|lead_id|callerid';
  const call={leadId:'531',nativeCallId:'native-call-1',campaign:'204'};
  const row='2002|204|99360|QUEUE|531|native-call-1';
  const status=extra=>[header,row,...extra].join('\n');
  assert.equal(resolveQaiserUser(status([]),call),'2002');
  assert.equal(resolveQaiserUser(status([row.replace('2002','2026')]),call),undefined);
  assert.equal(resolveQaiserUser(status([]),{...call,nativeCallId:'unmatched'}),undefined);
  assert.equal(resolveQaiserUser(status([]),{...call,leadId:'532'}),undefined);
  assert.equal(resolveQaiserUser(status([]).replace('QUEUE','READY'),call),undefined);
  assert.equal(resolveQaiserUser(status([]).replace('99360','99960'),call),undefined);
  assert.equal(resolveQaiserUser(status([]).replace('2002','2011'),call),undefined);
  assert.equal(resolveQaiserUser(status([]).replace('QUEUE','INCALL'),call),'2002');
});

test('Qaiser pilot arms a single consenting call for one lead, list and Remote Agent',t=>{
  const runtime=fs.mkdtempSync(path.join(os.tmpdir(),'qaiser-permit-'));
  t.after(()=>fs.rmSync(runtime,{recursive:true,force:true}));
  const match=createQaiserPilotPermit(runtime);
  const permit={id:'a'.repeat(32),remote:'2027',leadId:'531',listId:'20301',recordingConsent:true,expiresAt:Date.now()+60000};
  const call={metadata:{leadId:'531',listId:'20301',nativeCallId:'native-call-1'},remote:'2027',campaign:'204'};
  fs.writeFileSync(path.join(runtime,'qaiser-pilot-permit.json'),JSON.stringify(permit),{mode:0o600});
  assert.equal(match({...call,remote:'2026'}),undefined);
  assert.equal(match(call)(),true);
  assert.equal(match(call),undefined);
});

test('expanded Qaiser candidate stages exactly fifteen disabled profiles without consuming Office reservations',t=>{
  const qaiser=sipPool('qaiser-sip',true);
  const original=sipPool('qaiser-sip');
  const office=sipPool('office-sip');
  const registry=openCallingRegistry(':memory:',{sipPools:{[qaiserConnection]:15}});
  t.after(()=>registry.close());
  assert.equal(original.slots,5);
  assert.equal(qaiser.slots,15);
  assert.equal(office.slots,10);
  assert.equal(inventory.agents.length,15);
  assert.equal(new Set(inventory.agents.map(agent=>agent.reservation)).size,15);
  assert.deepEqual(inventory.agents.map(agent=>Number(agent.remote)),
    [...Array.from({length:10},(_,i)=>2001+i),...Array.from({length:5},(_,i)=>2026+i)]);
  for(const agent of inventory.agents){
    assert.equal(eligibleReservation(qaiser,agent,true),true);
    assert.ok(!eligibleReservation(office,agent,true));
    const config={...agent,connection:qaiserConnection,campaign:inventory.campaign,extension:inventory.destination,
      integration:'sip-groq',enabled:false};
    const id='fixture-'+agent.remote;
    registry.change({id,actor:'fixture',expectedRevision:null,config,verifiedRoute:{...config,verified:true}});
    assert.equal(registry.status(id),'DISABLED');
  }
  assert.equal(registry.transportCandidates(qaiserConnection,inventory.destination).length,15);
  assert.throws(()=>registry.change({id:'overflow',actor:'fixture',expectedRevision:null,
    config:{...inventory.agents[0],remote:'2031',reservation:'9065',connection:qaiserConnection,campaign:inventory.campaign,
      extension:inventory.destination,integration:'sip-groq',enabled:false},
    verifiedRoute:{verified:true,remote:'2031',reservation:'9065',connection:qaiserConnection,campaign:inventory.campaign,
      extension:inventory.destination,integration:'sip-groq'}}),/capacity reached/);
});

test('native readback coalesces concurrent requests, retries delayed identity, and rejects ambiguous users', async () => {
  const {createNativeReadback}=require('../qaiser-gateway/qaiser-native-identity.cjs');
  const header='user|campaign_id|session_id|status|lead_id|callerid';
  const rows=[
    '2001|204|99360|INCALL|531|call-one',
    '2002|204|99360|QUEUE|532|call-two',
    '2026|204|99360|READY||',
    '2027|205|99360|READY||',
    '2028|204|99361|READY||',
  ];
  let reads=0;
  let body;
  const readback=createNativeReadback(async () => {
    reads++;
    return body ?? [header,...(reads===1 ? rows.slice(2) : rows)].join('\n');
  });
  const call=(leadId,nativeCallId)=>({campaign:'204',metadata:{leadId,nativeCallId}});
  assert.deepEqual(await Promise.all([readback(call('531','call-one')),readback(call('532','call-two'))]),['2001','2002']);
  assert.equal(reads,2);
  assert.deepEqual([...await readback.presence()],[['2001','INCALL'],['2002','QUEUE'],['2026','READY']]);
  body=[header,...rows,'2001|204|99360|READY||'].join('\n');
  assert.equal(await readback(call('531','call-one')),undefined);
  body='ERROR: permission denied';
  await assert.rejects(readback.presence(),/Invalid Qaiser live-agent response/);
});

test('all fifteen Qaiser reservations admit exact native owners concurrently and release independently', async t => {
  const {createHmac,randomUUID}=require('node:crypto');
  const {setTimeout:delay}=require('node:timers/promises');
  const {createBackend}=require('../qaiser-gateway/backend.cjs');
  const {createNativeReadback}=require('../qaiser-gateway/qaiser-native-identity.cjs');
  const runtime=fs.mkdtempSync(path.join(os.tmpdir(),'qaiser-sync-'));
  const key=Buffer.alloc(32,21);
  const dashboardKey=Buffer.alloc(32,22);
  const configFile=path.join(runtime,'agents.json');
  const agents=inventory.agents.map(({id,remote,reservation})=>({
    id,remoteAgent:remote,destination:reservation,campaignId:'204',scriptMode:'inherited',enabled:false,session:{replyProvider:'groq'},
  }));
  const config={connection:'qaiser-sip',capacity:15,expandedReservations:true,syncNative:true,agents};
  fs.writeFileSync(configFile,JSON.stringify(config));
  const active=new Set(agents.map(agent=>agent.remoteAgent));
  const ownership=new Map();
  const resolveNativeRemote=createNativeReadback(async ()=>[
    'user|campaign_id|session_id|status|lead_id|callerid',
    ...[...active].map(remote=> {
      const call=ownership.get(remote);
      return call ? `${remote}|204|99360|INCALL|${call.leadId}|${call.nativeCallId}`
        : `${remote}|204|99360|READY||`;
    }),
  ].join('\n'));
  const liveFetch=global.fetch;
  t.mock.method(global,'fetch',(url,...args)=> /^http:\/\/127\.0\.0\.1:(8766|8780)\/health$/.test(String(url))
    ? Promise.resolve(Response.json({status:'ready',cached_voice_ids:['lauren']})) : liveFetch(url,...args));
  const backend=createBackend({config,key,dashboardKey,configFile,runtime,resolveNativeRemote,
    loadCerebrasKey:async ()=>'fixture-secret',
    loadUnifiedCampaign:async ()=>({compiled:{core:'Fixture campaign'},revision:'fixture'}),
  });
  try {
    const {control}=await backend.start(0,0);
    const base=`http://127.0.0.1:${control}`;
    const send=(route,data,signingKey=key,domain='')=>{
      const body=JSON.stringify({...data,timestamp:Math.floor(Date.now()/1000)});
      return fetch(base+route,{method:'POST',body,headers:{
        'x-shahvex-signature':createHmac('sha256',signingKey).update(domain).update(body).digest('hex'),
      }});
    };
    const dashboard=async ()=> (await send('/dashboard',{actor:'fixture',action:'status',nonce:randomUUID()},dashboardKey,'dashboard:v1\n')).json();
    assert.equal((await dashboard()).capacity.available,15);
    await delay(4200);
    const sendCall=(remote,fields={})=>send('/admit',{
      ...ownership.get(remote),dialog:randomUUID(),destination:'9030',campaign:'204',...fields,
    });
    for (const remote of active) ownership.set(remote,{leadId:remote,nativeCallId:'fixture-'+remote});
    const responses=await Promise.all([...active].map(remote=>sendCall(remote)).concat(sendCall('2001')));
    assert.deepEqual(responses.map(r=>r.status).sort(),[...Array(15).fill(201),409]);
    assert.equal((await sendCall('2003',{nativeCallId:'over-capacity'})).status,503);
    const sessions=await Promise.all(responses.filter(r=>r.status===201).map(async r=>(await r.json()).session));
    assert.deepEqual(sessions.map(id=>id.slice(0,4)).sort(),agents.map(agent=>agent.destination).sort());
    active.delete('2001');
    ownership.clear();
    const keep=async()=> (await dashboard()).profiles.find(p=>p.remoteAgent==='2001').state;
    await delay(1100);
    assert.equal(await keep(),'BUSY');
    const released=await Promise.all(sessions.map(session=>send('/release',{session})));
    assert.ok(released.every(response=>response.status===200));
    assert.equal(await keep(),'DISABLED');
    assert.equal((await sendCall('2001',{leadId:'2001',nativeCallId:'inactive-attempt'})).status,403);
    assert.equal((await dashboard()).capacity.available,14);
  } finally {
    await backend.stop();
    fs.rmSync(runtime,{recursive:true,force:true});
  }
});
