const test=require('node:test'),assert=require('node:assert/strict');
const {lineAudio}=require('../deployment/vicidial-bridge/office-line-audio.cjs');
const {isVoicemailGreeting}=require('../gateway/voicemail-detection.cjs');

function pcm(ms,...hz){
 const data=Buffer.alloc(ms*16);
 for(let i=0;i<data.length/2;i++)
   data.writeInt16LE(Math.round(hz.reduce((sum,f)=>sum+4500*Math.sin(2*Math.PI*f*i/8000),0)),i*2);
 return data;
}
test('telephone tones survive arbitrary even packet boundaries',()=>{
 for(const [freqs,expected] of [[[440,480],'ringback'],[[880,960],'ringback'],[[350,440],'dial_tone'],[[2100],'fax']]){
   const input=pcm(800,...freqs),feed=lineAudio();
   let signal;
   for(let i=0;i<input.length;i+=234)signal=feed(input.subarray(i,i+234));
   assert.equal(signal,expected);
 }
 const busy=lineAudio();
 for(let i=0;i<3;i++){
   assert.equal(busy(pcm(400,480,620)),i===2?'busy':undefined);
   busy(pcm(500));
 }
});
test('only sustained greeting beeps after audible input count',()=>{
 assert.equal(lineAudio()(pcm(1600,850)),undefined);
 assert.equal(lineAudio()(pcm(2000,440)),undefined);
 assert.equal(lineAudio()(pcm(500,440,480)),undefined);
 assert.equal(lineAudio()(pcm(2000,440,480,710,820)),undefined);
 const feed=lineAudio();
 assert.equal(feed(pcm(1200,180,270,360)),undefined);
 assert.equal(feed(pcm(200,848)),undefined);
 assert.equal(feed(pcm(100,848)),'greeting_beep');
});
test('partial carrier prompts are distinct from ordinary conversation',()=>{
 assert.ok(isVoicemailGreeting('simply hang up or press pound for further options.'));
 assert.ok(isVoicemailGreeting('you may hang up or',['When you finish recording']));
 assert.ok(isVoicemailGreeting('and cannot accept messages at this time.'));
 assert.ok(!isVoicemailGreeting('I heard simply hang up or press pound for further options.'));
 assert.ok(!isVoicemailGreeting('This call is being recorded.'));
});

const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {once}=require('node:events'),{setTimeout:wait}=require('node:timers/promises');
const {createBridge,packet}=require('../deployment/vicidial-bridge/server.cjs');
for(const evidence of ['bots2_silence','bots1_silence','ringback','no_opening_reply','silent_pcm','greeting_beep','customer','voicemail_detected'])test('Office opening deadline and hangup handling for '+evidence,async t=>{
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'office-line-'));
 const uuid='9040'+crypto.randomUUID().slice(4),hangups=[];
 let opened=false;const checks=[];
 const b=createBridge({siteUrl:'https://fixture.invalid/',connectionId:crypto.randomUUID(),
   secret:'office-bridge-fixture-'.repeat(3),spoolDir:folder,logger:()=>{},
   resolveMediaPolicy:()=>({bots2HearingCheck:evidence==='bots2_silence',scriptOpeningCheck:evidence==='bots1_silence',officeBots:true,diagnosticSilence:true,groqIntroduction:true}),
   resolveRegistration:async()=>({uuid,audioUuid:uuid,agentUser:'78601',externalCallId:'direct-'+uuid.replaceAll('-','')}),
   fetchImpl:async(_,init)=>{
     const v=JSON.parse(init.body);
     if(v.action==='connected')return Response.json({callId:crypto.randomUUID(),mediaReady:true});
     if(v.action==='turn'){
       opened=true;if(v.silenceStep)checks.push(v.silenceStep);
       const events=[{type:'office-state',stage:'hello'}];
       if(evidence==='customer'||evidence==='voicemail_detected')
         events.push({type:'user',text:evidence==='customer'?'Hello?':'Please leave a message after the tone.'});
       events.push({type:'pcm',sampleRate:24000,data:Buffer.alloc(48000,10).toString('base64')},{type:'done'});
       return new Response(events.map(i=>JSON.stringify({...i,turnId:v.eventId})).join('\n')+'\n');
     }
     if(v.action==='hangup')hangups.push(v.endInitiation);
     return Response.json({saved:true,detachOffice:v.action==='hangup'});
   }});
 let socket;
 try{
   b.audio.listen(0,'127.0.0.1');await once(b.audio,'listening');
   socket=net.connect(b.audio.address().port,'127.0.0.1');socket.on('data',()=>{});socket.on('error',()=>{});
   const start=Date.now();
   await once(socket,'connect');socket.write(packet(1,Buffer.from(uuid.replaceAll('-',''),'hex')));
   for(let n=0;n<100&&!opened;n++)await wait(10);
   assert.ok(opened);
   if(evidence==='bots2_silence'){
     await wait(1300);
     let now=start+2800;
     t.mock.method(Date,'now',()=>now);
     await wait(150);assert.deepEqual(checks,[]);
     now=start+3300;await wait(220);assert.deepEqual(checks,[1]);
     assert.equal(hangups.length,0);return;
   }
   if(evidence==='bots1_silence'){
     await wait(1300);
     let now=start+5800;
     t.mock.method(Date,'now',()=>now);
     await wait(150);assert.deepEqual(checks,[]);
     now=start+6200;await wait(220);assert.deepEqual(checks,[1]);
     now=start+9800;await wait(200);assert.equal(hangups.length,0);
     now=start+10200;await wait(250);
     assert.deepEqual(hangups.map(h=>h.evidence),['no_opening_reply']);
     assert.deepEqual(checks,[1]);return;
   }
   if(evidence==='no_opening_reply'||evidence==='silent_pcm'||evidence==='customer'){
     if(evidence==='silent_pcm')socket.write(packet(0x10,pcm(1000)));
     await wait(50);
     const now=Date.now;
     t.mock.method(Date,'now',()=>now()+(evidence==='customer'?13000:8200));
     if(evidence==='customer'){await wait(300);assert.equal(hangups.length,0);return;}
   }else if(evidence!=='voicemail_detected'){
     const audio=evidence==='ringback'?pcm(2000,440,480):Buffer.concat([pcm(1300,180,270,360),pcm(500,850)]);
     for(let i=0;i<audio.length;i+=320)socket.write(packet(0x10,audio.subarray(i,i+320)));
   }
   for(let n=0;n<150&&!hangups.length;n++)await wait(10);
   assert.deepEqual(hangups.map(h=>h.evidence),[evidence==='silent_pcm'?'no_opening_reply':evidence]);
   assert.ok(Date.now()-start<10000);
 }finally{
   t.mock.restoreAll();socket?.destroy();b.close();await wait(80);await b.flushEvents();
   fs.rmSync(folder,{recursive:true,force:true});
 }
});

test('broadcast and noise fragments cannot answer the opening or override direct replies',()=>{
 const {openingBackground}=require('../deployment/vicidial-bridge/opening-background.cjs');
 for(const t of ['Closed captioning provided by our sponsors','Stay tuned for more news','We’ll be right back after this break','Coming up next on channel five'])
   assert.equal(openingBackground(t),'opening_broadcast');
 for(const t of ['[Music playing]','(silence)','[static]','inaudible','background noise'])
   assert.equal(openingBackground(t),'opening_noise');
 for(const t of ['Hello, stay tuned for more','Yes I can hear you','I have the TV on','Stop calling me','No','Who is this?','Music is my job'])
   assert.equal(openingBackground(t),undefined);
});
test('split mailbox greetings and additional sustained beep frequencies',()=>{
 assert.ok(isVoicemailGreeting('Please leave a detailed message.',["Hi, you've reached Sam."]));
 assert.ok(isVoicemailGreeting('has not set up their voicemail.', ['The wireless customer you called']));
 assert.ok(isVoicemailGreeting('after the beep.', ['Please leave your name and number']));
 for(const text of ['I heard please leave your name and number after the beep','Please leave your name and number','You have reached me','My mailbox is full'])
   assert.equal(isVoicemailGreeting(text),false);
 for(const hz of [900,1100,1200]){
   const feed=lineAudio();
   assert.equal(feed(pcm(1200,hz)),undefined);
   feed(pcm(1200,180,270,360));
   assert.equal(feed(pcm(300,hz)),'greeting_beep');
 }
});

test('Office bots and Qaiser 204 wait 3.2 seconds after resumed speech even with burst or missing silence packets',async()=>{
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'q204-pause-'));
 const uuid='9155'+crypto.randomUUID().slice(4),turns=[];
 const b=createBridge({siteUrl:'https://fixture.invalid/',connectionId:crypto.randomUUID(),
   secret:'qaiser-pause-fixture-'.repeat(3),spoolDir:folder,logger:()=>{},
   resolveMediaPolicy:()=>({officeBots:true,diagnosticSilence:true,groqIntroduction:true,scriptOpeningCheck:true,
     replyPauseMs:3200,speechEndpoint:require('../qaiser-gateway/office/listening.cjs').endpoint}),
   resolveRegistration:async()=>({uuid,audioUuid:uuid,agentUser:'2001',externalCallId:'direct-'+uuid.replaceAll('-','')}),
   fetchImpl:async(_,init)=>{
     const v=JSON.parse(init.body);
     if(v.action==='connected')return Response.json({callId:crypto.randomUUID(),mediaReady:true});
     if(v.action==='listen')return Response.json({text:'Hello, who is this?',confidence:0.99});
     if(v.action==='turn'){
       turns.push(Date.now());
       return new Response(JSON.stringify({type:'done',turnId:v.eventId})+'\n');
     }
     return Response.json({saved:true});
   }});
 let socket;
 try{
   b.audio.listen(0,'127.0.0.1');await once(b.audio,'listening');
   socket=net.connect(b.audio.address().port,'127.0.0.1');socket.resume();socket.on('error',()=>{});
   await once(socket,'connect');socket.write(packet(1,Buffer.from(uuid.replaceAll('-',''),'hex')));
   for(let n=0;n<100&&!turns.length;n++)await wait(10);
   assert.equal(turns.length,1);
   const send=audio=>{for(let i=0;i<audio.length;i+=320)socket.write(packet(0x10,audio.subarray(i,i+320)))};
   send(pcm(400,180,270,360));send(pcm(1100));
   await wait(650);assert.equal(turns.length,1);
   const resumed=Date.now();send(pcm(360,190,290,430));send(pcm(200));
   await wait(3000);assert.equal(turns.length,1);
   for(let n=0;n<100&&turns.length===1;n++)await wait(10);
   assert.equal(turns.length,2);
   assert.ok(turns[1]-resumed>=3200);
 }finally{socket?.destroy();b.close();await wait(80);await b.flushEvents();fs.rmSync(folder,{recursive:true,force:true})}
});
