'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createProductionAdapter}=require('../qaiser-gateway/production-adapter.cjs');
for(const mode of ['accepted','ambiguous','transfer'])test('Office releases only closed accepted hangup during readback: '+mode,async t=>{
 const runtime=fs.mkdtempSync(path.join(os.tmpdir(),'office-ended-'));
 t.after(()=>fs.rmSync(runtime,{recursive:true,force:true}));
 const token=crypto.randomUUID(),cmd=Promise.withResolvers(),readback=Promise.withResolvers();
 const call={token,history:{callId:token,startedAt:new Date().toISOString(),nativeActions:[]},
   hangupTask:cmd.promise,nativeCompletion:readback.promise,transferTask:mode==='transfer'?Promise.resolve():undefined};
 const sessions=new Map([[token,call]]);let finishes=0;
 const a=createProductionAdapter({runtime,assignments:new Map(),capacity:1,key:crypto.randomBytes(32),sessions,
   finish:c=>{finishes++;sessions.delete(c.token)},connectionId:'office-sip',shared:true,cerebrasVault:true,nativeHandoff:{hangup(){}}});
 const release=a.release(call);
 await new Promise(setImmediate);
 assert.equal(finishes,0);
 call.history.nativeActions.push({stage:'HANGUP',phase:mode==='ambiguous'?'response_lost':'accepted'});
 cmd.resolve({hangupSubmitted:true});
 await new Promise(setImmediate);
 assert.equal(finishes,mode==='accepted'?1:0);
 const again=a.release(call);
 call.history.endReason='native_hangup';
 readback.resolve();
 await Promise.all([release,again]);
 assert.equal(finishes,1);
 const saved=JSON.parse(fs.readFileSync(path.join(runtime,'history',token+'.json')));
 assert.equal(saved.endReason,'native_hangup');
 assert.equal(saved.endedAt,call.mediaEndedAt);
});
