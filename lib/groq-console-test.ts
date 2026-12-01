import "server-only";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { db } from "./database";
import { assignedGroqCredential } from "./groq-agent-key";
import { pcAiRequest } from "./pc-ai-engine";
import { testConfig } from "./agent-test";
import type { groqConsoleProfiles } from "./groq-console";

const exec = promisify(execFile);
const utterances = [
  "I am doing well thanks for asking",
  "Before we go on could you explain in one sentence how a solar panel makes electricity",
];

function wav(pcm: Buffer, sampleRate = 24000) {
  const header = Buffer.alloc(44);
  header.write("RIFF"); header.writeUInt32LE(pcm.length + 36, 4); header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24); header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write("data", 36); header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
type CallerClip = { speech: Buffer; recording: Buffer };
let synthetic: Promise<CallerClip[]> | undefined;
async function renderCaller(text: string, sampleRate: number) {
  const { stdout } = await exec("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi",
    "-i", `flite=voice=slt:text=${text}`, "-ar", String(sampleRate), "-ac", "1", "-f", "s16le", "-"],
  { encoding: "buffer", timeout: 8000, maxBuffer: 900000 });
  return stdout;
}
function callerClips() {
  synthetic ??= Promise.all(utterances.map(async text => {
    const [speech, recording] = await Promise.all([renderCaller(text, 16000), renderCaller(text, 24000)]);
    return { speech, recording };
  })).catch(error => { synthetic = undefined; throw error; });
  return synthetic;
}

type Profile = Awaited<ReturnType<typeof groqConsoleProfiles>>[number];
type Event = {type: string; stage?: string; text?: string; data?: string; sampleRate?: number; elapsedMs?: number; samples?:unknown[]};
type Timing = { stage: string; elapsedMs: number };

export async function runGroqConsoleTest(profile: Profile, requestSignal: AbortSignal) {
  const client = await db();
  const id = randomUUID();
  await client.query("UPDATE groq_console_tests SET status='FAILED',ended_at=NOW() WHERE agent_id=$1 AND status='RUNNING' AND started_at<NOW()-INTERVAL '5 minutes'", [profile.id]);
  const claim = await client.query("INSERT INTO groq_console_tests(id,agent_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING id", [id, profile.id]);
  if (!claim.rowCount) return { error: "This agent already has a running test", status: 409 };

  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(260_000)]);
  const transcript: { role: string; content: string }[] = [];
  const timings: Timing[][] = [];
  const recording: Buffer[] = [];
  let session = "", status = "FAILED", usageOrdinal = 0;
  const send = (action: string, body: BodyInit, contentType: string, cleanup = false) =>
    pcAiRequest(`/tester/${action}`, {
      method: "POST", body, signal: cleanup ? AbortSignal.timeout(3500) : signal,
      headers: { "content-type": contentType, "x-shahvex-session": session, "x-shahvex-turn": randomUUID() },
    }, `vici-console-${id}`, 260_000);

  try {
    const config = testConfig.parse({
      goal: "", task: "", instructions: profile.script, knowledge: "", ...profile.config,
      name: profile.name, script: profile.script, first: "ai", voice: profile.voice_id,
      style: profile.style || "Professional", replyProvider: "groq",
    });
    const [credential, clips] = await Promise.all([assignedGroqCredential(profile.id), callerClips()]);
    const groqKey=credential?.key;
    const started = await send("start", JSON.stringify({ agentId: profile.id, config, groqKey }), "application/json");
    if (!started.ok) throw Error("Test worker could not start");
    session = (await started.json()).id;
    if (!/^[0-9a-f-]{36}$/i.test(session)) throw Error("Test worker session unavailable");

    for (const clip of [null, ...clips]) {
      const response = await send("turn", clip ? new Uint8Array(wav(clip.speech, 16000)) : '{"opening":true}', clip ? "audio/wav" : "application/json");
      if (!response.ok) throw Error("Test turn could not complete");
      if (clip) recording.push(clip.recording, Buffer.alloc(7200));
      let answer = "", done = false, hasAudio = false;
      const stages: Timing[] = [];
      for (const line of (await response.text()).trim().split("\n")) {
        if (!line) continue;
        const event: Event = JSON.parse(line);
        if (event.type === "groq-usage" && Array.isArray(event.samples)) {
          const count=(value:unknown)=>typeof value==="number"&&Number.isSafeInteger(value)&&value>=0?value:null;
          const reset=(value:unknown)=>typeof value==="string"&&/^[0-9hms.]{1,30}$/.test(value)?value:null;
          const rows=event.samples.slice(0,20).map(sample=>{
            const v=(sample&&typeof sample==="object"?sample:{}) as Record<string,unknown>;
            return {ordinal:usageOrdinal++,status:count(v.status),prompt:count(v.prompt),completion:count(v.completion),total:count(v.total),
              cached:count(v.cached),tokens:count(v.remainingTokens),requests:count(v.remainingRequests),
              reset_tokens:reset(v.resetTokens),reset_requests:reset(v.resetRequests),token_limit:count(v.tokenLimit),request_limit:count(v.requestLimit)};
          });
          await client.query(`INSERT INTO groq_test_usage(test_id,credential_id,ordinal,http_status,prompt_tokens,completion_tokens,
            total_tokens,cached_tokens,remaining_tokens,remaining_requests,reset_tokens,reset_requests,token_limit,request_limit)
            SELECT $1,$2,ordinal,status,prompt,completion,total,cached,tokens,requests,reset_tokens,reset_requests,token_limit,request_limit
            FROM jsonb_to_recordset($3::jsonb) AS u(ordinal int,status int,prompt bigint,completion bigint,total bigint,cached bigint,
              tokens bigint,requests bigint,reset_tokens text,reset_requests text,token_limit bigint,request_limit bigint)
            ON CONFLICT DO NOTHING`,[id,credential?.id??null,JSON.stringify(rows)]);
        }
        if (event.type === "error") throw Error("Voice worker reported a test error");
        if (event.type === "delta" && event.text) answer += event.text;
        if (event.type === "user" && event.text) transcript.push({ role: "user", content: event.text });
        if (event.type === "timing" && event.stage && Number.isFinite(event.elapsedMs)) stages.push({ stage: event.stage, elapsedMs: event.elapsedMs! });
        if (event.type === "pcm" && event.sampleRate === 24000 && event.data) {
          const pcm = Buffer.from(event.data, "base64");
          if (pcm.some(value => value !== 0)) hasAudio = true;
          recording.push(pcm);
        }
        if (event.type === "done") done = true;
      }
      if (answer.trim()) transcript.push({ role: "assistant", content: answer.trim() });
      timings.push(stages);
      if (!done || !hasAudio || !answer.trim()) throw Error("Test reply or audio was missing");
      recording.push(Buffer.alloc(9600));
      await client.query("UPDATE groq_console_tests SET transcript=$2::jsonb,timings=$3::jsonb WHERE id=$1", [id, JSON.stringify(transcript), JSON.stringify(timings)]);
    }
    const greeting = transcript.find(turn => turn.role === "assistant" && turn.content.toLowerCase().includes(profile.name.toLowerCase()));
    const followup = transcript.at(-1)?.content;
    if (!greeting || transcript[0]?.content !== "Hello." ||
        !timings.at(-1)?.some(event => event.stage === "llm-first-token") ||
        !followup || !/solar|sunlight|photovoltaic/i.test(followup)) throw Error("Greeting or fresh reply did not match the synthetic call");
    status = "PASSED";
  } catch {
    // Keep the test history without exposing provider errors or credentials.
  } finally {
    if (session) await send("stop", "{}", "application/json", true).then(response => response.body?.cancel()).catch(() => {});
    const bytes = recording.reduce((total, part) => total + part.length, 0);
    await client.query("UPDATE groq_console_tests SET status=$2,ended_at=NOW(),transcript=$3::jsonb,timings=$4::jsonb,recording=$5 WHERE id=$1",
      [id, status, JSON.stringify(transcript), JSON.stringify(timings), bytes > 0 && bytes <= 8_000_000 ? wav(Buffer.concat(recording)) : null]);
  }
  return { id, status };
}
