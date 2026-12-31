'use strict';

const path = require('node:path');
const { loadSilero } = require('../deployment/vicidial-bridge/initial-audio.cjs');

const shortReplies = new Set(['hello', 'yes', 'no', 'okay', 'ok']);
const words = text => typeof text === 'string' && text.replace(/’/g, "'").toLowerCase().match(/[a-z]+(?:'[a-z]+)*/g)?.join(' ');

async function hasIndependentSpeech(pcm, score, minimumFrames = 5, startByte = 0) {
  let consecutive = 0;
  for (let offset = 0; offset + 512 <= pcm.length; offset += 512) {
    const probability = await score(pcm.subarray(offset, offset + 512));
    consecutive = offset + 512 > startByte && probability >= 0.5 ? consecutive + 1 : 0;
    if (consecutive >= minimumFrames) return true;
  }
  return false;
}

async function corroborate({ heard, metrics, pcm, retry, signal, report = () => {} }, createScorer, minimumConfidence, allowOpeningIdentityQuestion = false, allowQuietConfidence = false) {
  const reject = (reason, detail) => { report(reason, detail); return false; };
  const validScore = score => Number.isFinite(score) && score >= 0 && score <= 1;
  const isIdentityQuestion = value => /^(?:hello |hi )?(?:who are you|who is this)$/.test(value || '');
  if (!validScore(heard.confidence)) return reject('primary_confidence_invalid');
  const text = words(heard.text);
  if (!text || !/^[a-z'’ ,.!?]+$/i.test(heard.text)) return reject('transcript_invalid');
  const short = shortReplies.has(text);
  const identityQuestion = allowOpeningIdentityQuestion && isIdentityQuestion(text);
  if (metrics.dbfs < -24) return reject('insufficient_energy');
  if (metrics.voicedMs < (short ? 180 : 450)) return reject('insufficient_voiced_duration');
  if (!short && text.split(' ').length < 2) return reject('unsupported_single_word');
  const confidenceFloor = allowQuietConfidence && metrics.voicedMs >= 600 ? Math.min(minimumConfidence, 0.02) : minimumConfidence;
  if (!short && !identityQuestion && heard.confidence < confidenceFloor) return reject('primary_confidence_below_floor');
  // A repeated decode can agree on an incorrect negation. Leave those turns to the normal gate.
  if (!short && /\b(?:not|no|never|cannot|[a-z]+n't)\b/.test(text)) return reject('negation');
  const speech = await hasIndependentSpeech(pcm, createScorer());
  if (signal.aborted) return reject('silero_timeout');
  if (!speech) return reject('silero_no_speech');
  const validateConfirmation = confirmed => {
    if (signal.aborted) return 'confirmation_timeout';
    if (!confirmed?.text?.trim()) return 'confirmation_missing';
    const repeated = words(confirmed.text);
    if (identityQuestion ? !isIdentityQuestion(repeated) : repeated !== text)
      return 'transcript_disagreement';
    if (!validScore(confirmed.confidence)) return 'confirmation_confidence_invalid';
    if (!short && !identityQuestion && confirmed.confidence < confidenceFloor) return 'confirmation_confidence_below_floor';
  };
  let confirmed = await retry(250);
  let failure = validateConfirmation(confirmed);
  // Retry a matching, marginal confirmation with less padding. A conflicting
  // transcript never earns another decode and both acceptance floors stay fixed.
  if (failure === 'confirmation_confidence_below_floor') {
    report(failure, { retryConfidence: confirmed.confidence, marginMs: 250 });
    confirmed = await retry(150);
    failure = validateConfirmation(confirmed);
  }
  const detail = { retryConfidence: confirmed?.confidence };
  if (failure) return reject(failure, detail);
  report('confirmed', detail);
  return true;
}

function applyPlaybackGain(pcm, gainDb) {
  if (!gainDb || !pcm.length) return pcm;
  let peak = 0;
  for (let i = 0; i < pcm.length; i += 2) peak = Math.max(peak, Math.abs(pcm.readInt16LE(i)));
  const gain = Math.min(10 ** (gainDb / 20), peak ? Math.max(1, 29204 / peak) : 1);
  const output = Buffer.alloc(pcm.length);
  for (let i = 0; i < pcm.length; i += 2) output.writeInt16LE(Math.round(pcm.readInt16LE(i) * gain), i);
  return output;
}

function configureMediaProfile(profile = {}) {
  const { adaptiveSpeech = false, minimumConfidence = 0.15, playbackGainDb = 0, initialSpeechSeconds } = profile;
  if (typeof adaptiveSpeech !== 'boolean' || !Number.isFinite(minimumConfidence) ||
      minimumConfidence < 0.15 || minimumConfidence > 0.55 ||
      !Number.isFinite(playbackGainDb) || playbackGainDb < 0 || playbackGainDb > 6 ||
      (initialSpeechSeconds !== undefined && (!Number.isInteger(initialSpeechSeconds) ||
        initialSpeechSeconds < 20 || initialSpeechSeconds > 25)))
    throw Error('Invalid SIP media profile');
  return { adaptiveSpeech, minimumConfidence, playbackGainDb, ...(initialSpeechSeconds !== undefined && { initialSpeechSeconds }) };
}

async function loadSpeechScorer(modelPath, runtimePath) {
  if (!modelPath) throw Error('Configure SHAHVEX_SIP_SILERO_MODEL for adaptive speech');
  return loadSilero(modelPath, runtimePath ? require(path.resolve(runtimePath)) : undefined);
}

module.exports = { applyPlaybackGain, configureMediaProfile, corroborate, hasIndependentSpeech, loadSpeechScorer };
