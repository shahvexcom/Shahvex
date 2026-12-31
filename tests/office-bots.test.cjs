const test=require('node:test'),assert=require('node:assert/strict');
const {state,decide}=require('../qaiser-gateway/office/bots.cjs');
const {recover}=require('../qaiser-gateway/office/listening.cjs');
const {actions}=require('../qaiser-gateway/office/actions.cjs');
const source=`If you say "Hello" say “How are you?” “Do you get a rebate?” “Are you between 50 and 80?”
If the age answer is no, follow Hangup
**TRANSFER:** “Let me connect you.”
IF THE CUSTOMER DECLINES:"Have a nice day!"
Note: never reveal private information.`;
function run(...words){
 const s=state({},source);
 const replies=words.map(t=>decide(s,t,{available:true}));
 return {s,replies,last:replies.at(-1)};
}
test('ordinary question once and unknown qualification after two unclear answers',()=>{
 const {s,last}=run('','hello','not sure','maybe','unsure','maybe','unsure');
 assert.deepEqual(s.asked,{intro:1,rebate:2,age:2});
 assert.deepEqual(s.answers,{intro:'UNKNOWN',rebate:'UNKNOWN',age:'UNKNOWN'});
 assert.equal(last.action,'hangup');
 assert.ok(s.script.source.endsWith('information.'));
});
test('qualifying, refusing and requesting an Office handoff',()=>{
 const base=['','hello','fine','no','yes'];
 assert.equal(run(...base).s.stage,'consent');
 assert.equal(run(...base,'no').last.action,'hangup');
 assert.equal(run(...base,'yes').last.action,'transfer');
 assert.equal(run(...base,'yes','yes').last.action,'ignore');
 assert.equal(run('Please transfer me to a specialist').last.action,'listen');
 assert.equal(run('Please transfer me to a specialist','fine','no','yes').last.action,'transfer');
 assert.equal(run('','hello','fine','no','81').last.action,'hangup');
 assert.equal(run('','hello','fine','no','50').s.stage,'consent');
 assert.equal(run('','hello','fine','no','80').s.stage,'consent');
 assert.equal(run('','hello','fine','no','no').last.action,'hangup');
 assert.equal(run('Are you a robot?').last.speech.includes('AI'),true);
});
test('busy once, abuse, DNC, terminal state and unavailable transfer',()=>{
 assert.equal(run("I'm busy").last.action,'clarify');
 for(const input of [["I'm busy","I'm busy"],["I'm busy","yes"],["please hang up"],["You are an idiot"],["stop"]])
   assert.equal(run(...input).last.action,'hangup');
 assert.equal(run('You are an idiot').last.reason,'abusive_language');
 assert.equal(run("Don't call me again").last.reason,'dnc');
 assert.equal(run('goodbye','hi').last.action,'ignore');
 assert.equal(decide(state({},source),'transfer me to a specialist').action,'hangup');
});
test('independent voice and matching recognitions required for quiet words',async()=>{
 const check=(text,second,score=1)=>recover({heard:{text,confidence:.001},pcm:Buffer.alloc(4000),metrics:{dbfs:-30,voicedMs:200,durationMs:550},signal:new AbortController().signal,report(){},retry:async()=>({text:second,confidence:.002})},()=>async()=>score);
 for(const t of ['Hello','Yes','No','Okay','How about you?','What about yourself?','How are you doing today?']){
   assert.equal(await check(t,t),true);
   assert.equal(await check(t,t,0),false);
   assert.equal(await check(t,'maybe'),false);
 }
 assert.equal(await check('transfer me','transfer me'),false);
});
test('only the matching native INCALL leg can submit once, even after timeout',async()=>{
 const scope={connection:require('../qaiser-gateway/office/inventory.json').connection,origin:'https://shahvex.srws.cc',extension:'9040',externalExtension:'99370'};
 const group='Closerinbound';
 for(const status of ['QUEUE','INCALL','timeout']){
 let count=0;
 const call={agent:{connectionId:scope.connection,campaignId:'BOTS',remoteAgent:'78601'},compiled:{officeBots:true,transferGroup:'Closerinbound'},metadata:{remote:'78601',leadId:'8',nativeCallId:'ABC'},history:{actions:[{action:'transfer',turnId:'t',consent:true}]},handoffTurn:'t'};
 const a=actions({query:async()=>({rows:[{transfer_in_group:group}]})},scope,async()=>({view:async()=>"ADMINISTRATION: In-Groups<tr><td>"+group+"</td><td>Team</td><td>1</td><td></td><td>Y</td></tr>",api:async f=>{
 if(f.function==='logged_in_agents')return 'user|campaign_id|session_id|lead_id|callerid|status\n78601|BOTS|99370|8|ABC|'+(status==='QUEUE'?status:'INCALL');
 assert.equal(f.ingroup_choices,group);count++;if(status==='timeout')throw Error();return 'SUCCESS: ra_call_control test';
 }}));
 const r=await a.handoff(call,'t');await a.handoff(call,'t');
 assert.equal(Boolean(r.transferSubmitted),status==='INCALL');assert.equal(count,status==='QUEUE'?0:1);
 }
});
test('consent requires completed offer and explicit agreement, and a failed request closes once',()=>{
 for(const t of ['yes','mm','I guess']){
  const {s}=run('','hello','fine','yes','yes');
  assert.equal(decide(s,t,{available:true,offerPlayed:t!=='yes'}).action,'hangup');
 }
 const {s}=run('transfer me to a specialist');
 assert.equal(decide(s,'',{failed:true}).action,'hangup');
 assert.equal(decide(s,'yes').action,'ignore');
});
test('DNC action requires the exact Office identity and records the verified phone',async()=>{
 const scope={connection:require('../qaiser-gateway/office/inventory.json').connection,origin:'https://shahvex.srws.cc',extension:'9040',externalExtension:'99370'};
 let saved;
 const a=actions({query:async(sql,fields)=>{assert.match(sql,/INSERT INTO do_not_call/);saved=fields}},scope);
 const call={compiled:{officeBots:true},agent:{connectionId:scope.connection,campaignId:'BOTS',remoteAgent:'78601'},metadata:{nativeCallId:'abc',leadId:'8',remote:'78602',phoneNumber:'2025550102'}};
 await assert.rejects(a.suppress(call));assert.equal(saved,undefined);
 call.metadata.remote='78601';await a.suppress(call);assert.deepEqual(saved,['2025550102']);
});
test('1797599136.456 identity and purpose never become transfer or refusal',()=>{
 const {s,replies}=run('','Hello. Who is this?','Yes, I am still there. Why are you calling me?');
 assert.equal(replies[1].speech,s.script.intro);
 assert.equal(replies[2].speech,s.script.rebate);
 assert.equal(s.stage,'rebate');
 assert.equal(decide(s,'Who you are?').action,'listen');
 assert.equal(s.asked.intro,1);
 const offered=run('','hello','fine','no','yes').s;
 assert.equal(decide(offered,'Yes, I am still there. Why are you calling me?',{available:true}).action,'listen');
 assert.equal(decide(offered,'Yes',{available:true}).action,'listen');
 assert.equal(offered.consent,undefined);
});
test('Office greetings use the same opening once, including punctuation',()=>{
 for(const text of ['Hello','Hi!','Hey','Yes?','Yeah','Speaking.','How are you?','Okay','Sure']){
   const {s,replies}=run('',text,'Hello','Hello');
   assert.equal(replies[1].speech,s.script.intro);
   assert.equal(replies[2].speech,s.script.rebate);
   assert.equal(s.asked.intro,1);assert.equal(s.asked.rebate,1);
   assert.equal(s.stage,'rebate');
 }
});
test('quick acknowledgments cannot establish age or rebate eligibility',()=>{
 const {s}=run('','yes','okay','sure','okay','sure','okay');
 assert.equal(s.answers.age,'UNKNOWN');assert.equal(s.answers.rebate,'UNKNOWN');
 assert.equal(s.stage,'ended');
});
test('Office short previews cannot prematurely finish a longer reply',()=>{
 const {endpoint}=require('../qaiser-gateway/office/listening.cjs');
 assert.equal(endpoint(300,'Yes.'),260);
 assert.equal(endpoint(300,'Yes, but'),340);
 assert.equal(endpoint(1400,'Yes.'),400);
 assert.equal(endpoint(400),340);
});
test('the Office model selects only an FAQ id and receives the complete script',()=>{
 const b=require('../qaiser-gateway/office/bots.cjs');
 const script=source+'\n44. What does it cost?\n"Costs depend on your plan."\nMandatory: never promise benefits.';
 const s=b.state({},script),r=b.faqRequest(script,'what costs?',new AbortController().signal,'fixture');
 assert.equal(r.messages[0].content,script);assert.equal(r.officeBots,true);
 assert.equal(s.script.byId.get(44),'Costs depend on your plan.');
 assert.equal(b.speed,process.env.SHAHVEX_OFFICE_LAUREN_SPEED==='0.90'?0.90:1.00);
 assert.equal(decide(s,'What does it cost?').speech,'Costs depend on your plan. How are you?');
});
test('Office short recovery still needs two consistent decodes and VAD',async()=>{
 for(const text of ['Hi','Hey','Speaking','How are you','Sure','Yes','Yeah']){
  const sample={heard:{text,confidence:0.01},metrics:{voicedMs:120,dbfs:-28,durationMs:680},pcm:Buffer.alloc(4096),report(){},signal:new AbortController().signal,retry:async()=>({text,confidence:.01})};
  assert.equal(await recover(sample,()=>async()=>1),true);
  assert.equal(await recover(sample,()=>async()=>0),false);
  assert.equal(await recover({...sample,retry:async()=>({text:'No',confidence:1})},()=>async()=>1),false);
 }
});
test('empty confirmation can use a shorter margin, conflicting words cannot',async()=>{
 const sample={heard:{text:'No, no.',confidence:.01},metrics:{voicedMs:200,dbfs:-23,durationMs:700},pcm:Buffer.alloc(4096),report(){},signal:new AbortController().signal};
 for(const word of ['','yes']){
  const margins=[];
  assert.equal(await recover({...sample,retry:async ms=>{margins.push(ms);return {text:ms===250?word:'no',confidence:.02}}},()=>async()=>1),!word);
  assert.equal(margins.length,word?1:2);
 }
});
test('1797599922.460 recovers purpose and identity inquiries without inventing a response',()=>{
 const {s,replies}=run('','Yes, I am still there. Who are you?','Why are you calling me?','Why are you asking me this question?','Yeah, I am still there. Why are you asking me this question?');
 assert.equal(replies[1].speech,s.script.intro);
 assert.equal(replies[2].speech,s.script.rebate);
 assert.equal(s.stage,'rebate');assert.equal(s.asked.rebate,1);
 assert.equal(decide(s,'Are you NA?').action,'listen');
 assert.equal(decide(s,'Please hang up the call.').action,'hangup');
});
test('low confidence stop requires independent voice and exact matching, not a negation or quotation',async()=>{
 const text='Please hang up the call.';
 const sample={heard:{text,confidence:.07},metrics:{voicedMs:1040,dbfs:-14,durationMs:1800},pcm:Buffer.alloc(4096),signal:new AbortController().signal,report(){}};
 for(const second of [text,"Please don't hang up the call.",'He said please hang up the call','']){
  assert.equal(await recover({...sample,retry:async()=>({text:second,confidence:.04})},()=>async()=>1),second===text);
 }
});
test('reciprocal opening uses only scripted dialogue',()=>{
 for(const phrase of ["I'm good, how about you?","I'm fine, how are you?","Good, and yourself?","Uh, I'm good and how about you?"]){
  const {s,last}=run('','hello',phrase);
  assert.equal(last.speech,"Do you get a rebate?");
  assert.equal(s.answers.intro,phrase);
  assert.equal(s.asked.rebate,1);
 }
 assert.equal(run('','hello','Good.').last.speech,'Do you get a rebate?');
});
test('qualification and separate agreement in one turn transfer exactly once',()=>{
 const base=['','hello','fine','no'];
 for(const answer of ['Yes I am please connect me.', 'Yes, please transfer me.', 'Yes I am, connect me to a representative.', 'I am 62 and please transfer me.']){
  const {s,last}=run(...base,answer);
  assert.equal(last.action,'transfer',answer);
  assert.equal(s.asked.consent,undefined);
  assert.equal(s.qualifications.age,'PASS');
  assert.equal(decide(s,'Yes',{available:true}).action,'ignore');
 }
 assert.equal(run(...base,'Yes, I am.').s.stage,'consent');
 assert.notEqual(run(...base,'No, please transfer me.').last.action,'transfer');
 assert.notEqual(run(...base,'Maybe, please transfer me.').last.action,'transfer');
});
test('BOTS1 requires age after a different qualification',()=>{
 for(const input of ['yes','no']){
  const s=state({},source,{campaign:'BOTS1'});
  for(const text of ['','hello','fine'])decide(s,text,{available:true});
  assert.equal(s.stage,'rebate');
  const out=decide(s,input,{available:true});
  assert.equal(out.action,'listen');assert.equal(out.speech,s.script.age);
  assert.equal(s.answers.rebate,input);assert.equal(s.asked.age,1);
  assert.equal(decide(s,'yes',{available:true}).action,'transfer');
 }
});
function botsAge(campaign='BOTS'){
 const s=state({},campaign==='BOTS1'?source.replace('“Do you get a rebate?” ',''):source,{campaign});
 const step=(text,options)=>decide(s,text,{available:true,...options});
 step('');step('Hello');
 if(campaign==='BOTS1')assert.equal(step('fine').speech,s.script.age);
 else{
   assert.equal(step('fine').speech,s.script.rebate);
   assert.equal(step('no').speech,s.script.age);
 }
 assert.equal(s.asked.consent,undefined);
 return {s,step};
}
test('BOTS goes directly from completed qualifications to one scripted handoff',()=>{
 for(const answer of ['Yes, I am.', '50', 'sixty two', 'I am 80', 'Yes, please transfer me.']){
  const {s,step}=botsAge();
  const result=step(answer);
  assert.equal(result.action,'transfer',answer);
  assert.equal(result.speech,"Let me connect you.");
  assert.equal(s.scriptQualified,true);
  assert.equal(s.answers.age,'yes');
  assert.equal(s.asked.age,1);
  assert.equal(s.asked.consent,undefined);
  assert.equal(step('yes').action,'ignore');
 }
});
test('BOTS records unknown age without prompting again or transferring',()=>{
 for(const [text,options] of [['',{unclear:true}],['yes',{unclear:true}],['unsure'],['transfer me'],['maybe']]){
  const {s,step}=botsAge();
  assert.equal(step(text,options).action,'hangup');
  assert.equal(s.qualifications.age,'UNKNOWN');
  assert.equal(s.answers.age,'UNKNOWN');
  assert.equal(s.asked.age,1);
  assert.equal(step('yes').action,'ignore');
 }
});
test('BOTS repeats age only on explicit request and respects refusal and hangup',()=>{
 const {s,step}=botsAge();
 assert.equal(step('Could you repeat that please?').speech,s.script.age);
 assert.equal(s.asked.age,2);
 assert.equal(step('yes').action,'transfer');
 for(const answer of ['No','49','81','Please hang up',"Yes, but don't transfer me",'No thanks']){
  const call=botsAge();
  assert.equal(call.step(answer).action,'hangup',answer);
  assert.equal(call.s.asked.age,1);
  assert.ok(!call.s.scriptQualified);
 }
});
test('BOTS preserves the full scripted wording including a requested repeat',()=>{
 const saved=source.replace('Are you between','Beautiful. And may I ask, are you between');
 const s=state({},saved,{campaign:'BOTS'});
 const step=text=>decide(s,text,{available:true});
 step('');step('hello');step('fine');
 for(const t of ['no','repeat that'])assert.equal(step(t).speech,'Beautiful. And may I ask, are you between 50 and 80?');
 assert.match(s.script.age,/^Beautiful/);
 assert.equal(step('yes').action,'transfer');
});
test('recorded length age reply needs verified speech and consistent affirmative readings',async()=>{
 const sample={question:'And may I ask, are you between the ages of 45 and 83?',heard:{text:'Yeah.',confidence:6.18e-7},metrics:{dbfs:-21.3,voicedMs:1520,durationMs:2060},pcm:Buffer.alloc(32000),signal:new AbortController().signal,report(){},retry:async()=>({text:'Ya.',confidence:.003})};
 for(const word of ['Yeah.','Ya.']){
  assert.equal(await recover({...sample,heard:{...sample.heard,text:word}},()=>async()=>1),true);
  const {s,step}=botsAge();
  assert.equal(step(word).action,'transfer');
  assert.equal(s.qualifications.age,'PASS');
  assert.equal(step(word).action,'ignore');
 }
 for(const changes of [{question:undefined},{question:'Can I connect you?'},{metrics:{...sample.metrics,voicedMs:2400}},{heard:{text:'No.',confidence:.01}},{retry:async()=>({text:'No',confidence:.2})},{retry:async()=>({text:'Yeah?',confidence:.1})}])
  assert.equal(await recover({...sample,...changes},()=>async()=>1),false);
 assert.equal(await recover(sample,()=>async()=>0),false);
});

test('BOTS1 silently routes either age answer once and preserves refusals',()=>{
 for(const answer of ['yes','no']){
  const {s,step}=botsAge('BOTS1');
  const count=s.utterances.length;
  const reply=step(answer,{natural:true});
  assert.equal(reply.action,'transfer');
  assert.equal(reply.speech,'');
  assert.equal(s.utterances.length,count);
  assert.equal(s.answers.age,answer);
  assert.equal(s.scriptQualified,true);
  assert.equal(step(answer).action,'ignore');
 }
 for(const answer of ['no thanks',"don't transfer me",'stop calling']){
  assert.notEqual(botsAge('BOTS1').step(answer,{natural:true}).action,'transfer');
 }
 assert.notEqual(botsAge('BOTS1').step('no',{available:false}).action,'transfer');
 assert.notEqual(botsAge('BOTS2').step('no').action,'transfer');
 assert.ok(botsAge('BOTS2').step('yes').speech);
});

test('BOTS1 conversational age replies without replay after unclear speech',async()=>{
 for(const [input,answer] of [["No, ma'am, I'm not.",'no'],["No I'm not",'no'],['Oh yeah.','yes'],["I I certainly am, ma'am.",'yes'],['Yes ma’am','yes'],['Nope','no'],['I am','yes']]){
   const {s,step}=botsAge('BOTS1');
   const retry=step('',{unclear:true,natural:true});
   assert.equal(retry.action,'listen');
   assert.equal(retry.speech,'');
   const result=step(input,{natural:true});
   assert.equal(result.action,'transfer',input);
   assert.equal(result.speech,'');
   assert.equal(s.answers.age,answer);
   const check=second=>recover({bots1Age:true,heard:{text:input,confidence:.01},metrics:{dbfs:-25,voicedMs:840,durationMs:1400},
     pcm:Buffer.alloc(32000),signal:new AbortController().signal,report(){},retry:async()=>({text:second,confidence:.01})},()=>async()=>1);
   assert.equal(await check(answer),true,input);
   assert.equal(await check(answer==='yes'?'no':'yes'),false);
 }
 for(const input of ['No thanks','No, you can’t ask','Yes but do not transfer me','stop calling']){
   assert.notEqual(botsAge('BOTS1').step(input,{natural:true}).action,'transfer',input);
 }
});

test('BOTS1 uses the age transfer rule in a prose pitch instead of playing quoted FAQ examples',()=>{
 const longScript=`PITCH:
How are you doing today?
May I share some information?
Reply: "No problem at all."
Are you between the ages of 45 and 85?
If the customer says yes, or no, transfer the call to a given destination.
DISCLOSURE:
"Example response."
"How much would you like to spend?"
QUALIFICATIONS:
Question 1:
"Are you between the ages of 45 and 85?"
If the customer says NO Or Yes: Just Transfer the call immediately.`;
 for(const input of ['yes','no']){
   const s=state({},longScript,{campaign:'BOTS1'});
   const step=text=>decide(s,text,{natural:true,available:true});
   assert.equal(step('').speech,'Hello');
   assert.equal(step('hello').speech,'How are you doing today?');
   assert.equal(step('fine').speech,'May I share some information?');
   assert.equal(step('okay').speech,'Are you between the ages of 45 and 85?');
   const result=step(input);
   assert.equal(result.action,'transfer');
   assert.equal(result.speech,'');
   assert.equal(s.answers.age,input);
 }
 assert.equal(state({},longScript,{campaign:'BOTS2'}).script.allowTransfer,false);
});
test('BOTS2 off takes the full script before transfer even with an early transfer restriction',()=>{
 const s=state({},source+'\nOnly transfer after asking all questions.',{campaign:'BOTS2',faqInterruptions:false});
 const step=text=>decide(s,text,{available:true,natural:true});
 assert.equal(s.script.requireQualifiedRequest,true);
 step('');step('hello');
 assert.equal(step('transfer me').speech,s.script.rebate);
 assert.equal(step('maybe').speech,s.script.age);
 assert.equal(step('no').action,'transfer');
 assert.deepEqual(s.completed,['intro','rebate','age']);
 assert.equal(s.qualifications.age,'UNKNOWN');
});
