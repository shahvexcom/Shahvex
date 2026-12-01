'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {classifyIntroductionAudio, recordPlayback} = require('../deployment/vicidial-bridge/introduction-echo.cjs');

function waveform(seed, samples) {
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    pcm.writeInt16LE((seed >>> 20) - 2048, i * 2);
  }
  return pcm;
}

test('separates independent speech from delayed, shifted and attenuated playback', () => {
  const playback = waveform(42, 48 * 160);
  const independent = waveform(97, 24 * 160);
  const history = [];
  for (let i = 0; i < 48; i++) {
    recordPlayback(history, playback.subarray(i * 320, (i + 1) * 320), i * 20);
  }
  const caller = [];
  const echo = [];
  for (let i = 0; i < 24; i++) {
    const at = 180 + i * 20;
    caller.push({at, voiced: true, audio: independent.subarray(i * 320, (i + 1) * 320)});
    const audio = Buffer.from(playback.subarray(i * 320 + 26, (i + 1) * 320 + 26));
    for (let j = 0; j < audio.length; j += 2) {
      audio.writeInt16LE(Math.trunc(audio.readInt16LE(j) * 0.4), j);
    }
    echo.push({at: at + (i % 3 - 1) * 15, voiced: true, audio});
  }
  assert.equal(classifyIntroductionAudio(echo, history), 'echo');
  assert.equal(classifyIntroductionAudio(caller, history), 'independent');
  assert.equal(classifyIntroductionAudio(caller, []), 'unknown');
  assert.equal(classifyIntroductionAudio(caller.slice(0, 4), history), 'unknown');
});
