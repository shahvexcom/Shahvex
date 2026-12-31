'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {takeInput,savePlayback,restorePlayback}=require('../deployment/vicidial-bridge/office-playback.cjs');
const bots=require('../qaiser-gateway/office/bots.cjs');
test('bursty caller audio stays contiguous without changing samples',()=>{
 const c={mediaPolicy:{officeBots:true},captureInput:Buffer.alloc(0)};
 const source=[],output=[];
 for(let i=0;i<50;i++){
   if(i%3===0){
     const data=Buffer.alloc(960,i+1);
     c.captureInput=Buffer.concat([c.captureInput,data]);c.lastInputAt=i*20;source.push(data);
   }
   const frame=takeInput(c,i*20);
   if(output.length)assert.equal(frame.length,320);
   if(frame.length)output.push(frame);
 }
 while(c.captureInput.length)output.push(takeInput(c,1100,true));
 assert.deepEqual(Buffer.concat(output),Buffer.concat(source));
});
test('only enabled campaigns resume pending audio after an approved FAQ',()=>{
 const source='Opening: Welcome.\nOn greeting: First sentence. Another clause. How are you?\nQualifying question ticket [yes]: Do you have a ticket?\nFAQ\nQ: What time is it?\nA: Noon.';
 const c={mediaPolicy:{officeBots:true,faqInterruptions:false},queue:[Buffer.alloc(320,4)],turnWrittenBytes:16000,synthesisDone:true};
 assert.equal(savePlayback(c),undefined);
 c.mediaPolicy.faqInterruptions=true;
 const s=bots.state({},source,{campaign:'demo',faqInterruptions:true});
 bots.decide(s);bots.decide(s,'hi');
 const before=s.position;
 const prior=savePlayback(c);c.queue=[];
 const out=bots.decide(s,'What time is it?',{bargeIn:{buffered:true,playedMs:prior.playedMs}});
 assert.equal(out.reason,'resume_speech');assert.equal(out.speech,'Noon.');assert.equal(s.position,before);
 c.queue.push(Buffer.alloc(320,2));restorePlayback(c,prior);
 assert.equal(c.queue[0][0],2);assert.equal(c.queue.at(-1)[0],4);
 c.queue=[];c.handoffAnnouncement='transfer';restorePlayback(c,prior);assert.equal(c.queue.length,0);
});
test('incomplete synthesis resumes at the interrupted clause',()=>{
 const {remaining}=require('../qaiser-gateway/office/resume-speech.cjs');
 assert.equal(remaining('First sentence. Next clause, last words.',1000),'Next clause, last words.');
});
test('a missing connection time at early hangup cannot crash shadow audit',async t=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'audit-time-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const detector=require('../deployment/vicidial-bridge/call-answer.cjs').createCallAnswer({spoolDir:dir,env:{DETECTION_MODE:'shadow',DETECTION_DISABLED:'1'}});
 try{assert.doesNotThrow(()=>detector.recordUnavailable('call',undefined,'call_closed_before_media_ready'));}
 finally{detector.close();}
});
