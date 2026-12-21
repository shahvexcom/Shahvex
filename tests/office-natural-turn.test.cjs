'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const b=require('../qaiser-gateway/office/bots.cjs'),n=require('../qaiser-gateway/office/natural-turn.cjs');
const source=`Opening: Welcome.
On greeting: This is Alex from Example. How are you today?
Ordinary question purpose: This is a survey about local events and activities that are open to all visitors during the coming season.
Qualifying question ticket [yes]: Do you have a ticket?
Qualifying question seat [yes]: Have you selected a seat?
Transfer announcement: Routing now.
Closing: Safe travels.
Silence: 10/4/3
FAQ
Q: What time?
A: At noon.
Note: Admission is included.`;
function run(){
 const s=b.state({},source,{campaign:'sample'});
 const opts={natural:true,available:true};
 function turn(text,choice={}){
  let r=b.decide(s,text,opts);
  if(r.action==='aside'){
   const k=n.intent(s,text),q=n.request(s,text,k);
   r=b.continueAside(s,text,opts,n.answer(s,k,q,choice));
  }
  return r;
 }
 turn('');turn('hi');
 return {s,turn};
}
test('reciprocal question and transition are one turn, with filler spacing',()=>{
 const {s,turn}=run();
 const t='I am fine, how are you?',r=turn(t,{social:'Doing well, thanks!'});
 assert.match(r.speech,/^Doing well, thanks! This is a survey/);
 const speech=n.delivery(s,t,r.speech,{filler:'So',before:'This is'});
 assert.match(speech,/thanks, so this is a survey/);
 assert.equal(n.delivery(s,t,r.speech,'hmm'),r.speech);
 assert.equal(n.delivery(s,t,'','mmm'),'');
 assert.equal(s.history.filter(x=>x.text===t).length,1);
 assert.equal(s.stage,'purpose');
});
test('identity is taken from active introduction, never from customer or model',()=>{
 const {s,turn}=run();
 turn('good');turn('ok');turn('yes');
 const before=JSON.stringify([s.answers,s.qualifications,s.completed,s.asked]);
 const r=turn('Who is this?',{name:'Fake'});
 assert.match(r.speech,/Alex from Example/);
 assert.match(r.speech,/AI voice assistant/);
 assert.match(r.speech,/selected a seat/);
 assert.doesNotMatch(r.speech,/ticket|Fake/);
 assert.equal(JSON.stringify([s.answers,s.qualifications,s.completed,s.asked]),before);
 assert.equal(turn('yes').action,'transfer');
});
test('approved notes and FAQs only, no action or invented claim from model',()=>{
 const {s,turn}=run();
 const q=n.request(s,'Is admission included?','question');
 const id=q.choices.findIndex(x=>x.answer==='Admission is included.')+1;
 assert(id);
 assert.equal(n.answer(s,'question',q,{id}),'Admission is included.');
 assert.equal(n.answer(s,'question',q,{id:0,social:'Guaranteed free'}),s.prompts.fallback);
 assert.equal(n.answer(s,'social',q,{social:'[laugh] I guarantee it!'}),'');
 turn('good');turn('ok');
 assert.match(turn('What time?').speech,/At noon.*ticket/);
 assert.equal(turn('I already have coverage',{id:0}).action,'listen');
 assert.deepEqual(s.qualifications,{});
 assert.equal(turn('stop calling me').reason,'dnc');
});
test('silence, voicemail, interrupted transfers, refusal retain priority',()=>{
 for(const [text,options,reason] of [['',{silence:3},'no_response'],['who is this?',{voicemail:true},'voicemail'],['why?',{interrupted:true},'transfer_unconfirmed'],['no thanks',{},'customer_request']]){
  const {s}=run();
  assert.equal(b.decide(s,text,{natural:true,...options}).reason,reason);
 }
});
test('two complete reciprocal greetings tolerate only a changed onset',()=>{
 const {sameGreeting}=require('../qaiser-gateway/office/listening.cjs');
 const a="I'm good and how about you?";
 assert.ok(sameGreeting(a,'Um good and how about you?'));
 for(const other of ['No','Yes','Um good','I am fine and how about you?',a+' Stop calling','I am 60','Yes good and how about you?'])
  assert.equal(sameGreeting(a,other),false);
});
test('long explanatory clauses have a spoken pause without added sounds',()=>{
 const speech='We can explain how the current enrollment process works for your family along with the next steps for your application.';
 const s={script:{steps:[]},utterances:[]};
 assert.equal(require('../qaiser-gateway/office/natural-turn.cjs').delivery(s,'Tell me more',speech),speech.replace(' along',', along'));
});
test('reciprocal greeting can lead to an inline transition after a social answer',()=>{
 const speech='This explanation covers the available choices and the steps that you can take to get started.';
 for(const t of ["I'm good and how about you?",'I’m good and how about you?','Um good and how about you?']){
 const s={script:{steps:[{}, {speech}]},position:1,utterances:[]};
 const line='Doing well, thanks! '+speech;
 const delivery=require('../qaiser-gateway/office/natural-turn.cjs').delivery;
 assert.match(delivery(s,t,line,{filler:'So',before:'This explanation'}),/thanks, so this/);
 assert.equal(delivery(s,t,line),line);
 }
});
test('model selects an optional boundary without rewriting the approved words',()=>{
 const line='This is the first part. The explanation continues here with additional details about the next steps.';
 const say=(filler,before)=>n.delivery({script:{steps:[]},utterances:[]},'Tell me more',line,{filler,before});
 assert.equal(say('',''),line);
 assert.equal(say('Well','START'),'Well this is the first part. The explanation continues here with additional details about the next steps.');
 assert.equal(say('Now','The explanation'),'This is the first part, now the explanation continues here with additional details about the next steps.');
 assert.equal(say('Thanks','END'),line);
 for(const f of ['Yes','You qualify','[laugh]','Transfer now','Free coverage'])assert.equal(say(f,'START'),line);
 assert.equal(say('Hmm','first part'),line);
});
test('complete social question survives a clipped onset without inferring qualification',async()=>{
 const {recover,socialQuestion}=require('../qaiser-gateway/office/listening.cjs');
 const text="I'm gonna how about you?";
 const sample={heard:{text,confidence:.01},pcm:Buffer.alloc(28000),metrics:{dbfs:-18,voicedMs:1660,durationMs:1900},signal:new AbortController().signal,report(){}};
 for(const second of [text,'yes','No','how about your coverage?']){
  assert.equal(await recover({...sample,retry:async()=>({text:second,confidence:.01})},()=>async()=>1),second===text);
 }
 for(const other of ['Stop calling, how about you?', 'I am not interested how about you?', 'How about your coverage?', 'Transfer me now'])assert.equal(socialQuestion(other),false);
 const {s,turn}=run();
 const r=turn(text,{social:'Doing well, thanks!'});
 assert.equal(s.stage,'purpose');
 assert.match(r.speech,/^Doing well, thanks! This is a survey/);
 assert.deepEqual(s.qualifications,{});
 assert.equal(n.delivery(s,text,r.speech,{filler:'uh-huh',before:'START'}),r.speech);
});
test('optional conversational bridges are spaced and limited to longer turns',()=>{
 const state={script:{steps:[]},utterances:[]};
 const line='Doing well, thanks! This explanation covers the available choices and the steps you can take today.';
 const cue={before:'JOIN',filler:'So,'};
 const say=(text,speech=line)=>n.delivery(state,text,speech,cue);
 assert.equal(say('Hi','Hello. This is a short answer.'),'Hello. This is a short answer.');
 assert.equal(say('I am worried'),line);
 assert.equal(say('How about you?'),line.replace('! This',', so this'));
 assert.equal(say('And you?'),line);
 assert.equal(n.delivery({...state,utterances:Array(5)},'Hello',line,{}),line);
});
test('unwanted hums are suppressed even at a clear reply boundary',()=>{
 const s={script:{steps:[]},utterances:[]};
 const next='This explanation covers all the steps that you can take today to get started with the process.';
 const cue={before:'',filler:'Mhm'};
 assert.equal(n.delivery(s,'Hi',next,cue),next);
 assert.equal(n.delivery(s,'And you?','Doing well! '+next,cue),'Doing well! '+next);
});
test('chosen connected phrasing respects different campaign text and protected turns',()=>{
 for(const next of ['Our library offers several reading programs for families with young children throughout the school year.',
 'The installation team will explain what to expect before your appointment and how to prepare.']){
  const social='I’m doing great, thanks for asking!';
  const line=social+' '+next;
  const speak=(filler,before='JOIN',qualifying=false)=>n.delivery({position:0,script:{steps:[{qualifying}]},utterances:[]},'How about you?',line,{social,filler,before});
  const tail=next[0].toLowerCase()+next.slice(1);
  assert.equal(speak('Well','START'),'Well I’m doing great, thanks for asking, '+tail);
  for(const cue of ['So','Now'])assert.equal(speak(cue),'I’m doing great, thanks for asking, '+cue.toLowerCase()+' '+tail);
  for(const cue of ['Mhm','Hmm','Uh-huh',''])assert.equal(speak(cue),line);
  assert.equal(speak('Now','JOIN',true),line);
 }
});
test('friendly small talk into a long explanation selects a cue only at an eligible boundary',()=>{
 const {s}=run();
 const text='I am good. And how about you?';
 const format=()=>n.request(s,text,'social').query.format.properties;
 assert.deepEqual(format().filler.enum,['So','Well','Now']);
 assert.deepEqual(format().before.enum,['START','JOIN']);
 s.lastFiller=s.utterances.length;
 assert.equal(format().filler.enum,undefined);
});
