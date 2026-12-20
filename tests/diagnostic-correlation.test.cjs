const test=require('node:test'),assert=require('node:assert/strict');
const {correlate}=require('../qaiser-gateway/diagnostic-correlation.cjs');
const header='user|campaign_id|session_id|status|lead_id|callerid\n';
const row='123|abc|987|INCALL|22|CALL1';
const opts={scope:{externalExtension:'987'},metadata:{remote:'123',nativeCallId:'CALL1',leadId:'22'},campaign:'abc',valid:()=>true,log:()=>{},wait:async()=>{}};
test('delayed INCALL requires a fresh matching row',async()=>{
 const rows=['123|abc|987|READY|0|',row.replace('INCALL','QUEUE'),row];
 assert.equal(await correlate({...opts,read:async()=>header+rows.shift()}),'123');
 assert.equal(rows.length,0);
});
test('reject conflicting or malformed allocations even if followed by a good row',async()=>{
 for(const r of [row.replace('987','986'),row.replace('abc','xyz'),row.replace('CALL1','CALL2'),row.replace('22','23'),row.replace('123','124'),row+'\n'+row,row+'|extra',row.replace('INCALL','PAUSED')]){
  let n=0;assert.equal(await correlate({...opts,read:async()=>header+(n++?row:r)}),undefined);assert.equal(n,1);
 }
});
test('READY and QUEUE alone never authorize',async()=>{
 for(const status of ['READY','QUEUE'])assert.equal(await correlate({...opts,read:async()=>header+row.replace('INCALL',status)}),undefined);
});
test('expired permit, late results and unavailable readback fail closed',async()=>{
 let ok=true;
 assert.equal(await correlate({...opts,valid:()=>ok,read:async()=>{ok=false;return header+row}}),undefined);
 assert.equal(await correlate({...opts,budget:60,read:async()=>{await new Promise(r=>setTimeout(r,100));return header+row}}),undefined);
 assert.equal(await correlate({...opts,read:async()=>{throw Error()}}),undefined);
});
test('only exact QUEUE permits the pre-answer check and regular admission still requires INCALL',async()=>{
 const queued=row.replace('INCALL','QUEUE');
 assert.equal(await correlate({...opts,preAnswer:true,read:async()=>header+queued}),'123');
 for(const invalid of [queued.replace('CALL1',''),queued.replace('22','0'),queued.replace('QUEUE','READY')]){
  assert.equal(await correlate({...opts,preAnswer:true,read:async()=>header+invalid}),undefined);
 }
 assert.equal(await correlate({...opts,read:async()=>header+queued}),undefined);
});
test('extended Office readback recovers from a timed-out sample and still requires INCALL',async()=>{
 const queued=row.replace('INCALL','QUEUE');
 let samples=0;
 assert.equal(await correlate({...opts,budget:500,reads:10,readTimeout:40,read:async(_campaign,signal)=>{
  ++samples;
  if(samples===2) await require('node:timers/promises').setTimeout(100,undefined,{signal});
  return header+(samples<4?queued:row);
 }}),'123');
 assert.equal(samples,4);
});
