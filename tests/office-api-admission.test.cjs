'use strict';

const assert = require('node:assert/strict');
const {createHmac, randomUUID} = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {createBackend} = require('../qaiser-gateway/backend.cjs');
const mediaAdapter = require('../qaiser-gateway/production-adapter.cjs');
const {correlate} = require('../qaiser-gateway/diagnostic-correlation.cjs');

test('isolated Office admission binds a missing remote header to fresh native readback', async t => {
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(),'office-api-admission-'));
  t.after(() => fs.rmSync(runtime,{recursive:true,force:true}));
  const key = Buffer.alloc(32, 91);
  const scope = {connection:randomUUID(), extension:'9040', externalExtension:'99370'};
  const row = {id:'fixture',agent_id:'fixture',extension:'9040',destination:'9040',
    remote:'78601',remote_agent:'78601',reservation:'9040',campaign:'FIXTURE_A',
    external_campaign_id:'FIXTURE_A',connection:scope.connection,enabled:true,config:'{}'};
  let nativeStatus = 'QUEUE';
  let nativeCaller = 'V218TESTCALL';
  let consumed = false;
  let reserved = 0;
  const allow = ({metadata,remote,campaign}) => {
    if(consumed || remote!=='78601' || campaign!=='FIXTURE_A' || metadata.leadId!=='139' ||
      metadata.listId!=='3405' || metadata.phoneNumber!=='2025550100') return;
    return () => !consumed && (consumed=true);
  };
  const backend = (() => {
    const original = mediaAdapter.createProductionAdapter;
    mediaAdapter.createProductionAdapter = ({finish}) => {
      const audio = require('node:net').createServer();
      return {audio, start:async()=>{}, close:()=>new Promise(resolve=>audio.close(resolve)),
        ready:async()=>true, release:async call=>finish(call)};
    };
    try {
      return createBackend({
        config:{connection:'office-sip',connectionId:scope.connection,pilot:false,sharedVault:true,capacity:1,agents:[]},
        key,runtime,verifiedInboundRoute:scope,officeDiagnosticPreAnswer:true,pilotAdmission:allow,
        loadCerebrasKey:async()=>'fixture-key',loadAssignments:async()=>[row],
        callingAdapter:{
          transportCandidates:()=>[row],status:()=> 'READY',
          async admit(binding){
            assert.equal(binding.remote,'78601');
            reserved++;
            return {callId:randomUUID(),config:{session:{}},revision:'test',campaignExecution:{core:'fixture'},release(){}};
          },
        },
        resolveNativeRemote:({metadata,campaign,preAnswer})=>correlate({
          scope,metadata:{...metadata,remote:'78601'},campaign,preAnswer,valid:()=>!consumed,log:()=>{},
          read:async()=>`user|campaign_id|session_id|status|lead_id|callerid\n78601|FIXTURE_A|99370|${nativeStatus}|139|${nativeCaller}`,
        }),
      });
    } finally {
      mediaAdapter.createProductionAdapter = original;
    }
  })();
  const {control} = await backend.start(0,0);
  t.after(() => backend.stop());
  const send = (partial = {}, endpoint = 'admit') => {
    const body = JSON.stringify({timestamp:Math.floor(Date.now()/1000),dialog:'office-fixture',campaign:'FIXTURE_A',
      destination:'9040',remote:'',nativeCallId:'V218TESTCALL',leadId:'139',listId:'3405',
      phoneNumber:'2025550100',...partial});
    return fetch(`http://127.0.0.1:${control}/${endpoint}`,{method:'POST',body,
      headers:{'x-shahvex-signature':createHmac('sha256',key).update(body).digest('hex')}});
  };
  assert.equal((await send({preAnswer:true,leadId:'9'})).status,403);
  assert.equal((await send({preAnswer:true,phoneNumber:'2025550101'})).status,403);
  assert.equal((await send({preAnswer:true,remote:'78602'})).status,403);
  assert.equal((await send({preAnswer:true})).status,204);
  assert.equal(reserved,0);
  assert.equal(consumed,false);
  nativeStatus='INCALL';
  nativeCaller='OTHER-CALL';
  assert.equal((await send()).status,403);
  nativeCaller='V218TESTCALL';
  const admitted=await send();
  assert.equal(admitted.status,201);
  assert.equal(reserved,1);
  assert.equal(consumed,true);
  assert.equal((await send()).status,409);
  assert.equal((await send({session:(await admitted.json()).session},'release')).status,200);
});
