'use strict';
const { test }=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {openCallingRegistry}=require('../gateway/calling-registry.cjs');
const {createCallingAdapter}=require('../gateway/calling-adapter.cjs');
const {createTesterService}=require('../gateway/tester-service.cjs');
const {compileCallingScript}=require('../gateway/script-budget.cjs');

const heading='\n## Reference FAQ (optional, non-binding)\n';
const core='Goal: Fixture\nTask: Confirm the answer\nBehaviour: Listen\nPitch: On connection, say only “Welcome to the fixture.”\nDisclosure: Disclose automation.\nStrict agent instructions: Honor opt-outs.\nFAQs: Use approved answers.\nRestrictions: Never transfer.';
const studio={name:'Fixture agent',voice:'lauren',first:'ai',goal:'',task:'',instructions:'',knowledge:'',style:''};
function profile(integration,index){
  return {connection:'dialer',campaign:'204',integration,extension:integration==='sip-groq'?'9030':`360${index}`,
    remote:String(2100+index),reservation:`slot-${index}`,enabled:true,session:studio,budget:{mandatoryBytes:1000,referenceBytes:500}};
}

test('persistent registry locks agents across workers and pins a 200,000 Unicode character revision',async t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'calling-registry-'));
  const file=path.join(folder,'fixture.sqlite');
  let a=openCallingRegistry(file);
  const b=openCallingRegistry(file);
  t.after(()=>{a.close();b.close();fs.rmSync(folder,{recursive:true,force:true});});
  const prefix=core+heading+'Q: What about the synthetic solar unit?\nA: A fixture only.\nQ: What about the other unit?\nA: ';
  const long=prefix+'🌙'.repeat(200000-[...prefix].length);
  let source=long,revision='first';
  const adapters=[];
  for(const [index,integration] of ['audiosocket-ollama','audiosocket-groq','sip-groq'].entries()){
    const config=profile(integration,index),id='fixture-'+index;
    a.change({id,actor:'fixture',expectedRevision:null,config,verifiedRoute:{...config,verified:true},script:source});
    const adapter=createCallingAdapter({registry:b,integration,loadPublication:async(connection,campaign)=>({connection,campaign,revision,source})});
    adapters.push({adapter,config,id});
  }
  a.close();a=openCallingRegistry(file);
  for(const {adapter,config,id} of adapters){
    const call=await adapter.admit({...config,id,dialog:id+'-first'});
    assert.equal(call.source,source);
    assert.equal(call.workerConfig.script,core);
    assert.match(call.context('Tell me about the synthetic solar unit').references[0].answer,/fixture only/);
    await assert.rejects(()=>adapter.admit({...config,id,dialog:id+'-conflict'}),/unavailable/);
    assert.throws(()=>a.change({id,actor:'fixture',expectedRevision:a.binding(id).revision,config,
      verifiedRoute:{...config,verified:true},script:source}),/active call/);
    assert.equal(call.release(),true);
  }
  const {adapter,config,id}=adapters[0];
  const current=await adapter.admit({...config,id,dialog:'pin'});
  source=core.replace('Welcome to the fixture.','Welcome back.');revision='next';
  assert.equal(current.revision,'first');assert.equal(current.source,long);
  current.release();
  const next=await adapter.admit({...config,id,dialog:'next'});
  assert.equal(next.revision,'next');assert.match(next.workerConfig.script,/Welcome back/);
  next.release();
  a.drain('dialer',true);
  await assert.rejects(()=>adapter.admit({...config,id,dialog:'drained'}),/unavailable/);
  a.drain('dialer',false);
  assert.throws(()=>compileCallingScript(long+'🌙',{provider:'groq',mandatoryBytes:1000,referenceBytes:500}),/200,000/);
  assert.throws(()=>compileCallingScript(long,{provider:'ollama',mandatoryBytes:10,referenceBytes:500}),/mandatory/);
});

test('actual isolated voice worker admits each registered provider and releases its reservation',async t=>{
  const registry=openCallingRegistry(':memory:');
  t.after(()=>registry.close());
  const service=createTesterService({secret:'isolated-fixture-key-'.repeat(3),maxSessions:1,testHooks:true});
  for(const [index,integration] of ['audiosocket-ollama','audiosocket-groq','sip-groq'].entries()){
    const config=profile(integration,index),id='worker-'+index;
    registry.change({id,actor:'fixture',expectedRevision:null,config,verifiedRoute:{...config,verified:true},script:core});
    const adapter=createCallingAdapter({registry,integration,loadPublication:async(connection,campaign)=>({connection,campaign,revision:'p1',source:core})});
    const owner='vici-fixture-'+index;
    const session=await service.startBoundSession({adapter,route:{...config,id,dialog:id},owner});
    assert.equal(service.sessionStore.get(session.id).replyProvider,integration.endsWith('groq')?'groq':'ollama');
    assert.equal(service.sessionStore.get(session.id).config.script,core);
    assert.equal((await session.dispatchTurn('ping')).status,200);
    assert.equal(await session.close(),true);
    assert.equal(registry.busy().length,0);
  }
});

test('idle integration switch and verified rollback keep one binding and preserve exact admission identity',async t=>{
  const registry=openCallingRegistry(':memory:');
  t.after(()=>registry.close());
  const id='stable-id';
  const audio=profile('audiosocket-ollama',0);
  const sip={...profile('sip-groq',1),remote:audio.remote};
  const first=registry.change({id,actor:'fixture',expectedRevision:null,config:audio,script:core,verifiedRoute:{...audio,verified:true}});
  const second=registry.change({id,actor:'fixture',expectedRevision:first,config:sip,script:core,verifiedRoute:{...sip,verified:true}});
  assert.equal(registry.binding(id).integration,'sip-groq');
  assert.throws(()=>registry.rollback({id,actor:'fixture',expectedRevision:second,changeId:second,script:core,
    verifiedRoute:{...sip,verified:true}}),/verified dialer route/);
  const restored=registry.rollback({id,actor:'fixture',expectedRevision:second,changeId:second,script:core,
    verifiedRoute:{...audio,verified:true}});
  const remote=registry.binding(id);
  assert.equal(remote.integration,'audiosocket-ollama');assert.equal(remote.revision,restored);
  const adapter=createCallingAdapter({registry,integration:audio.integration,loadPublication:async(connection,campaign)=>({connection,campaign,revision:'p1',source:core})});
  const call=await adapter.admit({...audio,id,dialog:'restored'});
  assert.equal(registry.release(call.callId,'other-id'),false);
  assert.equal(registry.busy().length,1);
  assert.equal(call.release(),true);
});
