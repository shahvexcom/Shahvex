'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {randomUUID,createHmac}=require('crypto');
const fs=require('fs'),os=require('os'),path=require('path');
const {officeIdentity}=require('../qaiser-gateway/verified-worker.cjs');
const {createBackend}=require('../qaiser-gateway/backend.cjs');
const media=require('../qaiser-gateway/production-adapter.cjs');
const {state,decide}=require('../qaiser-gateway/office/bots.cjs');
const scope={connection:randomUUID(),extension:'9040',externalExtension:'99370'};
const header='user|campaign_id|session_id|status|lead_id|callerid|list_id|phone_number';
const fixture=i=>({campaign:'DIALER',remote:'',destination:'9040',leadId:String(100+i),listId:'1111',nativeCallId:'VCALL'+i,phoneNumber:String(2025550100+i),dialog:'dialog'+i});
const native=i=>[78601+i,'DIALER',99370,'INCALL',100+i,'VCALL'+i,1111,2025550100+i].join('|');
test('live identity rejects mismatched, ambiguous and cross-campaign calls',()=>{
 const body=header+'\n'+native(3);
 for(const [text,m] of [[body+'\n'+native(3),{}],[body,{remote:'78601'}],[body,{listId:'7'}],[body,{leadId:'1'}],[body,{phoneNumber:'1212'}],[body.replace('DIALER','OTHER'),{}],[body.replace('99370','99371'),{}]])
  assert.equal(officeIdentity(text,scope,{...fixture(3),...m},'DIALER'),undefined);
});
for(const n of [1,5,10])test('isolated Office concurrent sessions '+n,async t=>{
 const runtime=fs.mkdtempSync(path.join(os.tmpdir(),'office-test-')),key=Buffer.alloc(32,42);
 const rows=Array.from({length:11},(_,i)=>({id:'agent'+i,agent_id:'agent'+i,extension:'9040',destination:'9040',remote:String(78601+i),remote_agent:String(78601+i),reservation:String(9100+i),campaign:'DIALER',external_campaign_id:'DIALER',connection:scope.connection,enabled:true,config:'{}'}));
 const body=[header,...rows.map((_,i)=>native(i))].join('\n'),live=new Map();
 const original=media.createProductionAdapter;
 media.createProductionAdapter=({finish})=>{
  const audio=require('net').createServer();
  return {audio,start:async()=>{},close:()=>new Promise(r=>audio.close(r)),ready:async()=>true,release:async c=>finish(c)};
 };
 let backend;
 try{
  backend=createBackend({config:{connection:'office-sip',connectionId:scope.connection,pilot:false,sharedVault:true,expandedReservations:true,capacity:10,agents:[]},key,runtime,verifiedInboundRoute:scope,
   loadCerebrasKey:async()=>'fixture',loadAssignments:async()=>rows,
   resolveNativeRemote:({metadata,campaign})=>officeIdentity(body,scope,metadata,campaign),
   callingAdapter:{transportCandidates:()=>rows,status:()=> 'READY',async admit(route){
    assert(!live.has(route.id));
    const session=state({},'Opening: Hello '+route.id+'.\nOn greeting: What city?\nClosing: Goodbye.');
    live.set(route.id,session);
    return {callId:randomUUID(),config:{session:{}},revision:'fixture',campaignExecution:{core:'fixture'},release:()=>live.delete(route.id)};
   }}});
 }finally{media.createProductionAdapter=original}
 const {control}=await backend.start(0,0);
 t.after(async()=>{await backend.stop();fs.rmSync(runtime,{recursive:true,force:true})});
 const send=(data,route='admit')=>{
  const body=JSON.stringify({...data,timestamp:Math.floor(Date.now()/1000)});
  return fetch('http://127.0.0.1:'+control+'/'+route,{method:'POST',body,headers:{'x-shahvex-signature':createHmac('sha256',key).update(body).digest('hex')}});
 };
 const sessions=await Promise.all(rows.slice(0,n).map(async(_,i)=>{
  const r=await send(fixture(i));assert.equal(r.status,201);return (await r.json()).session;
 }));
 assert.equal(new Set(sessions).size,n);
 assert.equal(live.size,n);
 if(n===10)assert.equal((await send(fixture(10))).status,503);
 for(const [id,s] of live){assert.equal(decide(s).speech,'Hello '+id+'.');assert.equal(decide(s,'hi').speech,'What city?')}
 await Promise.all(sessions.map(async session=>assert.equal((await send({session},'release')).status,200)));
 assert.equal(live.size,0);
});
