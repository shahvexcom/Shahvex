import { randomUUID } from "node:crypto";
import { applySalutation } from "../gateway/conversation-resume.cjs";
import { canonicalQuestion } from "../gateway/question-memory.cjs";
import { isTransferOffer } from "../gateway/handoff-intent.cjs";
import * as openingPcmCache from "../gateway/opening-pcm-cache.cjs";
import { recoveryReply, groundedReplyText, isCustomerQuestion } from "../gateway/conversation-recovery.cjs";
import { createReplayGuard } from "../gateway/reply-integrity.cjs";
import { shared as pcmCache } from "../gateway/tts-pcm-cache.cjs";
import { createSpeechRenderer } from "../gateway/speech-text.cjs";
import { speechBoundary } from "../gateway/speech-boundary.cjs";
import { createEmotionSelector, expressionCapabilityReply, identityVoiceReply } from "../gateway/voice-emotion.cjs";
type Engine = (port: number, path: string, init?: RequestInit) => Promise<Response>;
type Options = { preparedCampaignAudio?: boolean; traceSynthesis?: boolean; leadingPcmMs?: number; cacheRevision?: string; pcmFrameBytes?: number; filterSpeech?: (speech: string) => string; onSpeechPcm?: (speech: string) => void; salutation?: string; allowQuestion?: (speech: string) => boolean; answerOnly?: boolean; requirePurpose?: boolean; responsePrefix?: string; allowRephrase?: boolean; openingAudio?: boolean; preparedAudio?: boolean; cacheAudio?: boolean; maxStatementSentences?: number; outbound?: boolean; completedQuestions?: string[]; introducedName?: string; repetitionRetry?: boolean; allowTimePermission?: boolean; customerText?: string; emotionState?: { turn: number; lastTurn?: number; total?: number }; messages: unknown[]; voice: string; signal: AbortSignal; engine: Engine; send: (event: object) => Promise<void>; timing: (stage: string, details?: object) => Promise<void>; onText: (text: string) => void; phraseStreaming?: boolean; fixedSpeech?: string; continuousFixedSpeech?: boolean };

// Runtime status is never model-authored dialogue, even when copied from history.
function withoutInterruptionMarkers(text: string) {
  return text.replace(/\[\s*(?:interrupted(?: by (?:user|customer))?|interupted|interrupt|NEXT|TRANSFER|END|DNC|CALLBACK|WAIT|REPEAT)\s*\]/gi, "");
}

/** Remove the unwanted stock filler before text, memory and speech. */
function withoutPatienceFiller(text:string){
 return text.replace(/[^.!?]*\b(?:I lost track|I (?:did not|didn't) catch|I(?:'m| am) not sure I (?:caught|understood)|could you (?:please )?clarify what|could you tell me what you(?:'d| would) like to know)[^.!?]*[.!?]?/gi, '').replace(/\b(?:got it[,! .]+)?thank(?:s| you) for your patience[.! ,]*/gi,'');
}

/** Block availability-to-talk questions before transcript, memory, or TTS. */
function isTimePermission(text: string) {
  return /\b(?:(?:is|would|will)\s+(?:it|this|that|now|right now|this time|the time)\b[^.!?]{0,100}\b(?:good|okay|ok|convenient|right|bad)\b[^.!?]{0,40}\btime|(?:is|would)\s+(?:now|this|that|it)\b[^.!?]{0,60}\b(?:okay|ok|convenient)\b|(?:do|would|can|could|may|have|are)\s+(?:you|I|we)\b[^.!?]{0,60}\b(?:minute|moment|time to (?:talk|chat|speak)|time for (?:a|this)|time right now|time now|have (?:the |some |any |a little )?time|free to (?:talk|chat)|available to (?:talk|chat))|(?:can|may|could)\s+(?:I|we)\s+(?:talk|speak|chat)|is\s+(?:the\s+)?time\s+(?:good|okay|ok|convenient))\b/i.test(text);
}

function isInboundHelpPrompt(text: string) {
  return /\b(?:how (?:can|could|may) (?:I|we) (?:help|assist|support)|what (?:can|could|may) (?:I|we) (?:do for you|help you with))\b/i.test(text);
}

function isIdleReply(text: string) {
  return /\b(?:my last point was|can you hear me|are you (?:still )?there)\b/i.test(text) || /^(?:yes[, ]+)?I(?:'m| am) (?:here(?: and listening)?|with you)[.! ]*$|^please go ahead[.! ]*$|^let me know if you have (?:any )?(?:other |more )?questions[.! ]*$/i.test(text.trim());
}

function purposeStatement(text: string) {
  const value=text.trim();
  return !value.includes("?") && !/^(?:got it|okay|ok|thanks|thank you|I(?:'m| am) (?:doing|feeling|fine|good|well))/i.test(value) && (/\b(?:call|calling|contacting|reaching out|reviewing|following up)\b/i.test(value) || value.split(/\s+/).length>=7);
}

/** A single ordered synthesis worker runs independently of the Ollama reader. */
export async function streamAgentReply({ preparedCampaignAudio = false, traceSynthesis = false, salutation, allowQuestion, filterSpeech, onSpeechPcm, answerOnly = false, requirePurpose = false, responsePrefix, allowRephrase = false, messages, voice, signal: turnSignal, engine, send, timing, onText, fixedSpeech, continuousFixedSpeech = false, customerText, emotionState, allowTimePermission = true, completedQuestions = [], maxStatementSentences, outbound=false, introducedName, repetitionRetry = false, openingAudio = false, preparedAudio = false, cacheRevision, pcmFrameBytes = 1920, leadingPcmMs, cacheAudio = process.env.SHAHVEX_TTS_PCM_CACHE === "1", phraseStreaming = (process.env.SHAHVEX_PHRASE_STREAM ?? process.env.SHAHVEX_TEST_PHRASE_STREAM) === "1" }: Options) {
  const speechAbort = new AbortController();
  const signal = AbortSignal.any([turnSignal, speechAbort.signal]);
  const questionAllowed = (speech: string) => !allowQuestion ||
    (!speech.includes("?") && !/^\s*(?:(?:please|and|so|now)[, ]+)*(?:tell me|give me|share|provide|confirm|what|which|where|when|who|how|do you|are you|have you|can you|could you|would you)\b/i.test(speech)) ||
    allowQuestion(speech);
  const addressCustomer = (text: string) => salutation === undefined ? text : applySalutation(text, salutation);
  const audioCache = openingAudio || preparedAudio ? openingPcmCache : pcmCache;
  if (openingAudio || preparedAudio) cacheAudio = true;
  // Inspect complete questions before either transcript or audio is emitted.
  const key=(text:string)=>text.toLowerCase().replace(/^(?:\s*(?:mm[ -]?hmm|okay|ok|got it|thank you|thanks|so|and|coming back to (?:your|the) question)[,:.! ]+)+/i,'').replace(/\b(?:please|currently|at the moment)\b/g,'').replace(/[^a-z0-9 ]/g,'').replace(/\s+/g,' ').trim();
  const questionKey=(text:string)=>/\b(?:may|can|could|mind if)\b.*\b(?:I|we) ask\b/i.test(text)?'permission-to-ask':key(text);
  const completed=new Set(completedQuestions.map(questionKey));
  const introduced=introducedName?.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const repeatedIntroduction=(text:string)=>Boolean(introduced&&new RegExp("\\b(?:this is|my name is|I(?:'m| am))\\s+"+introduced+"\\b",'i').test(text));
  const wellbeingQuestion=/\bhow (?:are you(?: doing| feeling)?|(?:is|was) your day)(?: today)?\s*\?/i;
  const wellbeingAsked=(messages as {role:string;content:string}[]).some(m=>m.role==='assistant'&&wellbeingQuestion.test(m.content));
  const allowClarification = isCustomerQuestion(customerText || (messages as {role:string;content:string}[]).findLast(m=>m.role==="user")?.content);
  const incompleteQuestion = (text: string) => /^\s*(?:(?:sir|ma['’]?am|okay|so|and)[, ]+)*(?:(?:are|is|am|do|does|did|have|has|can|could|would|will|should)\s+(?:you|I|it|this|that|they|we|your)|what|where|who|when|why|how|which)\b/i.test(text) &&
    (!text.includes("?") || /\b(?:based|located|calling)\s*\?$/i.test(text) && /^(?:are|is)\b/i.test(text.trim()));
  const rejectedSpeech = (text: string) => incompleteQuestion(text) || !allowClarification && /\brepeat your last question\b/i.test(text);
  const alreadyAnswered=(text:string)=>text.includes('?')&&(completed.has(questionKey(text))||Boolean(canonicalQuestion(text,completedQuestions))||(wellbeingAsked&&wellbeingQuestion.test(text)));

  const firstTransferWording=(text:string)=>!(messages as {role:string;content:string}[]).some(isTransferOffer)?text.replace(/Would you like me to connect you([^?]*)\?/gi,"Let me connect you$1."):text;
  const replayGuard=createReplayGuard(messages as {role:string;content:string}[],customerText);
  let statementSentences=0,statementWords=0;
  const overStatementBudget=(text:string)=>{if(text.includes("?")||maxStatementSentences===undefined)return false;statementWords+=text.trim().split(/\s+/).length;return ++statementSentences>maxStatementSentences||statementWords>60;};
  const queue: {text: string; source: string}[] = [];
  const selectEmotion = createEmotionSelector({ voice, customerText, state: emotionState, enabled: process.env.SHAHVEX_LISSA_EMOTIONS === "1" && (fixedSpeech === undefined || expressionCapabilityReply(customerText || "") === fixedSpeech || identityVoiceReply(customerText || "", fixedSpeech)) });
  const renderSpeech = createSpeechRenderer({ voice, expressive: process.env.SHAHVEX_LISSA_EXPRESSIVE === "1" && process.env.SHAHVEX_LISSA_EMOTIONS !== "1" });
  let finished = false, failure: unknown, wake: (() => void) | undefined, space: (() => void) | undefined;
  let firstSentence = true, firstPCM = true, sentenceIndex = 0;
  const notify = () => { wake?.(); wake = undefined; space?.(); space = undefined; };
  const abort = () => notify(); signal.addEventListener("abort", abort);
  const worker = (async () => {
    try {
      while (!finished || queue.length) {
        signal.throwIfAborted();
        const item = queue.shift(); space?.(); space = undefined;
        if (!item) { await new Promise<void>(resolve => { wake = resolve; }); continue; }
        const {text, source} = item;
        const index = sentenceIndex++;
        let reported = false;
        let waitingForVoice = Boolean(cacheRevision && voice === "lauren" && (index === 0 || leadingPcmMs !== undefined));
        const leading: Buffer[] = [];
        const preRollFrames = Math.ceil(48 * (leadingPcmMs ?? 100) / pcmFrameBytes);
        const writePcm = async (frame: Buffer, rate: number) => {
          await send({ type: "pcm", sampleRate: rate, data: frame.toString("base64") });
        };
        const forwardPcm = async (frame: Buffer, rate: number) => {
          if (waitingForVoice) {
            let energy = 0;
            for (let i = 0; i < frame.length; i += 2) energy += frame.readInt16LE(i) ** 2;
            const meaningful = energy >= (frame.length / 2) * 80 ** 2;
            if (!meaningful) {
              leading.push(Buffer.from(frame));
              if (leading.length > preRollFrames) leading.shift();
              return false;
            }
            waitingForVoice = false;
            // Preserve a short lead-in ahead of the first strong frame for soft consonants.
            for (const initial of leading) await writePcm(initial, rate);
            if (index === 0) await timing("first-audible-pcm");
            leading.length = 0;
          }
          await writePcm(frame, rate);
          return true;
        };
        const reportPcm = (audible: boolean) => {
          if (!audible || reported) return;
          reported = true;
          onSpeechPcm?.(source);
        };
        const emotion = selectEmotion(text);
        await timing("tts-request-started", { sentenceIndex: index, characters: text.length, ...(emotion !== "neutral" ? { emotion } : {}) });
        // Lissa occasionally returns a valid PCM header followed by only a few
        // milliseconds of a multiword sentence. Wait for a small playable
        // prefix before forwarding, including when reading existing caches.
        const wordCount = (text.match(/[\p{L}\p{N}]+/gu) || []).length;
        const minimumBytes = voice === "lissa" && wordCount > 1
          ? Math.min(700, wordCount * 70) * 48
          : /^how are you doing today[?!.]*$/i.test(text.trim()) ? 3840 : 2;
        for (let attempt = 0; attempt < 3; attempt++) {
          const version = voice !== "lauren" ? voice : process.env.SHAHVEX_QAISER_TTS === "pocket"
            ? "lauren:pocket-18m-2026-10:0febb94a" : "lauren:reference-flow-v1";
          const cacheKey = audioCache.key({text,voice:cacheRevision ? `${version}:${cacheRevision}` : version,emotion});
          const warmedCampaignPcm = preparedCampaignAudio ? openingPcmCache.get(cacheKey) : undefined;
          const cachedPcm=cacheAudio ? warmedCampaignPcm ?? audioCache.get(cacheKey) : undefined;
          const cached=attempt===0 && cachedPcm && cachedPcm.length>=minimumBytes ? cachedPcm : undefined;
          const synthesisAbort = new AbortController();
          let synthesisTimer: ReturnType<typeof setTimeout> | undefined;
          const watchSynthesis = (ms: number) => {
            clearTimeout(synthesisTimer);
            synthesisTimer = setTimeout(() => {
              synthesisAbort.abort(new DOMException("Synthesis stopped producing audio", "TimeoutError"));
            }, ms);
          };
          const synthesisSignal = AbortSignal.any([signal, synthesisAbort.signal,
            AbortSignal.timeout(traceSynthesis ? 45000 : 25000)]);
          if (traceSynthesis) watchSynthesis(25000);
          try {
            const requestId = traceSynthesis && !cached ? randomUUID() : undefined;
            if (requestId) await timing("tts-synthesis-dispatched", { sentenceIndex: index, requestId });
            const response = cached ? new Response(cached,{headers:{'x-audio-format':'pcm_s16le','x-sample-rate':'24000','x-channels':'1'}}) : await engine(8767, "/stream", { method: "POST", signal: synthesisSignal, headers: { "Content-Type": "application/json", ...(index === 0 && process.env.SHAHVEX_QAISER_TTS === "pocket" && { "X-Shahvex-TTS-First": "1" }), ...(requestId && { "X-Shahvex-TTS-Trace": requestId }) }, body: JSON.stringify({ text, voice_id: voice, ...(emotion !== "neutral" ? { emotion } : {}) }) });
            const captured:Uint8Array[]=[];let captureBytes=0;
            await timing(cached?'tts-cache-hit':'tts-cache-miss',{sentenceIndex:index});
            if (!response.ok || !response.body) throw Error("Streaming synthesis failed");
            const rate = Number(response.headers.get("x-sample-rate"));
            if (response.headers.get("x-audio-format") !== "pcm_s16le" || rate !== 24000 || response.headers.get("x-channels") !== "1") { await response.body.cancel(); throw Error("Unexpected synthesis PCM format"); }
            const queueHeader = response.headers.get("x-tts-queue-ms");
            const queueMs = queueHeader === null ? undefined : Number(queueHeader);
            let carry = Buffer.alloc(0), bytes = 0, audible = false;
            for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
              signal.throwIfAborted();
              if (traceSynthesis && chunk.length) watchSynthesis(12000);
              if (requestId && !bytes && chunk.length) await timing("tts-synthesis-first-chunk", { sentenceIndex: index, requestId,
                ...(Number.isFinite(queueMs) && { queueMs }) });
              bytes += chunk.length;
              if(cacheAudio&&!cached){captureBytes+=chunk.length;if(captureBytes<=audioCache.maxEntryBytes)captured.push(Buffer.from(chunk));else captured.length=0;}
              if (bytes > 8_000_000) throw Error("Synthesis exceeds audio safety limit");
              carry = Buffer.concat([carry, chunk]);
              // Forward 40 ms frames instead of waiting for 100 ms of PCM.
              while (carry.length >= pcmFrameBytes && bytes >= minimumBytes) {
                signal.throwIfAborted();
                for (let i = 0; i < pcmFrameBytes && !audible; i += 2) if (Math.abs(carry.readInt16LE(i)) > 3) audible = true;
                if (firstPCM) { firstPCM = false; await timing("first-pcm-received"); }
                if (await forwardPcm(carry.subarray(0, pcmFrameBytes), rate)) reportPcm(audible);
                carry = carry.subarray(pcmFrameBytes);
              }
            }
            if (bytes > 0 && bytes < minimumBytes && attempt < 2) {
              await timing("tts-truncated-retry", { sentenceIndex: index, audioBytes: bytes, attempt: attempt + 1 });
              continue;
            }
            if (bytes < minimumBytes) throw Error("The TTS engine returned empty or truncated audio");
            if (carry.length % 2) throw Error("Malformed PCM stream");
            if (carry.length) {
              signal.throwIfAborted();
              for (let i = 0; i < carry.length && !audible; i += 2) if (Math.abs(carry.readInt16LE(i)) > 3) audible = true;
                if (firstPCM) { firstPCM = false; await timing("first-pcm-received"); }
              if (await forwardPcm(carry, rate)) reportPcm(audible);
            }
            if (!bytes || !audible) throw Error("The TTS engine returned empty or silent audio");
            if (leading.length) {
              for (const frame of leading) await writePcm(frame, rate);
              leading.length = 0;
              reportPcm(audible);
            }
            if(cacheAudio&&!cached&&captureBytes<=audioCache.maxEntryBytes){signal.throwIfAborted();audioCache.put(cacheKey,Buffer.concat(captured));}
            await timing("sentence-synthesis-completed", { sentenceIndex: index, audioBytes: bytes });
            break;
          } finally {
            clearTimeout(synthesisTimer);
          }
        }
      }
    } catch (error) { failure = error; speechAbort.abort(error); notify(); }
  })();
  const enqueue = async (text: string) => {
    let spoken = renderSpeech(text).trim();
    if (!spoken || !/[\p{L}\p{N}]/u.test(spoken.replace(/\[[^\]]*\]/g, ""))) return;
    if (firstSentence) { firstSentence = false; await timing(phraseStreaming ? "first-speakable-phrase" : "first-complete-sentence"); }
    while (spoken) {
      let at = spoken.length <= 480 ? spoken.length : spoken.lastIndexOf(" ", 450);
      if (at <= 0) at = 450;
      while (queue.length >= 32 && !failure) { signal.throwIfAborted(); await new Promise<void>(resolve => { space = resolve; }); }
      if (failure) throw failure; signal.throwIfAborted(); queue.push({text:spoken.slice(0, at).trim(),source:text}); notify();
      spoken = spoken.slice(at).trim();
    }
  };
  let answer = "", phrase = "", pending = "", fillerPrefix = "", firstToken = true, done = false, handoffSpokenInTurn=false;
  try {
    // Trusted server-selected presence checks use the same ordered, cancellable
    // voice path, without inventing a customer utterance or invoking the LLM.
    if (fixedSpeech !== undefined) {
      const addressed = addressCustomer(withoutInterruptionMarkers(fixedSpeech));
      let speech = addressed;
      if (filterSpeech || outbound && isInboundHelpPrompt(addressed)) {
        const filter = (unit: string) => outbound && isInboundHelpPrompt(unit) ? "" : (filterSpeech?.(unit) ?? unit).trim();
        const units: string[] = [];
        let remaining = addressed, boundary: number;
        while ((boundary = speechBoundary(remaining, false, true))) {
          units.push(filter(remaining.slice(0, boundary)));
          remaining = remaining.slice(boundary).trimStart();
        }
        if (remaining) units.push(filter(remaining));
        speech = units.filter(Boolean).join(" ");
      }
      signal.throwIfAborted(); onText(speech);
      if (speech.trim()) await send({ type: "delta", text: speech });
      if (openingAudio && voice === "lauren") {
        // One model utterance keeps the introduction and greeting on the same cadence.
        await enqueue(speech.replace(/\.\s+(?=How are you)/i, ", "));
      } else if (continuousFixedSpeech) {
        await enqueue(speech);
      } else {
        let remaining=speech;
        let boundary:number;
        while((boundary=speechBoundary(remaining, false, true))){await enqueue(remaining.slice(0,boundary));remaining=remaining.slice(boundary).trimStart();}
        if(remaining)await enqueue(remaining);
      }
      finished = true; notify(); await worker;
      if (failure) throw failure;
      await timing("total-synthesis-completed");
      return;
    }
    const response = await engine(11434, "/api/chat", { method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: process.env.SHAHVEX_TEST_OLLAMA_MODEL || "qwen3:4b-instruct", messages:(messages as {role:string;content:string}[]).map(({role,content})=>({role,content})), stream: true, think: false, keep_alive: "30m", options: { num_predict: -1, temperature: 0 } }) });
    if (!response.ok || !response.body) throw Error("Ollama response unavailable");
    const decoder = new TextDecoder();
    const consume = async (line: string) => {
      if (!line.trim()) return;
      signal.throwIfAborted(); if (failure) throw failure;
      const data = JSON.parse(line); if (data.error) throw Error("Ollama inference failed");
      if (done) throw Error("Unexpected data after Ollama completion");
      if (data.message?.tool_calls?.length) throw Error("Unexpected tool call in spoken response");
      if (data.done && data.done_reason === "length") throw Error("Ollama stopped before completing the answer");
      const delta = data.message?.content || "";
      if (typeof delta !== "string") throw Error("Invalid Ollama text");
      if (delta) {
        if (firstToken) { firstToken = false; await timing("llm-first-token"); }
        phrase += delta;
        if (/<\/?(?:think|analysis|tool(?:_call)?|function)(?=[\s>/]|$)|```|^\s*(?:\{|\[\s*["{])/i.test(phrase)) {
          throw Error("Unexpected structured content in spoken response");
        }
        if (answer.length + phrase.length > 64000) throw Error("Response exceeds session safety limit; ask for the remaining detail in a follow-up");
        let boundary: number;
        // Hold questions until complete so split tokens cannot leak into text or audio.
        const phraseAllowed = () => maxStatementSentences===undefined && !(messages as {role:string}[]).some(m=>m.role==='assistant') && !completedQuestions.length && !repeatedIntroduction(phrase) && phraseStreaming && !/^\s*(?:got it\b|thank(?:s| you)\b)/i.test(phrase) && !/^\s*(?:is|are|do|would|will|can|could|may|have)\b/i.test(phrase);
        while ((boundary = phraseAllowed() ? speechBoundary(phrase, true) : speechBoundary(phrase))) {
          let part = addressCustomer(firstTransferWording(groundedReplyText(withoutPatienceFiller(withoutInterruptionMarkers(phrase.slice(0, boundary))),customerText)));
          phrase = phrase.slice(boundary);
          if(answerOnly&&part.includes("?"))continue;
          if (isTransferOffer({role:"assistant",content:part}) && handoffSpokenInTurn) continue;
          if (requirePurpose && !answer.trim() && !purposeStatement(part)) continue;
          if (!part.trim() || outbound && rejectedSpeech(part) || outbound&&isIdleReply(part) || outbound&&isInboundHelpPrompt(part) || overStatementBudget(part) || repeatedIntroduction(part) || alreadyAnswered(part) || !(allowRephrase || replayGuard.allow(part)) || !allowTimePermission && isTimePermission(part) || !questionAllowed(part)) continue;
          if (filterSpeech) part = filterSpeech(part);
          if (!part.trim()) continue;
          if(/^(?:mm[ -]?hmm|okay|ok|got it|thank you|thanks)[.! ,]*$/i.test(part.trim())){fillerPrefix=part;continue;}
          if(fillerPrefix){part=fillerPrefix+' '+part.trimStart();fillerPrefix='';}
          if (!answer && responsePrefix) part = responsePrefix + part.replace(/^\s*(?:sir|ma['’]?am|madam)[, .!]+/i, '');
          if(isTransferOffer({role:"assistant",content:part}))handoffSpokenInTurn=true;
          answer += part; onText(answer);
          await send({ type: "delta", text: part });
          await enqueue(part);
        }
      }
      if (data.done) {
        done = true; await timing("llm-completed", { characters: answer.length });
      }
    };
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      pending += decoder.decode(chunk, { stream: true }); if (pending.length > 128000) throw Error("Invalid model stream");
      let at; while ((at = pending.indexOf("\n")) >= 0) { const line = pending.slice(0, at); pending = pending.slice(at + 1); await consume(line); }
    }
    await consume(pending + decoder.decode()); if (!done) throw Error("Incomplete model response");
    phrase = addressCustomer(firstTransferWording(groundedReplyText(withoutPatienceFiller(withoutInterruptionMarkers(phrase)),customerText)));
    if(/^(?:mm[ -]?hmm|okay|ok|got it|thank you|thanks)[.! ,]*$/i.test(phrase.trim())){fillerPrefix=phrase;phrase='';}
    if (phrase && !(outbound && rejectedSpeech(phrase)) && !(answerOnly&&phrase.includes("?")) && !(handoffSpokenInTurn && isTransferOffer({role:"assistant",content:phrase})) && !(requirePurpose && !answer.trim() && !purposeStatement(phrase)) && !(outbound&&isIdleReply(phrase)) && !(outbound&&isInboundHelpPrompt(phrase)) && !overStatementBudget(phrase) && !repeatedIntroduction(phrase) && !alreadyAnswered(phrase) && (allowRephrase || replayGuard.allow(phrase)) && (allowTimePermission || !isTimePermission(phrase)) && questionAllowed(phrase)) {
      if (filterSpeech) phrase = filterSpeech(phrase);
      if (phrase.trim()) {
        if(fillerPrefix){phrase=fillerPrefix+' '+phrase.trimStart();fillerPrefix='';}
        if (!answer && responsePrefix) phrase = responsePrefix + phrase.replace(/^\s*(?:sir|ma['’]?am|madam)[, .!]+/i, '');
        answer += phrase; onText(answer);
        await send({ type: "delta", text: phrase });
        await enqueue(phrase);
      }
    }
    finished = true; notify(); await worker;
    if (failure) throw failure;
    await timing("total-synthesis-completed");
    if (!answer.trim() && !repetitionRetry) {
      const retryMessages=(messages as {role:string;content:string}[]).map((m,i)=>i===0&&m.role==='system'?{...m,content:m.content+"\nYour previous response replayed conversation history or contained only an acknowledgment and was not spoken. Answer ONLY the latest customer message. Do not copy earlier assistant statements or customer dialogue. Give a substantive response to the customer and continue the unresolved script step. Continue from the next applicable unanswered script step, respecting branches and refusals. If no questions remain, close or follow the supported consented handoff. Never re-ask these answered questions: "+JSON.stringify(completedQuestions)}:m);
      await streamAgentReply({salutation,allowQuestion,filterSpeech,onSpeechPcm,answerOnly,requirePurpose,messages:retryMessages,allowRephrase,responsePrefix,voice,signal,engine,send,timing,onText,customerText,emotionState,allowTimePermission,completedQuestions,maxStatementSentences,outbound,introducedName,repetitionRetry:true,phraseStreaming,cacheAudio,cacheRevision,pcmFrameBytes});
    } else if (!answer.trim() && repetitionRetry) {
      const recovery = answerOnly ? "" : recoveryReply(messages);
      if (recovery) await streamAgentReply({salutation,filterSpeech,onSpeechPcm,messages:[],fixedSpeech:recovery,voice,signal,engine,send,timing,onText,customerText,emotionState,phraseStreaming,cacheAudio});
    }
  } finally { speechAbort.abort(); finished = true; queue.length = 0; notify(); await worker; signal.removeEventListener("abort", abort); }
}

