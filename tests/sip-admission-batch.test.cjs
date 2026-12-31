'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {withSipAdmission}=require('../gateway/sip-campaign-assignment.cjs');
const route={id:'a',connection:'x',extension:'9040',reservation:'9041',campaign:'BOTS2',remote:'78630',capacity:()=>1};
for(const fault of ['none','agent','assignment','capacity']){
 test('SIP batch transaction '+fault,async()=>{
  const sql=[];let returned=false,released=false;
  const tx={release(){returned=true},async query(q){
   sql.push(q);
   if(q.startsWith('BEGIN')){
    assert.match(q,/READ COMMITTED; SELECT .*FOR UPDATE;\s+SELECT/s);
    assert.match(q,/FOR SHARE OF d/);
    return [{},{rowCount:Number(fault!=='agent')},{rowCount:Number(fault!=='assignment'),rows:[{id:'publication'}]}];
   }
   if(q.startsWith('SELECT pg_advisory')){
    assert.match(q,/; INSERT INTO sip_campaign_call_leases/);
    return [{},{rowCount:Number(fault!=='capacity')}];
   }
  }};
  const run=withSipAdmission({connect:async()=>tx},route,async(t,row)=>{
    assert.equal(row.id,'publication');
    return {callId:'9041-call',release(){released=true}};
  });
  if(fault==='none'){await run;assert.equal(sql.length,3)}
  else await assert.rejects(run,/Unavailable SIP agent|compatible active|Capacity/);
  assert.equal(sql.at(-1),fault==='none'?'COMMIT':'ROLLBACK');
  assert.equal(returned,true);
  assert.equal(released,fault==='capacity');
 });
}
