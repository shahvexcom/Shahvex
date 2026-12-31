'use strict';
const {norm}=require('./script-plan.cjs');
const {direct}=require('./faq-matching.cjs');
const calls=new WeakMap();
const split=line=>line?.trim().split(/(?<=[.!?])\s+/).filter(Boolean)||[];
const key=line=>norm(line).replace(/'/g,'').replace(/^(?:well|so|now|okay|ok) /,'');
function repeatRequest(text){
 return /^(?:please )?(?:(?:can|could|would|will) you (?:please )?)?(?:repeat(?: (?:that|it|yourself|the (?:last )?(?:question|answer)))?|say (?:that|it) again|what did you (?:say|ask)|one more time)(?: please)?$/.test(norm(text));
}
function prepare(s){
 const p=s.script;
 const lines=[s.linear&&s.campaign==='BOTS2'&&s.prompts.check2,s.campaign==='BOTS1'&&'I am Lauren from the Final Expense Team.',p.start,p.intro,p.purpose,p.identity,p.consent,p.fallback,p.confusion,p.busy,p.failure,
  p.clarification,p.transition,p.presence,p.check1,p.check2,p.hearingIntro,p.continueOffer,...p.steps.flatMap(q=>[q.prefix,q.speech,...(q.branches||[]).map(b=>b.response)]),
  ...p.byId.values(),...p.rules.values(),...p.faq.values()];
 for(const group of Object.values(p.pitchRules||{}))if(group instanceof Map)lines.push(...group.values());
 for(const line of p.source.split(/\r?\n/)){
  const fact=/^\s*(?:fact|answer|information|rebuttal|objection response)\s*:\s*(.+)$/i.exec(line);
  if(fact)lines.push(fact[1].trim());
 }
 const allowed=new Map();
 for(const line of lines)if(typeof line==='string')for(const part of split(line))allowed.set(norm(part),part);
 const state={allowed,seen:new Set(),last:''};
 calls.set(s,state);
 return state;
}
function filter(s,text,speech,selected){
 const state=calls.get(s)||prepare(s);
 if(!s.linear&&repeatRequest(text))return state.last;
 const p=s.script,t=norm(text);
 const requested=selected||p.faq.get(t)||(t&&direct(p,text))||
  (/^(who|what|how|where|why|when|can|could|is|are|does|do) /.test(t)?p.rules.get(t):undefined);
 const again=new Set(s.linear?[]:split(requested||'').map(key));
 const output=[],current=new Set();
 for(const part of split(speech)){
  const approved=state.allowed.get(norm(part));
  if(!approved)continue;
  const id=key(approved);
  // A question may also occur as the tail of an earlier pitch.
  const heard=state.seen.has(id)||id.includes(' ')&&[...state.seen].some(old=>(' '+old+' ').includes(' '+id+' '));
  if(!id||current.has(id)||heard&&!again.has(id))continue;
  current.add(id);
  state.seen.add(id);
  output.push(approved);
 }
 if(output.length)state.last=output.join(' ');
 return output.join(' ');
}
module.exports={filter,repeatRequest};
