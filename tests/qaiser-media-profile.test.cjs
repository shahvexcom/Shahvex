'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { applyPlaybackGain, configureMediaProfile, corroborate } = require('../qaiser-gateway/media-profile.cjs');

const energy = { dbfs: -18, voicedMs: 980 };
const pcm = Buffer.alloc(32000);
const scorer = probability => () => async () => probability;

async function check(text, confidence, { repeat = text, retryConfidence = confidence,
  metrics = energy, probability = 0.9, minimum = 0.15, openingIdentity = false, quietConfidence = false } = {}) {
  return corroborate({
    heard: { text, confidence }, metrics, pcm, signal: AbortSignal.timeout(1000),
    retry: async () => ({ text: repeat, confidence: retryConfidence }),
  }, scorer(probability), minimum, openingIdentity, quietConfidence);
}

test('sustained low-confidence Qaiser caller speech still requires agreement', async () => {
  const options = { quietConfidence: true, retryConfidence: 0.03 };
  assert.equal(await check('I am doing well', 0.033, options), true);
  assert.equal(await check('I am doing well', 0.033, {...options, repeat:'I am not doing well'}), false);
  assert.equal(await check('I am doing well', 0.033, {...options, quietConfidence:false}), false);
  assert.equal(await check('I am doing well', 0.033, {...options, retryConfidence:0.01}), false);
});

test('Qaiser opening identity question can use matching low-confidence decodes', async () => {
  const options = { openingIdentity: true, repeat: 'Hello, who are you?', retryConfidence: 0.00003 };
  assert.equal(await check('Who are you?', 0.004, options), true);
  assert.equal(await check('Hello, who is this?', 0.003, { ...options, repeat: 'Who is this?' }), true);
  assert.equal(await check('Who are you?', 0.004, { ...options, openingIdentity: false }), false);
  assert.equal(await check('Who are you?', 0.004, { ...options, repeat: 'What are you?' }), false);
  assert.equal(await check('Who are you?', 0.004, { ...options, probability: 0.2 }), false);
});

test('SIP corroboration requires two matching decodes, independent speech and sufficient energy', async () => {
  assert.equal(await check('Can you hear my voice?', 0.18), true);
  assert.equal(await check('Can you hear my voice?', 0.18, { minimum: 0.20 }), false);
  assert.equal(await check('Can you hear my voice?', 0.18, { probability: 0.2 }), false);
  assert.equal(await check('Can you hear my voice?', 0.18, { repeat: 'Can you hear?' }), false);
  assert.equal(await check("I can't hear you clearly.", 0.24), false);
  assert.equal(await check('Can you hear my voice?', 0.18, { retryConfidence: 0.14 }), false);
  assert.equal(await check('Can you hear my voice?', 0.18, { metrics: { dbfs: -29, voicedMs: 980 } }), false);
});

test('short SIP responses require agreement and a sustained speech event', async () => {
  for (const text of ['Hello', 'Yes', 'No', 'Okay']) {
    assert.equal(await check(text, 0.000001, { repeat: text + '.' }), true);
    assert.equal(await check(text, 0.000001, { metrics: { dbfs: -18, voicedMs: 40 } }), false);
  }
});

test('SIP media defaults roll back to original behavior and gain preserves PCM headroom', () => {
  assert.deepEqual(configureMediaProfile(), { adaptiveSpeech: false, minimumConfidence: 0.15, playbackGainDb: 0 });
  assert.throws(() => configureMediaProfile({ minimumConfidence: 0.1 }));
  const audio = Buffer.alloc(6);
  audio.writeInt16LE(10000, 2);
  audio.writeInt16LE(30000, 4);
  assert.equal(applyPlaybackGain(audio, 0), audio);
  const boosted = applyPlaybackGain(audio, 6);
  assert.equal(boosted.readInt16LE(0), 0);
  assert.equal(boosted.readInt16LE(4), 30000);
  assert.equal(applyPlaybackGain(audio.subarray(2, 4), 6).readInt16LE(0), 19953);
});

test('SIP policy forwards ten corroborated turns and rejects an inconsistent decode', { timeout: 10000 }, async () => {
  const { createBridge, packet } = require('../deployment/vicidial-bridge/server.cjs');
  const { randomUUID } = require('node:crypto');
  const { once } = require('node:events');
  const { setTimeout: wait } = require('node:timers/promises');
  const fs = require('node:fs');
  const path = require('node:path');
  const os = require('node:os');
  const spoolDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sip-media-fixture-'));
  const phrases = [
    'Hello.', 'Yes.', 'No.', 'Okay.', 'Can you repeat that?', 'Tell me about the weather.',
    'How does a solar panel work?', 'What happens next?', 'Can you say that again?', 'What is this test about?',
  ];
  const delivered = [];
  const uuid = randomUUID();
  let ready = false, ended = false, rejected = false, socket;
  let current = '', attempts = 0, inconsistent = false;
  const bridge = createBridge({
    siteUrl: 'https://fixture.invalid/', connectionId: randomUUID(), secret: 'sip-fixture-'.repeat(4),
    spoolDir, logger: () => {},
    resolveRegistration: () => ({ uuid, audioUuid: uuid, agentUser: '2026', externalCallId: 'direct-' + uuid.replaceAll('-', '') }),
    resolveMediaPolicy: () => ({
      async corroborate(input) {
        const accepted = await corroborate(input, scorer(0.9), 0.15);
        if (!accepted) rejected = true;
        return accepted;
      },
    }),
    fetchImpl: async (_url, init) => {
      const event = JSON.parse(init.body);
      if (event.action === 'connected') return Response.json({ callId: uuid, first: 'customer' });
      if (event.action === 'media-ready') ready = true;
      if (event.action === 'listen') {
        attempts++;
        return Response.json({ text: inconsistent && attempts > 1 ? 'Different words.' : current, confidence: 0.18 });
      }
      if (event.action === 'turn') {
        if (!event.opening) delivered.push(event.text);
        return new Response('{"type":"done"}\n');
      }
      if (event.action === 'ended') ended = true;
      return Response.json({ saved: true });
    },
  });
  async function until(condition) {
    for (let i = 0; i < 150 && !condition(); i++) await wait(10);
    assert.ok(condition(), 'bridge event timed out');
  }
  const voice = Buffer.alloc(320);
  for (let i = 0; i < voice.length; i += 2) voice.writeInt16LE(i % 4 ? 5000 : -5000, i);
  const utterance = Buffer.concat([
    ...Array.from({ length: 30 }, () => packet(0x10, voice)),
    ...Array.from({ length: 40 }, () => packet(0x10, Buffer.alloc(320))),
  ]);
  try {
    bridge.audio.listen(0, '127.0.0.1');
    await once(bridge.audio, 'listening');
    socket = require('node:net').connect(bridge.audio.address().port, '127.0.0.1');
    socket.resume();
    await once(socket, 'connect');
    socket.write(packet(1, Buffer.from(uuid.replaceAll('-', ''), 'hex')));
    await until(() => ready);
    inconsistent = true;
    current = 'Can you hear me?';
    socket.write(utterance);
    await until(() => rejected);
    assert.equal(delivered.length, 0);
    inconsistent = false;
    for (const [index, phrase] of phrases.entries()) {
      current = phrase;
      socket.write(utterance);
      await until(() => delivered.length === index + 1);
    }
    assert.deepEqual(delivered, phrases);
    socket.destroy();
    await until(() => ended);
  } finally {
    socket?.destroy();
    await wait(50);
    await bridge.flushEvents();
    bridge.close();
    fs.rmSync(spoolDir, { recursive: true, force: true });
  }
});

test('confirmation uses the tested margin and reports second-decode failures without transcript text', async () => {
  const reports = [];
  const input = {
    heard: { text: 'What is your name?', confidence: 0.16838645 },
    metrics: { voicedMs: 880, dbfs: -17.7 }, pcm, signal: AbortSignal.timeout(1000),
    report: (reason, detail) => reports.push({ reason, ...detail }),
    retry: async margin => {
      assert.ok([250, 150].includes(margin));
      return { text: 'What is your name?', confidence: 0.11172444 };
    },
  };
  assert.equal(await corroborate(input, scorer(0.9), 0.15), false);
  assert.deepEqual(reports, [
    { reason: 'confirmation_confidence_below_floor', retryConfidence: 0.11172444, marginMs: 250 },
    { reason: 'confirmation_confidence_below_floor', retryConfidence: 0.11172444 },
  ]);
  const margins = [];
  input.retry = async margin => {
    margins.push(margin);
    return { text: 'What is your name?', confidence: margin === 250 ? 0.11172444 : 0.16860327 };
  };
  assert.equal(await corroborate(input, scorer(0.9), 0.15), true);
  assert.deepEqual(margins, [250, 150]);
  assert.equal(configureMediaProfile({ initialSpeechSeconds: 22 }).initialSpeechSeconds, 22);
  assert.throws(() => configureMediaProfile({ initialSpeechSeconds: 10 }));
});

test('SIP opening deadline waits for playback and pending recognition', { timeout: 7000 }, async () => {
  const { createBridge, packet } = require('../deployment/vicidial-bridge/server.cjs');
  const { randomUUID } = require('node:crypto');
  const { once } = require('node:events');
  const { setTimeout: wait } = require('node:timers/promises');
  const fs = require('node:fs');
  const path = require('node:path');
  const os = require('node:os');
  const spoolDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sip-deadline-fixture-'));
  const uuid = '3551' + randomUUID().slice(4);
  let socket, playbackAt, hangup, listening;
  const bridge = createBridge({
    siteUrl: 'https://fixture.invalid/', connectionId: randomUUID(), secret: 'sip-deadline-'.repeat(4),
    spoolDir, logger: () => {},
    resolveRegistration: () => ({ uuid, audioUuid: uuid, agentUser: '78621', externalCallId: 'direct-' + uuid.replaceAll('-', '') }),
    resolveMediaPolicy: () => ({ initialSpeechTimeoutMs: 800 }),
    fetchImpl: async (_url, init) => {
      const event = JSON.parse(init.body);
      if (event.action === 'connected') return Response.json({ callId: uuid, first: 'ai' });
      if (event.action === 'turn') {
        const turnId = event.eventId;
        const pcm = Buffer.alloc(57600);
        for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(i % 4 ? 3000 : -3000, i);
        return new Response([
          JSON.stringify({ type: 'pcm', turnId, sampleRate: 24000, data: pcm.toString('base64') }),
          JSON.stringify({ type: 'done', turnId }), '',
        ].join('\n'));
      }
      if (event.action === 'playback-complete') playbackAt = Date.now();
      if (event.action === 'listen') {
        listening = true;
        await wait(1100);
        return Response.json({ text: '', confidence: null });
      }
      if (event.action === 'hangup') hangup = event.endInitiation;
      return Response.json({ saved: true });
    },
  });
  async function until(condition, message) {
    for (let i = 0; i < 260 && !condition(); i++) await wait(10);
    assert.ok(condition(), message);
  }
  try {
    bridge.audio.listen(0, '127.0.0.1');
    await once(bridge.audio, 'listening');
    socket = require('node:net').connect(bridge.audio.address().port, '127.0.0.1');
    socket.resume();
    await once(socket, 'connect');
    socket.write(packet(1, Buffer.from(uuid.replaceAll('-', ''), 'hex')));
    await until(() => playbackAt, 'opening playback completes before deadline');
    assert.equal(hangup, undefined);
    await wait(310);
    const voice = Buffer.alloc(320);
    for (let i = 0; i < voice.length; i += 2) voice.writeInt16LE(i % 4 ? 5000 : -5000, i);
    socket.write(Buffer.concat([
      ...Array.from({ length: 25 }, () => packet(0x10, voice)),
      ...Array.from({ length: 20 }, () => packet(0x10, Buffer.alloc(320))),
    ]));
    await until(() => listening, 'voice was sent for recognition');
    await wait(650);
    assert.ok(Date.now() - playbackAt >= 800);
    assert.equal(hangup, undefined, 'in-flight decode protects the turn');
    await until(() => hangup, 'silence terminates after the decode completes');
    assert.equal(hangup.reason, 'no_customer_speech_deadline');
    assert.match(hangup.evidence, /origin=opening_playback_complete/);
  } finally {
    socket?.destroy();
    await wait(50);
    await bridge.flushEvents();
    bridge.close();
    fs.rmSync(spoolDir, { recursive: true, force: true });
  }
});

