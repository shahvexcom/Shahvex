'use strict';

const { createHash } = require('node:crypto');

const model = 'qwen-3.8-27b';
const contextTokens = 131072;
const queueLimit = 12;
const concurrency = 4;
const windows = [
  { duration: 60_000, limits: [450, 750_000, 150_000] },
  { duration: 86_400_000, limits: [648_000, 1_080_000_000, 216_000_000] },
].map(window => ({ ...window, start: 0, used: [0, 0, 0] }));
const pending = new WeakMap();
const queue = [];
const measuredPrefixes = new Map();
let active = 0;
let blockedUntil = 0;

function rateError() {
  const error = Error('Office Cerebras capacity temporarily unavailable.');
  error.name = 'CerebrasRateLimitError';
  return error;
}

function acquire(signal) {
  signal.throwIfAborted();
  if (active < concurrency) {
    active++;
    return;
  }
  if (queue.length >= queueLimit) throw rateError();
  return new Promise((resolve, reject) => {
    const item = { resume() { signal.removeEventListener('abort', cancel); resolve(); } };
    function cancel() {
      queue.splice(queue.indexOf(item), 1);
      reject(signal.reason);
    }
    queue.push(item);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

async function officeRequest({ key, signal, body, consume }) {
  const identity = signal;
  signal = AbortSignal.any([signal, AbortSignal.timeout(12_000)].filter(Boolean));
  // UTF-8 bytes conservatively reserve tokens until trustworthy usage arrives.
  const size = message => Buffer.byteLength(message.content) + 16;
  const prefix = body.messages[0];
  const suffixBytes = body.messages.slice(1).reduce((sum,message)=>sum+size(message),32) +
    Buffer.byteLength(JSON.stringify(body.response_format ?? ''));
  const bytes = size(prefix) + suffixBytes;
  const prefixHash = createHash('sha256').update(prefix.content).digest('hex');
  const previous = measuredPrefixes.get(prefixHash);
  const output = body.max_completion_tokens;
  if (bytes > 850_000 || output < 1 || output >= contextTokens)
    throw Error('Office Cerebras prompt exceeds the request budget.');
  // Cerebras enforces the model's exact token limit. Reserve the entire available context
  // for a long prompt until the provider reports tokenized usage.
  const input = Math.min(bytes, contextTokens - output, previous === undefined ? Infinity : previous + suffixBytes);
  const fingerprint = createHash('sha256').update(JSON.stringify(body)).digest('hex');
  // Duplicate work on one turn is rejected. Separate calls can have identical prompts.
  const requests = identity ? pending.get(identity) ?? new Set() : new Set();
  if (requests.has(fingerprint)) throw Error('Office Cerebras request already in progress.');
  requests.add(fingerprint);
  if (identity) pending.set(identity, requests);
  let acquired = false;
  let usage;
  const reservations = [];
  try {
    await acquire(signal);
    acquired = true;
    signal.throwIfAborted();
    const now = Date.now();
    if (now < blockedUntil) throw rateError();
    const charge = [1, input + output, input];
    for (const window of windows) {
      if (now >= window.start + window.duration) {
        window.start = now;
        window.used = [0, 0, 0];
      }
      if (charge.some((amount, i) => amount + window.used[i] > window.limits[i])) throw rateError();
    }
    for (const {used} of windows) {
      charge.forEach((amount, i) => { used[i] += amount; });
      reservations.push(used);
    }
    const response = await fetch('https://api.cerebras.ai/v1/chat/completions', {
      method: 'POST', redirect: 'error', signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify(body),
    });
    if (response.status === 429) {
      const retry = response.headers.get('retry-after');
      const seconds = Number(retry);
      const until = retry && Number.isFinite(seconds) ? Date.now() + 1000 * seconds : Date.parse(retry);
      blockedUntil = Math.max(blockedUntil, Date.now() + 1000, Number.isFinite(until) ? until : Date.now() + 5000);
    }
    return await consume(response, value => { usage = value; });
  } finally {
    requests.delete(fingerprint);
    if (usage && Number.isSafeInteger(usage.prompt_tokens) && usage.prompt_tokens >= 0 &&
        Number.isSafeInteger(usage.completion_tokens) && usage.completion_tokens >= 0) {
      if (measuredPrefixes.size >= 16 && !measuredPrefixes.has(prefixHash))
        measuredPrefixes.delete(measuredPrefixes.keys().next().value);
      // A prior full prompt bounds the repeated prefix. Additional turns still reserve their own bytes.
      measuredPrefixes.set(prefixHash,Math.min(previous ?? Infinity,usage.prompt_tokens));
      const cached = usage.prompt_tokens_details?.cached_tokens ?? usage.cached_tokens;
      const uncached = usage.prompt_tokens - (Number.isSafeInteger(cached) && cached >= 0 && cached <= usage.prompt_tokens ? cached : 0);
      for (const used of reservations) {
        used[1] += usage.prompt_tokens + usage.completion_tokens - input - output;
        used[2] += uncached - input;
      }
    }
    if (acquired) {
      const next = queue.shift();
      if (next) next.resume();
      else active--;
    }
  }
}

module.exports = { model, officeRequest };
