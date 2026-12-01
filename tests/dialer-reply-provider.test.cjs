/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS Node test harness. */
'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createTesterService } = require('../gateway/tester-service.cjs');
const { groqDialerAgentIds } = require('../gateway/dialer-reply-provider.cjs');

test('the saved provider controls the VICIdial worker and leaves other sessions on Ollama', async (t) => {
  const secret = 'dialer-provider-test-secret'.repeat(2);
  const { dispatch, sessionStore } = createTesterService({ secret, testHooks: true });
  const received = [];
  const credentials = [];
  const answer = 'Solar cells make electricity from sunlight.';
  const originalFetch = global.fetch;
  const originalKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = 'fixture-key';
  t.after(() => {
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = originalKey;
  });
  global.fetch = async (url, init) => {
    const endpoint = String(url);
    if (endpoint === 'https://api.groq.com/openai/v1/chat/completions') {
      const body = JSON.parse(init.body);
      received.push('groq');
      assert.equal(body.model, 'openai/gpt-oss-20b');
      assert.equal(body.stream, true);
      credentials.push(init.headers.Authorization);
      const event = { choices: [{ index: 0, delta: { content: answer }, finish_reason: 'stop' }] };
      return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      });
    }
    if (endpoint === 'http://127.0.0.1:11434/api/chat') {
      received.push('ollama');
      return new Response(JSON.stringify({ message: { content: answer }, done: true }) + '\n');
    }
    assert.equal(endpoint, 'http://127.0.0.1:8780/stream');
    return new Response(new Uint8Array(4800).fill(12), {
      headers: { 'x-audio-format': 'pcm_s16le', 'x-sample-rate': '24000', 'x-channels': '1' },
    });
  };

  const config = {
    name: 'Lauren', voice: 'lauren', first: 'ai', goal: '',
    task: '', instructions: '', script: '', knowledge: '', style: 'Professional',
  };
  function request(action, owner, body, id = 'none') {
    return dispatch(new Request('http://localhost/tester/' + action, {
      method: 'POST',
      headers: {
        'x-shahvex-ai-key': secret, 'x-shahvex-owner': owner,
        'x-shahvex-session': id, 'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    }));
  }

  const existing = 'd53cb787-0cc3-4962-89ca-ba635f90e13e';
  const [created] = groqDialerAgentIds;
  assert.equal(new Set(groqDialerAgentIds).size, 20);
  for (const [agentId, owner, replyProvider, expected, groqKey] of [
    [existing, 'vici-existing', 'ollama', 'ollama'],
    [created, 'vici-groq', 'groq', 'groq', 'fixture-marisol'],
    [groqDialerAgentIds[1], 'vici-tessa', 'groq', 'groq', 'fixture-tessa'],
    [created, 'vici-default', 'groq', 'groq'],
    [existing, 'vici-override', 'groq', 'ollama'],
    [created, 'browser-test', 'groq', 'ollama'],
  ]) {
    const started = await request('start', owner, { agentId, config: { ...config, replyProvider }, groqKey });
    assert.equal(started.status, 200);
    const { id } = await started.json();
    assert.equal(sessionStore.get(id).replyProvider, expected);
    const opening = (await (await request('turn', owner, { opening: true }, id)).text()).trim().split('\n').map(JSON.parse);
    if (expected === 'groq') {
      assert.deepEqual(opening.filter(event => event.type === 'delta').map(event => event.text), ['Hello.']);
      const hello = (await (await request('turn', owner, { text: 'Hello.' }, id)).text()).trim().split('\n').map(JSON.parse);
      assert.deepEqual(hello.filter(event => event.type === 'delta').map(event => event.text),
        ['Hi there, this is Lauren. How are you doing today?']);
    }
    const response = await request('turn', owner, { text: 'Before we go on, could you explain how a solar panel makes electricity?' }, id);
    const events = (await response.text()).trim().split('\n').map(JSON.parse);
    assert.ok(events.some((event) => event.type === 'delta' && event.text.includes(answer)),
      JSON.stringify(events.filter((event) => event.type === 'delta' || event.type === 'error')));
    assert.ok(events.some((event) => event.type === 'pcm' && event.sampleRate === 24000));
    assert.ok(events.every((event) => event.type !== 'error'));
    assert.equal(received.at(-1), expected);
    if (expected === "groq") assert.equal(credentials.at(-1), `Bearer ${groqKey || "fixture-key"}`);
    await request('stop', owner, {}, id);
  }
  assert.equal((await request('start', 'browser-test', { agentId: created, config: { ...config, replyProvider: 'groq' }, groqKey: 'fixture-refused' })).status, 400);
});

test('the five personas replace only the script introduction in the voice session', async () => {
  const secret = 'dialer-provider-test-secret'.repeat(2);
  const { dispatch, sessionStore } = createTesterService({ secret, testHooks: true });
  const config = {
    voice: 'lauren', first: 'ai', goal: '', task: '', knowledge: '', style: 'Professional',
    script: 'Hello, this is Lauren with Medicare Support. What is your age?',
    instructions: 'Introduce yourself as Lauren. Follow the question order.',
    replyProvider: 'groq',
  };
  for (const [i, name] of ['Nora', 'Elena', 'Claire', 'Iris', 'Stella'].entries()) {
    const owner = 'vici-persona';
    const response = await dispatch(new Request('http://localhost/tester/start', {
      method: 'POST',
      headers: { 'x-shahvex-ai-key': secret, 'x-shahvex-owner': owner, 'content-type': 'application/json' },
      body: JSON.stringify({ agentId: groqDialerAgentIds[i], config: { ...config, name, first: "customer" } }),
    }));
    assert.equal(response.status, 200);
    const session = sessionStore.get((await response.json()).id);
    assert.equal(session.config.voice, 'lauren');
    assert.equal(session.config.first, 'ai');
    assert.equal(session.config.script, `Hello, this is ${name} with Medicare Support. What is your age?`);
    assert.equal(session.config.instructions, `Introduce yourself as ${name}. Follow the question order.`);
  }
});

test('native Groq saves a mixed rebate answer and uses the saved age range', async (t) => {
  const {statedAge} = require('../gateway/dialer-qualification.cjs');
  assert.equal(statedAge("I mean I'm fifty let's begin with my age."), undefined);
  assert.equal(statedAge('to be um fifty six years old.'), 56);
  const secret = 'dialer-qualification-fixture-'.repeat(2);
  const {dispatch} = createTesterService({secret, maxSessions:4, testHooks:true});
  const owner = 'vici-qualification-fixture';
  const script = "Hi there, this is Lauren with Example Team. I'm calling because rebate details changed. Are you currently getting any rebate or money back on a card each month?\nSo just let me know are you in the age of 50 to 80?\nLet me connect you with a licensed specialist who can check your plan.";
  const previousFetch = global.fetch;
  t.after(() => {global.fetch = previousFetch;});
  let modelRequests = 0;
  global.fetch = async url => {
    if (String(url).startsWith('https://api.groq.com/')) {
      modelRequests++;
      throw Error('Model deliberately unavailable');
    }
    return new Response(Buffer.alloc(4800,12), {
      headers:{'x-audio-format':'pcm_s16le','x-sample-rate':'24000','x-channels':'1'},
    });
  };
  let session = '';
  const request = (action, body, turn = crypto.randomUUID()) => dispatch(new Request('http://localhost/tester/'+action,{
    method:'POST',
    headers:{'x-shahvex-ai-key':secret,'x-shahvex-owner':owner,'x-shahvex-session':session,
      'x-shahvex-turn':turn,'content-type':'application/json'},
    body:JSON.stringify(body),
  }));
  const start = async (configuredScript = script) => {
    const response = await request('start',{agentId:groqDialerAgentIds[2],requirePlaybackAck:true,groqKey:'fixture-key',
      config:{name:'Claire',voice:'lauren',first:'customer',goal:'',task:'',style:'Friendly',knowledge:'',instructions:'',script:configuredScript,replyProvider:'groq'}});
    assert.equal(response.status,200);
    session = (await response.json()).id;
  };
  const turn = async (text, body = {text}) => {
    const id = crypto.randomUUID();
    const response = await request('turn',body,id);
    assert.equal(response.status,200);
    const events = (await response.text()).trim().split('\n').map(JSON.parse);
    assert.ok(!events.some(event=>event.type==='error'), JSON.stringify(events));
    await request('playback-complete',{completedTurnId:id});
    return {events,id,text:events.filter(e=>e.type==='delta').map(e=>e.text).join('')};
  };
  try {
    await start();
    assert.equal((await turn('', {opening:true})).text, 'Hello.');
    assert.match((await turn('Hello.')).text, /Hi there, this is Claire.*How are you doing today\?/);
    const rebate = await turn("I'm doing fine.");
    assert.match(rebate.text,/rebate details changed.*rebate or money back/);
    assert.equal(rebate.text.match(/\?/g)?.length, 1);
    const clarification = await turn('What?');
    assert.match(clarification.text,/asking about any rebate/);
    assert.match(clarification.text,/rebate or money back.*\?/);
    const timing = await turn('How long does it take?');
    assert.match(timing.text,/confirmed timeframe.*rebate or money back/);
    const callback = await turn("So what do you wanna do? You're gonna look at it and then call me back in a couple of days?");
    assert.match(callback.text,/can't schedule a callback/);
    assert.ok(!callback.events.some(e=>e.type==='end_call'));
    const mixed = await turn('Yes, are you an automated voice?');
    assert.ok(mixed.events.some(e=>e.type==='business-answer'&&/^yes/i.test(e.response)));
    assert.match(mixed.text,/automated voice.*Claire from Example Team.*50 to 80/s);
    assert.equal((await request('turn',{text:'Yes, are you an automated voice?'},mixed.id)).status,409);
    const result = await turn("I'm eliminated because I'm 56.");
    assert.match(result.text,/56 is within the 50 to 80 age range/);
    assert.ok(result.events.some(e=>e.type==='handoff-announcement'&&e.scriptFinalYes===true));
    await request('stop',{});
    await start();
    await turn('Hello.');
    assert.match((await turn("I'm doing fine.")).text, /rebate or money back/);
    const requestsBeforeRepair = modelRequests;
    for (const [input, prefix] of [
      ['So what?', /helps the specialist/],
      ["I don't understand.", /repeat the question/],
      ['Do you want me to hang up or what do you want me to do, ma’am?', /repeat the question/],
      ["I didn't understand you. You said what now?", /repeat the question/],
    ]) {
      const repair = await turn(input);
      assert.match(repair.text, prefix);
      assert.match(repair.text, /rebate or money back/);
      assert.ok(repair.events.some(e=>e.type==='pcm'));
      assert.ok(!repair.events.some(e=>['business-answer','end-offer','end_call'].includes(e.type)));
    }
    const rebateNo = await turn('Currently I am not.');
    assert.match(rebateNo.text,/50 to 80/);
    assert.ok(rebateNo.events.some(e=>e.type==='business-answer'&&e.interpretedAs==='no'));
    const hearing = await turn('Hello. Are you there?');
    assert.match(hearing.text,/I can hear you.*50 to 80/);
    assert.ok(!hearing.events.some(e=>e.type==='business-answer'));
    assert.equal(modelRequests, requestsBeforeRepair);
    const negative = await turn('No, what company is this?');
    assert.match(negative.text,/Claire from Example Team/);
    assert.match(negative.text,/Goodbye/);
    assert.ok(negative.events.some(e=>e.type==='end_call'));
    assert.ok(!negative.events.some(e=>e.type==='handoff-announcement'));
    await request('stop',{});
    await start(script.replace('with Example Team.', 'with Example Team, an independent service not affiliated with the government or Medicare.') + `
## FREQUENTLY ASKED QUESTIONS
**Q1: How much time is it going to take?**
Answer: The initial review should only take a few minutes.

**Q2: What do you need from me?**
Answer: I don't need any sensitive information at this stage. With your permission, I can connect you with a licensed specialist.

**Q3: Where are you from?**
Answer: I from Phoenix, Arizona.

**Q4: Are you an AI/robot/machine?**
Answer: I am a real person.
`);
    assert.match((await turn('Hello.')).text, /independent service not affiliated with the government or Medicare/);
    assert.match((await turn('See what now?')).text, /rebate details changed/);
    const faqRequests = modelRequests;
    for (const [question, expected] of [
      ['How many minutes will the review take?', /initial review should only take a few minutes/],
      ['What information do you need?', /don't need any sensitive information/],
      ['Where are you based?', /Our team is based in Phoenix/],
      ['How many minutes will the review take again?', /initial review should only take a few minutes/],
    ]) {
      const faq = await turn(question);
      assert.match(faq.text, expected);
      assert.match(faq.text, /rebate or money back/);
      assert.ok(!faq.events.some(event => ['business-answer','handoff-announcement'].includes(event.type)));
    }
    assert.equal(modelRequests, faqRequests);
    const automation = await turn('Are you a machine?');
    assert.match(automation.text, /automated voice/);
    assert.doesNotMatch(automation.text, /real person/);
    assert.match((await turn('No, what information do you need?')).text, /sensitive information.*50 to 80/s);
    const offer = await turn('Yes.');
    assert.match(offer.text, /May I connect you with a licensed specialist/);
    assert.ok(!offer.events.some(event => event.type === 'handoff-announcement'));
    const accepted = await turn('Yes, please.');
    assert.ok(accepted.events.some(event => event.type === 'handoff-announcement'));

  } finally {await request('stop',{});}
});
