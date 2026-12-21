const test=require('node:test'),assert=require('node:assert/strict');
const bots=require('../qaiser-gateway/office/bots.cjs');
const source=`Opening: "Hello"
PITCH:
After the customer replies, say:
"Welcome. How are you?"
Wait for the customer.
QUALIFICATION:
Question 1:
"Are you registered?"
If the customer says yes:
"Thank you."
If the customer says no, hang up.
Question 2: Preference
"Which color?"
TRANSFER:
"Connecting you."
Wait for explicit customer consent.
If not answering within 8 seconds, check.
If the customer stops replying, ask twice:
"Still connected?"
FAQS
What is this?
"A survey."
Closing: "Goodbye."`;
test('separate question headings, FAQ memory, branch and explicit consent',()=>{
 const s=bots.state({},source,{campaign:'sample'});
 const turn=(t,opts)=>bots.decide(s,t,{available:true,...opts});
 assert.deepEqual(s.script.waits,[8,6,5]);
 assert.equal(turn('').speech,'Hello');
 assert.match(turn('hi').speech,/Welcome/);
 assert.equal(turn('fine').speech,'Are you registered?');
 assert.match(turn('What is this?').speech,/A survey/);
 assert.equal(turn('yes',{branch:1}).speech,'Thank you. Which color?');
 assert.equal(turn('blue').action,'listen');
 assert.equal(s.stage,'consent');
 assert.equal(turn('yes').action,'transfer');
 assert.equal(s.asked.question1,1);
});
test('unknown branches do not transfer and an explicit stop ends the call',()=>{
 const s=bots.state({},source,{campaign:'sample'});
 for(const t of ['','hi','fine'])bots.decide(s,t);
 assert.equal(bots.decide(s,'no',{branch:2,available:true}).action,'hangup');
 assert.equal(bots.decide(s,'yes',{available:true}).action,'ignore');
});
