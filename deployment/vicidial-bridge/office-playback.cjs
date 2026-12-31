'use strict';
// Recording/monitor only. Recognition always receives the original packet immediately.
function takeInput(c,now,flush=false){
  const data=c.captureInput;
  if(!data.length){c.inputPrimed=false;return data;}
  // Accumulate 60 ms of headroom after startup or starvation, then drain at
  // the original 8 kHz. Never space individual short packets with zeroes.
  if(!flush&&c.mediaPolicy?.officeBots&&now-c.lastInputAt<80&&
     data.length<(c.inputPrimed?320:1280))return Buffer.alloc(0);
  c.inputPrimed=true;
  c.captureInput=data.subarray(Math.min(320,data.length));
  return data.subarray(0,320);
}
function savePlayback(c){
  if(!c.mediaPolicy?.officeBots||!c.mediaPolicy.faqInterruptions||c.handoffAnnouncement||
     c.endAfterPlayback||c.playbackReported)return;
  const played=c.turnWrittenBytes||0;
  const frames=c.synthesisDone?c.queue.slice():[];
  if(c.synthesisDone&&!frames.length)return;
  return {frames,playedMs:Math.floor(played/16),text:c.turnText};
}
function restorePlayback(c,prior){
  if(!prior?.frames.length||c.handoffAnnouncement||c.endAfterPlayback||c.ending)return;
  if(c.queue.length||c.turnWrittenBytes)c.queue.push(...Array.from({length:8},()=>Buffer.alloc(320)));
  c.queue.push(...prior.frames);
  c.turnText=[c.turnText,prior.text].filter(Boolean).join(' ');
}
module.exports={takeInput,savePlayback,restorePlayback};
