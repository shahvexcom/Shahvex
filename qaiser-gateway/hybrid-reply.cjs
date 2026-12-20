'use strict';

const { createSpeechRenderer } = require('../gateway/speech-text.cjs');
const { liveScriptPlayback } = require('../gateway/lauren-playback.cjs');
const cache = require('../gateway/opening-pcm-cache.cjs');
const { birthDateQuestion } = require('../gateway/question-memory.cjs');
const { explicitlyEndsCall, isDirectedAbuse } = require('../gateway/customer-conduct.cjs');
const { customerRequestsHuman, withdrawsHumanRequest } = require('../gateway/handoff-intent.cjs');

const enabled = () => process.env.SHAHVEX_QAISER_HYBRID === '1' && process.env.SHAHVEX_QAISER_TTS === 'pocket';
const normalize = text => text.toLowerCase().replace(/[.!?]+$/, '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
const protectedIntent = text => explicitlyEndsCall(text) || isDirectedAbuse(text) ||
  customerRequestsHuman(text) || withdrawsHumanRequest(text) ||
  /\b(?:consent|agree|transfer|connect|stop|do not call|don't call|opt out|unsubscribe|hang up)\b/i.test(text);

function compileWellbeingTransition(pitch) {
  const intro = /\bdeliver the complete opening[^\r\n]{0,180}:\s*[“"]([^”"\r\n]{1,240})[”"]/i.exec(pitch)?.[1];
  const next = /(?:^|\n)\s*After the customer replies, say:\s*[“"]([^”"\r\n]{1,240})[”"]/i.exec(pitch)?.[1];
  if (!intro || !next || !/\bhow are you(?: doing| feeling)?(?: today)?\?$/i.test(intro) ||
      protectedIntent(next) || birthDateQuestion.test(next)) return [];
  return ["good", "fine", "well", "i am good", "i am fine", "i am well", "i'm good", "i'm fine", "i'm well",
    "i am doing well", "i'm doing well", "i am doing fine", "i'm doing fine", "i am doing good", "i'm doing good"]
    .map(intent => ({prompt:normalize(intro),intent,speech:next}));
}

function compileHybrid(source, pitch = source) {
  const rules = [];
  for (const line of source.split(/\r?\n/)) {
    const rule = /^\s*(?:[-*]\s*)?After [“"]([^”"\n]{1,220})[”"], if the caller says [“"]([^”"\n]{1,100})[”"], say [“"]([^”"\n]{1,140})[”"]\.?\s*$/i.exec(line);
    if (!rule) continue;
    const [, prompt, spokenIntent, speech] = rule;
    if (!/[?.!]$/.test(prompt) || !/^[a-z][a-z ',.!-]*$/i.test(spokenIntent) ||
        protectedIntent(prompt) || protectedIntent(spokenIntent) || protectedIntent(speech) ||
        /\b(?:consent|permission|authoriz|birth|dob|social security|credit card|payment|eligib|qualif|go ahead|may (?:i|we)|can (?:i|we)|would you (?:like|mind)|ready to|proceed|continue)\w*/i.test(prompt + ' ' + speech)) continue;
    rules.push({prompt: normalize(prompt), intent: normalize(spokenIntent), speech});
  }
  return [...rules, ...compileWellbeingTransition(pitch)].slice(0, 64);
}

function selectHybrid(compiled, history, text) {
  if (!enabled() || !compiled?.expandedQaiser || compiled.officeCerebras || !text ||
      protectedIntent(text) || !/^[a-z][a-z ',.!-]*$/i.test(text)) return;
  const last = history.at(-1);
  if (last?.role !== 'assistant' || /\[interrupted\]\s*$/i.test(last.content)) return;
  const candidates = (compiled.hybridRules || []).filter(rule =>
    rule.prompt === normalize(last.content) && rule.intent === normalize(text));
  return candidates.length === 1 ? candidates[0].speech : undefined;
}

function allowsBirthDate(source) {
  return (source || '').split(/\r?\n/).some(line => birthDateQuestion.test(line) &&
    !/\b(?:never|do not|don't|must not|forbidden|prohibited)\b/i.test(line) &&
    /(?:^\s*(?:[-*]|\d+[.)])\s*|\b(?:ask|collect|request|confirm)\b)/i.test(line));
}

function removeUnauthorizedBirthDate(speech) {
  return (speech.match(/[^.!?\n]+[.!?]*/g) || [])
    .filter(sentence => !birthDateQuestion.test(sentence) &&
      !/\b(?:your|the) (?:birth year|(?:month|day|year) (?:and (?:month|day|year) )?you were born)|\b(?:what|which) (?:month|day|year) were you born\b|\bmonth,? day,? and year\b/i.test(sentence))
    .join('').trim();
}

function campaignCacheRevision(campaign, revision, playbackRevision) {
  return campaign && revision ? ['qaiser', campaign, revision, playbackRevision].join(':') : playbackRevision;
}

async function warmHybrid(compiled, port, speed = 1.10, campaign, revision) {
  if (!enabled() || compiled.officeCerebras || !port) return;
  const quotedSpeech = (compiled.mandatory || '').split(/\r?\n/)
    .flatMap(line => {
      const standalone = /^\s*(?:\d+[.)]\s*)?[“"]([^”"\r\n]{1,240})[”"]\s*$/.exec(line)?.[1];
      const question = /^\s*\d+[.)]\s+([^"“”\r\n]{1,239}\?)\s*$/.exec(line)?.[1];
      const instruction = /\b(?:say|reply|respond|announce|close with)[:,]?\s*[“"]([^”"\r\n]{1,240})[”"]/i.exec(line)?.[1];
      return [standalone, question, instruction];
    });
  const texts = new Set([compiled.greeting, compiled.openingPitch, compiled.unclearSpeechPrompt,
    ...(compiled.hybridRules || []).map(rule => rule.speech), ...quotedSpeech.filter(Boolean).slice(0, 64)]);
  const render = createSpeechRenderer({voice:'lauren'});
  const playback = liveScriptPlayback((_, path, init) => fetch('http://127.0.0.1:' + port + path, init), '', false, speed, true);
  let prepared = 0;
  for (const speech of texts) {
    if (!speech || speech.length > 240) continue;
    const text = render(speech).trim();
    const key = cache.key({text,voice:'lauren:pocket-18m-2026-10:0febb94a:' + campaignCacheRevision(campaign,revision,playback.cacheRevision),emotion:'neutral'});
    if (cache.get(key)) { prepared++; continue; }
    const response = await playback.engine(8767,'/stream',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({text,voice_id:'lauren'}),signal:AbortSignal.timeout(15000),
    });
    if (!response.ok || response.headers.get('x-audio-format') !== 'pcm_s16le' ||
        response.headers.get('x-sample-rate') !== '24000' || response.headers.get('x-channels') !== '1') {
      await response.body?.cancel();
      throw Error('Hybrid warm-up returned invalid Pocket TTS audio');
    }
    const pcm = Buffer.from(await response.arrayBuffer());
    if (!pcm.length || pcm.length % 2 || pcm.length > cache.maxEntryBytes) throw Error('Invalid prepared campaign PCM');
    cache.put(key,pcm);
    prepared++;
  }
  return prepared;
}

module.exports = {enabled, compileHybrid, selectHybrid, allowsBirthDate, removeUnauthorizedBirthDate, campaignCacheRevision, warmHybrid};
