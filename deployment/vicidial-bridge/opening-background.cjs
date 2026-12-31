'use strict';
// Ignore unmistakable broadcast fragments only during the unanswered opening.
// Never treat media as an instruction to hang up or reset the silence clock.
function openingBackground(value){
 const t=String(value||'').toLowerCase().replace(/[’‘]/g,"'").replace(/[^a-z0-9' ]+/g,' ').replace(/\s+/g,' ').trim();
 if(!t||/\b(?:hello|hey|hi|yes|yeah|no|stop|hang up|who is|who's|speaking|can hear|hear you|calling me|don't call|do not call|take me off|remove me|not interested|what is this)\b/.test(t))return;
 if(/^(?:(?:background |soft |loud |instrumental )?(?:music|static|noise|silence|inaudible|unintelligible|applause|laughter|crosstalk|indistinct chatter)(?: playing| continues| fades)? ?)+$/.test(t))return 'opening_noise';
 if(/\b(?:we'll be right back after|we will be right back after|stay tuned for more|after (?:this|the) commercial break|closed captioning (?:provided|sponsored) by|previously on|coming up next on|back to (?:our|your) regularly scheduled|thanks for watching|thank you for watching|like and subscribe|this program is (?:sponsored|brought to you) by)\b/.test(t))return 'opening_broadcast';
}
module.exports={openingBackground};
