'use strict';
const {hasIndependentSpeech,applyPlaybackGain}=require('../media-profile.cjs');
const normalize=text=>text.toLowerCase().replace(/’/g,"'").replace(/[^a-z0-9']+/g,' ').trim();
const canonical=text=>normalize(text).replace(/^how are you right$/,'how are you')
  .replace(/^(hello|hi|hey|no|yeah|yes|okay|ok) \1$/,'$1');
function reciprocalGreeting(value){
  return /^(?:(?:uh|um|oh|well|yeah|yes|hi|hello) )*(?:(?:i'm|i am|im) )?(?:doing |feeling )?(?:good|fine|great|well|okay|ok|pretty good|not bad)(?: thanks| thank you)?(?: and)? (?:how about (?:you|yourself)|what about (?:you|yourself)|how are you(?: doing)?(?: today)?|yourself|you)$/.test(normalize(value));
}
// A clipped self-description can be followed by a complete social question.
// Require a matching second decode. Never extract a yes/no or infer a fact.
function socialQuestion(value){
 const t=normalize(value);
 return /^(?:(?:uh|um|oh|well|hi|hello) )*(?:(?:i'm|im|i am) (?:[a-z]+ ){0,2})?(?:and )?(?:(?:how|what) about (?:you|yourself)|how are you(?: doing)?(?: today)?|how is your day|how's it going)$/.test(t)&&
  !/\b(?:yes|no|not|never|stop|remove|call|hang|transfer|quit|busy|refuse|human|agent|robot|machine|voicemail|cancel|policy|insurance|pay|age)\b/.test(t);
}
// Only compare optional first-person onsets inside two complete social greetings.
function sameGreeting(a,b){
  if(!reciprocalGreeting(a)||!reciprocalGreeting(b))return false;
  const core=t=>normalize(t).replace(/^(?:(?:um|uh|i am|im|i'm) )+/, '');
  return core(a)===core(b);
}
const valid=n=>Number.isFinite(n)&&n>=0&&n<=1;
// Compare only non-action speech after removing optional presence prefixes.
// A presence acknowledgment must never become a standalone "yes".
function topic(text){
  return text.replace(/^(?:(?:yes|yeah|ya) )?i(?: am|'m) still (?:there|here)(?: |$)/,'')
    .replace(/^(?:well|oh well|hello|hi|uh|um) /,'')
    .replace(/^why (?:are you|you are) asking me (?:this question|that|these questions)$/,'why ask')
    .replace(/^what (?:type of )?information (?:do )?you have(?: now)?$/,'information');
}
const directStop=text=>/^(?:please )?(?:hang up(?: (?:the|this) call)?|end (?:the|this) call|disconnect (?:the|this) call)(?: now)?(?: please)?$/.test(text);
// Scale only the recognizer copy. VAD, echo checks and recording use raw PCM.
function recognitionAudio(pcm){
  let peak=0;
  for(let i=0;i<pcm.length;i+=2)peak=Math.max(peak,Math.abs(pcm.readInt16LE(i)));
  if(peak<650||peak>=16384)return pcm;
  return applyPlaybackGain(pcm,Math.min(9,20*Math.log10(16384/peak)));
}
// Unintelligible speech is a separate event. It cannot supply an answer.
// For a turn that began during playback, only consider the portion beyond
// the bridge's 900 ms echo window, never the overlapping samples.
function clarificationAudio(frames,overlap,lastOutputAt){
  if(overlap&&!Number.isFinite(lastOutputAt))return;
  const tail=overlap?frames.filter(f=>f.at>lastOutputAt+900):frames;
  let voiced=0,energy=0;
  for(const f of tail)if(f.voiced){
    voiced+=f.audio.length/16;
    energy+=f.energy;
  }
  if(voiced<450||!(energy/(voiced*8)>=32768**2*10**(-32/10)))return;
  return Buffer.concat(tail.map(f=>f.audio));
}
function ageRangeQuestion(value){
 const t=normalize(value||'');
 return /\b(?:are you|is your age) (?:between|from) (?:the ages of )?\d{1,3} (?:and|to) \d{1,3}(?: years old)?$/.test(t);
}
// Only complete replies to the BOTS1 age question. Never strip refusal clauses.
function ageReply(value){
  const t=canonical(value||'').replace(/^(?:(?:oh|uh|um|well|huh) )+/,'')
    .replace(/\b(?:ma'am|maam|sir)\b/g,'').replace(/\s+/g,' ').trim();
  if(/^(?:(?:yes|yeah|ya|yep|yup)(?: (?:i am|i do|i'm))?|(?:i )?i (?:certainly |sure |definitely )?am|correct|that's right|uh huh)$/.test(t))return 'yes';
  if(/^(?:(?:no|nope|nah)(?: (?:i am not|i'm not|im not|i don't))?|i am not|i'm not|im not)$/.test(t))return 'no';
}
async function recover({heard,metrics,pcm,retry,signal,report,question,bots1Age},create){
  if(!heard?.text||!valid(heard.confidence)||signal.aborted)return false;
  const text=canonical(heard.text);
  const age=/^(?:yes |no )?(?:i am |i'm |my age is )?(?:[1-9]\d?|1[01]\d|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?: (?:one|two|three|four|five|six|seven|eight|nine))?)(?: years old)?$/.test(text);
  // A longer voiced span can include background noise around a short reply.
  // Require an isolated loud tail and matching decodes for age screening.
  const answer=bots1Age&&ageReply(heard.text);
  const rangeReply=answer ? metrics.voicedMs<=2200 : !heard.text.includes('?')&&ageRangeQuestion(question)&&/^(?:yeah|ya|yes|yep)$/.test(text)&&
    metrics.dbfs>=-26&&metrics.voicedMs>=160&&metrics.voicedMs<=2000;
  const short=rangeReply||/^(?:yes i am|no i'm not|yes please|please do|go ahead|hello|hey hello|hi hello|hi|hey|speaking|(?:how|what) about (?:you|yourself)|how are you(?: doing)?(?: today)?|sure|yes|no|okay|ok|yeah|nope|yep)$/.test(text);
  const wellbeing=/^(?:(?:oh|uh|um|well|yeah|yes) )*(?:(?:i am|i'm|im) )?(?:good|great|fine|doing well|pretty good)(?: thank you| thanks)?(?: and)?(?: how about you| what about you| how are you| you)?$/.test(text);
  const conversational=/^(?:(?:uh|um|yeah) )?(?:(?:i'm |i am )?(?:good|fine|great|doing well|pretty good)(?: and)?(?: how about you| how are you| you)?|(?:hello |hi )?(?:who are you|who is this|who you are)|why (?:you are|are you) asking me that|(?:yes )?i am still there why are you calling me|anyone (?:is )?there|can you hear me|(?:why are you not speaking with me )?why are you calling(?: me)?|what is this (?:call )?about)$/.test(text);
  const inquiry=/^(?:why ask|information|who (?:is this|are you)|why are you calling(?: me)?)$/.test(topic(text));
  const listening=/^(?:hey |hello )?(?:don't you listen(?: to)? me|are you listening(?: to me)?|can you hear me)$/.test(text);
  const present=/^(?:(?:yes|yeah|ya) )?i(?: am|'m) still (?:there|here)$/.test(text);
  const stop=directStop(text);
  const handoff=metrics.dbfs>=-24&&metrics.voicedMs>=450&&text.split(' ').length>=3&&
    require('./requested-handoff.cjs').requested(heard.text);
  if(!socialQuestion(text)&&!reciprocalGreeting(text)&&!wellbeing&&!age&&!listening&&!short&&!conversational&&!inquiry&&!present&&!stop&&!handoff)return false;
  if(stop&&(metrics.dbfs < -24 ||metrics.voicedMs<450))return false;
  if(!Number.isFinite(metrics.dbfs)||metrics.dbfs < -32 || metrics.voicedMs<(short?120:320)||metrics.durationMs>(inquiry?7500:4500))return false;
  // Long, noisy spans cannot be rescued as isolated yes/no answers.
  if(short&&!rangeReply&&metrics.voicedMs>1500&&!/hello|how are you/.test(text))return false;
  if(!await hasIndependentSpeech(pcm,create())||signal.aborted)return false;
  if(rangeReply&&metrics.voicedMs>1500){
    const tail=pcm.subarray(-16000);
    if(!await hasIndependentSpeech(tail,create())||signal.aborted)return false;
  }
  let second=await retry(250);
  // Some short words disappear under 500 ms of padding. Never override
  // conflicting words, and keep the independent speech check above.
  if(short&&!signal.aborted&&second&&!second.text?.trim())second=await retry(100);
  if(handoff&&(!second?.text||canonical(second.text)!==text))return false;
  if(rangeReply){
    if(answer){
      if(signal.aborted||!valid(second?.confidence)||ageReply(second.text)!==answer)return false;
    }else if(signal.aborted||!valid(second?.confidence)||second.text?.includes('?')||!/^(?:yes|yeah|ya|yep)$/.test(normalize(second.text||'')))return false;
    report('confirmed',{retryConfidence:second.confidence,officeConsensus:true});
    return true;
  }
  const sameTopic=inquiry&&second?.text&&topic(canonical(second.text))===topic(text);
  if(signal.aborted||!valid(second?.confidence)||!second.text||!sameTopic&&!sameGreeting(text,second.text)&&
    canonical(second.text).replace(/\b(?:uh|um) /g,"")!==text.replace(/\b(?:uh|um) /g,"")){report('office_disagreement');return false;}
  report('confirmed',{retryConfidence:second.confidence,officeConsensus:true});
  return true;
}
// Parakeet accepts complete WAVs. Probe only during a pause. A probe
// never authorizes speech or an action; it can shorten the listening window.
function endpoint(voiceMs,preview){
  if(voiceMs>900)return 400;
  return /^(hello|hi|hey|yes|yeah|speaking|how are you|no|okay|ok|sure)$/.test(normalize(preview||''))?260:340;
}
function declinesConversation(value){
 const t=canonical(value||'');
 if(/^(?:are you|what if|do you|why|how|can you tell me)\b/.test(t))return false;
 if(/\b(?:he|she|they|someone|i) (?:said|asked|told|heard)\b/.test(t))return false;
 return /\b(?:mind (?:your|ur|yo) (?:own )?(?:damn )?(?:business|bizness)|none of (?:your|ur) (?:damn )?(?:business|concern)|not (?:any of )?your business|leave me alone|go away|lose my number|wrong number|not interested|(?:don't|dont|do not) (?:want (?:it|this|anything|to (?:talk|speak|continue|answer|discuss))|call back|bother me)|(?:won't|will not|refuse to|rather not) (?:answer|tell you|share|discuss)|(?:stop|quit) (?:asking|bothering me)|(?:that's|that is) (?:private|personal) information)\b/.test(t)||
 /^(?:no )?(?:thanks but no thanks|no thanks|no thank you|not for me|i'm good thanks|please stop|hang up|end the call|disconnect)(?: please)?$/.test(t);
}
module.exports={declinesConversation,ageReply,socialQuestion,sameGreeting,recognitionAudio,clarificationAudio,reciprocalGreeting,recover,endpoint,directStop};
