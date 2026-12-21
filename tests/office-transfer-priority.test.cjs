'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {resolvePriority,selectGroup}=require('../qaiser-gateway/office/transfer-priority.cjs');
const {actions}=require('../qaiser-gateway/office/actions.cjs');
const groups=['First','Second','Last'];
const inventory='ADMINISTRATION: In-Groups'+groups.map(id=>'<tr><td>'+id+'</td><td>Team</td><td></td><td></td><td>Y</td></tr>').join('');
const status=(id,n)=>'ingroups|agents_waiting\n'+id+'|'+n;
test('resolve group or campaign in order and reject invalid or duplicate destinations',async()=>{
 const client={view:async f=>f.ADD===1000?inventory:'<input name="campaign_id" value="Team"><input name="groups[]" value="Second" checked>',
  api:async()=> 'campaign_id|campaign_name|active\nTeam|Team|Y'};
 assert.deepEqual((await resolvePriority(client,['Team','First'])).groups,['Second','First']);
 assert.equal((await resolvePriority(client,['Team','Second'])).index,1);
 assert.equal((await resolvePriority(client,['Missing'])).index,0);
});
test('fresh availability per group with primary queue and unknown status handling',async()=>{
 const counts=[0,1,2];
 const api={api:async f=>status(f.in_groups,counts[groups.indexOf(f.in_groups)])};
 assert.equal((await selectGroup(api,groups)).group,'Second');
 counts[0]=3;
 assert.equal((await selectGroup(api,groups)).group,'First');
 counts.fill(0);
 assert.equal((await selectGroup(api,groups)).decision,'primary_queue');
 assert.equal((await selectGroup({api:async()=>status('Other',5)},groups)).decision,'availability_unconfirmed');
 assert.equal((await selectGroup({},['First'])).group,'First');
});
test('ambiguous transfer is submitted once to the selected group and protects the conference',async()=>{
 const scope={connection:'account',origin:'https://example.org',extension:'9000',externalExtension:'9999'};
 const db={query:async(sql,args)=>{assert.deepEqual(args,['account','demo']);return {rows:[{transfer_in_group:'First',priorities:groups}]}}};
 const commands=[];
 const api={view:async()=>inventory,api:async f=>{
  if(f.function==='in_group_status')return status(f.in_groups,f.in_groups==='Last'?1:0);
  if(f.function==='logged_in_agents')return 'user|campaign_id|session_id|lead_id|callerid|status\n77777|demo|9999|8|V0123|INCALL';
  commands.push(f);throw Error('lost response');
 }};
 const call={compiled:{officeBots:true,transferGroup:'First',transferGroups:groups},agent:{campaignId:'demo',connectionId:'account',remoteAgent:'77777'},
  metadata:{remote:'77777',leadId:'8',nativeCallId:'V0123'},handoffTurn:'turn',
  history:{actions:[{action:'transfer',consent:true,turnId:'turn',qualifications:{age:'PASS'}}]}};
 const {handoff}=actions(db,scope,async()=>api);
 await Promise.all([handoff(call,'turn'),handoff(call,'turn')]);
 await call.nativeCompletion;
 await handoff(call,'turn');
 assert.equal((await handoff.hangup(call)).protectedTransfer,true);
 assert.equal(commands.length,1);
 assert.equal(commands[0].ingroup_choices,'Last');
 assert.equal(call.history.nativeOutcome,'transfer_unconfirmed');
 assert.equal(call.history.nativeActions.at(-1).group,'Last');
});
