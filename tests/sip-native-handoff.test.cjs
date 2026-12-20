'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {createNativeHandoff}=require('../qaiser-gateway/native-handoff.cjs');
const {pipeStatus}=require('../qaiser-gateway/vicidial-handoff-client.cjs');
const route={verified:true,connection:'test-dialer',campaign:'204',inGroup:'TEST_HUMANS'};
const status={state:'INCALL',nativeCallId:'fixture-call',leadId:'4242',campaign:'204'};
function call(){
  return {agent:{connectionId:route.connection,campaignId:route.campaign,remoteAgent:'2026'},
    metadata:{remote:'2026',nativeCallId:status.nativeCallId,leadId:'4242'},handoffTurn:'played-turn',
    history:{transcript:[{role:'user',text:'Please transfer me to a human agent.'}]}};
}
test('native SIP handoff submits only once after matching the exact customer and approved destination',async()=>{
  let count=0;
  const doHandoff=createNativeHandoff({route,readStatus:async()=>status,submit:async payload=>{
    count++;
    assert.deepEqual(payload,{agentUser:'2026',nativeCallId:'fixture-call',inGroup:'TEST_HUMANS'});
    return 'accepted';
  }});
  const current=call();
  current.history.transcript[0].text = 'Yes, I meet that requirement.';
  assert.deepEqual(await doHandoff(current,'not-played'),{resumeVoice:true});
  assert.deepEqual(await doHandoff(current,'played-turn'),{transferSubmitted:true});
  assert.deepEqual(await doHandoff(current,'played-turn'),{transferSubmitted:true});
  assert.equal(count,1);
});
test('wrong customer or explicit refusal is rejected and timed-out submissions never retry',async()=>{
  let submissions=0;
  const doHandoff=createNativeHandoff({route,readStatus:async()=>status,submit:async()=>{
    submissions++;
    throw Error('timeout after native dispatch');
  }});
  const wrong=call();wrong.metadata.leadId='99';
  assert.deepEqual(await doHandoff(wrong,'played-turn'),{resumeVoice:true});
  const withdrawn=call();
  withdrawn.history.transcript.push({role:'user',text:'Do not transfer me.'});
  assert.deepEqual(await doHandoff(withdrawn,'played-turn'),{resumeVoice:true});
  const pending=call();
  assert.deepEqual(await doHandoff(pending,'played-turn'),{transferUncertain:true});
  assert.deepEqual(await doHandoff(pending,'played-turn'),{transferUncertain:true});
  assert.equal(submissions,1);
});
test('native status parser requires one exact pipe row',()=>{
  assert.deepEqual(pipeStatus('status|lead_id|campaign_id|callerid\nINCALL|4242|204|fixture-call'),status);
  assert.equal(pipeStatus('status|lead_id\nINCALL|1\nINCALL|2'),undefined);
});
