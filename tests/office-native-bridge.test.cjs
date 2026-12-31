const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('crypto'),net=require('net'),fs=require('fs'),os=require('os'),path=require('path');
const {setTimeout:wait}=require('node:timers/promises');
const {createProductionAdapter}=require('../qaiser-gateway/production-adapter.cjs');
const tester=require('../gateway/tester-service.cjs');
const {packet}=require('../deployment/vicidial-bridge/server.cjs');
const scope={connection:require('../qaiser-gateway/office/inventory.json').connection,origin:'https://shahvex.srws.cc',extension:'9040',externalExtension:'99370'};
for(const [transfer,silent] of [[true,false],[false,false],[true,true]])test('Office production media to native command '+(silent?'without announcement':transfer?'during announcement':'after closing'),async()=>{
 const runtime=fs.mkdtempSync(path.join(os.tmpdir(),'office-action-'));
 const token='9040'+crypto.randomUUID().slice(4),agent={id:crypto.randomUUID(),remoteAgent:'78601',campaignId:'BOTS',connectionId:scope.connection,recording:true,session:{script:'Opening: Hello!',first:'ai'}};
 const call={token,agent,metadata:{nativeCallId:'V1234',remote:'78601',leadId:'8',listId:'55002'},compiled:{mandatory:agent.session.script,plain:true,officeBots:true,officeDiagnostic:true,nativeHandoff:true,transferGroup:'Closerinbound'}};
 const sessions=new Map([[token,call]]),original=tester.createTesterService;
 const commands=[];let received=0;
 const nativeHandoff=require('../qaiser-gateway/office/actions.cjs').actions({query:async()=>({rows:[{transfer_in_group:'Closerinbound'}]})},scope,async()=>({view:async()=>"ADMINISTRATION: In-Groups<tr><td>Closerinbound</td><td>Team</td><td>1</td><td></td><td>Y</td></tr>",api:async f=>{
 if(f.function==='logged_in_agents')return 'user|campaign_id|session_id|lead_id|callerid|status\n78601|BOTS|99370|8|V1234|INCALL';
 commands.push({stage:f.stage,received});return 'SUCCESS: ra_call_control accepted';
 }})).handoff;
 tester.createTesterService=()=>({dispatch:async r=>{
 const action=r.url.split('/').pop(),turnId=r.headers.get('x-shahvex-turn');
 if(action==='start')return Response.json({id:crypto.randomUUID()});
 if(action!=='turn')return Response.json({});
 const pcm=Buffer.alloc(48000);for(let i=0;i<pcm.length;i+=2)pcm.writeInt16LE(Math.round(3200*Math.sin(i/15)),i);
 const items=[...(transfer?[{type:'handoff-announcement',startHandoffOnAudio:!silent,immediate:silent}]:[]),
 {type:'office-state',action:transfer?'transfer':'hangup',stage:transfer?'submitting':'ended',scriptQualified:transfer,qualifications:{age:'PASS'}},
 ...(silent?[]:[{type:'delta',text:'Test speech.'},{type:'pcm',sampleRate:24000,data:pcm.toString('base64')}]),
 ...(!transfer?[{type:'end_call',reason:'script_end'}]:[]),{type:'done'}];
 return new Response(items.map(i=>JSON.stringify({...i,turnId})+'\n').join(''));
 }});
 const a=createProductionAdapter({runtime,assignments:new Map(),capacity:1,key:crypto.randomBytes(32),sessions,finish:c=>sessions.delete(c.token),connectionId:'office-sip',shared:true,cerebrasVault:true,nativeHandoff});
 let socket;
 try{
 await a.start();await new Promise(r=>a.audio.listen(0,'127.0.0.1',r));
 socket=net.connect(a.audio.address().port,'127.0.0.1');
 const frames=[];
 socket.on('data',d=>{received+=d.length;if(silent)frames.push(d);});
 // Include customer PCM in the first TCP chunk, before asynchronous registration.
 socket.write(Buffer.concat([packet(1,Buffer.from(token.replaceAll('-',''),'hex')),
   packet(0x10,Buffer.alloc(960,2))]));
 for(let i=0;i<100&&sessions.size;i++)await wait(50);
 assert.equal(commands.length,1);
 assert.equal(commands[0].stage,transfer?'INGROUPTRANSFER':'HANGUP');
 assert(transfer?commands[0].received<323*20:commands[0].received>=323*48);
 assert.equal(sessions.size,0);
 assert.equal(call.history.endReason,transfer?'transfer_unconfirmed':'hangup_unconfirmed');
 if(silent){
   // AudioSocket can send silence and a close packet even without TTS.
   const wire=Buffer.concat(frames);
   for(let i=0;i<wire.length;){
     const size=wire.readUInt16BE(i+1);
     assert.deepEqual(wire.subarray(i+3,i+3+size),Buffer.alloc(size));
     i+=3+size;
   }
 }
 else assert.ok(call.history.recordingId);
 }finally{socket?.destroy();await a.close();tester.createTesterService=original;fs.rmSync(runtime,{recursive:true,force:true});}
});
