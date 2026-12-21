'use strict';
const {norm}=require('./script-plan.cjs');
const indexes=new WeakMap();

// Strip conversational wrappers, retaining negation, numbers and qualifiers.
function question(text){
 return norm(text).replace(/^(?:(?:sorry|wait|hold on|excuse me|hey|hi|okay|ok|well|so|but|and|please) )+/,'')
   .replace(/^(?:(?:could|can|would) you (?:please )?(?:tell me|explain)|i (?:want to know|was wondering)|may i ask) /,'')
   .replace(/ please$/,'')
   .replace(/^(why|what|where|when|how) you (are|do|did|can|will) /,'$1 $2 you ')
   .replace(/^(why|what|where|when|how) you're /,'$1 are you ');
}
function inquiry(text){
 return /^(?:what|why|which|who|where|when|how|whose|explain|tell me about|help me understand)\b/.test(question(text));
}
function terms(text){
 return new Set(question(text).split(' ').map(w=>w.replace(/^(\w{4,})s$/,'$1').replace(/^(\w{4,})ing$/,'$1')).filter(Boolean));
}
function index(plan){
 if(indexes.has(plan))return indexes.get(plan);
 const exact=new Map(),counts=new Map(),rows=[];
 for(const [id,topic] of plan.questions){
   const answer=plan.byId.get(id),key=question(topic);
   if(!key||!answer)continue;
   if(!exact.has(key))exact.set(key,answer);
   else if(exact.get(key)!==answer)exact.set(key,null);
   const words=terms(topic);
   for(const w of words)counts.set(w,(counts.get(w)||0)+1);
   rows.push({topic,answer,words});
 }
 const data={exact,rows,counts};
 indexes.set(plan,data);
 return data;
}
function direct(plan,text){
 return inquiry(text)&&index(plan).exact.get(question(text))||undefined;
}
function shortlist(plan,text){
 const {rows,counts}=index(plan),query=terms(text);
 const weights=new Map([...query].map(w=>[w,Math.log(1+rows.length/(counts.get(w)||1))]));
 return rows.map(({topic,answer,words})=>{
   let score=0;
   for(const w of words)score+=weights.get(w)||0;
   return {topic,answer,score:score/Math.sqrt(words.size)};
 }).sort((a,b)=>b.score-a.score).slice(0,24);
}
module.exports={direct,inquiry,shortlist};
