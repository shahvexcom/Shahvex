'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {cerebrasStructuredReply}=require('../gateway/cerebras-reply.cjs');

test('Cerebras speech deltas are available before provider completion',async t=>{
  const original=global.fetch;
  t.after(()=>{global.fetch=original;});
  const encoder=new TextEncoder();
  let upstream;
  global.fetch=async(_url,init)=>{
    assert.equal(JSON.parse(init.body).stream,true);
    return new Response(new ReadableStream({start(controller){upstream=controller;}}));
  };
  const response=await require('../gateway/cerebras-reply.cjs').cerebrasSpeechStream([], 'fixture-secret');
  const reader=response.body.getReader();
  upstream.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"First sentence."}}]}\r\n\r\n'));
  const first=await reader.read();
  assert.match(new TextDecoder().decode(first.value),/First sentence/);
  upstream.enqueue(encoder.encode('data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
  upstream.close();
  assert.match(new TextDecoder().decode((await reader.read()).value),/"done":true/);
  assert.equal((await reader.read()).done,true);
});

test('Cerebras SIP reply uses the intended model, the assigned context and the structured worker response',async t=>{
  const original=global.fetch;
  t.after(()=>{global.fetch=original;});
  let usage;
  global.fetch=async(url,init)=>{
    assert.equal(url,'https://api.cerebras.ai/v1/chat/completions');
    assert.equal(init.headers.Authorization,'Bearer fixture-secret');
    const body=JSON.parse(init.body);
    assert.equal(body.model,'gpt-oss-120b');
    assert.equal(body.messages[1].content,'Approved synthetic campaign.');
    return Response.json({choices:[{finish_reason:'stop',message:{content:'{"speech":"Hello.","action":"listen"}'}}],
      usage:{prompt_tokens:120,completion_tokens:20,total_tokens:140}});
  };
  const response=await cerebrasStructuredReply({messages:[{role:'system',content:'Approved synthetic campaign.'}],
    format:{type:'object'}},'fixture-secret',value=>{usage=value;});
  assert.equal(JSON.parse((await response.json()).message.content).speech,'Hello.');
  assert.equal(usage.provider,'cerebras');
  assert.equal(usage.total,140);
});

test('Cerebras rejects missing credentials before any request',async()=>{
  await assert.rejects(cerebrasStructuredReply({},''),/missing or invalid/);
});

test('a shared Cerebras key can serve two scoped profiles and each call selects its first usable key',async()=>{
  const { createCipheriv,createHash,randomBytes }=require('node:crypto');
  const {readSipCerebrasKey}=require('../qaiser-gateway/cerebras-credential.cjs');
  const secret='local-vault-fixture';
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',createHash('sha256').update(secret).digest(),iv);
  const encrypted=Buffer.concat([cipher.update('shared-fixture-key'),cipher.final()]);
  const ciphertext=[iv,cipher.getAuthTag(),encrypted].map(part=>part.toString('base64')).join('.');
  const read=readSipCerebrasKey({query:async(sql,[agent,connection,campaign])=>{
    assert.match(sql,/ORDER BY assignment.priority/);
    return {rows:connection==='dialer'&&campaign==='204'&&['one','two'].includes(agent)
      ? [{secret_ciphertext:'invalid'},{secret_ciphertext:ciphertext}] : []};
  }},secret);
  for(const agentId of ['one','two'])
    assert.equal(await read({agentId,connection:'dialer',campaign:'204'}),'shared-fixture-key');
  await assert.rejects(read({agentId:'one',connection:'another',campaign:'204'}),/No usable Cerebras key/);
});

test('Office uses the Qwen structured stream and preserves the campaign prompt across usage accounting', async t=>{
  const original=global.fetch;
  t.after(()=>{global.fetch=original;});
  const {replyFormat}=require('../gateway/strict-campaign.cjs');
  global.fetch=async(_url,init)=>{
    const body=JSON.parse(init.body);
    assert.equal(body.model,'qwen-3.8-27b');
    assert.equal(body.reasoning_effort,'none');
    assert.equal(body.stream,true);
    assert.equal(body.prompt_cache_key,'office-test-session');
    assert.equal(body.response_format.json_schema.strict,true);
    assert.equal(body.messages[0].content,'Use the exact exit instruction.');
    return new Response([
      {choices:[{delta:{content:'{"speech":"Goodbye.",'}}]},
      {choices:[{delta:{content:'"action":"hangup","rule":"End the call.","delivery":"warm"}'},finish_reason:'stop'}]},
      {usage:{prompt_tokens:40,completion_tokens:20,prompt_tokens_details:{cached_tokens:10}}},
    ].map(x=>'data: '+JSON.stringify(x)+'\n\n').join('')+'data: [DONE]\n\n');
  };
  let usage;
  const result=await cerebrasStructuredReply({
    messages:[{role:'system',content:'Use the exact exit instruction.'}],
    format:replyFormat,officeRuntime:true,cacheKey:'office-test-session',
  },'fixture-secret',sample=>{usage=sample;});
  assert.equal(JSON.parse((await result.json()).message.content).action,'hangup');
  assert.equal(usage.cached,10);
});

test('Office provider suppresses duplicate in-flight requests and defers after a 429', async t=>{
  const original=global.fetch;
  t.after(()=>{global.fetch=original;});
  const {officeRequest}=require('../gateway/office-cerebras.cjs');
  const controller=new AbortController();
  let unblock;
  const blocked=new Promise(resolve=>{unblock=resolve;});
  let sent=0;
  global.fetch=async()=>{
    sent++;
    await blocked;
    return new Response(null,{status:429,headers:{'Retry-After':'2'}});
  };
  const request={key:'fixture-secret',signal:controller.signal,
    body:{messages:[{role:'system',content:'Synthetic fixture.'}],max_completion_tokens:32},
    consume:async response=>response.status};
  const first=officeRequest(request);
  await assert.rejects(officeRequest(request),/already in progress/);
  unblock();
  assert.equal(await first,429);
  await assert.rejects(officeRequest({...request,signal:undefined}),{name:'CerebrasRateLimitError'});
  assert.equal(sent,1);
});

test('Qaiser uses the existing model and applies 429 cooldown per credential', async t=>{
  const original=global.fetch;
  t.after(()=>{global.fetch=original;});
  let sent=0;
  global.fetch=async (_url,init)=>{
    assert.equal(JSON.parse(init.body).model,'gpt-oss-120b');
    sent++;
    if (init.headers.Authorization.endsWith('limited-key'))
      return Response.json({}, {status:429,headers:{'retry-after':'10'}});
    return Response.json({choices:[{finish_reason:'stop',message:{content:'{"speech":"Hello.","action":"listen"}'}}],
      usage:{prompt_tokens:120,completion_tokens:20,total_tokens:140}});
  };
  const body={messages:[{role:'system',content:'Synthetic fixture.'}],format:{type:'object'},qaiserRuntime:true};
  await assert.rejects(cerebrasStructuredReply(body,'limited-key'),{name:'CerebrasRateLimitError'});
  await assert.rejects(cerebrasStructuredReply(body,'limited-key'),{name:'CerebrasRateLimitError'});
  assert.equal((await cerebrasStructuredReply(body,'separate-key')).ok,true);
  assert.equal(sent,2);
});
