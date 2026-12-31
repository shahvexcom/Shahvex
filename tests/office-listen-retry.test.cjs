const {test}=require('node:test');
const assert=require('node:assert/strict');
const ts=require('typescript'),fs=require('fs');
function load(name,deps){
 const mod={exports:{}};
 const code=ts.transpileModule(fs.readFileSync('lib/'+name+'.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 new Function('require','module','exports',code)(n=>deps[n]||{},mod,mod.exports);
 return mod.exports;
}
const audio=load('agent-test-audio',{});
for(const mode of ['transport','overloaded','down','cancelled','timeout']){
 test('SIP listen '+mode,async()=>{
 const controller=new AbortController(),owner='vici-sip-fixture';
 let calls=0;
 const sizes=[];
 const engine=async(port,path,init)=>{
   sizes.push(init.body.get("audio").size);
   calls++;
   if(mode==='cancelled'||mode==='timeout'){
     controller.abort(new DOMException('stop',mode==='timeout'?'TimeoutError':'AbortError'));
     throw controller.signal.reason;
   }
   if(calls===1&&mode==='transport')throw new TypeError('fetch failed');
   if(calls===1||mode==='down')return new Response('',{status:503});
   return Response.json({text:'hello'});
 };
 const {handleTestSession}=load('agent-test-session',{'./agent-test.ts':{engine},'./agent-test-audio':audio,'./agent-test-audio.ts':audio,
 '../gateway/conversation-flow.cjs':{interruptionKind:()=>''},'../gateway/voicemail-detection.cjs':{isVoicemailGreeting:()=>false}});
 const req=new Request('http://localhost/?action=listen',{signal:controller.signal,method:'POST',body:audio.speechWav([new Int16Array(3200)])});
 const response=await handleTestSession(req,owner,true,{owner});
 assert.equal(response.status,({cancelled:499,timeout:504,down:503})[mode]??200);
 assert.equal(calls,controller.signal.aborted?1:2);
 if(mode==='overloaded')assert.equal(sizes[1],sizes[0]+16000);
 if(response.ok)assert.equal((await response.json()).text,'hello');
 });
}
