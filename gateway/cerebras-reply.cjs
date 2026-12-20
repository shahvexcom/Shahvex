"use strict";

const { usageRecord } = require("./groq-reply.cjs");
const { withQaiserQuota } = require("./qaiser-cerebras-quota.cjs");
const model = "gpt-oss-120b";
const office = require("./office-cerebras.cjs");

async function cerebrasSpeechStream(
  messages,
  key,
  signal,
  onUsage,
  officeRuntime = false,
  qaiserRuntime = false,
) {
  if (typeof key !== "string" || !/^[!-~]{8,2000}$/.test(key))
    throw Error("Cerebras API key is missing or invalid.");
  const body = {
    model,
    reasoning_effort: "low",
    reasoning_format: "hidden",
    stream: true,
    stream_options: { include_usage: true },
    max_completion_tokens: 400,
    messages,
  };
  if (officeRuntime) {
    // Keep the quota lease until the upstream stream completes or is cancelled.
    body.reasoning_effort = "none";
    delete body.reasoning_format;
    const output = new TransformStream();
    const writer = output.writable.getWriter();
    void office
      .officeRequest({
        key,
        signal,
        body: { ...body, model: office.model },
        async consume(response, account) {
          const speech = await decodeSpeech(response, onUsage, account);
          await speech.body.pipeTo(
            new WritableStream({
              write: (chunk) => writer.write(chunk),
              close: () => writer.close(),
              abort: (error) => writer.abort(error),
            }),
          );
        },
      })
      .catch((error) => writer.abort(error).catch(() => {}));
    return new Response(output.readable);
  }
  if (qaiserRuntime) {
    const output = new TransformStream();
    const stop = new AbortController();
    const writer = output.writable.getWriter();
    void writer.closed.catch(error => stop.abort(error));
    void withQaiserQuota({
      key, identity: signal, signal: AbortSignal.any([signal, stop.signal].filter(Boolean)), body, request,
      async consume(response, account) {
        const speech = await decodeSpeech(response, onUsage, account);
        await speech.body.pipeTo(new WritableStream({
          write: chunk => writer.write(chunk),
          close: () => writer.close(),
          abort: error => writer.abort(error),
        }));
      },
    }).catch(error => writer.abort(error).catch(() => {}));
    return new Response(output.readable);
  }
  const response = await request(body, key, signal);
  return decodeSpeech(response, onUsage);
}

function request(body, key, signal) {
  return fetch("https://api.cerebras.ai/v1/chat/completions", {
    method: "POST",
    redirect: "error",
    signal,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + key,
    },
    body: JSON.stringify(body),
  });
}

async function decodeSpeech(response, onUsage, account) {
  if (!response.ok || !response.body) {
    onUsage?.({ ...usageRecord(null, response), provider: "cerebras" });
    await response.body?.cancel();
    const error = Error(
      `Cerebras speech stream unavailable (HTTP ${response.status})`,
    );
    if (response.status === 429) error.name = "CerebrasRateLimitError";
    throw error;
  }
  let pending = "",
    stopped = false,
    done = false;
  const encoder = new TextEncoder();
  const body = response.body.pipeThrough(new TextDecoderStream()).pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        pending += chunk;
        if (pending.length > 128000) throw Error("Invalid Cerebras stream");
        let end;
        while ((end = pending.indexOf("\n")) >= 0) {
          const line = pending.slice(0, end).trimEnd();
          pending = pending.slice(end + 1);
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (data === "[DONE]") {
            done = true;
            continue;
          }
          const event = JSON.parse(data);
          if (event.error) throw Error("Cerebras speech stream failed");
          if (event.usage) {
            account?.(event.usage);
            onUsage?.({
              ...usageRecord(event.usage, response),
              provider: "cerebras",
            });
          }
          const choice = event.choices?.[0];
          if (choice?.delta?.tool_calls)
            throw Error("Unexpected action in Cerebras speech stream");
          if (choice?.delta?.content)
            controller.enqueue(
              encoder.encode(
                JSON.stringify({ message: { content: choice.delta.content } }) +
                  "\n",
              ),
            );
          if (choice?.finish_reason === "stop") stopped = true;
        }
      },
      flush(controller) {
        if (!stopped || !done) throw Error("Incomplete Cerebras speech stream");
        controller.enqueue(encoder.encode('{"done":true}\n'));
      },
    }),
  );
  return new Response(body);
}

async function cerebrasStructuredReply(
  {
    messages,
    format,
    maxCompletionTokens = 700,
    signal,
    officeRuntime = false,
    officeBots = false,
    cacheKey,
    qaiserRuntime = false,
  },
  key,
  onUsage,
) {
  if (typeof key !== "string" || !/^[!-~]{8,2000}$/.test(key))
    throw Error("Cerebras API key is missing or invalid.");
  const body = {
    model,
    reasoning_effort: "low",
    reasoning_format: "hidden",
    max_completion_tokens: maxCompletionTokens,
    response_format: { type: "json_object" },
    messages: [
      {
        role: "system",
        content: `Return one JSON object matching this schema: ${JSON.stringify(format)}`,
      },
      ...messages,
    ],
  };
  if (officeRuntime) {
    body.reasoning_effort = officeBots ? "low" : "none";
    if (!officeBots) delete body.reasoning_format;
    body.messages = messages;
    body.stream = true;
    body.stream_options = { include_usage: true };
    if (cacheKey) body.prompt_cache_key = cacheKey;
    body.response_format = {
      type: "json_schema",
      json_schema: {
        name: "voice_turn",
        strict: true,
        schema: { ...format, required: Object.keys(format.properties) },
      },
    };
    return office.officeRequest({
      key,
      signal,
      body: { ...body, model: officeBots ? model : office.model },
      consume: (response, account) =>
        decodeOfficeStructured(response, onUsage, account),
    });
  }
  if (qaiserRuntime) return withQaiserQuota({
    key, signal, body, request,
    consume: (response, account) => decodeStructured(response, onUsage, account),
  });
  return decodeStructured(await request(body, key, signal), onUsage);
}

async function decodeOfficeStructured(response, onUsage, account) {
  const speech = await decodeSpeech(response, onUsage, account);
  const decoder = new TextDecoder();
  let content = "";
  for await (const chunk of speech.body) {
    const event = JSON.parse(decoder.decode(chunk));
    content += event.message?.content ?? "";
    if (content.length > 16_000)
      throw Error("Invalid Cerebras action response size.");
  }
  return Response.json({ message: { content } });
}

async function decodeStructured(response, onUsage, account) {
  const payload = await response.json().catch(() => null);
  account?.(payload?.usage);
  onUsage?.({ ...usageRecord(payload?.usage, response), provider: "cerebras" });
  if (!response.ok) {
    const error = Error(
      `Cerebras structured response unavailable (HTTP ${response.status})`,
    );
    if (response.status === 429) error.name = "CerebrasRateLimitError";
    throw error;
  }
  const choice = payload?.choices?.[0];
  if (
    choice?.finish_reason !== "stop" ||
    typeof choice.message?.content !== "string"
  )
    throw Error("Incomplete Cerebras structured response.");
  return Response.json({ message: { content: choice.message.content } });
}

module.exports = { cerebrasStructuredReply, cerebrasSpeechStream, model };
