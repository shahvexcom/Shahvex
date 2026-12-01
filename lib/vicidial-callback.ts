import { strictCampaign, scriptedOpening, authorizedRule } from "../gateway/strict-campaign.cjs";
import { dialerReplyProvider } from "../gateway/dialer-reply-provider.cjs";
import { scenarioAnnouncement } from "../gateway/scenario-policy.cjs";
import { configuredTransferAnnouncement, requestedTransferAnnouncement, requiresTransferAcceptance, transferConsent, withdrawsHumanRequest } from "../gateway/handoff-intent.cjs";
import { rememberQuestions } from "../gateway/question-memory.cjs";
import { scriptQuestionProgress } from "../gateway/reply-integrity.cjs";
import { FLOW_REVISION, applySalutation, knownSalutation, conversationalPolarity } from "../gateway/conversation-resume.cjs";
import {
  directPrefixReadSql,
  directAdmissionSql,
  turnAdmissionSql,
  turnCompletionSql,
} from "./vicidial-turn-admission";
import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "./database";
import { decryptCredential } from "./credential-crypto";
import { verifyBridgeSignature } from "./vicidial-bridge";
import { vicidialRequest } from "./vicidial";
import { vicidialLiveConfig } from "./vicidial-config";
// @ts-ignore -- Explicit current TS voice source; no change to tsconfig or other routes.
import { newTest, sessions, vicidialTestConfig, type TestConfig } from "./agent-test.ts";
// @ts-ignore -- Explicit current TS voice source; no change to tsconfig or other routes.
import { handleTestSession } from "./agent-test-speculative.ts";
// @ts-ignore -- Explicit current TS voice source; no change to tsconfig or other routes.
import { pcAiRequest } from "./pc-ai-engine.ts";
import {
  collectVicidialResult,
  syncVicidialComments,
  transferVicidialCall,
  retryVicidialSyncJobs,
  hasTransferConsent,
  hasRequestedHumanHandoff,
  prepareRequestedHumanHandoff,
  conversationHash,
  qualificationHash,
} from "./vicidial-results";
import { queueAgentAllowed, reconcileVicidialQueues } from "./vicidial-queue";
import { syncVicidialRecording } from "./vicidial-recording";
import {
  reserveAgent,
  mediaReady,
  setRuntimeState,
  releaseConfirmedAgent,
} from "./agent-runtime";
import { confirmHumanHandoff } from "./vicidial-handoff";
import { bpoEntitlements, bpoLeadUsage } from "./bpo-entitlements";

const message = z
  .object({
    action: z.enum([
      "connected",
      "listen",
      "turn",
      "interrupt",
      "ended",
      "recording",
      "retry-sync",
      "maintenance",
      "heartbeat",
      "hangup",
      "recover",
      "human-answered",
      "customer-ended",
      "media-ready",
      "resolve-prefix",
      "call-state",
      "playback-complete",
    ]),
    eventId: z.string().uuid(),
    externalCallId: z.string().regex(/^[\w-]{16,40}$/),
    audioUuid: z.string().uuid().optional(),
    agentUser: z
      .string()
      .regex(/^[\w-]{2,20}$/)
      .optional(),
    asteriskUniqueid: z.string().max(100).optional(),
    asteriskLinkedid: z.string().max(100).optional(),
    activeCallIds: z.array(z.string().uuid()).max(10000).optional(),
    humanUser: z
      .string()
      .regex(/^[\w-]{2,20}$/)
      .optional(),
    callId: z.string().uuid().optional(),
    text: z.string().max(4000).optional(),
    audio: z.string().max(2800000).optional(),
    turnFinal:z.boolean().optional(),
    completedTurnId:z.string().min(1).max(80).optional(),
    opening: z.boolean().optional(),
    silenceOpening: z.boolean().optional(),
    unclearSpeech: z.boolean().optional(),
    handoffFailed: z.boolean().optional(),
    interruptedHandoff: z.string().uuid().optional(),
    retryFailedSpeech: z.boolean().optional(),
    silenceStep: z.number().int().min(1).max(4).optional(),
    recordingUrl: z.string().url().max(2000).optional(),
    recordingId: z.string().max(100).optional(),
    aiRecordingId: z.string().uuid().optional(),
    recordingSize: z.number().int().min(44).max(1000000044).optional(),
    durationSeconds: z.number().int().min(0).max(86400).optional(),
    endInitiation: z.object({
      reason: z.enum(["call_answer_detection", "voicemail_detected", "customer_request", "audio_link_timeout", "media_pipeline_failure", "no_speech_timeout", "initial_no_speech_timeout", "no_customer_speech_deadline", "script_duration_limit", "call_duration_limit", "audio_bridge_failure", "no_business_outcome_timeout", "customer_silence_timeout", "abusive_language", "groq_rate_limit"]),
      decidedAt: z.string().datetime(),
      evidence: z.string().max(100),
      disposition: z.string().regex(/^[A-Z0-9]{1,6}$/).optional(),
    }).strict().optional(),
  })
  .strict();
const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "cache-control": "no-store", "x-shahvex-callback-revision": FLOW_REVISION, "x-shahvex-call-cleanup-revision": "REC444-1" } });
function campaignSilenceSeconds(snapshot: unknown) {
  const value = (snapshot as { campaignSettings?: { callControls?: { silenceSeconds?: number } } } | null)
    ?.campaignSettings?.callControls?.silenceSeconds;
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 600 ? value : undefined;
}

function businessQuestionCount(snapshot: { script?: string; instructions?: string; knowledge?: string }, history: ConversationTurn[] = []) {
  const questions = scriptQuestionProgress(snapshot.script, rememberQuestions(history.map(turn => turn.businessResponse
    ? {...turn, content:turn.businessResponse, conversationOnly:false} : turn)), {
    instructions: snapshot.instructions,
    knowledge: snapshot.knowledge,
    outcomes: new Map(history.flatMap(turn => (turn.questionDispositions || []).map(step => [step.questionId, step.outcome]))),
  });
  return new Set(questions.filter((step: { applicability: string }) => step.applicability !== "not_applicable")
    .map((step: { id: string }) => step.id)).size;
}
type QuestionDisposition = { questionId: string; outcome: "unclear" | "unanswered" };
type ConversationTurn = { businessOutcome?: boolean; questionDispositions?: QuestionDisposition[]; role: "user" | "assistant"; content: string; conversationOnly?: boolean; businessResponse?: string; handoffTurnId?: string; handoffAnnouncement?: string; scenarioHandoff?: "assistance" | "requested" | "repeat"; scriptFinalYes?: boolean; handoffPlayed?: boolean; handoffFailedTurnId?: string; strictHandoffRule?: string };
// Installed VICIdial builds use either callerid or call_id for the same native call code.
async function stopCallVoice(call: { id: string; voice_session_id?: string }) {
  const sessionId = call.voice_session_id;
  if (!sessionId) return;
  if (process.env.SHAHVEX_PC_AI_URL) {
    const response = await pcAiRequest(
      "/tester/stop",
      { method: "POST", headers: { "x-shahvex-session": sessionId }, body: "{}" },
      `vici-${call.id}`,
    );
    if (!response.ok && response.status !== 404) throw Error("Voice worker cleanup pending");
  } else {
    sessions.get(sessionId)?.abort?.abort();
    sessions.delete(sessionId);
  }
}

function nativeStatusReader(body: string) {
  const [header, row, ...extra] = body.trim().split(/\r?\n/);
  const headers = header.replace(/^\uFEFF/, "").split("|").map(field => field.trim().toLowerCase());
  const values = row?.split("|") || [];
  const valid = extra.length === 0 && headers.length === values.length &&
    new Set(headers).size === headers.length;
  const get = (name: string) => valid ? values[headers.indexOf(name)]?.trim() || "" : "";
  return (name: string) => get(name) || (name === "call_id" ? get("callerid") : "");
}

function callFirstSpeaker(call: { id: string; agent_id: string; script_snapshot?: unknown }) {
  const snapshot = call.script_snapshot as Partial<TestConfig> | null | undefined;
  return (dialerReplyProvider(`vici-${call.id}`, call.agent_id, snapshot?.replyProvider) === "groq" && (!strictCampaign(snapshot?.script) || scriptedOpening(strictCampaign(snapshot?.script)))) ||
    snapshot?.first !== "customer" ? "ai" : "customer";
}

async function startVoice(callId: string, agentId: string, config: TestConfig) {
  const owner = `vici-${callId}`,
    voiceConfig = vicidialTestConfig.parse(config);
  const credential = dialerReplyProvider(owner, agentId, voiceConfig.replyProvider) === "groq"
    ? await (await import("./groq-agent-key")).assignedGroqCredential(agentId)
    : undefined;
  const groqKey = credential?.key;
  if (credential || voiceConfig.voice === "lauren" || voiceConfig.replyProvider === "groq") {
    const { rows:[row] } = await (await db({ensureSchema:false})).query<{lauren_speed:number}>(
      `UPDATE agent_calls c SET script_snapshot=c.script_snapshot||jsonb_strip_nulls(jsonb_build_object(
        'groqCredentialId',$2::text,'laurenSpeed',a.lauren_speed))
        FROM agents a WHERE c.id=$1 AND a.id=c.agent_id RETURNING a.lauren_speed`,
      [callId,credential?.id??null],
    );
    if (row) voiceConfig.laurenSpeed=row.lauren_speed;
  }
  if (process.env.SHAHVEX_PC_AI_URL) {
    const response = await pcAiRequest(
      "/tester/start",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentId, config: voiceConfig,requirePlaybackAck:true,groqKey }),
      },
      owner,
    );
    if (!response.ok) throw Error("Shared voice engine could not start");
    return String((await response.json()).id);
  }
  const id=newTest(owner, agentId, voiceConfig, groqKey);
  const session=sessions.get(id);if(session)session.requirePlaybackAck=true;
  return id;
}

// Only turn-signing material is cached. The atomic SQL rechecks the current
// encrypted secret before claiming an event or touching the customer call.
const turnConnections = new Map<string, { until: number; value: any }>();
export async function vicidialCallback(request: Request) {
  const connectionId = request.headers.get("x-shahvex-connection") || "";
  if (!z.string().uuid().safeParse(connectionId).success)
    return json({ error: "Unauthorized" }, 401);
  const parts: Uint8Array[] = [];
  let size = 0;
  if (request.body)
    for await (const chunk of request.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > 3000000) return json({ error: "Payload too large" }, 413);
      parts.push(chunk);
    }
  const bytes = Buffer.concat(parts),
    path = new URL(request.url).pathname;
  const parsed = message.safeParse(JSON.parse(bytes.toString()));
  if (!parsed.success) return json({ error: "Invalid event" }, 400);
  const v = parsed.data;
  const bridgeRecording = v.action === "recording" && v.aiRecordingId;
  // A call already exists before the bridge can finalize its WAV. Avoid
  // waiting on unrelated schema setup when the website has just started.
  const pool = await db({ ensureSchema: !bridgeRecording });
  const cached =
    v.action === "turn" && process.env.SHAHVEX_TURN_CONNECTION_CACHE === "1"
      ? turnConnections.get(connectionId)
      : undefined;
  const prefixRead =
    process.env.SHAHVEX_DIRECT_ATOMIC_ADMISSION === "1" &&
    v.action === "resolve-prefix" &&
    Boolean(v.audioUuid);
  let c =
    cached && cached.until > Date.now()
      ? cached.value
      : (
          await pool.query(
            prefixRead
              ? directPrefixReadSql
              : v.action === "listen"
                ? `SELECT c.*, (
                    SELECT row_to_json(a) FROM (
                      SELECT id,status,transfer_status,voice_session_id,vicidial_call_id,direct_audio_uuid,ai_leg_released
                      FROM agent_calls WHERE id=$2 AND voip_connection_id=c.id
                    ) a
                  ) AS listen_call FROM voip_connections c WHERE c.id=$1`
                : "SELECT * FROM voip_connections WHERE id=$1",
            prefixRead
              ? [connectionId, v.audioUuid!.slice(0, 4)]
              : v.action === "listen" ? [connectionId, v.callId || null] : [connectionId],
          )
        ).rows[0];
  const signed = () =>
    !!c?.bridge_secret_ciphertext &&
    verifyBridgeSignature(
      decryptCredential(c.bridge_secret_ciphertext),
      request.headers.get("x-shahvex-timestamp") || "",
      request.headers.get("x-shahvex-signature") || "",
      request.method,
      path,
      bytes,
    );
  if (!signed() && cached) {
    turnConnections.delete(connectionId);
    c = (
      await pool.query("SELECT * FROM voip_connections WHERE id=$1", [
        connectionId,
      ])
    ).rows[0];
  }
  if (!signed()) return json({ error: "Unauthorized" }, 401);
  if (process.env.SHAHVEX_TURN_CONNECTION_CACHE === "1") {
    if (turnConnections.size >= 256)
      turnConnections.delete(turnConnections.keys().next().value!);
    turnConnections.set(connectionId, { until: Date.now() + 30000, value: c });
  }
  const live = vicidialLiveConfig.parse(c.live_config);
  if ((!live.enabled || !c.enabled) && v.action === "connected")
    return json({ error: "Live calling disabled" }, 409);
  // WAVs are finalized on the bridge. Publish their metadata with one
  // idempotent update, independently of call teardown and event leases.
  if (bridgeRecording) {
    if (!v.callId) return json({ error: "Call ID required" }, 400);
    const recordingId = bridgeRecording;
    const direct = v.externalCallId.startsWith("direct-");
    if (direct && v.externalCallId !== "direct-" + recordingId.replaceAll("-", ""))
      return json({ error: "Recording identity mismatch" }, 409);
    const url = new URL(`/recordings/${recordingId}.wav`, live.bridgeUrl).href;
    const linked = await pool.query(
      `UPDATE agent_calls
       SET ai_recording_id=$1,recording_id=$1,recording_url=$2,
           recording_size_bytes=GREATEST(recording_size_bytes,$3),
           recording_active=FALSE,updated_at=NOW()
       WHERE id=$4 AND voip_connection_id=$5
         AND (ai_recording_id IS NULL OR ai_recording_id=$1)
         AND (CASE WHEN $6::boolean THEN telephony_provider='AUDIOSOCKET' AND direct_audio_uuid=$1
                   ELSE telephony_provider='VICIDIAL' AND vicidial_call_id=$7 END)`,
      [recordingId, url, v.recordingSize || 0, v.callId, c.id, direct, v.externalCallId],
    );
    return linked.rowCount ? json({ saved: true }) : json({ error: "Call or recording identity mismatch" }, 409);
  }
  const key = decryptCredential(c.secret_ciphertext);
  // Speech probes are authenticated reads: do not serialize them through the
  // durable mutation ledger or transcript writes while the caller is speaking.
  if (v.action === "listen") {
    if (!v.callId) return json({ error: "Call ID required" }, 400);
    const call = c.listen_call;
    const direct = call?.direct_audio_uuid
      ? "direct-" + String(call.direct_audio_uuid).replaceAll("-", "")
      : "";
    if (
      !call ||
      (v.externalCallId !== call.vicidial_call_id &&
        v.externalCallId !== direct)
    )
      return json({ error: "Call identity mismatch" }, 409);
    if (
      call.status !== "ANSWERED" || call.ai_leg_released ||
      ["PREPARING", "UNCERTAIN", "SUBMITTED", "ANSWERED"].includes(
        call.transfer_status,
      )
    )
      return json({ error: "Call is no longer handled by AI" }, 409);
    if (!call.voice_session_id)
      return json({ error: "Voice session is not ready" }, 409);
    const body = Buffer.from(v.audio || "", "base64"),
      owner = `vici-${call.id}`,
      init = {
        method: "POST",
        signal: request.signal,
        headers: {
          "content-type": "audio/wav",
          "x-shahvex-session": call.voice_session_id,
          "x-shahvex-turn": v.eventId,
          ...(v.completedTurnId?{"x-shahvex-completed-turn":v.completedTurnId}:{}),
          ...(v.turnFinal?{"x-shahvex-turn-final":"1"}:{}),
        },
        body,
      };
    if (process.env.SHAHVEX_PC_AI_URL)
      return pcAiRequest("/tester/listen", init, owner);
    if (!sessions.has(call.voice_session_id))
      return json({ error: "Voice worker is unavailable" }, 409);
    return handleTestSession(
      new Request(
        `${new URL(request.url).origin}/internal?action=listen&id=${call.voice_session_id}`,
        init,
      ),
      owner,
    );
  }
  if (v.action === "call-state") {
    if (!v.callId) return json({ error: "Call ID required" }, 400);
    const call = (
      await pool.query(
        "SELECT * FROM agent_calls WHERE id=$1 AND voip_connection_id=$2 AND telephony_provider IN ('VICIDIAL','AUDIOSOCKET')",
        [v.callId, c.id],
      )
    ).rows[0];
    if (!call) return json({ error: "Call not found" }, 404);
    const direct = call.direct_audio_uuid
      ? "direct-" + String(call.direct_audio_uuid).replaceAll("-", "")
      : "";
    if (
      v.externalCallId !== call.vicidial_call_id &&
      v.externalCallId !== direct
    )
      return json({ error: "Call identity mismatch" }, 409);
    const snapshot = call.script_snapshot || {};
    return json({
      ...await (await import("./vicidial-call-state")).observeNativeCustomer(call, c, key),
      connectedAt: call.answered_at,
      businessQuestionCount: businessQuestionCount(snapshot, call.conversation_history || []),
      businessOutcome: call.conversation_history?.some((turn: ConversationTurn) => turn.businessOutcome === true) === true,
    });
  }
  if (v.action === "resolve-prefix") {
    if (!c.enabled || !live.enabled || !c.media_verified_at || !v.audioUuid)
      return json({ error: "Direct campaign audio is not enabled" }, 409);
    const line = live.directAudioLines.find(
      (line) => line.prefix === v.audioUuid!.slice(0, 4).toLowerCase(),
    );
    if (!line || !live.remoteUsers.includes(line.remoteUser))
      return json({ error: "Unknown audio line" }, 409);
    let assigned = prefixRead
      ? c.resolved_campaign_id
        ? { external_campaign_id: c.resolved_campaign_id }
        : undefined
      : (
          await pool.query(
            `SELECT d.external_campaign_id FROM campaign_agent_assignments x
      JOIN campaign_definitions d ON d.id=x.campaign_id
      JOIN voip_agent_assignments va ON va.agent_id=x.agent_id AND va.connection_id=d.connection_id AND va.owner_id=d.owner_id AND va.campaign_id=d.external_campaign_id
      JOIN vicidial_pool_agents q ON q.agent_id=x.agent_id AND q.remote_user=$3 AND q.ready=TRUE
      JOIN ai_agent_runtime_states rs ON rs.agent_id=x.agent_id AND rs.state='READY' AND rs.call_id IS NULL
      WHERE x.agent_id=$1 AND d.connection_id=$2 AND d.owner_id=$4 AND x.enabled AND d.enabled AND d.deleted_at IS NULL AND d.intake_state='RUNNING'`,
            [line.agentId, c.id, line.remoteUser, c.owner_id],
          )
        ).rows[0];
    if (!assigned && live.directAudioMode) {
      const recovered = await (
        await import("./vicidial-admission-recovery")
      ).recoverPreviousCallForAdmission(c, line, live.bridgeUrl);
      if (recovered) {
        const fresh = (
          await pool.query(directPrefixReadSql, [c.id, line.prefix])
        ).rows[0];
        if (fresh?.resolved_campaign_id)
          assigned = { external_campaign_id: fresh.resolved_campaign_id };
      }
    }
    if (!assigned)
      return json({ error: "The assigned audio-line agent is not ready", retryable: live.directAudioMode }, 409);
    // Start the existing direct-audio route promptly; native identity is verified before transfer.
    if (live.directAudioMode)
      return json({
        uuid: v.audioUuid,
        audioUuid: v.audioUuid,
        agentUser: line.remoteUser,
        externalCallId: "direct-" + v.audioUuid.replaceAll("-", ""),
      });
    const status = await vicidialRequest(c.server_url, c.username, key, {
      function: "agent_status",
      agent_user: line.remoteUser,
      stage: "pipe",
      header: "YES",
    });
    const get = nativeStatusReader(status);
    if (
      get("status") === "INCALL" &&
      get("campaign_id") === assigned.external_campaign_id &&
      /^[1-9]\d*$/.test(get("lead_id")) &&
      /^[-\w]{16,40}$/.test(get("call_id")) &&
      !get("call_id").startsWith("manual-")
    )
      return json({
        uuid: v.audioUuid,
        audioUuid: v.audioUuid,
        agentUser: line.remoteUser,
        externalCallId: get("call_id"),
      });
    return json(
      { error: "VICIdial has not confirmed an active call on this line" },
      409,
    );
  }

  if (v.action === "heartbeat" || v.action === "maintenance") {
    await pool.query(
      "UPDATE voip_connections SET last_heartbeat_at=NOW() WHERE id=$1",
      [c.id],
    );
    if (v.activeCallIds?.length) {
      await pool.query(
        "UPDATE agent_calls SET last_heartbeat_at=NOW() WHERE voip_connection_id=$1 AND id=ANY($2::text[])",
        [c.id, v.activeCallIds],
      );
      await pool.query(
        "UPDATE ai_agent_runtime_states r SET last_seen_at=NOW(),lease_expires_at=NOW()+INTERVAL '60 seconds' FROM agent_calls a WHERE r.call_id=a.id AND a.voip_connection_id=$2 AND r.call_id=ANY($1::text[])",
        [v.activeCallIds, c.id],
      );
    }
    if (v.action === "heartbeat") return json({ saved: true });
    if (v.activeCallIds) {
      try {
        const { reconcileMissingVicidialCalls } = await import("./vicidial-call-reconciliation");
        await reconcileMissingVicidialCalls(c, key, v.activeCallIds, stopCallVoice);
      } catch {
        // A failed status probe leaves the call pending for the next maintenance pass.
      }
    }
    // A backlog of native comment writes must not hold up agent intake.
    const [queue] = await Promise.all([
      reconcileVicidialQueues(c.id),
      retryVicidialSyncJobs(c.id),
    ]);
    return json(queue);
  }
  const eventHash = createHash("sha256").update(bytes).digest("hex");

  if (
    process.env.SHAHVEX_DIRECT_ATOMIC_ADMISSION === "1" &&
    v.action === "connected" &&
    /^direct-[a-f0-9]{32}$/.test(v.externalCallId)
  ) {
    const h = v.externalCallId.slice(7),
      uuid = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    const line = live.directAudioLines.find(
      (line) =>
        line.prefix === uuid.slice(0, 4) && line.remoteUser === v.agentUser,
    );
    if (line && v.audioUuid === uuid && live.directAudioMode) {
      const result = (
        await pool.query(directAdmissionSql, [
          c.id,
          v.eventId,
          v.externalCallId,
          eventHash,
          uuid,
          line.agentId,
          line.remoteUser,
          c.owner_id,
          randomUUID(),
          line.prefix,
          c.bridge_secret_ciphertext,
        ])
      ).rows[0];
      if (result?.supported) {
        if (!result.connection_current)
          return json(
            { error: "Direct audio connection or route changed" },
            409,
          );
        if (!result.claimed) {
          const prior = result.prior;
          if (!prior || prior.payload_hash !== eventHash)
            return json(
              { error: "Event ID reused with a different payload" },
              409,
            );
          if (prior.processing_state === "COMPLETED")
            return json(
              prior.response_payload || {},
              prior.response_status || 200,
            );
          return json({ error: "Event still processing" }, 409);
        }
        const finish = async (payload: object, status = 200) => {
          await pool.query(
            "UPDATE vicidial_events SET processing_state=$1,processed_at=NOW(),lease_expires_at=NULL,response_payload=$4::jsonb,response_status=$5 WHERE connection_id=$2 AND event_id=$3",
            [
              status < 300 ? "COMPLETED" : "FAILED",
              c.id,
              v.eventId,
              JSON.stringify(payload),
              status,
            ],
          );
          return json(payload, status);
        };
        const call = result.admitted_call || result.existing_call;
        if (!call)
          return finish(
            { error: "Assigned direct audio agent is busy or unavailable" },
            409,
          );
        if (!result.admitted_call && (call.ai_leg_released || call.customer_ended))
          return finish({ error: "Call media has ended" }, 409);
        if (!result.admitted_call)
          return call.voice_session_id
            ? finish({
                callId: call.id,
                first: callFirstSpeaker(call),
                status: call.ai_leg_released || call.customer_ended ? "COMPLETED" : call.status,
                mediaReady: call.status === "ANSWERED",
                connectedAt: call.answered_at,
                maxCallDurationSeconds: call.max_call_duration_seconds || 0,
                silenceSeconds: campaignSilenceSeconds(call.script_snapshot),
                businessQuestionCount: businessQuestionCount(call.script_snapshot || {}),
              })
            : finish(
                {
                  error: "Assignment is awaiting voice readiness",
                  retryable: true,
                },
                409,
              );
        try {
          const config = vicidialTestConfig.parse(call.script_snapshot),
            payload = {
              callId: call.id,
              first: callFirstSpeaker(call),
              mediaReady: true,
              maxCallDurationSeconds: call.max_call_duration_seconds || 0,
              silenceSeconds: campaignSilenceSeconds(call.script_snapshot),
              businessQuestionCount: businessQuestionCount(config),
            },
            session = await startVoice(call.id, call.agent_id, config);
          if (
            !(await mediaReady(call.id, session, {
              connectionId: c.id,
              eventId: v.eventId,
              payloadHash: eventHash,
              payload,
            }))
          )
            throw Error("Media reservation unavailable");
          return json(payload);
        } catch {
          await setRuntimeState(
            call.id,
            "ERROR",
            "Direct voice startup failed; cleanup required",
          );
          return finish(
            {
              error: "Direct voice startup failed",
              callId: call.id,
              recover: true,
            },
            503,
          );
        }
      }
    }
  }
  let admittedCall: any;
  if (v.action === "turn") {
    const directHex = /^direct-([a-f0-9]{32})$/.exec(v.externalCallId)?.[1];
    const directUuid = directHex
      ? `${directHex.slice(0, 8)}-${directHex.slice(8, 12)}-${directHex.slice(12, 16)}-${directHex.slice(16, 20)}-${directHex.slice(20)}`
      : null;
    if (v.externalCallId.startsWith("direct-") && !directUuid)
      return json({ error: "Invalid direct audio identifier" }, 400);
    const admission = (
      await pool.query(turnAdmissionSql, [
        c.id,
        v.eventId,
        v.callId || null,
        v.externalCallId,
        eventHash,
        directUuid,
        c.bridge_secret_ciphertext,
      ])
    ).rows[0];
    if (admission?.connection_current === false) {
      turnConnections.delete(connectionId);
      return json({ error: "Connection credentials changed" }, 401);
    }
    if (!admission?.claimed) {
      const prior = admission?.prior;
      if (!prior || prior.payload_hash !== eventHash)
        return json({ error: "Event ID reused with a different payload" }, 409);
      if (prior.processing_state === "COMPLETED")
        return json(
          prior.response_payload || { duplicate: true },
          prior.response_status || 200,
        );
      return json({ error: "Event still processing" }, 409);
    }
    admittedCall = admission.admitted_call;
    if (!admittedCall) {
      await pool.query(
        "UPDATE vicidial_events SET processing_state='FAILED',lease_expires_at=NULL WHERE connection_id=$1 AND event_id=$2",
        [c.id, v.eventId],
      );
      return json(
        {
          error: admission.current_call
            ? "Call is busy or no longer handled by AI"
            : "Call not found",
          retryable: !!admission.current_call,
        },
        409,
      );
    }
  } else {
    const accepted = await pool.query(
      "INSERT INTO vicidial_events(connection_id,event_id,call_id,kind,payload_hash) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING event_id",
      [c.id, v.eventId, v.callId || null, v.action, eventHash],
    );
    if (!accepted.rowCount) {
      const prior = (
        await pool.query(
          "SELECT payload_hash,processing_state,lease_expires_at,response_payload,response_status FROM vicidial_events WHERE connection_id=$1 AND event_id=$2",
          [c.id, v.eventId],
        )
      ).rows[0];
      if (!prior || prior.payload_hash !== eventHash)
        return json({ error: "Event ID reused with a different payload" }, 409);
      if (prior.processing_state === "COMPLETED")
        return json(
          prior.response_payload || { duplicate: true },
          prior.response_status || 200,
        );
      if (
        prior.processing_state === "RUNNING" &&
        new Date(prior.lease_expires_at).getTime() > Date.now()
      )
        return json({ error: "Event still processing" }, 409);
    }
    const claimed = await pool.query(
      "UPDATE vicidial_events SET processing_state='RUNNING',lease_expires_at=NOW()+INTERVAL '180 seconds' WHERE connection_id=$1 AND event_id=$2 AND (processing_state<>'RUNNING' OR lease_expires_at<NOW()) RETURNING event_id",
      [c.id, v.eventId],
    );
    if (!claimed.rowCount) return json({ error: "Event is processing" }, 409);
  }
  try {
    const result = await processEvent();
    if (v.action !== "turn" || !result.ok) {
      const payload = await result
        .clone()
        .json()
        .catch(() => null);
      await pool.query(
        "UPDATE vicidial_events SET processing_state=$1,processed_at=NOW(),lease_expires_at=NULL,response_payload=$4::jsonb,response_status=$5 WHERE connection_id=$2 AND event_id=$3",
        [
          result.ok && !payload?.syncPending ? "COMPLETED" : "FAILED",
          c.id,
          v.eventId,
          JSON.stringify(payload),
          result.status,
        ],
      );
    }
    return result;
  } catch (error) {
    await pool.query(
      "UPDATE vicidial_events SET processing_state='FAILED',lease_expires_at=NULL,last_error='Operation failed; reconciliation required' WHERE connection_id=$1 AND event_id=$2",
      [c.id, v.eventId],
    );
    throw error;
  }
  async function processEvent() {
    const directHex = /^direct-([a-f0-9]{32})$/.exec(v.externalCallId)?.[1];
    const directUuid = directHex
      ? `${directHex.slice(0, 8)}-${directHex.slice(8, 12)}-${directHex.slice(12, 16)}-${directHex.slice(16, 20)}-${directHex.slice(20)}`
      : null;
    if (v.externalCallId.startsWith("direct-") && !directUuid)
      return json({ error: "Invalid direct audio identifier" }, 400);
    let call =
      admittedCall ||
      (directUuid
        ? (
            await pool.query(
              "SELECT * FROM agent_calls WHERE voip_connection_id=$1 AND direct_audio_uuid=$2 AND telephony_provider='AUDIOSOCKET'",
              [c.id, directUuid],
            )
          ).rows[0]
        : (
            await pool.query(
              "SELECT * FROM agent_calls WHERE voip_connection_id=$1 AND vicidial_call_id=$2",
              [c.id, v.externalCallId],
            )
          ).rows[0]);
    if (v.action === "connected" && directUuid) {
      if (call)
        return call.voice_session_id
          ? json({
              callId: call.id,
              first: callFirstSpeaker(call),
              status: call.ai_leg_released || call.customer_ended ? "COMPLETED" : call.status,
              mediaReady: call.status === "ANSWERED",
              maxCallDurationSeconds: call.max_call_duration_seconds || 0,
              silenceSeconds: campaignSilenceSeconds(call.script_snapshot),
            })
          : json(
              {
                error: "Assignment is awaiting voice readiness",
                retryable: true,
              },
              409,
            );
      const line = live.directAudioLines.find(
        (line) =>
          line.prefix === directUuid.slice(0, 4) &&
          line.remoteUser === v.agentUser,
      );
      if (
        !live.directAudioMode ||
        !c.media_verified_at ||
        !line ||
        v.audioUuid !== directUuid
      )
        return json(
          { error: "Direct AudioSocket mode or line is not enabled" },
          409,
        );
      const tx = await pool.connect();
      let released = false;
      try {
        await tx.query("BEGIN");
        await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
          `direct-audio:${c.id}:${directUuid}`,
        ]);
        const prior = (
          await tx.query(
            "SELECT * FROM agent_calls WHERE voip_connection_id=$1 AND direct_audio_uuid=$2",
            [c.id, directUuid],
          )
        ).rows[0];
        if (prior) {
          await tx.query("COMMIT");
          const status = prior.ai_leg_released || prior.customer_ended ? "COMPLETED" : prior.status;
          if (!prior.voice_session_id && !["COMPLETED", "FAILED"].includes(status))
            return json({ error: "Assignment is awaiting voice readiness", retryable: true }, 409);
          return json({
            callId: prior.id,
            first: callFirstSpeaker(prior),
            status,
            mediaReady: status === "ANSWERED",
            maxCallDurationSeconds: prior.max_call_duration_seconds || 0,
            silenceSeconds: campaignSilenceSeconds(prior.script_snapshot),
          });
        }
        const a = (
          await tx.query(
            `SELECT a.id,a.name,a.local_voice_id,a.speaks_first,a.reply_provider,q.config,q.max_call_duration_seconds,d.id campaign_id,d.external_campaign_id,d.script,b.bpo_id
        FROM agents a JOIN campaign_agent_assignments x ON x.agent_id=a.id AND x.enabled
        JOIN campaign_definitions d ON d.id=x.campaign_id AND d.connection_id=$2 AND d.owner_id=$3
        JOIN voip_agent_assignments va ON va.agent_id=a.id AND va.connection_id=d.connection_id AND va.owner_id=d.owner_id AND va.campaign_id=d.external_campaign_id
        JOIN vicidial_pool_agents q ON q.agent_id=a.id AND q.ready AND q.remote_user=$4
        JOIN ai_agent_runtime_states rs ON rs.agent_id=a.id AND rs.state='READY' AND rs.call_id IS NULL
        LEFT JOIN bpo_created_agents b ON b.agent_id=a.id
        WHERE a.id=$1 AND a.status='APPROVED' AND d.enabled AND d.deleted_at IS NULL AND d.intake_state='RUNNING' AND BTRIM(d.script)<>''
        AND NOT EXISTS(SELECT 1 FROM agent_calls ac WHERE ac.agent_id=a.id AND ac.status IN ('INITIATED','RINGING','ANSWERED'))
        FOR UPDATE OF a SKIP LOCKED`,
            [line.agentId, c.id, c.owner_id, line.remoteUser],
          )
        ).rows[0];
        if (!a || !(await queueAgentAllowed(a.id, tx))) {
          await tx.query("ROLLBACK");
          return json(
            { error: "Assigned direct audio agent is busy or unavailable" },
            409,
          );
        }
        if (a.bpo_id) {
          await tx.query("SELECT id FROM agents WHERE id=$1 FOR UPDATE", [
            a.bpo_id,
          ]);
          const [limits, usage] = await Promise.all([
            bpoEntitlements(tx, a.bpo_id),
            bpoLeadUsage(tx, a.bpo_id),
          ]);
          if (
            usage.calls >= limits.calls ||
            usage.minutes >= limits.minutes ||
            usage.recordings >= limits.recordings
          )
            throw Error("Workspace calling allowance exhausted");
        }
        const config = vicidialTestConfig.parse({
          ...a.config,
          name: a.name,
          voice: a.local_voice_id,
          first: (dialerReplyProvider("vici-admission", a.id, a.reply_provider) === "groq" && (!strictCampaign(a.script) || scriptedOpening(strictCampaign(a.script)))) || a.speaks_first !== "customer" ? "ai" : "customer",
          script: a.script,
          replyProvider: a.reply_provider === "groq" ? "groq" : "ollama",
        });
        const id = randomUUID();
        await tx.query(
          `INSERT INTO agent_calls(id,agent_id,status,telephony_provider,voip_connection_id,direct_audio_uuid,direct_audio_line,campaign_definition_id,external_campaign_id,script_snapshot,conversation_state,dialing_source,max_call_duration_seconds,vicidial_sync_status)
        VALUES($1,$2,'INITIATED','AUDIOSOCKET',$3,$4,$5,$6,$7,$8::jsonb,'LISTENING','DIRECT',$9,'NOT_APPLICABLE')`,
          [
            id,
            a.id,
            c.id,
            directUuid,
            line.prefix,
            a.campaign_id,
            a.external_campaign_id,
            JSON.stringify({ ...config, campaignSettings: a.config?.campaignSettings }),
            a.max_call_duration_seconds || 0,
          ],
        );
        if (!(await reserveAgent(tx, a.id, id, a.campaign_id))) {
          await tx.query("ROLLBACK");
          return json({ error: "Assigned direct audio agent is busy or unavailable" }, 409);
        }
        await tx.query("COMMIT");
        tx.release();
        released = true;
        try {
          const session = await startVoice(id, a.id, config);
          await pool.query(
            "UPDATE agent_calls SET voice_session_id=$1 WHERE id=$2",
            [session, id],
          );
          if (!(await mediaReady(id)))
            throw Error("Direct audio reservation could not activate");
        } catch {
          await setRuntimeState(
            id,
            "ERROR",
            "Direct voice startup failed; audio cleanup required",
          );
          return json(
            { error: "Direct voice startup failed", callId: id, recover: true },
            503,
          );
        }
        return json({
          callId: id,
          first: config.first,
          mediaReady: true,
          maxCallDurationSeconds: a.max_call_duration_seconds || 0,
          silenceSeconds: campaignSilenceSeconds(a.config),
          businessQuestionCount: businessQuestionCount(config),
        });
      } catch (error) {
        if (!released) await tx.query("ROLLBACK");
        throw error;
      } finally {
        if (!released) tx.release();
      }
    }
    if (v.action === "connected") {
      if (call)
        return call.voice_session_id
          ? json({
              callId: call.id,
              first: callFirstSpeaker(call),
              status: call.ai_leg_released || call.customer_ended ? "COMPLETED" : call.status,
              mediaReady: call.status === "ANSWERED",
              maxCallDurationSeconds: call.max_call_duration_seconds || 0,
              silenceSeconds: campaignSilenceSeconds(call.script_snapshot),
            })
          : json(
              {
                callId: call.id,
                error: "Voice session unavailable; cleanup required",
                recover: true,
              },
              503,
            );
      if (!v.agentUser || !live.remoteUsers.includes(v.agentUser))
        return json({ error: "Unknown remote agent" }, 409);
      // Never trust a lead ID or campaign supplied by the audio transport.
      const status = await vicidialRequest(c.server_url, c.username, key, {
        function: "agent_status",
        agent_user: v.agentUser,
        stage: "pipe",
        header: "YES",
      });
      const get = nativeStatusReader(status);
      if (
        get("call_id") !== v.externalCallId ||
        get("status") !== "INCALL" ||
        !/^[1-9]\d*$/.test(get("lead_id"))
      )
        return json(
          { error: "VICIdial has not confirmed this answered call" },
          409,
        );
      const directLine = v.audioUuid
        ? live.directAudioLines.find(
            (line) =>
              line.prefix === v.audioUuid!.slice(0, 4).toLowerCase() &&
              line.remoteUser === v.agentUser,
          )
        : undefined;
      if (v.audioUuid && !directLine)
        return json({ error: "Unknown direct audio mapping" }, 409);
      const routeLookup = pool.query(
          `SELECT p.id pool_id,p.campaign_id,cd.id campaign_definition_id FROM vicidial_pools p JOIN vicidial_pool_agents q ON q.pool_id=p.id
      LEFT JOIN campaign_agent_assignments ca ON ca.agent_id=q.agent_id
      LEFT JOIN campaign_definitions cd ON cd.id=ca.campaign_id
      JOIN voip_agent_assignments v ON v.agent_id=q.agent_id AND v.connection_id=p.connection_id AND v.owner_id=p.owner_id
      WHERE p.connection_id=$1 AND p.campaign_id=$2 AND q.remote_user=$3 AND ($4::text IS NULL OR q.agent_id=$4) AND q.ready=TRUE AND v.campaign_id=p.campaign_id AND (ca.agent_id IS NULL OR (ca.enabled=TRUE AND cd.enabled=TRUE AND cd.deleted_at IS NULL AND cd.intake_state='RUNNING' AND cd.external_campaign_id=p.campaign_id AND cd.connection_id=p.connection_id))`,
          [c.id, get("campaign_id"), v.agentUser, directLine?.agentId || null],
        );
      const leadLookup = async () => {
        try {
          return await vicidialRequest(c.server_url, c.username, key, {
            function: "lead_all_info", lead_id: get("lead_id"), stage: "pipe", header: "YES",
          }, false, 2500);
        } catch {
          const lead = await (await import("./vicidial-admin-lead")).readAdminLead(
            c.server_url, c.username, key, get("lead_id") || "",
          );
          const fields = ["lead_id", "phone_number", "phone_code"];
          return fields.join("|") + "\n" + fields.map(field => lead[field] || "").join("|");
        }
      };
      const route = (await routeLookup).rows[0];
      if (!route || route.campaign_id !== get("campaign_id"))
        return json({ error: "Call is outside the assigned campaign" }, 409);
      const phoneNumber = (raw: string, code: string) =>
        raw.startsWith("+") ? raw :
        /^[1-9]\d{0,3}$/.test(code) && /^\d{6,14}$/.test(raw) ? `+${code}${raw}` : raw;
      const number = phoneNumber(get("phone_number") || "", get("phone_code") || "");
      const tx = await pool.connect();
      let released = false;
      try {
        await tx.query("BEGIN");
        await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
          `dispatch:${c.id}:${v.externalCallId}`,
        ]);
        const duplicate = (
          await tx.query(
            "SELECT id,agent_id,script_snapshot,status,voice_session_id,ai_leg_released,customer_ended,max_call_duration_seconds FROM agent_calls WHERE voip_connection_id=$1 AND vicidial_call_id=$2",
            [c.id, v.externalCallId],
          )
        ).rows[0];
        if (duplicate) {
          await tx.query("COMMIT");
          const status = duplicate.ai_leg_released || duplicate.customer_ended ? "COMPLETED" : duplicate.status;
          if (!duplicate.voice_session_id && !["COMPLETED", "FAILED"].includes(status))
            return json({ error: "Assignment is awaiting voice readiness", retryable: true }, 409);
          return json({
            callId: duplicate.id,
            first: callFirstSpeaker(duplicate),
            status,
            mediaReady: status === "ANSWERED",
            maxCallDurationSeconds: duplicate.max_call_duration_seconds || 0,
            silenceSeconds: campaignSilenceSeconds(duplicate.script_snapshot),
          });
        }
        let a;
        const excluded: string[] = [];
        while (excluded.length <= 1000) {
          const available = await tx.query(
            `SELECT q.*,a.speaks_first,a.reply_provider,a.daily_call_limit,b.bpo_id,rs.last_assigned_at FROM vicidial_pool_agents q JOIN agents a ON a.id=q.agent_id
        LEFT JOIN bpo_created_agents b ON b.agent_id=a.id
        JOIN ai_agent_runtime_states rs ON rs.agent_id=a.id AND rs.state='READY' AND rs.call_id IS NULL
        JOIN vicidial_pools p ON p.id=q.pool_id
        JOIN voip_agent_assignments va ON va.agent_id=a.id AND va.connection_id=p.connection_id AND va.owner_id=p.owner_id AND va.campaign_id=p.campaign_id
        WHERE q.pool_id=$1 AND ($2::text IS NULL OR q.agent_id=$2) AND NOT (q.agent_id=ANY($4::text[]))
        AND q.remote_user=$6 AND q.ready=TRUE AND a.status='APPROVED' AND a.deleted_at IS NULL
        AND (rs.campaign_id IS NOT DISTINCT FROM $5::text)
        AND NOT EXISTS(SELECT 1 FROM agent_calls x WHERE x.agent_id=a.id AND x.status IN ('INITIATED','RINGING','ANSWERED'))
        AND NOT EXISTS(SELECT 1 FROM do_not_call d WHERE d.phone_number=$3)
        AND (SELECT COUNT(*) FROM agent_calls x WHERE x.agent_id=a.id AND x.created_at>=date_trunc('day',NOW()))<a.daily_call_limit
        ORDER BY rs.last_assigned_at NULLS FIRST,q.updated_at,a.id
        FOR UPDATE OF a SKIP LOCKED LIMIT 1`,
            [
              route.pool_id,
              directLine?.agentId || null,
              number,
              excluded,
              route.campaign_definition_id || null,
              v.agentUser,
            ],
          );
          a = available.rows[0];
          if (!a) {
            await tx.query("ROLLBACK");
            return json({ error: "No matching available AI agent" }, 409);
          }
          // Recheck after acquiring the agent lock using a fresh DB statement.
          const occupied = await tx.query(
            "SELECT id FROM agent_calls WHERE agent_id=$1 AND status IN ('INITIATED','RINGING','ANSWERED') LIMIT 1",
            [a.agent_id],
          );
          if (
            !occupied.rows.length &&
            (await queueAgentAllowed(a.agent_id, tx))
          )
            break;
          excluded.push(a.agent_id);
          a = undefined;
        }
        if (!a) {
          await tx.query("ROLLBACK");
          return json({ error: "No eligible campaign agent" }, 409);
        }
        if (a.bpo_id) {
          await tx.query("SELECT id FROM agents WHERE id=$1 FOR UPDATE", [
            a.bpo_id,
          ]);
          const [limits, usage] = await Promise.all([
            bpoEntitlements(tx, a.bpo_id),
            bpoLeadUsage(tx, a.bpo_id),
          ]);
          if (
            usage.calls >= limits.calls ||
            usage.minutes >= limits.minutes ||
            usage.recordings >= limits.recordings
          )
            throw Error("Workspace calling allowance exhausted");
        }
        const config = vicidialTestConfig.parse({
          ...a.config,
          replyProvider: a.reply_provider === "groq" ? "groq" : "ollama",
          first: (dialerReplyProvider("vici-admission", a.agent_id, a.reply_provider) === "groq" && (!strictCampaign(a.config?.script) || scriptedOpening(strictCampaign(a.config?.script)))) || a.speaks_first !== "customer" ? "ai" : "customer",
        });
        const id = randomUUID();
        await tx.query(
          `INSERT INTO agent_calls(id,agent_id,status,telephony_provider,voip_connection_id,vicidial_call_id,vicidial_lead_id,vicidial_agent_user,lead_number,script_snapshot,answered_at,conversation_state,dialing_source,max_call_duration_seconds)
        VALUES($1,$2,'INITIATED','VICIDIAL',$3,$4,$5,$6,$7,$8::jsonb,NOW(),'LISTENING',$9,$10)`,
          [
            id,
            a.agent_id,
            c.id,
            v.externalCallId,
            get("lead_id"),
            v.agentUser,
            number,
            JSON.stringify({ ...config, campaignSettings: a.config?.campaignSettings }),
            a.dialing_source,
            a.max_call_duration_seconds,
          ],
        );
        if (
          !(await reserveAgent(
            tx,
            a.agent_id,
            id,
            route.campaign_definition_id || null,
          ))
        ) {
          await tx.query("ROLLBACK");
          return json({ error: "No matching available AI agent" }, 409);
        }
        await tx.query(
          "UPDATE agent_calls SET campaign_definition_id=$1,external_campaign_id=$2,asterisk_uniqueid=$3,asterisk_linkedid=$4 WHERE id=$5",
          [
            route.campaign_definition_id || null,
            get("campaign_id"),
            v.asteriskUniqueid || null,
            v.asteriskLinkedid || null,
            id,
          ],
        );
        await tx.query("COMMIT");
        tx.release();
        released = true;
        try {
          const sessionId = await startVoice(id, a.agent_id, config);
          if (!(await mediaReady(id, sessionId)))
            throw Error("Media reservation unavailable");
          // agent_status already verified the answered call and lead identity.
          // Display-number enrichment does not hold the media reservation.
          if (!number) void leadLookup().then(async metadata => {
            const [header = "", row = ""] = metadata.trim().split(/\r?\n/);
            const headers = header.split("|"), values = row.split("|");
            const detail = (name: string) => values[headers.indexOf(name)]?.trim() || "";
            if (detail("lead_id") !== get("lead_id")) return;
            const resolved = phoneNumber(detail("phone_number"), detail("phone_code"));
            if (resolved)
              await pool.query(
                "UPDATE agent_calls SET lead_number=$2 WHERE id=$1 AND vicidial_call_id=$3 AND vicidial_lead_id=$4 AND COALESCE(lead_number,'')=''",
                [id, resolved, v.externalCallId, get("lead_id")],
              );
          }).catch(() => {});

        } catch {
          await setRuntimeState(
            id,
            "ERROR",
            "Shared voice engine unavailable; telephony cleanup required",
          );
          return json(
            {
              error:
                "Shared voice engine unavailable; reconciling telephony cleanup",
              callId: id,
              recover: true,
            },
            503,
          );
        }
        return json({
          callId: id,
          first: config.first,
          mediaReady: true,
          maxCallDurationSeconds: a.max_call_duration_seconds,
          silenceSeconds: campaignSilenceSeconds(a.config),
          businessQuestionCount: businessQuestionCount(config),
        });
      } catch (error) {
        if (!released) await tx.query("ROLLBACK");
        throw error;
      } finally {
        if (!released) tx.release();
      }
    }
    if (!call || v.callId !== call.id)
      return json({ error: "Call not found" }, 404);
    if (v.action === "hangup" && v.endInitiation?.reason === "no_business_outcome_timeout" &&
        (call.conversation_busy || call.conversation_history?.some((turn: ConversationTurn) => turn.businessOutcome === true))) {
      return json({saved:true, syncPending:call.conversation_busy, watchdogCancelled:!call.conversation_busy});
    }
    const answerDetection = v.action === "hangup" && v.endInitiation?.reason === "call_answer_detection";
    if (answerDetection && !v.endInitiation?.disposition)
      return json({ error: "Missing call-answer disposition" }, 400);
    const silenceDeadline = v.action === "hangup" &&
      ["initial_no_speech_timeout", "no_customer_speech_deadline"].includes(v.endInitiation?.reason || "");
    const scriptDeadline = v.action === "hangup" && v.endInitiation?.reason === "script_duration_limit";
    if (scriptDeadline && call.conversation_history?.some((turn: ConversationTurn) => turn.businessOutcome === true))
      return json({saved:true,watchdogCancelled:true});
    if (scriptDeadline && call.transfer_status === "PREPARING") {
      // The native command is armed only by PREPARING -> UNCERTAIN.
      // Claim this deadline only if the transfer has yet to reach that boundary.
      const cancelled = await pool.query(
        `UPDATE agent_calls SET transfer_status='FAILED',ending_requested=TRUE,conversation_state='ENDING',
          end_initiation=COALESCE(end_initiation,$2::jsonb)
          WHERE id=$1 AND status='ANSWERED' AND NOT customer_ended AND transfer_status='PREPARING' RETURNING *`,
        [call.id, JSON.stringify({...v.endInitiation,source:"audio_bridge"})],
      );
      if (!cancelled.rowCount) return json({saved:true,syncPending:true});
      call = cancelled.rows[0];
      void stopCallVoice(call).catch(() => {});
    }
    if (v.endInitiation && v.action === "hangup") {
      const initiation = await pool.query(
        `UPDATE agent_calls SET end_initiation=$2::jsonb,
         ending_requested=ending_requested OR $3::boolean,
         conversation_state=CASE WHEN $3::boolean THEN 'ENDING' ELSE conversation_state END
         WHERE id=$1 AND end_initiation IS NULL
         AND NOT customer_ended AND NOT ai_leg_released AND status IN ('INITIATED','RINGING','ANSWERED')
         AND COALESCE(transfer_status,'') NOT IN ('PREPARING','SUBMITTED','UNCERTAIN','ANSWERED')`,
        [call.id, JSON.stringify({ ...v.endInitiation, source: "audio_bridge" }),
          scriptDeadline || silenceDeadline || answerDetection || ["customer_silence_timeout","abusive_language","call_duration_limit","groq_rate_limit"].includes(v.endInitiation.reason)],
      );
      if (answerDetection) {
        if (!initiation.rowCount && (call.end_initiation?.reason !== "call_answer_detection" ||
            call.end_initiation?.disposition !== v.endInitiation.disposition))
          return json({ saved: true, answerDetectionCancelled: true });
        if (initiation.rowCount) await stopCallVoice(call).catch(() => {});
      }
      if ((scriptDeadline || silenceDeadline) && initiation.rowCount) void stopCallVoice(call).catch(() => {});
    }
    const owner = `vici-${call.id}`,
      sessionId = call.voice_session_id;
    if (directUuid) {
      if (
        !call.vicidial_call_id &&
        (v.action === "human-answered" ||
          (v.action === "customer-ended" && v.humanUser))
      )
        return json(
          {
            error:
              "Native handoff is unavailable for an unlinked direct audio call",
          },
          409,
        );
      if (v.action === "retry-sync" && !call.vicidial_call_id) {
        if (call.ai_leg_released || ["COMPLETED", "FAILED"].includes(call.status))
          return json({ saved: true, nativeSync: "NOT_APPLICABLE" });
        try {
          call = await (
            await import("./vicidial-direct-link")
          ).linkDirectNativeCall(call, c);
        } catch {
          return json({
            saved: true,
            syncPending: true,
            nativeLinkPending: true,
          });
        }
        if (!call.vicidial_call_id)
          return json({
            saved: true,
            nativeSync: "NOT_APPLICABLE",
            syncPending: true,
            nativeLinkPending: true,
          });
      }
      if (v.action === "hangup" && !call.vicidial_call_id) {
        if (call.customer_ended || ["COMPLETED", "FAILED"].includes(call.status))
          return json({ ended: true });
        // A delayed terminal event cannot attach a new customer to this audio UUID.
        return json({ saved: true, syncPending: true, cleanupPending: true,
          ...(scriptDeadline || silenceDeadline || answerDetection ? { nativeHangupPending: true } : {}) });
      }
      if (
        !call.vicidial_call_id &&
        ["ended", "recover", "customer-ended"].includes(v.action)
      ) {
        await pool.query(
          `UPDATE agent_calls SET ai_leg_released=TRUE,
           customer_ended=customer_ended OR $3::boolean,
           ai_media_ended_at=COALESCE(ai_media_ended_at,NOW()),recording_active=FALSE,
           conversation_busy=FALSE,duration_seconds=COALESCE(NULLIF(duration_seconds,0),$2,duration_seconds)
           WHERE id=$1`,
          [call.id, v.durationSeconds ?? null, v.action === "customer-ended"],
        );
        const released = await releaseConfirmedAgent(call.id);
        if (released) {
          await stopCallVoice(call);
          return json({ saved: true, nativeSync: "NOT_APPLICABLE" });
        }
        if (v.action === "ended") {
          const { reconcileMissingVicidialCalls } = await import("./vicidial-call-reconciliation");
          if (await reconcileMissingVicidialCalls(c, key, [], stopCallVoice, call.id))
            return json({ saved: true, nativeSync: "NOT_APPLICABLE" });
        }
        await setRuntimeState(call.id, "ERROR", "AI media ended; native customer state must be reconciled");
        await stopCallVoice(call);
        return json({ saved: true, syncPending: true, cleanupPending: true });
      }
      if (v.action === "recording" && !v.aiRecordingId)
        return json(
          { error: "Only bridge AI recordings are supported for direct calls" },
          409,
        );
    }

    if (v.action === "media-ready") {
      return (await mediaReady(call.id))
        ? json({ saved: true })
        : json(
            {
              error:
                "Media reservation is no longer available; reconcile the call",
            },
            409,
          );
    }
    if (v.action === "human-answered") {
      if (!v.humanUser)
        return json({ error: "Human agent user is required" }, 400);
      await confirmHumanHandoff(call, c, v.humanUser);
      await pool.query(
        "UPDATE voip_connections SET last_human_event_at=NOW() WHERE id=$1",
        [c.id],
      );
      await pool.query(
        "UPDATE ai_transfer_attempts SET state='ANSWERED',updated_at=NOW() WHERE call_id=$1 AND state IN ('SUBMITTED','UNCERTAIN')",
        [call.id],
      );
      await releaseConfirmedAgent(call.id);
      if (sessionId) {
        try {
          if (process.env.SHAHVEX_PC_AI_URL)
            await pcAiRequest(
              "/tester/stop",
              {
                method: "POST",
                headers: { "x-shahvex-session": sessionId },
                body: "{}",
              },
              owner,
            );
          else {
            sessions.get(sessionId)?.abort?.abort();
            sessions.delete(sessionId);
          }
        } catch {
          /* Handoff is confirmed independently of AI cleanup. */
        }
      }
      return json({ saved: true, humanConnected: true });
    }
    if (v.action === "hangup") {
      const reconcilesBridgeFailure = scriptDeadline || silenceDeadline || answerDetection || v.endInitiation?.reason === "audio_bridge_failure" ||
        ["no_business_outcome_timeout","customer_silence_timeout","abusive_language","groq_rate_limit"].includes(v.endInitiation?.reason || "");
      const confirmEnded = async () => {
        const released = await releaseConfirmedAgent(call.id);
        return json(reconcilesBridgeFailure && !released
          ? {ended:true,syncPending:true,cleanupPending:true}
          : {ended:true});
      };
      if (["SUBMITTED", "ANSWERED"].includes(call.transfer_status)) return json({ ended: true, aiDetached: true });
      if (["PREPARING", "UNCERTAIN"].includes(call.transfer_status))
        return json({ saved: true, syncPending: true, awaitingHuman: true });
      if (call.customer_ended || ["COMPLETED", "FAILED"].includes(call.status))
        return reconcilesBridgeFailure ? confirmEnded() : json({ended:true});
      const { observeNativeCustomer } = await import("./vicidial-call-state");
      const observe = () => observeNativeCustomer(call, c, key).catch(() => {
        // A status transport failure does not prevent an exact-ID command.
        return { customerEnded: false };
      });
      if (!(await observe()).customerEnded) {
        if (answerDetection && call.end_initiation?.nativeSubmitted)
          return json({ saved: true, syncPending: true, hangupSubmitted: true });
        const response = await (
          await import("./vicidial-controls")
        ).vicidialCallCommand(call.id, "hangup", call.agent_id, false, true,
          answerDetection ? v.endInitiation?.disposition : undefined);
        if (!response?.ok) return response || json({ error: "Call not found" }, 404);
        if (!(await observe()).customerEnded)
          return json({ saved: true, syncPending: true, hangupSubmitted: true });
      }
      return confirmEnded();
    }
    if (v.action === "playback-complete" && v.completedTurnId) {
      let history: ConversationTurn[] = call.conversation_history || [];
      const last = history.at(-1);
      if (last?.handoffFailedTurnId === v.completedTurnId && call.status === "ANSWERED") return json({transferFailed:true,resumeVoice:true});
      if (last?.handoffTurnId === v.completedTurnId) {
        if (["SUBMITTED", "ANSWERED"].includes(call.transfer_status))
          return json({transferSubmitted:true});
        if (["PREPARING","UNCERTAIN"].includes(call.transfer_status))
          return json({transferUncertain:true});
        if (call.status !== "ANSWERED" || call.ending_requested || call.ai_leg_released || call.transfer_status === "FAILED")
          return json({transferFailed:true});
        const script = call.script_snapshot?.script || "";
        const rules = call.script_snapshot?.campaignSettings?.transferConditions || "";
        const accepted = transferConsent(history.slice(0,-1)) ||
          (last.scriptFinalYes === true && dialerReplyProvider(`vici-${call.id}`,call.agent_id,call.script_snapshot?.replyProvider) === "groq" &&
            history.at(-2)?.role === "user" && Boolean(history.at(-2)?.businessResponse));
        const scenarioHandoff = last.scenarioHandoff;
        const expectedAnnouncement = scenarioHandoff ? scenarioAnnouncement(script,scenarioHandoff) :
          accepted ? requestedTransferAnnouncement(script) : configuredTransferAnnouncement(script);
        const structured = last.strictHandoffRule && dialerReplyProvider(`vici-${call.id}`,call.agent_id,call.script_snapshot?.replyProvider) === "groq"
          ? strictCampaign(script) : undefined;
        if (structured) {
          const latest = history.slice(0,-1).findLast(turn => turn.role === "user");
          if (!authorizedRule(structured,"transfer",last.strictHandoffRule) || (latest && withdrawsHumanRequest(latest.content)))
            return json({transferFailed:true});
        } else if (!expectedAnnouncement || (last.handoffAnnouncement || last.content) !== applySalutation(expectedAnnouncement, knownSalutation(history)) ||
            (requiresTransferAcceptance(script + "\n" + rules) && !accepted && !scenarioHandoff))
          return json({transferFailed:true});
        if (!last.handoffPlayed) {
          const before = JSON.stringify(history);
          last.handoffPlayed = true;
          const saved = await pool.query(
            "UPDATE agent_calls SET conversation_history=$2::jsonb WHERE id=$1 AND conversation_history=$3::jsonb AND NOT conversation_busy AND status='ANSWERED' AND NOT ending_requested RETURNING conversation_history",
            [call.id,JSON.stringify(history),before],
          );
          if (!saved.rowCount) return json({syncPending:true});
          history = saved.rows[0].conversation_history;
        }
        const failHandoff = async (reason: string) => {
          const restored = history.map((turn, index) => index === history.length - 1
            ? {role:turn.role, content:turn.content, handoffFailedTurnId:v.completedTurnId}
            : turn);
          const saved = await pool.query(
            `UPDATE agent_calls SET conversation_history=$2::jsonb,transfer_status='FAILED',
              transfer_consent=FALSE,handoff_ready=FALSE,conversation_state='LISTENING',updated_at=NOW()
              WHERE id=$1 AND status='ANSWERED' AND NOT ai_leg_released AND NOT ending_requested
              AND conversation_history=$3::jsonb AND COALESCE(transfer_status,'') NOT IN ('PREPARING','UNCERTAIN','SUBMITTED','ANSWERED')`,
            [call.id, JSON.stringify(restored), JSON.stringify(history)],
          );
          return json({transferFailed:true, resumeVoice:saved.rowCount===1, transferReason:reason});
        };
        try {
          if (directUuid && !call.vicidial_call_id) {
            const {linkDirectNativeCall} = await import("./vicidial-direct-link");
            call = await linkDirectNativeCall(call,c);
            if (!call.vicidial_call_id) return await failHandoff("No verified native VICIdial call on the assigned line");
          }
          await prepareRequestedHumanHandoff(call.id, history, call.script_snapshot, call.qualification);
          void syncVicidialComments(call.id).catch(() => {});
          await transferVicidialCall(call.id);
          return json({transferSubmitted:true});
        } catch {
          const status = (await pool.query("SELECT transfer_status FROM agent_calls WHERE id=$1",[call.id])).rows[0]?.transfer_status;
          if (["SUBMITTED","ANSWERED"].includes(status)) return json({transferSubmitted:true});
          if (["PREPARING","UNCERTAIN"].includes(status)) return json({transferUncertain:true});
          return await failHandoff("VICIdial handoff could not be submitted");
        }
      }
    }
    if (
      v.action === "listen" ||
      v.action === "turn" ||
      v.action === "interrupt" || v.action === "playback-complete"
    ) {
      if (
        call.status !== "ANSWERED" ||
        ["PREPARING", "UNCERTAIN", "SUBMITTED", "ANSWERED"].includes(
          call.transfer_status,
        )
      ) {
        if (v.action === "playback-complete") return json({ ignored: true });
        return json(
          {
            error: "Call is no longer handled by AI",
            handoffPending: [
              "PREPARING",
              "UNCERTAIN",
              "SUBMITTED",
              "ANSWERED",
            ].includes(call.transfer_status),
          },
          409,
        );
      }
      if (!sessionId) {
        if (admittedCall)
          await pool.query(
            "UPDATE agent_calls SET conversation_busy=FALSE WHERE id=$1",
            [call.id],
          );
        return json({ error: "Voice session is not ready" }, 409);
      }
      const body = v.audio
        ? Buffer.from(v.audio, "base64")
        : Buffer.from(
            JSON.stringify({
              text: v.text || "",
              opening: v.opening === true,
              silenceOpening: v.silenceOpening === true,
              ...(v.unclearSpeech ? {unclearSpeech:true} : {}),
              ...(v.interruptedHandoff ? {interruptedHandoff:v.interruptedHandoff} : {}),
              ...(v.handoffFailed === true && Boolean(call.conversation_history?.at(-1)?.handoffFailedTurnId) ? {handoffFailed:true} : {}),
              ...(v.completedTurnId?{completedTurnId:v.completedTurnId}:{}),
              ...(v.retryFailedSpeech ? {retryFailedSpeech:true} : {}),
              ...(v.silenceStep ? { silenceStep: v.silenceStep } : {}),
            }),
          );
      const action =
        v.action === "playback-complete" ? "playback-complete" : v.action === "interrupt"
          ? "interrupt"
          : v.action === "listen"
            ? "listen"
            : "turn";
      const init = {
        method: "POST",
        signal: request.signal,
        headers: {
          "content-type": v.audio ? "audio/wav" : "application/json",
          "x-shahvex-session": sessionId,
          "x-shahvex-turn": v.eventId,
          ...(v.completedTurnId && action === "turn" ? {"x-shahvex-completed-turn": v.completedTurnId} : {}),
          ...(v.turnFinal?{"x-shahvex-turn-final":"1"}:{}),
        },
        body,
      };
      let response: Response;
      if (action === "turn" && !admittedCall) {
        const lease = await pool.query(
          "UPDATE agent_calls SET conversation_busy=TRUE,transfer_consent=FALSE,handoff_ready=FALSE,qualification='{}'::jsonb,updated_at=NOW() WHERE id=$1 AND conversation_busy=FALSE AND conversation_history->-1->>'handoffTurnId' IS NULL RETURNING id",
          [call.id],
        );
        if (!lease.rowCount)
          return json(
            { error: "Another voice turn is still finishing", retryable: true },
            409,
          );
      }
      try {
        if (process.env.SHAHVEX_PC_AI_URL)
          response = await pcAiRequest(`/tester/${action}`, init, owner);
        else {
          if (!sessions.has(sessionId)) {
            await pool.query(
              "UPDATE agent_calls SET conversation_busy=FALSE WHERE id=$1",
              [call.id],
            );
            return json(
              {
                error:
                  "Voice worker restarted; end this call rather than replaying its introduction",
              },
              409,
            );
          }
          response = await handleTestSession(
            new Request(
              `${new URL(request.url).origin}/internal?action=${action}&id=${sessionId}&turnId=${v.eventId}`,
              init,
            ),
            owner,
          );
        }
      } catch (error) {
        if (action === "turn")
          await pool.query(
            "UPDATE agent_calls SET conversation_busy=FALSE WHERE id=$1",
            [call.id],
          );
        throw error;
      }
      if (
        action === "listen" ||
        action === "interrupt" || action === "playback-complete" ||
        !response.ok ||
        !response.body
      ) {
        if (action === "turn")
          await pool.query(
            "UPDATE agent_calls SET conversation_busy=FALSE WHERE id=$1",
            [call.id],
          );
        return response;
      }
      let pending = "",
        answer = "",
        user = "",
        userConversationOnly = false,
        businessResponse = "",
        businessOutcome = false,
        questionDispositions: QuestionDisposition[] = [],
        done = false,
        handoffAnnouncement: string | undefined,
        strictHandoffRule: string | undefined,
        scriptFinalYes = false,
        scenarioHandoff: ConversationTurn["scenarioHandoff"],
        suppressionWrite: Promise<unknown> | undefined;
      const usageSamples: unknown[] = [];
      const decoder = new TextDecoder();
      const history: ConversationTurn[] = Array.isArray(
        call.conversation_history,
      )
        ? call.conversation_history
        : [];
      const consume = (line: string) => {
        if (!line.trim()) return;
        const e = JSON.parse(line);
        if (e.type === "groq-usage" && e.turnId === v.eventId && Array.isArray(e.samples))
          usageSamples.push(...e.samples.slice(0, 20 - usageSamples.length));
        if (e.type === "user") {user = e.text;userConversationOnly=e.conversationOnly===true;}
        if (e.type === "business-outcome") businessOutcome = true;
        if (e.type === "question-disposition" && typeof e.questionId === "string" &&
            ["unclear","unanswered"].includes(e.outcome)) {
          questionDispositions.push({questionId:e.questionId,outcome:e.outcome});
        }
        if (e.type === "conversation-only") userConversationOnly = true;
        if (e.type === "business-answer" && typeof e.response === "string" && user.includes(e.response)) {
          const polarity = conversationalPolarity(e.response);
          businessResponse = polarity && e.interpretedAs === polarity
            ? polarity === "yes" ? "Yes." : "No."
            : e.response;
          userConversationOnly = false;
        }
        if (e.type === "delta") answer += e.text;
        if (e.type === "handoff-announcement" && e.turnId === v.eventId && typeof e.announcement === "string") {
          handoffAnnouncement = e.announcement;
          if (typeof e.strictRule === "string") strictHandoffRule = e.strictRule;
          scriptFinalYes = e.scriptFinalYes === true && dialerReplyProvider(`vici-${call.id}`,call.agent_id,call.script_snapshot?.replyProvider) === "groq";
          if (e.scenarioHandoff === "assistance" || e.scenarioHandoff === "requested" || e.scenarioHandoff === "repeat")
            scenarioHandoff = e.scenarioHandoff;
          if (answer && !/\s$/.test(answer)) answer += " ";
        }
        if (e.type === "dnc-request" && !suppressionWrite) {
          const suppression = {
            text: `INSERT INTO do_not_call (phone_number,source_call_id,reason)
              SELECT lead_number,id,'Customer requested no further calls' FROM agent_calls
              WHERE id=$1 AND voip_connection_id=$2 AND COALESCE(lead_number,'')<>''
              ON CONFLICT (phone_number) DO UPDATE SET source_call_id=EXCLUDED.source_call_id,reason=EXCLUDED.reason`,
            values: [call.id,c.id],
            query_timeout: 2000,
          };
          suppressionWrite = pool.query(suppression).then(result => {
            if (!result.rowCount) console.warn("[Shahvex] DNC request has no verified lead number",call.id);
          }).catch(() => console.error("[Shahvex] DNC suppression write unavailable",call.id));
        }
        if (e.type === "done") done = true;
      };
      // Publish the current turn while audio is streaming, without releasing its lease.
      let lastPublished = 0,
        progressWrite: Promise<void> | undefined;
      const publishProgress = async () => {
        if ((!user && !answer) || Date.now() - lastPublished < 750) return;
        lastPublished = Date.now();
        const progress = [
          ...history,
          ...(user ? [{ role: "user", content: user,...(userConversationOnly?{conversationOnly:true}:{}),...(businessResponse?{businessResponse}:{}) }] : []),
          ...(answer ? [{ role: "assistant", content: answer }] : []),
        ];
        try {
          await pool.query(
            "UPDATE agent_calls SET conversation_history=$1::jsonb,transcript=$2,conversation_state=$3,updated_at=NOW() WHERE id=$4 AND conversation_busy=TRUE AND status='ANSWERED' AND NOT ai_leg_released AND NOT ending_requested",
            [
              JSON.stringify(progress),
              progress
                .map(
                  (t) =>
                    `${t.role === "user" ? "CLIENT" : "AGENT"}: ${t.content}`,
                )
                .join("\n"),
              answer ? "SPEAKING" : "THINKING",
              call.id,
            ],
          );
        } catch {
          /* Monitoring must not interrupt customer audio; final persistence retries. */
        }
      };
      const stream = new ReadableStream({
        async start(controller) {
          try {
            for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
              pending += decoder.decode(chunk, { stream: true });
              let at;
              while ((at = pending.indexOf("\n")) >= 0) {
                consume(pending.slice(0, at));
                pending = pending.slice(at + 1);
              }
              if (suppressionWrite) await suppressionWrite;
              controller.enqueue(chunk);
              if (!progressWrite && Date.now() - lastPublished >= 750)
                progressWrite = publishProgress().finally(() => {
                  progressWrite = undefined;
                });
            }
            pending += decoder.decode();
            if (pending.trim()) consume(pending);
          } catch {
            /* Disconnects preserve only the received transcript; no restart. */
          } finally {
            await suppressionWrite;
            await progressWrite;
            if (usageSamples.length) {
              const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
              const limit = (value: unknown) => typeof value === "string" && /^[0-9hms.]{1,30}$/.test(value) ? value : null;
              const rows = usageSamples.map((sample,index) => {
                const entry = (sample && typeof sample === "object" ? sample : {}) as Record<string,unknown>;
                return {ordinal:index,status:count(entry.status),prompt:count(entry.prompt),completion:count(entry.completion),
                  total:count(entry.total),cached:count(entry.cached),token_limit:count(entry.tokenLimit),request_limit:count(entry.requestLimit),tokens:count(entry.remainingTokens),requests:count(entry.remainingRequests),
                  reset_tokens:limit(entry.resetTokens),reset_requests:limit(entry.resetRequests)};
              });
              try {
                const usageWrite = {
                  text:`INSERT INTO groq_call_usage(call_id,event_id,ordinal,http_status,prompt_tokens,completion_tokens,total_tokens,remaining_tokens,remaining_requests,reset_tokens,reset_requests,credential_id,cached_tokens,token_limit,request_limit)
                    SELECT $1,$2,ordinal,status,prompt,completion,total,tokens,requests,reset_tokens,reset_requests,$4,cached,token_limit,request_limit
                    FROM jsonb_to_recordset($3::jsonb) AS u(ordinal int,status int,prompt bigint,completion bigint,total bigint,tokens bigint,requests bigint,reset_tokens text,reset_requests text,cached bigint,token_limit bigint,request_limit bigint)
                    ON CONFLICT DO NOTHING`,
                  values:[call.id,v.eventId,JSON.stringify(rows),call.script_snapshot?.groqCredentialId??null],
                  query_timeout:1500,
                };
                await pool.query(usageWrite);
              } catch(error) {
                console.warn("[Shahvex Groq usage write failed]", {name:error instanceof Error?error.name:"Unknown"});
              }
            }
            if (user) history.push({ role: "user", content: user,...(userConversationOnly?{conversationOnly:true}:{}),...(businessResponse?{businessResponse}:{}) });
            const handedOff = done && (Boolean(handoffAnnouncement) || Boolean(strictHandoffRule)) &&
              handoffAnnouncement !== undefined && answer.endsWith(handoffAnnouncement);
            if (answer || handedOff) history.push({ role: "assistant", content: answer, ...(handedOff ? {
              handoffTurnId:v.eventId,handoffAnnouncement,...(scenarioHandoff?{scenarioHandoff}:{}),...(scriptFinalYes?{scriptFinalYes:true}:{}),
              ...(strictHandoffRule?{strictHandoffRule}:{})
            } : {}) });
            const last = history.at(-1);
            if (last && (businessOutcome || questionDispositions.length)) {
              history[history.length - 1] = {...last,
                ...(businessOutcome ? {businessOutcome:true} : {}),
                ...(questionDispositions.length ? {questionDispositions:[...(last.questionDispositions || []), ...questionDispositions]} : {}),
              };
            }
            await pool.query(turnCompletionSql, [
              JSON.stringify(history),
              history
                .map(
                  (t) =>
                    `${t.role === "user" ? "CLIENT" : "AGENT"}: ${t.content}`,
                )
                .join("\n"),
              done ? "LISTENING" : "INTERRUPTED",
              call.id,
              done ? "" : "Turn interrupted; do not replay spoken audio",
              c.id,
              v.eventId,
            ]);
            try {
              controller.close();
            } catch {
              /* Consumer disconnected. */
            }
          }
        },
      });
      return new Response(stream, {
        headers: {
          "content-type": "application/x-ndjson",
          "cache-control": "no-store",
          "x-accel-buffering": "no",
          "x-shahvex-flow-revision": response.headers.get("x-shahvex-flow-revision") || "missing",
        },
      });
    }
    if (v.action === "recording") {
      if (!v.recordingUrl)
        return json({ error: "Recording URL required" }, 400);
      const url = new URL(v.recordingUrl),
        base = new URL(live.recordingBaseUrl || c.server_url);
      if (
        url.origin !== base.origin ||
        url.username ||
        url.password ||
        !url.pathname.startsWith(
          base.pathname === "/"
            ? "/"
            : base.pathname.replace(/\/vicidial\/non_agent_api.php$/, ""),
        )
      )
        return json({ error: "Recording host is not configured" }, 400);
      await pool.query(
        "UPDATE agent_calls SET vicidial_recording_url=$1,updated_at=NOW() WHERE id=$2",
        [url.href, call.id],
      );
    }
    let cleanupPending = false;
    if (["ended", "recover", "customer-ended"].includes(v.action)) {
      const transferred = ["SUBMITTED", "ANSWERED"].includes(call.transfer_status);
      // Free the voice session in parallel with the verified AI media cleanup.
      const stoppingVoice = transferred ? stopCallVoice(call).then(() => true, () => false) : undefined;
      await pool.query(
        `UPDATE agent_calls SET ai_leg_released=TRUE,
         customer_ended=customer_ended OR $3::boolean,
         ai_media_ended_at=COALESCE(ai_media_ended_at,NOW()),recording_active=FALSE,
         conversation_busy=FALSE,duration_seconds=COALESCE(NULLIF(duration_seconds,0),$2,duration_seconds)
         WHERE id=$1`,
        [call.id, v.durationSeconds ?? null, v.action === "customer-ended"],
      );
      if (!transferred && v.action !== "customer-ended" && !call.customer_ended &&
          !["COMPLETED", "FAILED"].includes(call.status)) {
        const { observeNativeCustomer } = await import("./vicidial-call-state");
        const bridgeFailed = v.endInitiation?.reason === "audio_bridge_failure";
        const observe = () => observeNativeCustomer(call, c, key).catch(() => ({
          customerEnded: false, customerActive: false,
        }));
        const native = await observe();
        if (!native.customerEnded && call.end_initiation?.reason !== "call_answer_detection" &&
            (bridgeFailed || (native.customerActive && v.action === "ended"))) {
          // A bridge failure can use the already-verified caller code even when status readback is unavailable.
          if (v.endInitiation?.reason === "audio_bridge_failure") {
            await pool.query(
              `UPDATE agent_calls SET end_initiation=$2::jsonb,
               ending_requested=TRUE,conversation_state='ENDING'
               WHERE id=$1 AND end_initiation IS NULL
               AND NOT customer_ended AND status='ANSWERED' AND NOT ending_requested
               AND COALESCE(transfer_status,'') NOT IN ('PREPARING','SUBMITTED','UNCERTAIN','ANSWERED')`,
              [call.id, JSON.stringify({...v.endInitiation, source:"audio_bridge"})],
            );
          }
          const { vicidialCallCommand } = await import("./vicidial-controls");
          const submitted = await vicidialCallCommand(call.id, "hangup", call.agent_id, false, true);
          if (submitted?.ok) await observe();
        }
      }
      cleanupPending = !(await releaseConfirmedAgent(call.id));
      if (stoppingVoice ? !(await stoppingVoice) : false)
        return json({saved:true,syncPending:true});
      if (!stoppingVoice) await stopCallVoice(call);
      if (cleanupPending && v.action !== "customer-ended")
        await setRuntimeState(call.id, "ERROR", "AI media ended; native customer state must be reconciled");
    }
    if (cleanupPending)
      return json({ saved: true, syncPending: true, cleanupPending: true });
    if (
      v.action === "ended" ||
      v.action === "recover" ||
      v.action === "customer-ended" ||
      v.action === "retry-sync"
    ) {
      try {
        call = (
          await pool.query("SELECT * FROM agent_calls WHERE id=$1", [call.id])
        ).rows[0];
        if (v.action === "retry-sync" && call.transfer_status === "FAILED" && call.status === "ANSWERED")
          return json({saved:true});
        if (v.action === "retry-sync" && call.conversation_history?.at(-1)?.handoffTurnId)
          return json({saved:true});
        if (call.conversation_busy)
          return json({ saved: true, syncPending: true });
        if (
          v.action === "retry-sync" &&
          ["COMPLETED", "FAILED"].includes(call.status)
        ) {
          if (!["SYNCED", "NOT_APPLICABLE"].includes(call.vicidial_sync_status))
            await syncVicidialComments(call.id);
          return json({ saved: true });
        }
        if (
          v.action === "retry-sync" &&
          call.status === "ANSWERED" &&
          !hasTransferConsent(call.conversation_history || [])
        )
          return json({
            saved: true,
            verificationPending: true,
            transferConsent: false,
          });
        if (call.end_initiation?.reason === "call_answer_detection" && call.end_initiation?.nativeSubmitted)
          return json({ saved: true });
        const history: ConversationTurn[] = call.conversation_history || [],
          audit = call.qualification;
        const currentAudit =
          Boolean(audit?.historyHash && audit?.scriptHash) &&
          audit.historyHash === conversationHash(history) &&
          audit.scriptHash === qualificationHash(call.script_snapshot);
        const snapshot = call.script_snapshot || {};
        const scriptComplete = !scriptQuestionProgress(
          snapshot.script, rememberQuestions(history.map(turn => turn.businessResponse
            ? {...turn, content:turn.businessResponse, conversationOnly:false} : turn)),
          {instructions:snapshot.instructions, knowledge:snapshot.knowledge,
            outcomes:new Map(history.flatMap(turn => (turn.questionDispositions || []).map(step => [step.questionId,step.outcome] as const)))},
        ).some((step: {applicability: string; status: string}) =>
          step.applicability !== "not_applicable" && step.status !== "answered");
        if (v.action === "retry-sync" && call.status === "ANSWERED" && !scriptComplete)
          return json({saved:true, verificationPending:true});
        const requested = scriptComplete && (
          hasRequestedHumanHandoff(history) ||
          (v.action === "retry-sync" &&
            call.status === "ANSWERED" &&
            hasTransferConsent(history)));
        const result =
          requested && call.status === "ANSWERED"
            ? await prepareRequestedHumanHandoff(
                call.id,
                history,
                call.script_snapshot,
                audit,
              )
            : currentAudit
              ? {
                  consent: call.transfer_consent,
                  handoffReady: call.handoff_ready,
                }
              : await collectVicidialResult(
                  call.id,
                  history,
                  JSON.stringify(call.script_snapshot),
                  dialerReplyProvider(`vici-${call.id}`, call.agent_id, snapshot.replyProvider),
                  call.agent_id,
                );
        // Requested human access must not wait for slow lead synchronization. The
        // durable sync job and saved partial answers remain independent of handoff.
        let syncPending = true;
        const sync = syncVicidialComments(call.id)
          .then(() => {
            syncPending = false;
          })
          .catch(() => {
            syncPending = true;
          });
        if (!requested) {
          await sync;
          if (syncPending) throw Error("Lead synchronization pending");
        }
        if (
          requested &&
          v.action === "retry-sync" &&
          call.status === "ANSWERED"
        ) {
          let submitted = false,
            transferReason = "";
          try {
            await transferVicidialCall(call.id);
            submitted = true;
          } catch (error) {
            transferReason =
              error instanceof Error
                ? error.message
                : "Transfer preparation failed";
          }
          // Sync continues with durable retries; its network latency must not delay
          // transfer acknowledgment or AI detach when native submission succeeds.
          const status = (
            await pool.query(
              "SELECT transfer_status FROM agent_calls WHERE id=$1",
              [call.id],
            )
          ).rows[0]?.transfer_status;
          return json({
            saved: true,
            syncPending,
            ...(submitted || status === "SUBMITTED" || status === "ANSWERED"
              ? { transferSubmitted: true }
              : status === "UNCERTAIN"
                ? { transferUncertain: true }
                : { transferPending: true, transferReason, syncPending: true }),
          });
        }
        await sync;
        if (syncPending) return json({ saved: true, syncPending: true });
        if (
          (call.status !== "ANSWERED" || v.action === "ended") &&
          !(await syncVicidialRecording(call.id))
        )
          return json({ saved: true, syncPending: true });
        if (
          v.action === "retry-sync" &&
          scriptComplete &&
          result.consent &&
          result.handoffReady &&
          call.status === "ANSWERED"
        ) {
          try {
            await transferVicidialCall(call.id);
            return json({ saved: true, transferSubmitted: true });
          } catch (error) {
            const transferReason =
              error instanceof Error
                ? error.message
                : "Transfer preparation failed";
            const status = (
              await pool.query(
                "SELECT transfer_status FROM agent_calls WHERE id=$1",
                [call.id],
              )
            ).rows[0]?.transfer_status;
            if (status === "UNCERTAIN" || status === "SUBMITTED")
              return json({
                saved: true,
                transferUncertain: status === "UNCERTAIN",
              });
            return json({
              saved: true,
              syncPending: true,
              transferPending: true,
              transferReason,
            });
          }
        }
      } catch {
        await pool.query(
          "UPDATE agent_calls SET vicidial_sync_status='RETRY' WHERE id=$1",
          [call.id],
        );
        return json({ saved: true, syncPending: true });
      }
    }
    return json({ saved: true });
  }
}

