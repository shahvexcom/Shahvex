'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openCallingRegistry } = require('../gateway/calling-registry.cjs');
const { createCallingAdapter } = require('../gateway/calling-adapter.cjs');
const { changeSipAssignment, withSipAdmission } = require('../gateway/sip-campaign-assignment.cjs');

test('an idle SIP reservation follows its verified assignment and pins the new script', async t => {
  const registry = openCallingRegistry(':memory:');
  t.after(() => registry.close());
  const route = {id:'agent',connection:'dialer',extension:'9030',remote:'44551',reservation:'9031',integration:'sip-groq'};
  const config = {...route,campaign:'original',enabled:true,budget:{mandatoryBytes:1024,referenceBytes:0}};
  const old = 'Goal: Original approved script.';
  const next = 'Goal: Newly assigned approved script.';
  registry.change({id:route.id,actor:'fixture',expectedRevision:null,config,verifiedRoute:{...config,verified:true},script:old});
  let assignment = null;
  let lease = null;
  const alternate = {id:'campaign-next',connection_id:route.connection,external_campaign_id:'new'};
  const valid = [alternate,{id:'campaign-old',connection_id:route.connection,external_campaign_id:'original'}]
    .map(campaign=>({campaign_id:campaign.id,connection_id:campaign.connection_id}));
  const tx = {
    async query(sql, params=[]){
      if (sql.includes('FOR UPDATE') && sql.includes('campaign_agent_assignments'))
        return {rows:assignment?[{owner_id:'owner',campaign_id:assignment.id}]:[]};
      if (sql.startsWith('SELECT 1 FROM sip_verified_campaign_routes')) return {rowCount:0};
      if (sql.includes('UNION ALL')) return {rowCount:Number(Boolean(lease))};
      if (sql.includes('INSERT INTO campaign_agent_assignments')){
        assignment=params[2]===alternate.id?alternate:{id:'campaign-old',external_campaign_id:'original'};
      }
      if (sql.includes('DELETE FROM campaign_agent_assignments')) assignment=null;
      if (sql.includes('WHERE r.agent_id=$1'))
        return {rowCount:Number(params[1]===route.connection && params[2]===assignment?.external_campaign_id &&
          params[4]===route.remote && params[5]===route.reservation)};
      if (sql.includes('INSERT INTO sip_campaign_call_leases')){
        if (lease) throw Error('Conflicting lease');
        lease=params[1];
      }
      if (sql.includes('DELETE FROM sip_campaign_call_leases') && lease===params[1]) lease=null;
      return {rows:[],rowCount:0};
    },
    release(){},
  };
  const database = {connect:async()=>tx,query:tx.query};
  const adapter=createCallingAdapter({
    registry,integration:'sip-groq',
    loadPublication:async(connection,campaign)=>({connection,campaign,source:campaign==='new'?next:old,revision:campaign,callControls:{silenceSeconds:campaign==='new'?29:13}}),
    canonicalAssignment:(request,pin)=>withSipAdmission(database,request,pin),
  });
  const admit=(campaign,dialog,overrides={})=>adapter.admit({...route,campaign,dialog,...overrides});
  const change=(campaign, remove=false, routes=valid, expected)=>changeSipAssignment(tx,{agentId:route.id,owner:'owner',campaign,remove,routes,expected});
  await assert.rejects(admit('original','unassigned'),/compatible/);
  const initial={id:'campaign-old',connection_id:route.connection,external_campaign_id:'original'};
  await change(initial);
  const call=await admit('original','first');
  assert.equal(call.source,old);
  assert.equal(call.callControls.silenceSeconds,13);
  assert.equal(registry.status(route.id),'BUSY');
  await assert.rejects(change(alternate),/active call/);
  await assert.rejects(admit('original','overlap'),/Binding unavailable|Conflicting lease/);
  assert.equal(call.source,old);
  call.release();
  assert.equal(registry.status(route.id),'READY');
  await assert.rejects(change({...alternate,connection_id:'wrong'}),/no verified SIP route/);
  await assert.rejects(change(alternate,false,valid,null),/assignment changed/);
  await change(alternate,false,valid,initial.id);
  await assert.rejects(admit('original','stale'),/compatible/);
  await assert.rejects(admit('new','bad-remote',{remote:'44552'}),/compatible/);
  const moved=await admit('new','second');
  assert.equal(moved.source,next);
  assert.equal(moved.revision,'new');
  assert.equal(moved.callControls.silenceSeconds,29);
  moved.release();
  await change(alternate,true);
  await assert.rejects(admit('new','removed'),/compatible/);
});
