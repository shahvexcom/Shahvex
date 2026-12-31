'use strict';
const {norm}=require('./script-plan.cjs');
const {direct}=require('./faq-matching.cjs');
const {reciprocalGreeting}=require('./listening.cjs');
const {isCustomerQuestion}=require('../../gateway/conversation-recovery.cjs');
const {asksAutomation}=require('../../gateway/dialer-qualification.cjs');
const {withdrawsHumanRequest}=require('../../gateway/handoff-intent.cjs');
const {requested}=require('./requested-handoff.cjs');
const cache=new WeakMap();
const clean=s=>s.trim().replace(/^["“]|["”]$/g,'').trim();
const key=s=>norm(s).replace(/^okay$/,'ok').replace(/\bi am\b/g,"i'm").replace(/\bim\b/g,"i'm").replace(/^i'm /,'').replace(/^i /,'');
const lastQuestion=line=>line.split(/(?<=[.!])\s+/).at(-1);
function enrich(plan,pitch){
 const p={...plan,faq:new Map(plan.faq),byId:new Map(plan.byId),questions:new Map(plan.questions)};
 const intro=new Map(),pitchReplies=new Map(),objections=new Map(),groupedFaq=new Set();
 const rows=pitch.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
 let section=intro;
 for(const [i,line] of rows.entries()){
   if(line===plan.steps[1].speech)section=pitchReplies;
   const cond=line.match(/^if (?:(?:a|the) )?customer says[,:]?\s*(.+)/i);
   const reply=rows[i+1]?.match(/^reply(?: to it)?[:,]\s*(.+)/i);
   if(!cond||!reply)continue;
   const answer=clean(reply[1]);
   if(/^no again/i.test(cond[1])){p.decline=answer;continue;}
   const quoted=/^["“]/.test(cond[1]);
   const target=quoted?objections:section;
   for(const word of clean(cond[1]).split(quoted?/\s*\/\s*/:/,/)){
     if(key(word))target.set(key(word),answer);
   }
 }
 const ending=plan.source.split(/^Rebuttals\s*$/im)[1]?.split(/^FAQS\s*$/im)[0]||'';
 for(const m of ending.matchAll(/^["“](.+?)["”]\s*\n["“](.+?)["”]/gm)){
   if(!objections.has(key(m[1])))objections.set(key(m[1]),m[2]);
 }
 const named=label=>ending.match(new RegExp('^'+label+':\\s*["“](.+?)["”]','im'))?.[1];
 p.close=named('Ending line')||p.decline||p.close;
 p.dnc=named('Do-not-call request')||p.dnc;
 const faq=plan.source.split(/^FAQS\s*$/im)[1]?.split(/^QUALIFICATIONS:/im)[0]||'';
 let id=Math.max(0,...p.byId.keys())+1;
 for(const m of faq.matchAll(/^([^"“\n].*?\?)\s*\n\s*["“]([^"”\n]+)["”]/gm)){
   const answer=m[2].trim();
   // A script may group alternate phrasings under one approved answer.
   const variants=m[1].trim().split(/(?<=\?)\s+\/\s+/);
   for(const question of variants){
     if(p.faq.has(norm(question))||/\b(?:i am|i'm) (?:a )?human\b/i.test(answer))continue;
     if(variants.length>1)groupedFaq.add(answer);
     p.faq.set(norm(question),answer);p.questions.set(id,question);p.byId.set(id++,answer);
   }
 }
 p.pitchRules={intro,pitchReplies,objections,groupedFaq};
 const brief=objections.get("don't need it")||objections.get('busy');
 p.continueOffer=brief?.split(/(?<=[.!?])\s+/).find(line=>line.includes('?')&&/seconds|minutes/i.test(line))||
   brief?.match(/seconds|minutes/i)&&brief.replace(/\.\s+Or is there.*$/i,'?');
 p.hearingIntro=p.intro.match(/\b(?:this is|my name is) [^,?.!]+/i)?.[0];
 return p;
}
function cached(plan,build){
 if(!cache.has(plan))cache.set(plan,build(plan));
 return cache.get(plan);
}
function silenceAllowed(plan){
 return Boolean(plan.pitchRules&&plan.allowTransfer&&!plan.explicitConsent&&
   /transfer the call instantly after completing your pitch whether you have customer.s required information or not/i.test(plan.source));
}
function turn(s,text,{silence,available,unclear,approvedFaq},ctx){
 const {say,end,next,ageAnswer,termination}=ctx;
 const p=s.script,q=p.steps[s.position],t=norm(text),k=key(text);
 const {intro,pitchReplies,objections}=p.pitchRules;
 const join=(...parts)=>parts.filter(Boolean).join(' ');
 function route(reason){
   if(!available||!p.allowTransfer||s.consent===false)return end('','transfer_unavailable');
   if(q)s.answers[q.id]=text||'UNKNOWN';
   const target=q?.qualifying?q:p.steps.find(x=>x.qualifying);
   s.qualifications[target.id]='UNKNOWN';
   s.stage='submitting';
   return say('','transfer',reason);
 }
 const pending=()=>q?lastQuestion(q.speech):p.start;
 const answerThen=line=>{
   if(!q||q.id==='intro')return next(line);
   return say(join(line,pending()));
 };
 // A verified first voice is enough to introduce ourselves, never to qualify.
 if(s.qaiser204&&!q&&s.stage==='hello'&&unclear)return next();
 if(silence){
   if(!q){
     s.hearingCheck=true;
     s.position=0;s.stage='intro';s.asked.intro=1;
     const intro=p.hearingIntro?p.hearingIntro[0].toUpperCase()+p.hearingIntro.slice(1)+'.':p.intro.replace(/,?\s*how are you[^?]*\?$/i,'.');
     return say(join(intro,p.check2||s.prompts.check2));
   }
   if(s.hearingCheck&&!s.history.length)return end('','no_response');
   if(!silenceAllowed(p))return end('','no_response');
   return route('script_silence');
 }
 if(!q&&!t&&s.stage==='start'){s.stage='hello';return say(p.start);}
 // The bridge emits unclear only for independently detected speech, not noise.
 if(unclear&&q?.qualifying)return route('qualification_speech');
 if(unclear||(!t&&approvedFaq===undefined))return say(!q?p.start:pending());
 const objection=objections.get(k);
 const decline=/^(?:no|nope|nah|no thanks|no thank you|not interested)$/.test(k);
 if(termination?.kind==='end'&&!objection&&!decline)return end(p.close,'customer_request');
 if(withdrawsHumanRequest(text)||/\b(?:can.t|cannot|don.t) ask\b/.test(t)||/\b(?:do not|don't|never) (?:want (?:a |the )?)?(?:transfer|connect)\b|^no (?:transfer|specialist)/.test(t))return end(p.close,'customer_request');
 if(requested(text)&&available){s.consent=true;s.stage='submitting';return say('','transfer','customer_requested');}
 if(q?.qualifying&&ageAnswer&&s.position===p.steps.length-1&&!isCustomerQuestion(text)){
   s.answers[q.id]=ageAnswer;s.qualifications[q.id]='PASS';
   return next();
 }
 if(q?.qualifying&&!isCustomerQuestion(text)&&!asksAutomation(text)&&
    !/^(?:please )?(?:repeat|say .* again|what did you ask)/.test(t)&&
    !p.faq.has(t)&&!direct(p,text)&&approvedFaq===undefined)return route('qualification_reply');
 const grouped=p.faq.get(t)||direct(p,text)||approvedFaq;
 if(grouped&&p.pitchRules.groupedFaq.has(grouped)){
   if(s.rebutting)return say(join(grouped,lastQuestion(s.utterances.at(-1)?.speech||'')));
   return q?say(join(grouped,pending())):next(grouped);
 }
 if(s.rebutting&&(decline||objection))return route('rebuttal_complete');
 if(objection||decline&&q?.id==='statement1'){
   const line=objection||objections.get('not interested');
   if(!line)return route('rebuttal_complete');
   s.rebutting=true;return say(line);
 }
 if(s.rebutting){s.rebutting=false;return q?say(pending()):next();}
 if(decline&&/^no (?:thanks|thank you)$/.test(t))return route('rebuttal_complete');
 if(asksAutomation(text)||/\b(?:ai|robot|automated|bot|human)\b/.test(t))return q?say(join(s.prompts.identity,pending())):next(s.prompts.identity);
 if(approvedFaq!==undefined)return approvedFaq?answerThen(approvedFaq):route('unmatched_question');
 if(/^(?:please )?(?:repeat|say .* again|what did you ask)/.test(t))return say(q?.speech||p.start);
 const greeting=/^(?:hi|hey|hello|speaking|hello there|hi there)$/.test(t);
 const identity=/\b(?:who (?:are you|is this|is calling)|your name)\b/.test(t);
 if(identity&&!q)return next();
 const social=reciprocalGreeting(text)||/\b(?:how about you|how are you|and you)\b/.test(t);
 const reply=social?[...intro].find(([trigger])=>/\byou\b/.test(trigger))?.[1]:intro.get(k);
 if(reply&&(q?.id==='intro'||!q&&social)){
   if(q)s.answers[q.id]=text;
   return next(s.hearingCheck&&!social?undefined:reply);
 }
 const faq=p.faq.get(t)||direct(p,text);
 if(faq)return answerThen(faq);
 if(!greeting&&(isCustomerQuestion(text)||identity||text.includes('?')&&!decline&&!ageAnswer)&&p.byId.size)
   return say('','faq');
 if(!q)return next();
 if(q.id==='age')return say(q.speech);
 s.answers[q.id]=text;
 return next(q.id==='statement1'?pitchReplies.get(k):undefined);
}
function interruptionReply(plan,text){
 const k=key(text);
 return plan.pitchRules?.objections.get(k)||plan.pitchRules?.intro.get(k);
}
module.exports={enrich,cached,silenceAllowed,turn,interruptionReply};
