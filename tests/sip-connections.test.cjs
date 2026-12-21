'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {verifiedIdentity}=require('../qaiser-gateway/verified-worker.cjs');
const {generate,settingsFor}=require('../qaiser-gateway/sip-config.cjs');
const {planBlocks,adjust}=require('../qaiser-gateway/office/blocks.cjs');
const {readRoster}=require('../qaiser-gateway/office/native-roster.cjs');
const config=i=>({peer:'line-'+i,server:'192.0.2.'+i,signalingSource:'192.0.2.'+i,rtpSource:'192.0.2.'+i,publicAddress:'198.51.100.'+i,port:5000+i,externalExtension:String(7000+i),destination:String(4000+i)});
test('independent accounts generate peers and resolve actual campaign, list, lead and user',async()=>{
 for(const i of [1,2]){
  const settings=config(i),connection='tenant'+i;
  const db={query:async(sql,[id,owner])=>({rows:id===connection&&owner==='owner'+i?[{settings,server_url:'https://tenant'+i+'.example'}]:[]})};
  const scope=await settingsFor(db,connection,'owner'+i);
  await assert.rejects(settingsFor(db,connection,'other'));
  assert.equal(scope.settings.peer,settings.peer);
  const {peer,dialplan}=generate(settings);
  assert(peer.includes('host='+settings.publicAddress));
  assert(dialplan.includes('Dial(SIP/'+settings.peer+'/'+settings.destination));
  assert(!dialplan.includes('resolve-remote-agent'));
  assert.throws(()=>generate({...settings,peer:'x\n[bad]'}));
  for(const j of [1,2]){
   const campaign='NEW_'+j,user=String(3200+i+j),m={leadId:String(91+j),listId:String(444+j),nativeCallId:'V'+i+'CALL'+j,phoneNumber:String(1234000+i+j)};
   const client={api:async f=>f.function==='logged_in_agents'?
    'user|campaign_id|session_id|status|lead_id|callerid\n'+[user,campaign,settings.externalExtension,'INCALL',m.leadId,m.nativeCallId].join('|'):
    'lead_id|list_id|phone_number\n'+[m.leadId,m.listId,m.phoneNumber].join('|')};
   const read=(metadata,account=settings,c=campaign)=>verifiedIdentity(client,account,metadata,c,false);
   assert.equal(await read(m),user);
   assert.equal(await read(m,config(i+1)),undefined);
   assert.equal(await read(m,settings,'OTHER'),undefined);
   for(const k of Object.keys(m))assert.equal(await read({...m,[k]:'99999'}),undefined);
   assert.equal(await read({...m,remote:'000'}),undefined);
   assert.equal(await verifiedIdentity({api:async()=>''},settings,m,campaign,false),undefined);
  }
 }
});
test('inactive block split preserves slots and prevents overlap and active changes',async()=>{
 const settings=config(1),changes=new Map([['501','LATE'],['502','LATE']]);
 const block={id:'1',start:500,user:'500',count:5,status:'INACTIVE',campaign:'EARLY',group:'NONE',server:settings.server,extension:settings.externalExtension};
 assert.throws(()=>planBlocks([{...block,status:'ACTIVE'}],settings,changes));
 assert.throws(()=>planBlocks([block,{...block,start:502}],settings,changes));
 const blocks=[block],owned=new Set(['500','501','502','503','504']);
 const row=fields=>'<tr>'+fields.map(v=>'<td>'+v+'</td>').join('')+'</tr>';
 const client={view:async({ADD})=>{
  if(ADD===11111)return 'name=ADD value=21111';
  if(ADD===31111)return 'name=ADD value=41111 name=on_hook_ring_time value="15"><option value=\'N\' SELECTED>N';
  if(ADD==='0A')return 'ADD=3&user='+[...owned].slice(0,3).map(u=>row([u,'Name','1','A','Y'])).join('');
  return 'ADMINISTRATION: Remote Agents'+blocks.map(b=>row([b.user,b.count,b.server,b.extension,b.group,b.status,b.campaign,'remote_agent_id='+b.id])).join('');
 },writeBlock:async f=>{
  assert.equal(f.status,'INACTIVE');
  const index=f.remote_agent_id?0:blocks.length;
  blocks[index]={...block,id:String(index+1),user:f.user_start,count:f.number_of_lines,campaign:f.campaign_id};
 }};
 await adjust(client,settings,changes,owned);
 assert.deepEqual(blocks.map(b=>[b.user,b.count,b.campaign]),[['500',1,'EARLY'],['501',2,'LATE'],['503',2,'EARLY']]);
 const users=await readRoster(client,settings);
 assert.equal(users.length,5);
 assert.equal(users.filter(x=>x.active).length,3);
 assert.equal(users.filter(x=>x.campaign==='LATE').length,2);
});
test('configured capacity survives reload and invalid values fail closed',()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sip-cap-')),file=path.join(dir,'limit');
 try{
  const {savedCapacity}=require('../gateway/sip-capacity.cjs');
  for(const n of [1,10,17,300,301,0]){
   fs.writeFileSync(file,'SHAHVEX_PC_AI_MAX_SESSIONS='+n+'\n');
   if(n<1||n>300)assert.throws(()=>savedCapacity(file));
   else assert.equal(savedCapacity(file),n);
  }
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
test('shared worker partitions duplicate native users by connection and destination',async()=>{
 const {adapter}=require('../qaiser-gateway/verified-worker.cjs');
 const accounts=['alpha','beta'];
 const data=accounts.map((connection_id,i)=>({connection_id,agent_id:'agent'+i,remote_agent:'3400',destination:String(4800+i),external_campaign_id:'SALES',eligible:true,local_voice_id:'lauren'}));
 const worker=adapter({query:async()=>({rows:data})},{connection:'alpha',multi:true},true);
 await worker.loadAssignments();
 for(const [i,account] of accounts.entries()){
  const [r]=worker.callingAdapter.transportCandidates(account,String(4800+i));
  assert.equal(r.id,'agent'+i);
  assert.equal(r.remote,'3400');
  assert.deepEqual(worker.callingAdapter.transportCandidates(account,String(4801-i)),[]);
  assert.equal(JSON.parse(r.config).session.laurenSpeed,process.env.SHAHVEX_OFFICE_LAUREN_SPEED==='0.90'?0.90:1);
 }
});
test('single-read office profile still rejects ambiguous, stale and cross-destination bindings',async()=>{
 const {destinationProfile}=require('../qaiser-gateway/sip-config.cjs');
 const row={connection_id:'acct',verified_at:new Date(),available:true,settings:config(1),server_url:'https://example.org'};
 const read=rows=>destinationProfile({query:async(sql,args)=>{
   assert.deepEqual(args,['4001','owner-connection']);
   assert.match(sql,/owner_id/);
   return {rows};
 }},'owner-connection','4001');
 assert.equal((await read([row])).connection,'acct');
 for(const rows of [[],[row,row],[{...row,available:false}],[{...row,verified_at:null}],[{...row,settings:config(2)}]])assert.equal(await read(rows),undefined);
 await assert.rejects(read([{...row,origin:'https://other.example'}]),/changed/);
});
test('fresh lead and agent reads overlap after missing columns and still reject changed identity',async()=>{
 const m={leadId:'12',listId:'21',nativeCallId:'V123',phoneNumber:'12345'};
 for(const changed of [false,true]){
  let polls=0,lookups=0;
  const client={async api(f){
   if(f.function==='lead_all_info'){
    lookups++;
    return 'lead_id|list_id|phone_number\n12|21|'+(changed&&lookups===2?'54321':'12345');
   }
   polls++;
   await Promise.resolve();
   if(polls===2)assert.equal(lookups,2);
   return 'user|campaign_id|session_id|status|lead_id|callerid\nu1|demo|7001|'+(polls===1?'QUEUE':'INCALL')+'|12|V123';
  }};
  assert.equal(await verifiedIdentity(client,config(1),m,'demo',false),changed?undefined:'u1');
  assert.equal(polls,2);
 }
});
