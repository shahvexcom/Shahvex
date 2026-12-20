// Run from repository root. Generates only synthetic text and PCM through existing inference endpoints. No dialer access.
const assert=require('node:assert/strict'), root=require('node:path').resolve(__dirname,'../..');
const {openCallingRegistry}=require(root+'/gateway/calling-registry.cjs');
const {createCallingAdapter}=require(root+'/gateway/calling-adapter.cjs');
const {createTesterService}=require(root+'/gateway/tester-service.cjs');
const {pin,unpin}=require(root+'/qaiser-gateway/campaign-scripts.cjs');
const {compileApprovedCampaign}=require(root+'/qaiser-gateway/unified-campaign.cjs');
const types=['audiosocket-ollama','audiosocket-groq','sip-groq'];
const text=(opening,question,answer)=>`Goal: Internal fixture.\nTask: Answer the synthetic FAQ.\nBehaviour: Listen and give the approved answer.\nPitch: On connection, say only “${opening}”\nDisclosure: This is an automated fixture.\nStrict agent instructions: Honor opt-outs.\nFAQs:\nQ: ${question}\nA: ${answer}\nRestrictions: Never transfer.`;
const sessions=createTesterService({secret:'approved-synthetic-fixture-key-'.repeat(3),maxSessions:1,testHooks:true});
(async()=>{
const registry=openCallingRegistry(':memory:');
try {
for(const [index,integration] of types.entries()){
 if(process.argv.includes('--sip-only')&&integration!=='sip-groq') continue;
 if(process.argv.includes('--groq-only')&&!integration.endsWith('-groq')) continue;
 const openings=['Welcome to the blue fixture.','Welcome to the amber fixture.','Welcome to the violet fixture.'];
 const question='What is the fixture sample label?';
 const answer=['Cedar seven.','Maple nine.','Willow four.'][index];
 const first=text(openings[index],question,answer);
 const id='synthetic-agent-'+index;
 const config={connection:'fixture',campaign:'scenario',extension:integration==='sip-groq'?'9030':'360'+index,remote:'32'+index,reservation:'slot-'+index,
   integration,enabled:true,budget:{mandatoryBytes:1000,referenceBytes:500},session:{name:'Fixture agent',voice:'lauren',first:'ai',goal:'',task:'',instructions:'',knowledge:'',style:''}};
 let source=first,revision='fixture-v1';
 registry.change({id,actor:'fixture',expectedRevision:null,config,verifiedRoute:{...config,verified:true},script:source});
 const adapter=createCallingAdapter({registry,integration,loadPublication:async(connection,campaign)=>({connection,campaign,revision,source})});
 const owner='vici-fixture-'+index;
 const session=await sessions.startBoundSession({adapter,route:{...config,id,dialog:'first-'+index},owner});
 if(integration==='sip-groq')pin(owner,compileApprovedCampaign(first));
 let lastTurn;
 const get=async(body)=>{
   const response=await session.dispatchTurn('turn',JSON.stringify(body),AbortSignal.timeout(25000),lastTurn);
   const events=(await response.text()).split('\n').filter(Boolean).map(line=>JSON.parse(line));
   lastTurn=events.find(e=>e.turnId)?.turnId;
   const words=events.filter(e=>['delta'].includes(e.type)).map(e=>e.text||e.answer||'').join('');
   return {status:response.status,pcm:events.filter(e=>e.type==='pcm').reduce((sum,e)=>sum+Buffer.from(e.data,'base64').length,0),words,
     groq:events.filter(e=>e.type==='groq-usage').flatMap(e=>e.samples).map(e=>e.status),errors:events.filter(e=>e.type==='error').map(e=>e.error||e.message)};
 };
 try {
   const opening=await get({opening:true,text:''});
   assert.equal(opening.words,openings[index]);
   const faq=await get({text:question});
   assert.equal(faq.words,answer);
   const dynamic=integration.endsWith('groq')?await get({text:'Can you explain the aim of this synthetic scenario in your own words?'}):null;
   console.log(JSON.stringify({integration,opening,faq,dynamic}));
   if(!opening.pcm || !faq.pcm || (dynamic && !dynamic.groq.includes(200))) process.exitCode=2;
 } catch(error){console.log(JSON.stringify({integration,error:error.message}));process.exitCode=2;}
 finally {await session.close();unpin(owner);}
 source=text('Welcome to revision two.',question,answer);revision='fixture-v2';
 const next=await sessions.startBoundSession({adapter,route:{...config,id,dialog:'second-'+index},owner:'vici-fixture-next-'+index});
 assert.equal(next.revision,revision);assert.ok(sessions.sessionStore.get(next.id).config.script.includes('revision two'));
 const replay=await next.dispatchTurn('turn',JSON.stringify({opening:true,text:''}),AbortSignal.timeout(25000));
 const nextEvents=(await replay.text()).split('\n').filter(Boolean).map(JSON.parse);
 const nextOpening=nextEvents.filter(e=>e.type==='delta').map(e=>e.text).join('');
 console.log(JSON.stringify({integration,newRevision:next.revision,newOpening:nextOpening}));
 assert.equal(nextOpening,'Welcome to revision two.');
 await next.close();
}
} finally {registry.close();}
})().catch(error=>{console.error(error.message);process.exitCode=1});
