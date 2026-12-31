'use strict';

const HISTORY_MS = 5000;
const MAX_ECHO_DELAY_MS = 900;
const FRAME_SAMPLES = 160;

function recordPlayback(history, audio, at) {
  history.push({audio, at});
  while (history[0].at < at - HISTORY_MS) history.shift();
}

function resemblesPlayback(audio, reference, next) {
  const samples = Buffer.concat([reference.audio, next?.audio || Buffer.alloc(0)]);
  const voicedSamples = audio.length / 2;
  let inputPower = 0;
  for (let i = 0; i < voicedSamples; i += 4) inputPower += audio.readInt16LE(i * 2) ** 2;
  if (!inputPower) return false;
  // Search sample offsets inside the transmitted frame. Echo need not return
  // at the same packet boundaries or amplitude as the original audio.
  for (let start = 0; start < FRAME_SAMPLES && start + voicedSamples <= samples.length / 2; start++) {
    let product = 0;
    let playbackPower = 0;
    for (let i = 0; i < voicedSamples; i += 4) {
      const playback = samples.readInt16LE((start + i) * 2);
      product += audio.readInt16LE(i * 2) * playback;
      playbackPower += playback ** 2;
    }
    if (playbackPower && product ** 2 >= 0.64 * inputPower * playbackPower) return true;
  }
  return false;
}

function classifyIntroductionAudio(frames, history, minimumFrames = 10) {
  const voiced = frames.filter(frame => frame.voiced && frame.audio.length === 320);
  if (voiced.length < minimumFrames || voiced.length > 50) return 'unknown';
  let covered = 0;
  const delays = new Map();
  for (const frame of voiced) {
    const candidates = history.filter(output =>
      output.at <= frame.at + 20 && output.at >= frame.at - MAX_ECHO_DELAY_MS);
    if (!candidates.some(output => output.audio.some(value => value !== 0))) continue;
    covered++;
    const matchingDelays = new Set();
    candidates.forEach((output, index) => {
      const next = candidates[index + 1];
      if (!resemblesPlayback(frame.audio, output, next && next.at - output.at <= 35 ? next : undefined)) return;
      const delay = Math.round((frame.at - output.at) / 20);
      // A return path can jitter by a packet or two. Count each input frame
      // once per delay, even if several adjacent playback frames correlate.
      for (let candidate = delay - 2; candidate <= delay + 2; candidate++) matchingDelays.add(candidate);
    });
    for (const delay of matchingDelays) delays.set(delay, (delays.get(delay) || 0) + 1);
  }
  if (covered < voiced.length * 0.85) return 'unknown';
  const match = Math.max(0, ...delays.values()) / covered;
  if (match >= 0.65) return 'echo';
  return match <= 0.35 ? 'independent' : 'unknown';
}

module.exports = {classifyIntroductionAudio, recordPlayback};
