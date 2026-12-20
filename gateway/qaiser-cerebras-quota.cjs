'use strict';

const { createHash } = require('node:crypto');
const { WorkerQueue } = require('./core.cjs');

const queue = new WorkerQueue(15, 15);
const credentials = new Map();
const inFlight = new WeakMap();
const minute = 60000;

function rateLimit() {
  const error = Error('Qaiser Cerebras capacity temporarily unavailable.');
  error.name = 'CerebrasRateLimitError';
  return error;
}

async function withQaiserQuota({ key, signal, identity = signal, body, request, consume }) {
  const raw = JSON.stringify(body);
  const fingerprint = createHash('sha256').update(raw).digest('hex');
  const pending = identity && (inFlight.get(identity) ?? new Set());
  if (pending?.has(fingerprint)) throw Error('Qaiser Cerebras request already in progress.');
  if (pending) {
    pending.add(fingerprint);
    inFlight.set(identity, pending);
  }

  const deadline = AbortSignal.any([signal, AbortSignal.timeout(12000)].filter(Boolean));
  const credential = createHash('sha256').update(key).digest('hex');
  try {
    return await queue.run(async scopedSignal => {
      const now = Date.now();
      for (const [id, state] of credentials) {
        if (!state.active && now >= Math.max(state.start + minute, state.blockedUntil)) credentials.delete(id);
      }
      const status = credentials.get(credential) ?? {
        start: now, usedRequests: 0, usedTokens: 0, requestLimit: 1000, tokenLimit: 500000,
        blockedUntil: 0, active: 0, prefixes: new Map(),
      };
      credentials.set(credential, status);
      if (now < status.blockedUntil) throw rateLimit();
      if (now >= status.start + minute) {
        status.start = now;
        status.usedRequests = 0;
        status.usedTokens = 0;
      }
      const window = status.start;
      const prefix = body.messages[0]?.content ?? '';
      const prefixHash = createHash('sha256').update(prefix).digest('hex');
      const prefixBytes = Buffer.byteLength(prefix);
      const remainingBytes = Buffer.byteLength(raw) - prefixBytes;
      const estimatedTokens = (status.prefixes.get(prefixHash) ?? prefixBytes) + remainingBytes + body.max_completion_tokens;
      if (status.usedRequests >= status.requestLimit || status.usedTokens + estimatedTokens > status.tokenLimit) throw rateLimit();
      status.usedRequests++;
      status.usedTokens += estimatedTokens;
      status.active++;

      try {
        const response = await request(body, key, scopedSignal);
        for (const [header, field] of [['requests', 'requestLimit'], ['tokens', 'tokenLimit']]) {
          const limit = Number(response.headers.get('x-ratelimit-limit-' + header + '-minute') ??
            response.headers.get('x-ratelimit-limit-' + header));
          if (Number.isSafeInteger(limit) && limit > 0) status[field] = limit;
        }
        if (response.status === 429) {
          const header = response.headers.get('retry-after');
          const seconds = Number(header);
          const retryAt = header && Number.isFinite(seconds) ? Date.now() + seconds * 1000 : Date.parse(header);
          status.blockedUntil = Math.max(status.blockedUntil, Date.now() + 1000,
            Number.isFinite(retryAt) ? retryAt : Date.now() + 5000);
        }
        return await consume(response, usage => {
          const actual = usage?.total_tokens ?? ((usage?.prompt_tokens ?? NaN) + (usage?.completion_tokens ?? NaN));
          if (Number.isSafeInteger(actual) && actual >= 0 && status.start === window) {
            status.usedTokens += actual - estimatedTokens;
          }
          const observed = usage?.prompt_tokens;
          if (Number.isSafeInteger(observed) && observed > 0) {
            if (status.prefixes.size >= 16 && !status.prefixes.has(prefixHash))
              status.prefixes.delete(status.prefixes.keys().next().value);
            status.prefixes.set(prefixHash, Math.min(status.prefixes.get(prefixHash) ?? prefixBytes, observed));
          }
        });
      } finally {
        status.active--;
      }
    }, deadline);
  } finally {
    pending?.delete(fingerprint);
  }
}

module.exports = { withQaiserQuota };
