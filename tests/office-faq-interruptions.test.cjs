'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const bots=require('../qaiser-gateway/office/bots.cjs');
const natural=require('../qaiser-gateway/office/natural-turn.cjs');
const scripts=require('../qaiser-gateway/campaign-scripts.cjs');
const source=`Opening: Welcome.
On greeting: This is Alex. How are you?
Qualifying question ticket [yes]: Do you have a ticket?
Qualifying question seat [yes]: Have you selected a seat?
Transfer announcement: Routing now.
Closing: Goodbye.
FAQ
Q: Why are you calling me?
A: We are confirming reservations.
Q: What time does the show start?
A: Doors open at noon.`;
const options={natural:true,available:true};
function pending(enabled){
 const owner='fixture-'+enabled;
 scripts.pin(owner,{campaign:'sample',connection:'test',faqInterruptions:enabled});
 const s=bots.state({},source,scripts.officeContext(owner));
 scripts.unpin(owner);
 for(const t of ['','Hello','Good','Yes'])bots.decide(s,t,options);
 assert.equal(s.stage,'seat');
 return s;
}
const state=s=>JSON.stringify([s.position,s.stage,s.completed,s.answers,s.qualifications,s.asked,s.actions]);
test('FAQ interruption stays scoped and resumes only the pending question',()=>{
 const a=pending(false),b=pending(true),before=state(b);
 const text='Wait, could you tell me why you are calling me please';
 assert.equal(natural.intent(b,text),undefined);
 assert.equal(bots.branchRequest(b,text),undefined);
 assert.equal(bots.decide(b,text,options).speech,'We are confirming reservations. Have you selected a seat?');
 assert.equal(state(b),before);
 assert.notEqual(bots.decide(a,text,options).speech,'We are confirming reservations. Have you selected a seat?');
});
test('paraphrases select saved answers only and cannot qualify or transfer',()=>{
 const s=pending(true),before=state(s),text='Sorry, when does the show begin';
 assert.equal(natural.intent(s,text),'question');
 assert.equal(bots.decide(s,text,options).action,'aside');
 const req=natural.request(s,text,'question');
 const id=req.choices.findIndex(x=>x.topic.includes('show'))+1;
 assert.ok(id);
 assert.equal(natural.answer(s,'question',req,{id:999,social:'Yes'}),s.prompts.fallback);
 const answer=natural.answer(s,'question',req,{id,social:'Yes'});
 assert.equal(bots.continueAside(s,text,options,answer).speech,'Doors open at noon. Have you selected a seat?');
 assert.equal(state(s),before);
 assert.equal(bots.decide(s,"Don't call me again",options).reason,'dnc');
});
