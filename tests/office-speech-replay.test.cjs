const test=require('node:test'),assert=require('node:assert/strict');
const {recognitionAudio,clarificationAudio,recover}=require('../qaiser-gateway/office/listening.cjs');
const {suppressNoise}=require('../deployment/vicidial-bridge/input-speech.cjs');
function frames(level,n,start=0){
 const raw=Buffer.alloc(320);
 for(let i=0;i<160;i++)raw.writeInt16LE(i%2?level:-level,i*2);
 return Array.from({length:n},(_,i)=>({...suppressNoise(raw,{gateDbfs:-34}),at:start+20*i}));
}
test('Office gain is bounded, noise and peaks unchanged, no mutation of source PCM',()=>{
 for(const level of [0,320,1100,6200,30000]){
  const raw=Buffer.alloc(640); raw.writeInt16LE(level);raw.writeInt16LE(-level,2);
  const output=recognitionAudio(raw),peak=output.readInt16LE(0);
  assert.equal(raw.readInt16LE(0),level);
  assert(peak<=Math.round(level*10**(9/20)));
  assert.equal(output.readInt16LE(2)+peak,0);
  if(level<650||level>=16384)assert.equal(peak,level);else assert(peak>level);
 }
});
test('speech continuing past echo window reaches only the unclear path',()=>{
 assert.equal(clarificationAudio(frames(5000,45),true,0),undefined);
 assert.equal(clarificationAudio(frames(5000,70),true,undefined),undefined);
 assert.equal(clarificationAudio(frames(5000,50),true,0),undefined);
 assert.equal(clarificationAudio(frames(5000,70),true,0).length,24*320);
 assert.equal(clarificationAudio(frames(2000,30),false).length,30*320);
 assert.equal(clarificationAudio(frames(700,90),false),undefined);
 assert.equal(clarificationAudio(frames(5000,10),false),undefined);
});
test('quiet replies need VAD, valid levels and agreement without inventing consent',async()=>{
 const check=(text,answer,score=1,dbfs=-30,voicedMs=240)=>recover({pcm:Buffer.alloc(6000),metrics:{voicedMs,dbfs,durationMs:900},heard:{text,confidence:1e-11},signal:new AbortController().signal,report(){},retry:async()=>({text:answer,confidence:.002})},()=>async()=>score);
 for(const text of ['Yes','No','Hello','Okay']){
  assert.equal(await check(text,text),true);
  assert.equal(await check(text,text,0),false);
  assert.equal(await check(text,'maybe'),false);
  assert.equal(await check(text,text,1,-39),false);
 }
 assert.equal(await check('Yes','No'),false);
 assert.equal(await check('Yes','Yes',1,-23,1800),false);
 assert.equal(await check('Transfer me','Transfer me'),false);
});
