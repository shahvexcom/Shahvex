'use strict';
const {hasIndependentSpeech}=require('../media-profile.cjs');
const normalize=text=>text.toLowerCase().replace(/’/g,"'").replace(/[^a-z0-9']+/g,' ').trim();
const canonical=text=>normalize(text).replace(/^how are you right$/,'how are you')
  .replace(/^(hello|hi|hey|no|yeah|yes|okay|ok) \1$/,'$1');
function reciprocalGreeting(value){
  return /^(?:(?:uh|um|oh|well|yeah|yes|hi|hello) )*(?:(?:i'm|i am|im) )?(?:doing |feeling )?(?:good|fine|great|well|okay|ok|pretty good|not bad)(?: thanks| thank you)?(?: and)? (?:how about (?:you|yourself)|what about (?:you|yourself)|how are you(?: doing)?(?: today)?|yourself|you)$/.test(normalize(value));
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
async function recover({heard,metrics,pcm,retry,signal,report},create){
  if(!heard?.text||!valid(heard.confidence)||signal.aborted)return false;
  const text=canonical(heard.text);
  const age=/^(?:yes |no )?(?:i am |i'm |my age is )?(?:[1-9]\d?|1[01]\d|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?: (?:one|two|three|four|five|six|seven|eight|nine))?)(?: years old)?$/.test(text);
  const short=/^(?:yes i am|no i'm not|yes please|please do|go ahead|hello|hey hello|hi hello|hi|hey|speaking|how are you|sure|yes|no|okay|ok|yeah|nope|yep)$/.test(text);
  const wellbeing=/^(?:(?:oh|uh|um|well|yeah|yes) )*(?:(?:i am|i'm|im) )?(?:good|great|fine|doing well|pretty good)(?: thank you| thanks)?(?: and)?(?: how about you| what about you| how are you| you)?$/.test(text);
  const conversational=/^(?:(?:uh|um|yeah) )?(?:(?:i'm |i am )?(?:good|fine|great|doing well|pretty good)(?: and)?(?: how about you| how are you| you)?|(?:hello |hi )?(?:who are you|who is this|who you are)|why (?:you are|are you) asking me that|(?:yes )?i am still there why are you calling me|anyone (?:is )?there|can you hear me|(?:why are you not speaking with me )?why are you calling(?: me)?|what is this (?:call )?about)$/.test(text);
  const inquiry=/^(?:why ask|information|who (?:is this|are you)|why are you calling(?: me)?)$/.test(topic(text));
  const listening=/^(?:hey |hello )?(?:don't you listen(?: to)? me|are you listening(?: to me)?|can you hear me)$/.test(text);
  const present=/^(?:(?:yes|yeah|ya) )?i(?: am|'m) still (?:there|here)$/.test(text);
  const stop=directStop(text);
  if(!reciprocalGreeting(text)&&!wellbeing&&!age&&!listening&&!short&&!conversational&&!inquiry&&!present&&!stop)return false;
  if(stop&&(metrics.dbfs < -24 ||metrics.voicedMs<450))return false;
  if(metrics.dbfs < -32 || metrics.voicedMs<(short?120:320)||metrics.durationMs>(inquiry?7500:4500))return false;
  if(!await hasIndependentSpeech(pcm,create())||signal.aborted)return false;
  let second=await retry(250);
  // Some short words disappear under 500 ms of padding. Never override
  // conflicting words, and keep the independent speech check above.
  if(short&&!signal.aborted&&second&&!second.text?.trim())second=await retry(100);
  const sameTopic=inquiry&&second?.text&&topic(canonical(second.text))===topic(text);
  if(signal.aborted||!valid(second?.confidence)||!second.text||!sameTopic&&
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
module.exports={reciprocalGreeting,recover,endpoint,directStop};
