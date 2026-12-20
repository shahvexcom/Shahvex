'use strict';
// Segment instructions outside quotations. Keep the original source for revision
// identity and FAQ selection. Never synthesize a business answer from a note.
function prose(source){
 const result=[];
 const sentences=[];
 let chunk='',quotedText=false;
 for(const ch of source.replace(/\*\*/g,'')){
   if(ch==='“'||ch==='"'||ch==='”')quotedText=!quotedText;
   chunk+=ch;
   if(ch==='\n'||!quotedText&&(/[.!?;]/.test(ch)||/["”]$/.test(ch)&&/[.?!]["”]$/.test(chunk))){
     sentences.push(chunk);chunk='';quotedText=false;
   }
 }
 if(chunk)sentences.push(chunk);
 for(const sentence of sentences){
   const line=sentence.trim().replace(/^[-●•]+\s*/,'').replace(/^(?:(?:important|note|remember|instruction|please|also|then|next|finally|first|after that|special handling)\b[:, ]+)+/i,'');
   const quoted=[...line.matchAll(/["“]([^"”\n]+)["”]/g)].map(m=>m[1]);
   const verbatim=line.match(/^(?:start (?:by saying|with)|open with|ask(?: them| the caller| the customer)?|say goodbye with|end the call with|close with)[,: ]+(.+)$/i)?.[1];
   const text=quoted.at(-1)||(/^(?:what|which|is|do|can|would|are|when|where|how|have|will)\b.+\?$/i.test(verbatim||'')||!/^ask/i.test(line)?verbatim:'');
   if(/^(?:wait for (?:the )?(?:customer|caller) to (?:speak|greet)|let (?:the )?(?:customer|caller) speak first)/i.test(line))result.push('Opening: wait for caller');
   if(!text){
     const indirect=/^(?:ask|find out)(?: the (?:caller|customer)| them)? (?:whether|if) (they (?:are|have|can|would|will|do)|they're) (.+?)[.?!]?$/i.exec(line);
     if(indirect){
       let verb=indirect[1].toLowerCase().replace("they're","they are").split(" ")[1];
       if(verb==='have')indirect[2]='have '+indirect[2],verb='do';
       result.push('Question: "'+verb[0].toUpperCase()+verb.slice(1)+' you '+indirect[2].replace(/\btheir\b/gi,'your')+'?"');
     }else if(/^(?:what|which|is|do|can|would|are|when|where|how|have|will)\b.+\?$/i.test(line))result.push('Question: "'+line+'"');
     continue;
   }
   let label;
   if(/^(?:when|if|once) (?:the )?(?:customer|caller|they) (?:greets?|says? hello|answers? the phone)/i.test(line))label='On greeting';
   else if(/^(?:when|if) (?:the )?(?:customer|caller|they) (?:asks?|says?|replies?)/i.test(line)&&quoted.length===2){
     result.push('If caller says "'+quoted[0]+'" say "'+text+'"');continue;
   }
   else if(/^(?:if|when).*\b(?:hang up|disconnect|end the call|goodbye)\b/i.test(line))label='Closing';
   else if(/^(?:if|when).*\b(?:insults?|abusive|abuse)\b/i.test(line))label='Abuse';
   else if(/^(?:before (?:you )?(?:connect|transfer)|announce the transfer|transfer (?:by|with))/i.test(line))label='Transfer announcement';
   else if(/^(?:ask|request).*\b(?:permission|consent)\b.*\b(?:transfer|connect)\b/i.test(line))label='Transfer consent';
   else if(/^(?:start|open|begin|greet|welcome|say hello|on connection)\b/i.test(line))label='Opening';
   else if(/^(?:introduce yourself|introduce the agent)\b/i.test(line))label='Introduction';
   else if(/^(?:close|finish|end the call|sign off|say goodbye)\b/i.test(line))label='Closing';
   else if(/^(?:ask|check|confirm|to qualify|for qualification|screen|find out)\b/i.test(line)){
     const required=/\b(?:qualify|qualifying|qualification|screen|required|must answer)\b/i.test(line);
     label=required?'Qualifying question ['+(/\b(?:must answer|requires? a|only if) no\b/i.test(line)?'no':/\b(?:must answer|requires? a|only if) yes\b/i.test(line)?'yes':'any')+']':'Question';
   }
   if(label)result.push(label+': "'+text+'"');
 }
 return result;
}
module.exports={prose};
