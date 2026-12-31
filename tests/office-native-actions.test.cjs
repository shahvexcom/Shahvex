'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {actions}=require('../qaiser-gateway/office/actions.cjs');
const {evidence}=require('../qaiser-gateway/office/native-evidence.cjs');
const scope={connection:require('../qaiser-gateway/office/inventory.json').connection,origin:'https://shahvex.srws.cc',extension:'9040',externalExtension:'99370'};
const group='Closerinbound';
const row=(campaign,code='V0123',id='234.456')=>'<tr>'+['1','2026-12-18 16:38:19','59','XFER','78655',campaign,'55002','8','AGENT','phone',code+' CAMPAIGN_CID',id].map(x=>'<td>'+x+'</td>').join('')+'</tr>';
function fixture({arrival=false,refuse=false,mismatch=false}={}){
 const call={compiled:{officeBots:true,transferGroup:group},agent:{campaignId:'BOTS',remoteAgent:'78655',connectionId:scope.connection},
 metadata:{remote:'78655',nativeCallId:'V0123',leadId:'8',listId:'55002'},handoffTurn:'turn',
 history:{actions:[{action:'transfer',turnId:'turn',consent:true,qualifications:{age:'PASS'}}]}};
 const commands=[];
 const api={
 async view(){return "ADMINISTRATION: In-Groups<tr><td>"+group+"</td><td>Team</td><td>1</td><td></td><td>Y</td></tr>"},
 async leadHistory(){return row('BOTS')+(arrival?row(group):'')},
 async api(f){
  if(f.function==='callid_info')return '';
  if(f.function==='logged_in_agents'){
   assert.equal(f.campaigns,'BOTS');
   if(commands.length&&(!refuse||commands.length>1))return 'ERROR: logged_in_agents NO LOGGED IN AGENTS: 6666|';
   return 'user|campaign_id|session_id|lead_id|callerid|status\n78655|BOTS|99370|8|'+(mismatch?'another':'V0123')+'|INCALL';
  }
  assert.equal(f.function,'ra_call_control');
  commands.push(f);
  return refuse&&f.stage==='INGROUPTRANSFER'?'ERROR: queue unavailable':'SUCCESS: ra_call_control accepted';
 }};
 const a=actions({query:async()=>({rows:[{transfer_in_group:group}]})},scope,async()=>api);
 return {call,commands,...a};
}
test('native hangup is serialized and verifies both call disposition and agent release',async()=>{
 const {call,commands,handoff}=fixture();
 await Promise.all([handoff.hangup(call),handoff.hangup(call),handoff(call,'turn')]);
 assert.deepEqual(commands,[{function:'ra_call_control',agent_user:'78655',value:'V0123',stage:'HANGUP'}]);
 assert.equal((await call.nativeCompletion).outcome,'native_hangup');
});
test('announcement and playback ACK cannot double submit or hang up a moved call',async()=>{
 const {call,commands,handoff}=fixture({arrival:true});
 await Promise.all([handoff(call,'turn'),handoff(call,'turn'),handoff.hangup(call)]);
 assert.equal((await call.nativeCompletion).outcome,'transferred');
 await handoff.hangup(call);
 assert.equal(commands.length,1);assert.equal(commands[0].ingroup_choices,group);
});
test('XFER alone and other calls on the same lead cannot confirm transfer',()=>{
 const {call}=fixture();
 assert.equal(evidence(row('BOTS')+row(group,'another','345.678'),call.metadata,'BOTS',group).arrived,false);
});
test('rejected transfer can close the original verified leg exactly once',async()=>{
 const {call,commands,handoff}=fixture({refuse:true});
 assert.equal((await handoff(call,'turn')).resumeVoice,true);
 await handoff.hangup(call);await call.nativeCompletion;
 assert.deepEqual(commands.map(x=>x.stage),['INGROUPTRANSFER','HANGUP']);
 assert.equal(call.history.endReason,'transfer_failed');
});
test('identity drift blocks native commands and absence of consent blocks dispatch',async()=>{
 const {call,commands,handoff}=fixture({mismatch:true});
 call.history.actions[0].consent=false;
 await handoff(call,'turn');
 call.history.actions[0].consent=true;
 await handoff(call,'turn');
 assert.equal(commands.length,0);
});
test('remote control uses agent API and readback remains on non-agent API',async()=>{
 const {createCipheriv,createHash,randomBytes}=require('node:crypto');
 const secret=randomBytes(32).toString('hex'),iv=randomBytes(12);
 const c=createCipheriv('aes-256-gcm',createHash('sha256').update(secret).digest(),iv);
 const data=Buffer.concat([c.update('fixture'),c.final()]);
 const saved=process.env.CREDENTIAL_ENCRYPTION_KEY,original=global.fetch,paths=[];
 try{
  process.env.CREDENTIAL_ENCRYPTION_KEY=secret;
  global.fetch=async url=>{paths.push(new URL(url).pathname);return new Response('fixture')};
  const client=await require('../qaiser-gateway/office/native-office.cjs').officeRequest({query:async()=>({rows:[{server_url:scope.origin,username:'fixture',secret_ciphertext:[iv,c.getAuthTag(),data].map(x=>x.toString('base64')).join('.')}]})},scope);
  for(const stage of ['HANGUP','INGROUPTRANSFER'])await client.api({function:'ra_call_control',stage});
  await client.api({function:'logged_in_agents'});
  assert.deepEqual(paths,['/agc/api.php','/agc/api.php','/vicidial/non_agent_api.php']);
 }finally{global.fetch=original;if(saved===undefined)delete process.env.CREDENTIAL_ENCRYPTION_KEY;else process.env.CREDENTIAL_ENCRYPTION_KEY=saved}
});
test('correlate a new queue ID only with matching lead, server, times, acceptance and native release',()=>{
 const {reconcile}=require('../qaiser-gateway/office/native-evidence.cjs');
 const tr=r=>'<tr>'+r.map(x=>'<td>'+x+'</td>').join('')+'</tr>';
 const src=tr([1,'2026-12-18 17:53:06',46,'RAXFER','78655','BOTS','55002','8','NONE','','V0123 CAMPAIGN_CID','1797634380.493','pbx']);
 const dst=tr([1,'2026-12-18 17:53:53',12,'DROP','VDCL',group,'55002','8',12,'ABANDON','Y2181753530000000008','','1797634432.498','pbx']);
 const history={metadata:fixture().call.metadata,campaignId:'BOTS',connection:'office-sip',endReason:'transfer_unconfirmed',
  nativeActions:[{stage:'INGROUPTRANSFER',group,phase:'accepted',at:'2026-12-18T22:53:52.659Z'},
    {phase:'readback',group,uniqueId:'1797634380.493',agentReleased:true}]};
 for(const other of [dst.replace('pbx','other'),dst.replace('55002','55001'),dst.replace('4432','4442'),dst.replace('53:53','54:53'),dst+dst.replace('.498','.499')])
  assert.equal(reconcile(history,src+other),false);
 assert.equal(reconcile({...history,nativeActions:history.nativeActions.slice(0,1)},src+dst),false);
 assert.equal(reconcile(history,src+dst),true);
 assert.equal(history.endReason,'transferred');
 assert.equal(history.nativeActions.at(-1).groupUniqueId,'1797634432.498');
 assert.equal(history.nativeActions.at(-1).groupTermination,'ABANDON');
 assert.equal(reconcile(history,src+dst),false);
});
test('script-based handoff requires a completed qualification and cannot override refusal',async()=>{
 for(const override of [{consent:false},{qualifications:{}},{qualifications:{age:'UNKNOWN'}},{qualifications:{age:'FAIL'}},{stage:'age'},{scriptQualified:false}]){
  const {call,commands,handoff}=fixture();
  Object.assign(call.history.actions[0],{consent:undefined,scriptQualified:true,stage:'submitting'},override);
  await handoff(call,'turn');
  assert.equal(commands.length,0);
 }
});

test('customer media loss during native checks vetoes transfer even with INCALL status',async()=>{
 for(const reason of ['customer_media_closed','customer_media_missing','customer_media_quiet']){
  const {call,commands,handoff}=fixture();
  let now=0;
  const media=require('../qaiser-gateway/office/transfer-media.cjs').transferMedia({readable:true},()=>now);
  call.transferBlocked=media.blocked;
  media.observe(0x10,Buffer.alloc(320,2));
  assert.equal(media.blocked(),null);
  const pending=handoff(call,'turn');
  now=3100;
  if(reason==='customer_media_closed')media.observe(0,Buffer.alloc(0));
  else media.observe(0x10,Buffer.alloc(reason==='customer_media_missing'?0:320));
  assert.equal((await pending).transferRejected,true);
  assert.equal(commands.length,0);
  assert.ok(call.history.nativeActions.some(e=>e.phase===reason));
 }
});
