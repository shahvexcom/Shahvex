/* eslint-disable @typescript-eslint/no-require-imports -- Loaded by the standalone CommonJS voice worker. */
'use strict';

const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { parseEnv } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const model = "openai/gpt-oss-20b";
const { adapter } = require('./provider-benchmark.cjs');

function serverKey() {
  if (process.env.GROQ_API_KEY) return process.env.GROQ_API_KEY;
  // The standalone PC worker does not load Next's environment files.
  const file = process.env.SHAHVEX_GROQ_KEY_FILE || resolve(process.cwd(), '.env');
  try {
    return parseEnv(readFileSync(file, 'utf8')).GROQ_API_KEY;
  } catch {
    throw new Error('Groq key is unavailable');
  }
}

// Synthetic sessions overlap through recognition and playback. Pace their
// fresh requests so a shared credential can honor the provider's retry window.
let testTail = Promise.resolve();
async function runTestGeneration(generate, messages, signal, onDelta) {
  const previous = testTail;
  let release;
  testTail = new Promise(resolve => { release = resolve; });
  await previous;
  try {
    let spoke = false;
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      try {
        return await generate(messages, signal, delta => { spoke = true; onDelta(delta); });
      } catch (error) {
        const info = error.benchmarkDiagnostic;
        if (signal.aborted || spoke || attempt >= 4 || info?.httpStatus !== 429) throw error;
        const retry = Math.max(750, info.retryAfterMs ?? 3000);
        if (retry > 45000) throw error;
        console.info("Groq console shared-key pacing", { status: 429, retryMs: retry });
        await delay(retry + 100, undefined, { signal });
      }
    }
  } finally {
    release();
  }
}

// Match the conversation worker's existing incremental reply contract.
function groqReply(messages, signal, key, synthetic = false, onUsage) {
  const stop = new AbortController();
  const combined = AbortSignal.any([signal, stop.signal]);
  const generate = adapter('groq', {
    key: key ?? serverKey(),
    model,
    maxCompletionTokens: 512,
    onUsage: onUsage && ((usage,response) => onUsage(usageRecord(usage,response))),
  });
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const write = (event) => controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
      try {
        const onDelta = (content) => {
          combined.throwIfAborted();
          write({ message: { content }, done: false });
        };
        if (synthetic) await runTestGeneration(generate, messages, combined, onDelta);
        else await generate(messages, combined, onDelta);
        combined.throwIfAborted();
        write({ done: true });
        controller.close();
      } catch (error) {
        if (synthetic && !combined.aborted) {
          const info = error.benchmarkDiagnostic;
          console.warn("Groq console synthetic generation failed", info?.httpStatus, info?.groqErrorCode, info?.finishReason);
        }
        if (!stop.signal.aborted) controller.error(new Error('Groq reply stream failed'));
      }
    },
    cancel() {
      stop.abort();
    },
  });
  return new Response(stream, { headers: { 'content-type': 'application/x-ndjson' } });
}

function usageRecord(usage, response) {
  const number = value => value !== null && value !== undefined && /^\d+$/.test(String(value)) &&
    Number.isSafeInteger(Number(value)) ? Number(value) : null;
  const header = name => response?.headers.get(name) ?? null;
  return {
    prompt: number(usage?.prompt_tokens), completion: number(usage?.completion_tokens), total: number(usage?.total_tokens),
    status: response?.status ?? null,
    cached: number(usage?.prompt_tokens_details?.cached_tokens ?? usage?.cached_tokens),
    tokenLimit: number(header('x-ratelimit-limit-tokens')), requestLimit: number(header('x-ratelimit-limit-requests')),
    remainingTokens: number(header('x-ratelimit-remaining-tokens')),
    remainingRequests: number(header('x-ratelimit-remaining-requests')),
    resetTokens: header('x-ratelimit-reset-tokens'), resetRequests: header('x-ratelimit-reset-requests'),
  };
}

async function groqStructuredReply(init, key, onUsage, failOnRateLimit = false) {
  const { messages, format, maxCompletionTokens } = JSON.parse(String(init.body));
  const request = async () => { try {return await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key ?? serverKey()}` },
    redirect: 'error',
    signal: init.signal,
    body: JSON.stringify({
      model, reasoning_effort: 'low', temperature: 0,
      max_completion_tokens: Number.isInteger(maxCompletionTokens) && maxCompletionTokens >= 128 && maxCompletionTokens <= 8000 ? maxCompletionTokens : 8000,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: `Return one JSON object matching this schema: ${JSON.stringify(format)}` },
        ...messages,
      ],
    }),
  });
    } catch(error){onUsage?.(usageRecord(null,null));throw error;}
  };
  let response = await request();
  const retryAfter = response.headers.get('retry-after');
  const wait = retryAfter === null ? NaN : Number(retryAfter)*1000;
  if ([408,500,502,503,504].includes(response.status) || (!failOnRateLimit && response.status===429 && wait>=0 && wait<=700)) {
    onUsage?.(usageRecord(null,response));
    await response.body?.cancel();
    await delay(Number.isFinite(wait)?Math.max(100,Math.min(wait,700)):200,undefined,{signal:init.signal});
    response = await request();
  }
  if (!response.ok) {
    onUsage?.(usageRecord(null,response));
    let code;
    try {
      const error = (await response.json()).error;
      const value = error?.code || error?.type;
      if (typeof value === 'string' && /^[a-z_]{1,48}$/i.test(value)) code = value;
    } catch {}
    const failure = new Error(`Groq structured response unavailable (HTTP ${response.status}${code ? `, ${code}` : ''})`);
    if (response.status === 429 || (response.status === 413 && code === 'rate_limit_exceeded')) {
      failure.name = 'GroqRateLimitError';
    }
    throw failure;
  }
  let data;
  try { data=await response.json(); } finally { onUsage?.(usageRecord(data?.usage,response)); }
  const choice = data?.choices?.[0];
  if (choice?.finish_reason !== 'stop' || typeof choice.message?.content !== 'string') {
    throw new Error('Incomplete Groq structured response');
  }
  return Response.json({ message: { content: choice.message.content } });
}

module.exports = { groqReply, groqStructuredReply, usageRecord };
