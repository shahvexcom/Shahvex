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
test('QUEUE alone never authorizes even after eight seconds',{timeout:10000},async()=>{
 const check=officeChecks(),queued=async()=>body+'QUEUE';
 await read(check,queued,true);
 const start=performance.now();
 assert.equal(await read(check,queued,false),undefined);
 assert(performance.now()-start>=7800);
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
