'use strict';
const {createHash}=require('node:crypto');
const norm=value=>String(value??'').toLowerCase().replace(/’/g,"'").replace(/[^\p{L}\p{N}']+/gu,' ').trim();
const quotes=line=>Array.from(line.matchAll(/["“]([^"”\n]+)["”]/g),m=>m[1].trim());
const literal=value=>quotes(value)[0]||value.trim();
const cache=new Map();
const aliases={
 greeting:'start',opening:'start','opening line':'start','on connection':'start',start:'start',
 'on greeting':'intro','greeting reply':'intro',introduction:'intro',intro:'intro',
 'transfer announcement':'transfer',transfer:'transfer','transfer consent':'consent','consent prompt':'consent',
 'transfer failure':'failure','transfer unavailable':'failure','transfer declined':'decline','if the customer declines':'decline',
 closing:'close','closing line':'close',hangup:'close','hangup line':'close','on hangup':'close',
 abuse:'abuse',dnc:'dnc','do not call':'dnc','on abuse':'abuse','on dnc':'dnc',
 'silence 1':'check1','silence 2':'check2','silence closing':'timeout','busy':'busy','ai disclosure':'identity',
 'on repeat greeting':'presence','on confusion':'confusion','fallback':'fallback','purpose':'purpose'
};
function compile(source,scope=''){
 const revision=createHash('sha256').update(source).digest('hex');
 const key=JSON.stringify([scope,revision]);
 if(cache.has(key))return cache.get(key);
 const p={source,revision,steps:[],faq:new Map(),byId:new Map(),questions:new Map(),rules:new Map(),notes:[],waits:[15,6,5]};
 p.requireQualifiedRequest=/\b(?:only transfer (?:after|if)|transfer only (?:after|if)|do not transfer until|never transfer (?:before|unless)|require qualification before (?:a )?transfer)\b/i.test(source);
 p.resumeQuestion=/\b(?:include|repeat|resume|return to) (?:the )?(?:next )?(?:pending|unanswered|current) (?:pitch )?question\b/i.test(source);
 const prose=require('./prose.cjs').prose;
 const hasDialogue=/^if you say\b/im.test(source);
 const hasFaq=/^(?:FAQS?|Q(?:uestion)?\s*\d*\s*:|\d+[.)])/im.test(source);
 const lines=source.split(/\r?\n/).map(l=>l.replace(/\*\*/g,'').trim()).filter(Boolean).flatMap(raw=>{
   if(/^(?:if you say|\d+[.)]|[QqAa]:|[“"])/i.test(raw))return [raw];
   if(/^(?:opening|start|greeting|introduction|transfer|closing|qualification|question|on greeting|ask|step)\s*:/i.test(raw))return [raw];
   if((hasDialogue||hasFaq)&&/^(?:what|which|is|do|can|would|are|when|where|how|have|will)\b/i.test(raw))return [raw];
   if(/^(?:silence|follow[- ]?up|fallback|if .*\b(?:silent|silence|no response)|after .*\bsilence)\b/i.test(raw))return [raw];
   const instructions=prose(raw);
   if(!instructions.length)return [raw];
   if(hasDialogue)return [raw,...instructions.filter(line=>line.startsWith('If caller says'))];
   return instructions;
 });
 const ids=new Set();
 function step(id,speech,qualifying=false,pass='',limit=2){
   if(!speech||ids.has(id)||Object.hasOwn(Object.prototype,id)||["start","hello","submitting","ended","consent"].includes(id))throw Error('Missing or duplicate campaign step: '+id);
   ids.add(id);
   const range=/\b(?:between|from)\s+(?:the ages of )?(\d+)\s+(?:and|to)\s+(\d+)\b/i.exec(speech);
   p.steps.push({id,speech,qualifying,pass:pass.toLowerCase(),limit:qualifying?limit:1,
     range:range&&[Number(range[1]),Number(range[2])]});
 }
 let section='',pending='',index=0;
 function addFaq(id,question,answer){
   // Model-selected replies are informational only.
   if(!answer||/\b(?:transfer|connect you|human|real person|guarantee|hang up|social security|password|i am not an ai)\b|\$\d|\d\$/i.test(answer))return;
   p.faq.set(norm(question),answer);
   p.byId.set(id,answer);
   p.questions.set(id,question);
 }
 for(let i=0;i<lines.length;i++){
   const raw=lines[i];
   const line=raw.replace(/^(?:note|mandatory|instruction|important|special handling|transfer rules|hangup rules)\s*:\s*/i,'');
   if(line!==raw||/^(?:do not|never|if |always|●|[-•] )/i.test(raw))p.notes.push(raw);
   if(/^(?:faqs?|questions|qualification|pitch|transfer|hangup|fallback|instructions|restrictions|notes):?$/i.test(line)){
     section=norm(line);continue;
   }
   const time=/^silence(?: timers)?\s*:\s*(\d+)\s*[/,]\s*(\d+)\s*[/,]\s*(\d+)$/i.exec(line);
   if(time&&time.slice(1).every(x=>+x>0&&+x<=600)){p.waits=time.slice(1).map(Number);continue;}
   const follow=/^(?:silence|follow[- ]?up)\s*(1|2|3|closing)\s*:\s*(.+)$/i.exec(line);
   if(follow){
     const timed=/^(?:after\s+)?(\d+)\s*(?:seconds?|s)\s*[:, -]+\s*(.+)$/i.exec(follow[2]);
     const n=Number(follow[1])||3;
     if(timed&&+timed[1]>0&&+timed[1]<=600)p.waits[n-1]=+timed[1];
     const instruction=timed?.[2]||follow[2];
     p[n===3?'timeout':'check'+n]=/^(?:(?:stay|remain) silent|say nothing|wait|hang up|disconnect|end the call)[.!]?$/i.test(instruction)?'':literal(instruction);
     continue;
   }
   if(/\b(?:silence|silent|no response|does not respond)\b/i.test(line)&&quotes(line).length&&/\b(?:say|ask|follow up)\b/i.test(line)){
     const n=/\b(?:hang up|end the call|disconnect)\b/i.test(line)?3:p.check1?2:1;
     const seconds=line.match(/\b(\d+)\s*seconds?\b/i)?.[1];
     if(+seconds>0&&+seconds<=600)p.waits[n-1]=+seconds;
     p[n===3?'timeout':'check'+n]=quotes(line).at(-1);continue;
   }
   const rule=/^(?:if|when|on)\s+(?:the )?(?:caller|customer)\s+(?:says|asks|replies)\s*["“]([^"”]+)["”].*?\b(?:say|reply|respond|answer)\b[^"“]*["“]([^"”]+)["”]/i.exec(line);
   if(rule){
     if(/^(hello|hi|hey)$/.test(norm(rule[1]))&&!p.intro){
       p.intro=rule[2];step('intro',p.intro);
     }else if(/\basks\b/i.test(line)||rule[1].endsWith('?')){
       addFaq(++index,rule[1],rule[2]);
     }else p.rules.set(norm(rule[1]),rule[2]);
     continue;
   }
   // A dialogue paragraph can contain several ordered, quoted turns.
   if(/^if you say\b/i.test(line)){
     const spoken=quotes(line);
     p.start=spoken[0];
     const turns=Array.from(line.matchAll(/["“]([^"”\n]+)["”]/g)).slice(1)
       .filter(m=>m[1].trim().endsWith('?')||/\bsays?[, :]*$/i.test(line.slice(0,m.index))&&/^\s*wait for/i.test(line.slice(m.index+m[0].length)))
       .map(m=>m[1].trim());
     if(turns.length){
       p.intro=turns.shift();
       step('intro',p.intro);
       const policy=source.match(/^qualification:\s*([\s\S]*?)(?:\n\s*\n|(?![\s\S]))/im)?.[1]||'';
       const names=Array.from(policy.matchAll(/(?:the |to the )([a-z]+) question/gi),m=>m[1].toLowerCase());
       for(const [n,speech] of turns.entries()){
         if(!speech.endsWith('?')){step('statement'+(n+1),speech);continue;}
         const linked=names.find(name=>speech.toLowerCase().includes(name));
         const label=(/between (?:the ages of )?\d+ and \d+/i.test(speech)&&policy.match(/the (\w+) answer is/i)?.[1])||linked||(/between \d+ and \d+/i.test(speech)?source.match(/the (\w+) answer is/i)?.[1]:speech.match(/\b(?:get|have|receive) an? (\w+)\?/i)?.[1])||'step'+(n+1);
         const id=ids.has(label)?'step'+(n+1):label;
         const range=/between (?:the ages of )?\d+ and \d+/i.test(speech);
         const gate=new RegExp('(?:'+id+' answer is|answers) (yes|no)[^\\n]*?(?:transfer|connect)','i').exec(policy);
         step(id,speech,Boolean(policy||range||/qualif|answer is/i.test(source)),gate?.[1]||(range&&/answer is no, follow hangup/i.test(source)?'yes':''));
       }
     }
     continue;
   }
   if(/^if the customer answers yes\b.*\bthen transfer/i.test(line))p.qualifiedTransfer=quotes(line)[0];
   if(/^if .*\bthen hang up/i.test(line)&&quotes(line).length)p.close=quotes(line)[0];
   const faq=/^(?:Q(?:uestion)?\s*\d*\s*:|(\d+)[.)])\s*(.+)$/i.exec(line);
   if(faq&&lines[i+1]&&/^(?:["“]|A(?:nswer)?\s*:)/i.test(lines[i+1])){
     const a=literal(lines[++i].replace(/^A(?:nswer)?\s*:\s*/i,''));
     const requested=Number(faq[1]||line.match(/^Q(?:uestion)?\s*(\d+)/i)?.[1]);
     const id=requested&&!p.byId.has(requested)?requested:++index;
     index=Math.max(index,id);
     addFaq(id,faq[2],a);
     continue;
   }
   const q=/^(?:(ordinary|qualifying|qualification|required|screening)\s+)?(?:question|ask|step|qualifier|qualification)\s*([\w-]*)\s*(?:\[(yes|no|any|[^\]]+)\])?\s*:\s*(.+)$/i.exec(line);
   if(q){
     const id=q[2]||'step'+(p.steps.length+1);
     const qualifying=Boolean(q[3]||q[1]&&q[1].toLowerCase()!=='ordinary'||/^qualif/i.test(line));
     const condition=/\s*\[if ([\w-]+)=(.+?)\]\s*$/i.exec(q[4]);
     const spoken=q[4].replace(/\s*\[if [^\]]+\]\s*$/i,'').replace(/\s*\[once only\]$/i,'');
     step(id,literal(spoken),qualifying,q[3]||'',/\bonce only\b/i.test(q[4])?1:2);
     if(condition)p.steps.at(-1).when={id:condition[1],value:norm(condition[2])};
     continue;
   }
   const field=/^([^:]{1,48}):\s*(.+)$/.exec(line);
   const name=field&&aliases[norm(field[1])];
   if(name){
     if(!quotes(field[2]).length&&/^(?:customer requests|if the customer|when the customer|do not|never)\b/i.test(field[2]))continue;
     if(name==='close'&&/^if /i.test(field[2]))continue;
     p[name]=literal(field[2]);
     if(name==='intro')step('intro',p.intro);
     continue;
   }
   if(/^if\b/i.test(line)&&quotes(line).length){
     if(/\b(?:greet|greets|greeting|says hello)\b/i.test(line)&&!p.intro){p.intro=quotes(line).at(-1);step('intro',p.intro);}
     if(/\b(?:transfer|connect)\b/i.test(line)&&/then transfer/i.test(line))p.transfer??=quotes(line).at(-1);
   }
   if(/^(?:on connection,?\s*)?(?:start (?:by saying|with)|greet with|say only)\b/i.test(line)&&quotes(line).length)p.start=quotes(line)[0];
   if(/^(?:ask|then ask|next ask)\b/i.test(line)&&quotes(line).length)step('step'+(p.steps.length+1),quotes(line)[0],section==='qualification');
   if(['questions','qualification','pitch'].includes(section)&&/^(?:\d+[.)]|[-•])\s+/.test(line)&&line.endsWith('?')&&!/^[-•] (?:if|never|always)/i.test(line))
     step('step'+(p.steps.length+1),literal(line.replace(/^(?:\d+[.)]|[-•])\s+/,'')),section==='qualification');
   if(/^(?:transfer|hangup|fallback)$/.test(section)&&/^["“]/.test(line))p[section==='hangup'?'close':section]??=literal(line);
 }
 require('./section-dialogue.cjs').sectionDialogue(p,step,addFaq);
 if(!p.start&&!p.steps.length){
   // Unlabelled dialogue is executable only when it is explicitly spoken.
   for(const line of lines){
     if(!/^(?:(?:agent|assistant|rep)\s*:\s*|["“])/i.test(line))continue;
     const speech=literal(line.replace(/^(?:agent|assistant|rep)\s*:\s*/i,''));
     if(!speech.endsWith('?')&&!p.steps.length&&!p.start)p.start=speech;
     else if(speech.endsWith('?'))step('turn'+(p.steps.length+1),speech);
     else if(p.steps.length&&!p.close)p.close=speech;
   }
 }
 if(!p.start&&!p.steps.length)throw Error('No identifiable spoken campaign opening or questions');
 for(const q of p.steps){
   if(['age','rebate'].includes(q.id))p[q.id]=q.speech;
   if(q.qualifying&&/^(?:never repeat qualifying questions|ask each qualification only once)/im.test(source))q.limit=1;
 }
 p.silentAbuse=/^.*(?:abuse|abusive|harassment).*without (?:a |any )?closing line/im.test(source);
 if(p.start?.endsWith('?')&&!p.waitForCaller){
   p.steps.unshift({id:'openingQuestion',speech:p.start,qualifying:false,limit:1});
   p.start='';
 }
 p.close??=p.decline||'';
 p.qualifiedTransfer??=p.transfer;
 p.allowTransfer=Boolean(p.transfer)&&!/\b(?:never transfer calls|do not transfer calls|transfers? disabled|do not transfer anyone|never transfer anyone)\b/i.test(source);
 p.waitForCaller=p.start==='wait for caller'||/^(?:start|opening|first speaker):\s*(?:wait for (?:the )?(?:caller|customer)|customer|caller)$/im.test(source);
 if(p.waitForCaller)p.start='';
 if(cache.size>=32)cache.delete(cache.keys().next().value);
 cache.set(key,p);
 return p;
}
module.exports={compile,norm};
