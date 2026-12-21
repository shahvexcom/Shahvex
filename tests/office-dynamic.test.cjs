const test=require('node:test'),assert=require('node:assert/strict');
const {state,decide,faqReply}=require('../qaiser-gateway/office/bots.cjs');
const survey=`Opening: Welcome.
On greeting: Which city?
Ordinary question mode: Rail or road?
Qualifying question ticket [yes]: Do you have a ticket? [if mode=rail]
Transfer consent: Want the desk?
Transfer announcement: Routing now.
Closing: Safe travels.
Silence: 10/4/3
FAQ
Q: What time?
A: At noon.`;
test('saved revisions are pinned per session and scoped by account',()=>{
 const session={},a=state(session,survey,{scope:'A'});
 const edit=survey.replace('Welcome.','Good evening.');
 assert.equal(state(session,edit),a);
 assert.notEqual(a.script,state({},survey,{scope:'B'}).script);
 assert.equal(decide(a).speech,'Welcome.');
 assert.equal(decide(state({},edit)).speech,'Good evening.');
 assert.deepEqual(a.script.waits,[10,4,3]);
 assert.equal(decide(a,'hi').speech,'Which city?');
 assert.equal(decide(a,'please repeat').speech,'Which city?');
 assert.equal(a.asked.intro,1);
 assert.equal(decide(a,'',{unclear:true}).speech,'Rail or road?');
 assert.equal(decide(a,'road').speech,'Want the desk?');
 assert.equal(decide(a,'yes',{available:true}).speech,'Routing now.');
 assert.equal(decide(a,'yes',{available:true}).action,'ignore');
 assert.equal(a.actions.length,1);
});
test('FAQ and second unknown cannot qualify a caller',()=>{
 const s=state({},survey);
 for(const t of ['','hello','York','rail','maybe'])decide(s,t);
 assert.equal(decide(s,'When does it start?').action,'faq');
 assert.equal(faqReply(s,'At noon.').speech,'At noon.');
 assert.equal(s.qualifications.ticket,undefined);
 assert.equal(decide(s,'maybe').action,'hangup');
 assert.equal(s.qualifications.ticket,'UNKNOWN');
 assert.equal(s.asked.ticket,2);
});
test('caller-first clinic script and silent abuse policy',()=>{
 const s=state({},`Opening: wait for caller
Question pet: What species?
Question name: What is their name?
Closing: Thanks.
If directed abuse occurs, hang up without a closing line.`);
 assert.equal(decide(s).speech,'');
 assert.equal(decide(s,'hello').speech,'What species?');
 assert.equal(decide(s,'dog').speech,'What is their name?');
 const stop=decide(s,'you are an idiot');
 assert.equal(stop.action,'hangup'); assert.equal(stop.speech,'');
});
test('natural paragraphs and instructions outside the dialogue',()=>{
 const script=`Start with "Good afternoon." Then ask which route they need, “Which route?” Next ask do you have a ticket?
 End the call with "Enjoy your trip."
 Important: if the caller says "late", say "There is a delay."`;
 const s=state({},script);
 assert.equal(decide(s).speech,'Good afternoon.');
 assert.equal(decide(s,'hello').speech,'Which route?');
 assert.equal(decide(s,'late').speech,'There is a delay.');
 assert.equal(decide(s,'Main').speech,'do you have a ticket?');
 assert.equal(decide(s,'yes').speech,'Enjoy your trip.');
});
test('plain spoken questions and indirect instructions need no labels',()=>{
 const s=state({},'Let the caller speak first. Ask whether they have their ticket. Which platform are you on? Close with Enjoy the journey.');
 assert.equal(decide(s).speech,'');
 assert.equal(decide(s,'hello').speech,'Do you have your ticket?');
 assert.equal(decide(s,'yes').speech,'Which platform are you on?');
 assert.equal(decide(s,'two').speech,'Enjoy the journey.');
});
test('interruptions before opening, during branching, and at consent preserve progress',()=>{
 const s=state({},survey);
 assert.equal(decide(s,'What time?').speech,'At noon. Which city?');
 decide(s,'York');
 assert.equal(decide(s,'What time?').speech,'At noon.');
 assert.deepEqual(s.answers,{intro:'York'});
 decide(s,'rail');
 assert.equal(decide(s,'What time?').speech,'At noon.');
 assert.equal(s.asked.ticket,1);
 assert.equal(decide(s,'yes').speech,'Want the desk?');
 assert.equal(decide(s,'What time?').speech,'At noon.');
 assert.equal(s.stage,'consent');
 assert.equal(s.consent,undefined);
 assert.equal(decide(s,'yes',{available:true,offerPlayed:false}).action,'hangup');
});
test('script-specific FAQ IDs, memory, pending question and unsupported replies',()=>{
 const source=survey.replace('Q:','Q17:')+'\nInclude the pending question.';
 const s=state({},source);
 decide(s);
 assert.equal(decide(s,'When does it start?').action,'faq');
 const request=require('../qaiser-gateway/office/bots.cjs').faqRequest(source,'When does it start?',null,'test',s);
 assert.match(request.messages[1].content,/"id":17/);
 assert.equal(faqReply(s,s.script.byId.get(17)).speech,'At noon. Which city?');
 decide(s,'York');
 assert.equal(decide(s,'What time?').speech,'At noon. Rail or road?');
 assert.equal(decide(s,'What is the price?').action,'faq');
 assert.equal(faqReply(s,'A made-up price').speech,'');
 assert.equal(s.stage,'mode');
 assert.deepEqual(s.completed,['intro']);
});
test('silence follows only the pinned script with no default spoken prompts',()=>{
 for(const extra of ['', '\nFollow-up 1: After 8 seconds, "Still travelling?"\nIf the caller is silent for 6 seconds, say "Need time?"\nSilence closing: Safe journey.']){
   const s=state({},survey+extra);
   decide(s);decide(s,'hello');
   if(extra)assert.deepEqual(s.script.waits,[8,6,3]);
   const replies=[1,2,3].map(silence=>decide(s,'',{silence}));
   assert.deepEqual(replies.map(r=>r.speech),extra?['Still travelling?','Need time?','Safe journey.']:['','','']);
   assert.equal(replies[2].action,'hangup');
 }
});
test('inline questions and silent timeouts use the assigned script only',()=>{
 const script='Opening: wait for caller\nQuestion place: Where next?\nIf the customer asks "Which platform?" say "Platform nine."\nSilence 1: Remain silent\nSilence closing: Hang up';
 const s=state({},script);
 assert.equal(decide(s,'Which platform?').speech,'Platform nine. Where next?');
 assert.equal(decide(s,'Where is the train?').action,'faq');
 assert.equal(faqReply(s,s.script.byId.get(1)).speech,'Platform nine.');
 assert.equal(decide(s,'',{silence:1}).speech,'');
 assert.equal(decide(s,'',{silence:3}).speech,'');
});
