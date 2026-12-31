const test=require('node:test'),assert=require('node:assert/strict');
const {officeChecks}=require('../qaiser-gateway/verified-worker.cjs');
const {setTimeout:wait}=require('node:timers/promises');
const scope={connection:'account',origin:'https://a.example',extension:'4100',externalExtension:'30'};
const meta={leadId:'12',listId:'21',phoneNumber:'12345',nativeCallId:'V123'};
const body='user|campaign_id|conf_exten|lead_id|callerid|list_id|phone_number|status\nu1|abc|30|12|V123|21|12345|';
const read=(check,api,pre,s=scope,m=meta,log=()=>{})=>check({api},s,m,'abc',pre,log);
test('fresh exact INCALL after a delayed QUEUE and a stalled API sample',async()=>{
 const check=officeChecks(),events=[];
 assert.equal(await read(check,async()=>body+'QUEUE',true),'u1');
 const start=performance.now();
 let first=true;
 const agent=await read(check,async(f,signal)=>{
  assert.equal(f.function,'logged_in_agents');
  if(first){first=false;await wait(5000,null,{signal})}
  return body+(performance.now()-start<3750?'QUEUE':'INCALL');
 },false,scope,meta,x=>events.push(x));
 assert.equal(agent,'u1');
 assert.equal(events[0],'native_read_failed');
 assert(events.includes('queue_matched'));
 assert.equal(events.at(-1),'matched');
 assert.equal(await read(check,async()=>body+'INCALL',false),undefined);
});
test('cross-account, changed native agent and conflicting data fail closed',async()=>{
 for(const [s,m,row] of [[{...scope,connection:'b'},meta,body],[scope,{...meta,nativeCallId:'V124'},body],
 ...[['u1','u2'],['abc','def'],['|12|','|11|'],['V123','V124'],['21','22'],['12345','54321'],['30','31']].map(([a,b])=>[scope,meta,body.replace(a,b)])]){
  const check=officeChecks();
  assert.equal(await read(check,async()=>body+'QUEUE',true),'u1');
  let n=0;
  assert.equal(await read(check,async()=>++n===1?row+'INCALL':body+'INCALL',false,s,m),undefined);
  assert(n<=1);
 }
});
test('QUEUE alone never authorizes after the extended bridge deadline',{timeout:15000},async()=>{
 const check=officeChecks(),queued=async()=>body+'QUEUE';
 await read(check,queued,true);
 const start=performance.now();
 assert.equal(await read(check,queued,false),undefined);
 assert(performance.now()-start>=11300);
});
test('post-answer overlaps fresh agent and lead reads when preflight established missing columns',async()=>{
 for(const phone of ['12345','67890']){
  const check=officeChecks();
  let leadReads=0;
  const api=async fields=>{
   if(fields.function==='lead_all_info'){
    leadReads++;
    return 'lead_id|list_id|phone_number\n12|21|'+(leadReads===1?'12345':phone);
   }
   const post=leadReads===1;
   await Promise.resolve();
   if(post)assert.equal(leadReads,2);
   return 'user|campaign_id|conf_exten|lead_id|callerid|status\nu1|abc|30|12|V123|'+(post?'INCALL':'QUEUE');
  };
  assert.equal(await read(check,api,true),'u1');
  assert.equal(await read(check,api,false),phone==='12345'?'u1':undefined);
  assert.equal(leadReads,2);
 }
});
test('40 concurrent identities batch fresh snapshots, retry a failed read and isolate each lead',async()=>{
 const batch=require('../qaiser-gateway/verified-worker.cjs').createRosterBatcher();
 const check=officeChecks();
 const calls=Array.from({length:40},(_,i)=>({...meta,leadId:String(i+10),nativeCallId:'V'+i,phoneNumber:String(12300+i)}));
 let samples=0,leads=0;
 const client=batch({async api(fields){
   if(fields.function==='lead_all_info'){
     leads++;
     const m=calls[Number(fields.lead_id)-10];
     return 'lead_id|list_id|phone_number\n'+m.leadId+'|21|'+m.phoneNumber;
   }
   samples++;
   if(samples===3)throw Error('temporary read failure');
   return 'user|campaign_id|conf_exten|lead_id|callerid|status\n'+calls.map((m,i)=>
    ['u'+i,'abc',30,m.leadId,m.nativeCallId,samples>=5?'INCALL':'QUEUE'].join('|')).join('\n');
 }},scope,'abc');
 for(const pre of [true,false]){
   const result=await Promise.all(calls.map(m=>check(client,scope,m,'abc',pre,()=>{})));
   assert.deepEqual(result,calls.map((_,i)=>'u'+i));
 }
 assert.equal(samples,5);
 assert.equal(leads,120);
});
test('a snapshot already dispatched cannot serve a new caller',async()=>{
 const batch=require('../qaiser-gateway/verified-worker.cjs').createRosterBatcher();
 let start,finish,n=0;
 const sent=new Promise(r=>start=r);
 const c=batch({api(){if(++n===1){start();return new Promise(r=>finish=r)}return 'fresh'}},scope,'abc');
 const query={function:'logged_in_agents'};
 const a=c.api(query);
 await sent;
 const b=c.api(query);
 finish('old');
 assert.deepEqual(await Promise.all([a,b]),['old','fresh']);
});
test('Office preflight retries one transport error but never a conflicting identity',async()=>{
 for(const mode of ['recover','down','conflict']){
  const check=officeChecks();
  let calls=0;
  const result=await read(check,async()=>{
   calls++;
   if(mode==='conflict')return body.replace('V123','V999')+'QUEUE';
   if(calls===1||mode==='down')throw Error('transient');
   return body+'QUEUE';
  },true);
  assert.equal(calls,mode==='conflict'?1:2);
  assert.equal(result,mode==='recover'?'u1':undefined);
 }
});
test('closed AGI stops queue polling and cannot start media',async()=>{
 const check=officeChecks();
 const client={api:async()=>body+'QUEUE'};
 await check(client,scope,meta,'abc',true,()=>{});
 let polls=0;
 const result=await check({api:async()=>{polls++;return body+'QUEUE'}},scope,meta,'abc',false,()=>{},()=>polls===0);
 assert.equal(result,undefined);
 assert.equal(polls,1);
});
test('verified queued call can bridge after the old deadline', {timeout:14000},async()=>{
 const check=officeChecks();
 assert.equal(await read(check,async()=>body+'QUEUE',true),'u1');
 const start=performance.now();
 assert.equal(await read(check,async()=>body+(performance.now()-start<8200?'QUEUE':'INCALL'),false),'u1');
});
