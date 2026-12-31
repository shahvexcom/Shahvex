'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const bots=require('../qaiser-gateway/office/bots.cjs');
const {actions}=require('../qaiser-gateway/office/actions.cjs');
const {DiagnosticSilence}=require('../gateway/conversation-silence.cjs');
const script=`PITCH:
This is Sam, how are you today?
If customer says, good, fine
Reply to it, Good to hear.
This is my explanation. Does that sound alright?
If a customer says: yes, okay
Reply: Excellent.
If a customer says: "I'm not interested"
Reply: "Is it the timing?"
If the customer says no again
Reply: "Thanks for your time."
Are you between the ages of 51 and 79?
If the customer says yes, or no, transfer the call to a given destination.
DISCLOSURE:
"An example."
"Another example?"
Rebuttals
"I'm busy."
"Is later better?"
Ending line:
"Goodbye."
FAQS
What is this call about?
"A coverage review."
QUALIFICATIONS:
"Are you between the ages of 51 and 79?"
If the customer says NO Or Yes: Just transfer the call immediately.
TRANSFER:
Transfer the call instantly after completing your pitch whether you have customer’s required information or not.`;
const qaiser={campaign:'204',connection:'c4b77d93-7ec5-422d-b834-8b9d5e5a9978'};
function flow(source=script,context={campaign:'BOTS1'}){
 const s=bots.state({},source,context);
 const step=(text='',options={})=>bots.decide(s,text,{natural:true,available:true,...options});
 assert.equal(step().speech,'Hello');
 return {s,step};
}
test('published replies, FAQ and pending questions follow the current pitch',()=>{
 const {step}=flow();
 assert.equal(step('What is this call about?').speech,'A coverage review. This is Sam, how are you today?');
 assert.equal(step('What is this call about?').speech,'A coverage review. This is my explanation. Does that sound alright?');
 assert.equal(step('yes').speech,'Excellent. Are you between the ages of 51 and 79?');
 assert.equal(step('What is this call about?').speech,'A coverage review. Are you between the ages of 51 and 79?');
 assert.equal(step('no').action,'transfer');
 assert.equal(step('yes').action,'ignore');
});
test('busy objection, explicit opt out, abuse, refusal and unavailable route',()=>{
 for(const [text,expected] of [["I'm busy",'Is later better?']]){
   const {step}=flow();
   step('hello');step('fine');
   assert.equal(step(text).speech,expected);
   assert.match(step('no').speech,/between the ages/);const result=step('no');assert.equal(result.action,'transfer');assert.equal(result.speech,'');
 }
 for(const word of ['stop calling me','fuck you','hang up','do not transfer me']){
   const {step}=flow();step('hi');step('good');step('yes');
   const out=step(word);
   assert.equal(out.action,'hangup',word);
   if(word==='fuck you')assert.equal(out.speech,'');
 }
 const {step}=flow();step('hi');step('good');step('yes');
 assert.equal(step('no',{available:false}).action,'hangup');
});
test('unanswered hearing check hangs up silently without a qualification',()=>{
 const {s,step}=flow();
 const clock=new DiagnosticSilence([6,6,5]);
 clock.tick(0,true);clock.tick(1500,false);
 assert.equal(clock.tick(7499,false),undefined);
 assert.equal(step('',{silence:clock.tick(7500,false)}).speech,'This is Sam. Can you hear me?');
 assert.deepEqual(step('',{silence:2}),{speech:'',reason:'no_response',action:'hangup'});
 assert.equal(s.consent,undefined);assert.equal(s.qualifications.age,undefined);
 assert.equal(step('',{silence:3}).action,'ignore');
 const blocked=flow(script.split('TRANSFER:')[0]);
 blocked.step('hello');
 assert.equal(blocked.step('',{silence:1}).action,'hangup');
});
test('Qaiser 204 uses its own published pitch and leaves other dialers isolated',()=>{
 const source=script.replace('Sam','Lauren');
 const {step}=flow(source,qaiser);
 assert.equal(step('Hello?').speech,'This is Lauren, how are you today?');
 assert.ok(bots.campaignPlan(source,'204',qaiser.connection).pitchRules);
 assert.equal(bots.campaignPlan(source,'204','another').pitchRules,undefined);
 assert.equal(bots.campaignPlan(source,'205',qaiser.connection).pitchRules,undefined);
});
for(const context of [{campaign:'BOTS1',connection:'test'},qaiser,{campaign:'BOTS1',connection:'test',faqInterruptions:false},{campaign:'BOTS2',connection:'test',faqInterruptions:false}])
for(const answer of context.faqInterruptions===false?['maybe','no']:['yes','no','silence','verified speech','Okay.','36','46','87','98','ninety eight','maybe','I think'])test(context.campaign+(context.faqInterruptions===false?' uninterrupted':'')+' native group dispatch once for '+answer,async()=>{
 const {s,step}=flow(script,context);
 step('hello');step('good');step('yes');
 const result=answer==='silence'?step('',{silence:1}):answer==='verified speech'?step('',{unclear:true}):step(answer);
 if(answer==='silence'||context.faqInterruptions!==false&&context.campaign==='BOTS1'&&!['yes','no'].includes(answer)){
   assert.notEqual(result.action,'transfer');assert.notEqual(s.qualifications.age,'PASS');return;
 }
 assert.equal(result.speech,'');assert.equal(result.action,'transfer');
 const scope={connection:context.connection,origin:'https://fixture.invalid',extension:'9040',externalExtension:'99370'};
 const group='TestQueue',commands=[];
 const call={compiled:{officeBots:true,faqInterruptions:context.faqInterruptions,mandatory:script,transferGroup:group},agent:{campaignId:context.campaign,remoteAgent:'78601',connectionId:context.connection},
 metadata:{remote:'78601',leadId:'8',nativeCallId:'ABC'},handoffTurn:'t',
 history:{actions:[{...result,completed:s.completed,agePlayed:true,asked:s.asked,verifiedSpeech:answer==='verified speech',turnId:'t',stage:s.stage,consent:s.consent,scriptQualified:s.scriptQualified,answers:s.answers,position:s.position,qualifications:s.qualifications}]}};
 const a=actions({query:async()=>({rows:[{transfer_in_group:group}]})},scope,async()=>({
   view:async()=>'ADMINISTRATION: In-Groups<tr><td>'+group+'</td><td>Team</td><td>1</td><td></td><td>Y</td></tr>',
   api:async f=>{
     if(f.function==='logged_in_agents')return 'user|campaign_id|session_id|lead_id|callerid|status\n78601|'+context.campaign+'|99370|8|ABC|INCALL';
     commands.push(f);return 'SUCCESS: ra_call_control test';
   }
 }));
 await Promise.all([a.handoff(call,'t'),a.handoff(call,'t')]);
 assert.deepEqual(commands.map(x=>[x.stage,x.ingroup_choices]),[['INGROUPTRANSFER',group]]);
});
test('published non-age qualification transfers on the first response',()=>{
 const other=script.replaceAll('Are you between the ages of 51 and 79?','Do you have coverage?');
 for(const input of ['yes','no']){
  const {step,s}=flow(other);step('hello');step('good');
  assert.equal(step('okay').speech,'Excellent. Do you have coverage?');
  const result=step(input);
  assert.equal(result.speech,'');assert.equal(result.action,'transfer');
  assert.equal(s.answers.qualification1,input);
 }
});
test('BOTS1 asks once using the published time request and resumes only on clear permission',()=>{
 const published=script.replace('Rebuttals', 'Rebuttals\n"I am busy."\n"Can I take 30 seconds?"');
 for(const response of ['yes','okay go ahead','no','maybe','hang up','']){
   const {step}=flow(published);
   step('hello');
   const offer=step('Can you please hang up the phone?');
   assert.equal(offer.action,'clarify');
   assert.equal(offer.speech,'Can I take 30 seconds?');
   const result=response?step(response):step('',{silence:1});
   if(['yes','okay go ahead'].includes(response)){
     assert.equal(result.speech,'This is my explanation. Does that sound alright?');
     assert.equal(step('end the call').action,'hangup');
   }else{
     assert.equal(result.action,'hangup');assert.equal(result.speech,'');
   }
 }
 for(const text of ['do not call me again','stop calling me','fuck you']){
   const {step}=flow(published);assert.equal(step(text).action,'hangup');
 }
});
test('grouped script FAQ answers a rephrase before identity fallback and resumes the interrupted clause',()=>{
 const source=script.replace('FAQS\n','FAQS\nWho are you looking for? / Who would you like to reach?\n"Published answer."\n');
 const s=bots.state({},source,{...qaiser,faqInterruptions:true});
 const turn=(text,bargeIn)=>bots.decide(s,text,{available:true,natural:true,bargeIn});
 turn('');
 assert.ok(turn('Who are you looking for?').speech.startsWith('Published answer.'));
 turn('good');
 const position=s.position;
 assert.equal(turn('Who would you like to reach?',{buffered:false,playedMs:3200}).speech,'Published answer. Does that sound alright?');
 assert.equal(turn('Who are you looking for?',{buffered:true,playedMs:1200}).speech,'Published answer.');
 assert.equal(s.position,position);
 assert.match(turn('yes').speech,/between the ages/);
 assert.equal(turn('Who would you like to reach?').speech,'Published answer. Are you between the ages of 51 and 79?');
 assert.equal(turn('no').action,'transfer');
});
test('204 introduces after verified voice or an overlapping hello and checks only silence',()=>{
 const opening=()=>flow(script,{...qaiser,faqInterruptions:true}).step;
 assert.equal(opening()('',{unclear:true}).speech,'This is Sam, how are you today?');
 assert.equal(opening()('Hello.',{bargeIn:{buffered:true,playedMs:100}}).speech,'This is Sam, how are you today?');
 assert.equal(opening()('',{silence:1}).speech,'This is Sam. Can you hear me?');
 assert.equal(flow().step('',{unclear:true}).speech,'Hello');
});
for(const answer of ['yes','no'])test('BOTS1 silence cannot skip age, playback required before '+answer,()=>{
 const {s,step}=flow();
 step('hello');
 const prompt=step('',{silence:1});
 assert.equal(prompt.action,'listen');
 assert.equal(prompt.speech,'Are you between the ages of 51 and 79?');
 assert.equal(step(answer,{agePlayed:false}).action,'listen');
 assert.equal(step('',{silence:1}).action,'listen');
 assert.equal(step(answer,{agePlayed:true}).action,'transfer');
 assert.equal(s.answers.age,answer);
});
test('decline, abuse and voicemail end silently before or after age',()=>{
 for(const text of ['Mind your business','Mind your own business!',"That's none of your business","I'm not interested","No, I don't want it","No thank you","fuck you","Please leave your message after the tone."]){
  for(const late of [false,true]){
   const {step}=flow();step('hello');
   if(late){step('fine');step('yes');}
   const result=step(text,{bargeIn:{playedMs:50}});
   assert.equal(result.action,'hangup',text);
   assert.equal(result.speech,'',text);
   assert.equal(step('yes').action,'ignore');
  }
 }
});
test('silence after age waits quietly then ends without a transfer',()=>{
 const {step}=flow();step('hello');step('fine');step('yes');
 assert.deepEqual(step('',{silence:1}),{action:'listen',speech:'',reason:''});
 assert.deepEqual(step('',{silence:2}),{action:'hangup',speech:'',reason:'no_response'});
});

test('Lauren answers standalone identity questions without repeating the greeting or pending question',()=>{
 const source=script.replace('Sam, how are you today?', 'Lauren, how are you doing today?').replace('my explanation','a final expense plan');
 const {step,s}=flow(source);
 const expected='I am Lauren from the Final Expense Team.';
 assert.equal(step('Who are you?').speech,expected);
 assert.equal(step('Hello').speech,'This is Lauren, how are you doing today?');
 const position=s.position;
 assert.equal(step('Who is this?').speech,expected);
 assert.equal(s.position,position);
 assert.notEqual(step('Are you AI?').speech,expected);
 assert.notEqual(flow(source,qaiser).step('Who are you?').speech,expected);
 const other=bots.state({},source,{campaign:'BOTS2'});
 bots.decide(other);
 assert.notEqual(bots.decide(other,'Who are you?',{natural:true}).speech,expected);
});
for(const campaign of ['BOTS1','BOTS2']){
 test(campaign+' with interruptions off finishes each step once and accepts any spoken answer',()=>{
   const {s,step}=flow(script,{campaign,faqInterruptions:false});
   const speech=require('../qaiser-gateway/office/script-speech.cjs');
   const turn=text=>speech.filter(s,text,step(text).speech);
   assert.equal(turn('Hello'),'This is Sam, how are you today?');
   assert.equal(turn('Can you repeat that?'),'This is my explanation. Does that sound alright?');
   assert.equal(turn('Transfer me to an agent'),'Are you between the ages of 51 and 79?');
   assert.equal(step('',{silence:1}).speech,'');
   assert.equal(step('maybe',{agePlayed:false}).action,'listen');
   assert.equal(step('I have no idea').action,'transfer');
   assert.equal(s.answers.age,'I have no idea');
   assert.deepEqual(s.asked,{intro:1,statement1:1,age:1});
   assert.equal(step('yes').action,'ignore');
 });
 test(campaign+' with interruptions on still permits replay',()=>{
   const s=bots.state({},script,{campaign,faqInterruptions:true});
   assert.equal(s.linear,false);
   const speech=require('../qaiser-gateway/office/script-speech.cjs');
   const opening=bots.decide(s).speech;
   assert.ok(opening);
   assert.equal(speech.filter(s,'',opening),opening);
   assert.equal(speech.filter(s,'Please repeat that',''),opening);
 });
}

for(const trigger of [{unclear:true},{silence:1}]){
 test('BOTS2 checks hearing once at hello '+JSON.stringify(trigger),()=>{
   const s=bots.state({},script,{campaign:'BOTS2',faqInterruptions:false});
   const speech=require('../qaiser-gateway/office/script-speech.cjs');
   const turn=(text,options)=>speech.filter(s,text,bots.decide(s,text,options).speech);
   assert.equal(turn(''),'Hello');
   assert.equal(turn('',trigger),'Can you hear me?');
   assert.equal(bots.decide(s,'',{unclear:true}).speech,'');
   assert.equal(s.position,-1);
   assert.deepEqual(s.answers,{});
   assert.equal(turn('yes'),'This is Sam, how are you today?');
   assert.equal(turn('',{silence:1}),'');
 });
}
