'use strict';

const { approvedLaurenFiller } = require('./approved-lauren-fillers.cjs');
const { speechBoundary } = require('./speech-boundary.cjs');
const { speechTempo } = require('./speech-tempo.cjs');

const minimumLaurenSpeed = 0.5;
const maximumLaurenSpeed = 2;
const defaultLaurenSpeed = 1;
const liveLaurenSpeed = 1.10;
const deliveries = {
  warm: /\b(?:hello|welcome|good morning|good afternoon|thank you)\b/i,
  empathetic: /\b(?:i’m sorry|i'm sorry|sorry to hear|that sounds difficult)\b/i,
  reassuring: /\b(?:don’t worry|don't worry|no worries|i’m here|i'm here|it’s okay|it's okay)\b/i,
  patient: /\b(?:take your time|i’m listening|i'm listening|one step at a time)\b/i,
  upbeat: /\b(?:wonderful|perfect|great news|fantastic)\b/i,
  firm: /\b(?:i’ll end the call|i'll end the call)\b/i,
};

function previewLines(input) {
  let delivery;
  const lines = [];
  for (const part of input.split(/(\[(?:warm|empathetic|reassuring|patient|upbeat|firm|neutral)\])/i)) {
    if (/^\[\w+\]$/.test(part)) {
      delivery = part.slice(1,-1).toLowerCase();
      continue;
    }
    for (const sentence of part.trim().split(/(?<=[.!?])\s+|\n+/).filter(Boolean)) {
      const filler = /^([^,]+),\s+(.+)$/.exec(sentence);
      const fragments = filler && approvedLaurenFiller(filler[1]) ? [filler[1], filler[2]] : [sentence];
      for (const fragment of fragments) lines.push({
        text:fragment.trim(), delivery:delivery || Object.keys(deliveries).find(style=>deliveries[style].test(fragment)) || 'neutral',
      });
    }
  }
  return lines;
}

function laurenPlayback(engine, speed, delivery, useFillers = true, limitThreads = false) {
  return async (port, path, init = {}) => {
    if (port !== 8767 || path !== '/stream' || typeof init.body !== 'string') return engine(port,path,init);
    const input = JSON.parse(init.body);
    if (input.voice_id !== 'lauren') return engine(port,path,init);
    init.signal?.throwIfAborted();
    const approved = useFillers && process.env.SHAHVEX_QAISER_TTS !== "pocket" ? approvedLaurenFiller(input.text) : undefined;
    const result = approved || await engine(port,path,{
      ...init, body:JSON.stringify({...input,...(delivery && delivery!=='neutral'?{delivery}:{})}),
    });
    return speechTempo(result,speed,init.signal,limitThreads);
  };
}

function liveScriptPlayback(engine, speech, transfer = false, speed = liveLaurenSpeed, traceSynthesis = false) {
  const fixedSpeech = transfer
    ? speech.replace(/^(Got it|Thank you|Thanks)\.\s+([A-Z])/i, (_, acknowledgment, initial) => `${acknowledgment}, ${initial.toLowerCase()}`)
    : speech;
  // Long, validated conversational replies can release a complete first
  // sentence without waiting for the rest of the utterance to synthesize.
  const earlyBoundary = process.env.SHAHVEX_QAISER_TTS === 'pocket' &&
    fixedSpeech.length >= 150 && speechBoundary(fixedSpeech, false, true);
  const splitReply = earlyBoundary >= 35 && earlyBoundary <= 120 && !fixedSpeech.slice(0, earlyBoundary).includes('?');
  return {
    fixedSpeech,
    engine: laurenPlayback(engine, speed, undefined, true, traceSynthesis),
    ...(traceSynthesis && {traceSynthesis}),
    continuousFixedSpeech: transfer || (speech.includes('?') && !splitReply),
    preparedAudio: transfer,
    cacheAudio: true,
    cacheRevision: `lauren-live-script-v1:speed-${speed}`,
    pcmFrameBytes: 960,
  };
}

module.exports = { minimumLaurenSpeed, maximumLaurenSpeed, defaultLaurenSpeed, liveLaurenSpeed, previewLines, laurenPlayback, liveScriptPlayback };
