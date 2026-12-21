'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const bots=require('../qaiser-gateway/office/bots.cjs');
const script=`Opening: Welcome.
On greeting: This is Alex from Example. How are you today?
Ordinary question purpose: What brings you here?
Qualifying question ticket [yes]: Do you have a ticket?
Transfer announcement: Routing now.
Closing: Safe travels.`;
const opts={natural:true,available:true};
const create=()=>bots.state({},script,{campaign:'Example'});
test('human requests interrupt the pitch once without fabricating answers',()=>{
 for(const text of ['Please transfer my call to an agent','Transfer my call','Can I speak to someone real?', 'Let me talk to a live agent','I need a supervisor','Could you put me on with a specialist?','Get me a representative','Connect me','Please put me through','Operator please','Can you get a human on the phone?','Could I please talk to a person?', 'I would rather speak to a human being', 'I need to be connected with a product specialist']){
  const s=create();
  bots.decide(s,'',opts);
  const r=bots.decide(s,text,opts);
  assert.equal(r.action,'transfer',text);
  assert.equal(r.speech,"I'm gonna connect you with a product specialist.");
  assert.equal(s.consent,true);
  assert.deepEqual(s.qualifications,{});
  assert.equal(s.scriptQualified,undefined);
  assert.equal(bots.decide(s,text,opts).action,'ignore');
 }
});
test('no transfer for refusal, indirect references, questions about a transfer or an unknown route',()=>{
 for(const t of ["Don't transfer me",'No agent please','Are you human?', 'How do I talk to a person?', 'Why are you transferring my call?', 'Maybe connect me later','Transfer me to 5551234','If I qualify transfer me', 'She said connect me', 'I need an agent tomorrow','I was transferred to an agent','I want information about a specialist']){
  assert.equal(bots.handoff.requested(t),false,t);
  assert.notEqual(bots.decide(create(),t,opts).action,'transfer',t);
 }
 for(const options of [{available:false},{unclear:true},{voicemail:true},{interrupted:true},{failed:true}]){
  assert.notEqual(bots.decide(create(),'Transfer my call',{...opts,...options}).action,'transfer');
 }
});
test('direct request at a pending screening question leaves it unanswered',()=>{
 const s=create();s.position=s.script.steps.findIndex(x=>x.qualifying);s.stage=s.script.steps[s.position].id;
 assert.equal(bots.decide(s,'Let me speak with someone',opts).action,'transfer');
 assert.deepEqual(s.answers,{});
});
test('confirmed abuse ends silently even with a closing script and a concurrent request',()=>{
 for(const text of ['You are an idiot','Fuck you, transfer me','Show me your nudes']){
  const s=create();
  assert.deepEqual(bots.decide(s,text,opts),{action:'hangup',speech:'',reason:'abusive_language'});
  assert.equal(bots.decide(s,'agent please',opts).action,'ignore');
 }
 assert.equal(bots.decide(create(),"Don't call me again, you are an idiot",opts).reason,'dnc');
 assert.notEqual(bots.decide(create(),'Someone called me an idiot',opts).reason,'abusive_language');
});
test('quiet request needs matching speech and two consistent recognitions',async()=>{
 const {recover}=require('../qaiser-gateway/office/listening.cjs');
 const text='Please transfer my call to a live person';
 const sample={heard:{text,confidence:.02},pcm:Buffer.alloc(26000),metrics:{dbfs:-18,voicedMs:1200,durationMs:1500},signal:new AbortController().signal,report(){}};
 for(const second of [text,'Do not transfer my call','No','']){
  const input={...sample,retry:async()=>({text:second,confidence:.01})};
  assert.equal(await recover(input,()=>async()=>1),second===text);
  assert.equal(await recover(input,()=>async()=>0),false);
 }
});
