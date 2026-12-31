const test=require('node:test');
const assert=require('node:assert/strict');
const {filter,repeatRequest}=require('../qaiser-gateway/office/script-speech.cjs');
const bots=require('../qaiser-gateway/office/bots.cjs');
function session(){
 return bots.state({},'Greeting: "Hello!"\nIntroduction: "This is Sam. How are you?"\nQ: What is the cost?\nA: "It is free."\nFallback: "I cannot answer that."',{campaign:'BOTS1'});
}
test('only scripted lines, scoped to the current call',()=>{
 const s=session();
 assert.equal(filter(s,'','Hello!'),'Hello!');
 assert.equal(filter(s,'hello','Hello! I am great.'),'');
 assert.equal(filter(session(),'','Hello!'),'Hello!');
 assert.equal(filter(s,'hello','This is Sam. How are you?'),'This is Sam. How are you?');
 assert.equal(filter(s,'','HOW ARE YOU?'),'');
 assert.equal(filter(s,'Can you repeat that?',''),'This is Sam. How are you?');
 assert.equal(repeatRequest('do not repeat that'),false);
});
test('answer a repeated FAQ without repeating the pending question',()=>{
 const s=session();
 const question='What is the cost?';
 filter(s,'hi','How are you?');
 for(let i=0;i<2;i++)assert.equal(filter(s,question,'It is free. How are you?'),'It is free.');
 assert.equal(filter(s,'okay','It is free.'),'');
 assert.equal(filter(s,'what else?','Invented answer.','Invented answer.'),'');
});
