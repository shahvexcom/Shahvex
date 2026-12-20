import { minimumLaurenSpeed, maximumLaurenSpeed } from "@/gateway/lauren-playback.cjs";
import { usageRecord } from "@/gateway/groq-reply.cjs";
import { read, utils } from "xlsx";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "@/lib/database";
import { decryptCredential, encryptCredential } from "@/lib/credential-crypto";
import { consoleAvatar, consoleStatus, groqConsoleAdmin, groqConsoleProfiles } from "@/lib/groq-console";
import { runGroqConsoleTest } from "@/lib/groq-console-test";
import { liveCallMonitor } from "@/lib/live-call-monitor";
import { liveCallListen } from "@/lib/live-call-listen";
import { vicidialRecordingResponse } from "@/lib/vicidial-recording";
import { isSameRequestOrigin } from "@/lib/request-origin";

export const runtime = "nodejs";
export const maxDuration = 300;
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

const credentialSchema = z.object({
  scope: z.enum(["custom","all","campaign"]).default("custom"),
  agentId: z.string().min(1).max(100).optional(),
  agentIds: z.array(z.string().min(1).max(100)).max(1000).optional(),
  campaignId: z.uuid().optional(),
  credentialId: z.uuid().optional(),
  label: z.string().trim().min(2).max(80).optional(),
  apiKey: z.string().trim().min(8).max(2000).regex(/^[\x21-\x7e]+$/).optional(),
}).strict().refine(data => data.credentialId ? !data.label && !data.apiKey : !!data.label && !!data.apiKey);

const campaignOutcome = `CASE
          WHEN transfer_status='ANSWERED' THEN 'completed'
          WHEN transfer_status='SUBMITTED' THEN 'transfer_submitted'
          WHEN transfer_status='UNCERTAIN' THEN 'transfer_unconfirmed'
          WHEN transfer_status='FAILED' THEN 'transfer_failed'
          WHEN labels.reason='groq_rate_limit' OR labels.result='groq_rate_limit' THEN 'groq_rate_limit'
          WHEN labels.reason LIKE '%voicemail%' OR labels.result ~ 'voice[ _-]?mail' THEN 'voicemail'
          WHEN labels.reason LIKE '%silence%' OR labels.reason ~ 'no(_customer)?_speech' OR labels.result ~ 'silence|no[ _-]?speech' THEN 'silence'
          WHEN labels.reason IN ('audio_bridge_failure','audio_link_timeout','media_pipeline_failure') THEN 'audio_failed'
          WHEN status IN ('NO_ANSWER','BUSY','CANCELED','FAILED') THEN lower(status)
          ELSE 'hangup'
        END`;
const campaignOutcomeLabels = `CROSS JOIN LATERAL (SELECT lower(COALESCE(end_initiation->>'reason','')) reason,lower(COALESCE(outcome,'')) result) labels`;
const finishedCampaignCall = `telephony_provider IN ('VICIDIAL','AUDIOSOCKET')
  AND (customer_ended OR status NOT IN ('INITIATED','RINGING','ANSWERED'))`;

export async function GET(request: Request) {
  const admin = await groqConsoleAdmin();
  if (!admin?.console) return json({ error: "Console access required" }, 403);
  const params = new URL(request.url).searchParams;
  const view = params.get("view");
  if (view === "lauren-speed") {
    const profiles=await groqConsoleProfiles(admin);
    const {rows}=await (await db()).query("SELECT id,lauren_speed speed FROM agents WHERE id=ANY($1::text[]) AND local_voice_id='lauren' ORDER BY name",[profiles.map(profile=>profile.id)]);
    return json({agents:rows});
  }
  if (view === "credentials") {
    if (!admin.credentials) return json({ error: "Credential permission required" }, 403);
    const client = await db({ ensureSchema: false });
    const [keys, agents, campaigns] = await Promise.all([
      client.query(`SELECT k.id,k.label,($1::boolean OR k.created_by=$2) manageable,
        (SELECT count(*)::int FROM agent_credentials ac WHERE ac.credential_id=k.id) assignments
        FROM ai_credentials k WHERE k.provider='GROQ' ORDER BY k.label,k.id`,[admin.superAdmin,admin.id]),
      client.query(`SELECT a.id,a.name,k.credential_id FROM agents a
        LEFT JOIN agent_credentials k ON k.agent_id=a.id AND k.provider='GROQ'
        WHERE a.role='AGENT' AND a.status='APPROVED' AND a.deleted_at IS NULL AND a.reply_provider='groq'
        AND NOT EXISTS (SELECT 1 FROM bpo_created_agents b WHERE b.agent_id=a.id)
        AND ($1::boolean OR EXISTS(SELECT 1 FROM admin_agent_owners o WHERE o.agent_id=a.id AND o.owner_id=$2 AND o.verified)
          OR EXISTS(SELECT 1 FROM campaign_agent_assignments x WHERE x.agent_id=a.id AND x.owner_id=$2))
        ORDER BY a.name`, [admin.superAdmin, admin.id]),
      client.query("SELECT id,name,external_campaign_id FROM campaign_definitions WHERE deleted_at IS NULL AND ($1::boolean OR owner_id=$2) ORDER BY name,id",[admin.superAdmin,admin.id]),
    ]);
    return json({ keys: keys.rows, agents: agents.rows, campaigns:campaigns.rows });
  }

  const profiles = await groqConsoleProfiles(admin);
  const ids = profiles.map(profile => profile.id);
  if (!view) return json(await consoleStatus(profiles));
  if (view === "usage") {
    const pool = await db();
    const [counts, latest, agents, keys] = await Promise.all([
      pool.query(`WITH scoped AS (
        SELECT u.*, u.recorded_at >= date_trunc('day',NOW() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi' AS today,
          u.recorded_at >= date_trunc('month',NOW() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi' AS this_month
        FROM groq_console_usage_events u WHERE u.agent_id=ANY($1::text[])
      )
      SELECT count(*) FILTER(WHERE today)::int today_requests,count(*)::int total_requests,
        count(DISTINCT session_id) FILTER(WHERE today AND kind='campaign')::int today_calls,
        count(DISTINCT session_id) FILTER(WHERE kind='campaign')::int total_calls,
        count(DISTINCT session_id) FILTER(WHERE kind='test')::int total_tests,
        count(*) FILTER(WHERE kind='campaign')::int live_requests,count(*) FILTER(WHERE kind='test')::int test_requests,
        sum(total_tokens) FILTER(WHERE kind='campaign')::text live_tokens,
        sum(total_tokens) FILTER(WHERE kind='test')::text test_tokens,
        sum(total_tokens) FILTER(WHERE today)::text today_tokens,sum(total_tokens)::text total_tokens,
        count(*) FILTER(WHERE total_tokens IS NULL)::int unreported,
        count(*) FILTER(WHERE credential_id IS NULL)::int unattributed_requests,
        sum(total_tokens) FILTER(WHERE credential_id IS NULL)::text unattributed_tokens,
        min(recorded_at) first_recorded,
        sum(CASE WHEN prompt_tokens IS NOT NULL AND completion_tokens IS NOT NULL THEN
          (prompt_tokens*0.075+completion_tokens*0.30-LEAST(prompt_tokens,COALESCE(cached_tokens,0))*0.038)/1000000 END)::text estimated_cost,
        sum(CASE WHEN this_month AND prompt_tokens IS NOT NULL AND completion_tokens IS NOT NULL THEN
          (prompt_tokens*0.075+completion_tokens*0.30-LEAST(prompt_tokens,COALESCE(cached_tokens,0))*0.038)/1000000 END)::text month_cost,
        (SELECT count(DISTINCT credential_id)::int FROM agent_credentials WHERE provider='GROQ' AND agent_id=ANY($1::text[])) assigned_keys
      FROM scoped`,[ids]),
      pool.query(`SELECT u.remaining_tokens,u.remaining_requests,u.reset_tokens,u.reset_requests,u.recorded_at
        FROM groq_console_usage_events u WHERE u.agent_id=ANY($1::text[])
        AND (u.remaining_tokens IS NOT NULL OR u.remaining_requests IS NOT NULL) ORDER BY u.recorded_at DESC,u.ordinal DESC LIMIT 1`,[ids]),
      pool.query(`SELECT a.id,k.label,sum(u.total_tokens)::text AS all_tokens,
        (SELECT count(*)::int FROM agent_groq_backup_keys b WHERE b.agent_id=a.id) excel_keys,
        (SELECT count(*)::int FROM (
          SELECT credential_id FROM agent_groq_backup_keys WHERE agent_id=a.id
          UNION SELECT credential_id FROM agent_credentials WHERE agent_id=a.id AND provider='GROQ'
        ) assigned) assigned_keys,
        sum(u.total_tokens) FILTER (WHERE u.credential_id=ac.credential_id)::text AS key_tokens
        FROM agents a LEFT JOIN agent_credentials ac ON ac.agent_id=a.id AND ac.provider='GROQ'
        LEFT JOIN ai_credentials k ON k.id=ac.credential_id
        LEFT JOIN groq_console_usage_events u ON u.agent_id=a.id
        WHERE a.id=ANY($1::text[]) GROUP BY a.id,k.label`,[ids]),
      admin.credentials ? pool.query(`WITH scoped AS (
        SELECT u.* FROM groq_console_usage_events u WHERE u.agent_id=ANY($1::text[])
      ), visible AS (
        SELECT credential_id FROM scoped WHERE credential_id IS NOT NULL
        UNION SELECT credential_id FROM agent_groq_backup_keys WHERE agent_id=ANY($1::text[])
        UNION SELECT credential_id FROM agent_credentials WHERE provider='GROQ' AND agent_id=ANY($1::text[])
      )
      SELECT k.id,k.label,totals.tokens,totals.requests,totals.unreported,totals.cost, recent.*,
        EXISTS(SELECT 1 FROM agent_calls c WHERE c.agent_id=ANY($1::text[])
          AND c.script_snapshot->>'groqCredentialId'=k.id AND c.status IN ('INITIATED','RINGING','ANSWERED')
          AND NOT c.customer_ended AND NOT c.ai_leg_released) in_use,
        EXISTS(SELECT 1 FROM agent_groq_backup_keys b WHERE b.credential_id=k.id AND b.agent_id=ANY($1::text[])) imported,
        EXISTS(SELECT 1 FROM agent_credentials a WHERE a.credential_id=k.id AND a.agent_id=ANY($1::text[])) primary_key
      FROM visible v JOIN ai_credentials k ON k.id=v.credential_id AND k.provider='GROQ'
      LEFT JOIN LATERAL (
        SELECT sum(total_tokens)::text tokens,count(*)::int requests,
        count(*) FILTER(WHERE total_tokens IS NULL)::int unreported,
        sum(CASE WHEN prompt_tokens IS NOT NULL AND completion_tokens IS NOT NULL THEN
          (prompt_tokens*0.075+completion_tokens*0.30-LEAST(prompt_tokens,COALESCE(cached_tokens,0))*0.038)/1000000 END)::text cost
        FROM scoped WHERE credential_id=k.id
      ) totals ON true
      LEFT JOIN LATERAL (
        SELECT remaining_tokens,remaining_requests,token_limit,request_limit,reset_tokens,reset_requests,recorded_at,http_status
        FROM scoped WHERE credential_id=k.id AND recorded_at >= COALESCE((k.config->>'groqSecretRotatedAt')::timestamptz,'-infinity') AND (remaining_tokens IS NOT NULL OR remaining_requests IS NOT NULL OR http_status=429)
        ORDER BY recorded_at DESC,ordinal DESC LIMIT 1
      ) recent ON true ORDER BY k.label,k.id`,[ids]) : Promise.resolve({rows:[]}),
    ]);
    return json({counts:counts.rows[0],latest:latest.rows[0]??null,agents:agents.rows,keys:keys.rows});
  }
  if (view === "call" || view === "listen" || view === "recording") {
    const id = params.get("id");
    if (!z.uuid().safeParse(id).success) return json({ error: "Invalid call ID" }, 400);
    if (view === "call") {
      const response = await liveCallMonitor("admin", params, { ids, callId: id! });
      if (!response.ok) return response;
      const { calls } = await response.json();
      return json({ calls: calls.map((call: { agent_id: string; agent_avatar: string }) => ({ ...call, agent_avatar: call.agent_avatar || consoleAvatar(call.agent_id) })) });
    }
    if (view === "listen") return liveCallListen("admin", request, false, ids);
    if (params.get("kind") === "test") {
      const {rows} = await (await db()).query<{ recording: Buffer | null }>("SELECT recording FROM groq_console_tests WHERE id=$1 AND agent_id=ANY($2::text[])", [id, ids]);
      if (!rows[0]?.recording) return json({ error: "Recording unavailable" }, 404);
      return new Response(new Uint8Array(rows[0].recording), { headers: {
        "Content-Type": "audio/wav", "Cache-Control": "private, no-store",
        "Content-Disposition": `${params.get("inline") === "1" ? "inline" : "attachment"}; filename="groq-test.wav"`,
      } });
    }
    const {rowCount} = await (await db({ ensureSchema: false })).query(
      "SELECT 1 FROM agent_calls WHERE id=$1 AND agent_id=ANY($2::text[]) AND telephony_provider IN ('VICIDIAL','AUDIOSOCKET')", [id, ids]);
    return rowCount ? vicidialRecordingResponse(id!, request) : json({ error: "Call not found" }, 404);
  }
  if (view === "analytics") {
    const { rows } = await (await db()).query(`
      WITH finished AS (
        SELECT id,agent_id,voip_connection_id,external_campaign_id,created_at,ended_at,
          to_char(created_at AT TIME ZONE 'Asia/Karachi','YYYY-MM-DD') AS call_day,${campaignOutcome} outcome
        FROM agent_calls
        ${campaignOutcomeLabels}
        WHERE agent_id=ANY($1::text[]) AND ${finishedCampaignCall}
      )
      SELECT f.agent_id "agentId",a.name "agentName",
        f.voip_connection_id "connectionId",COALESCE(c.name,'Unknown connection') "connectionName",
        f.external_campaign_id "campaignId",COALESCE(d.name,NULLIF(f.external_campaign_id,''),'Unknown campaign') "campaignName",
        f.call_day AS "day",f.outcome,
        min(GREATEST(0,EXTRACT(EPOCH FROM f.ended_at-f.created_at))) FILTER(WHERE f.ended_at IS NOT NULL)::float8 low,
        max(GREATEST(0,EXTRACT(EPOCH FROM f.ended_at-f.created_at))) FILTER(WHERE f.ended_at IS NOT NULL)::float8 high,
        (array_agg(GREATEST(0,EXTRACT(EPOCH FROM f.ended_at-f.created_at)) ORDER BY f.created_at,f.id)
          FILTER(WHERE f.ended_at IS NOT NULL))[1]::float8 opening,
        (array_agg(GREATEST(0,EXTRACT(EPOCH FROM f.ended_at-f.created_at)) ORDER BY f.created_at DESC,f.id DESC)
          FILTER(WHERE f.ended_at IS NOT NULL))[1]::float8 closing,
        min(f.created_at) FILTER(WHERE f.ended_at IS NOT NULL) "firstAt",
        max(f.created_at) FILTER(WHERE f.ended_at IS NOT NULL) "lastAt",
        count(*)::int calls,COALESCE(sum(u.requests),0)::text requests,sum(u.tokens)::text tokens
      FROM finished f JOIN agents a ON a.id=f.agent_id
      LEFT JOIN voip_connections c ON c.id=f.voip_connection_id
      LEFT JOIN campaign_definitions d ON d.connection_id=c.id AND d.owner_id=c.owner_id
        AND d.external_campaign_id=f.external_campaign_id AND d.deleted_at IS NULL
      LEFT JOIN LATERAL (
        SELECT count(*) requests,sum(total_tokens) tokens FROM groq_call_usage WHERE call_id=f.id
      ) u ON true
      GROUP BY f.agent_id,a.name,f.voip_connection_id,c.name,f.external_campaign_id,d.name,f.call_day,f.outcome
      ORDER BY c.name,d.name,a.name,f.outcome`, [ids]);
    return json({ rows });
  }
  if (view !== "history") return json({ error: "Unknown console view" }, 404);
  const agent = params.get("agent");
  if (agent && !ids.includes(agent)) return json({ error: "Unknown agent" }, 404);
  const kind = params.get("kind") ?? "campaign";
  const outcome = params.get("outcome") ?? "";
  const page = z.coerce.number().int().min(1).max(100000).safeParse(params.get("page") ?? "1");
  const requestedSize = Number(params.get("pageSize"));
  const pageSize = [10,25,50].includes(requestedSize) ? requestedSize : 20;
  const search = (params.get("search") ?? "").trim().slice(0,100);
  if (!page.success || !["all", "campaign", "test"].includes(kind) || outcome.length > 80) {
    return json({ error: "Invalid history filter" }, 400);
  }
  const { rows } = await (await db()).query(`SELECT h.*,a.name,a.avatar_url,count(*) OVER ()::int filtered_total,
      u.groq_requests,u.groq_tokens,u.groq_unreported,u.groq_keys,
      to_char(h.started_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') cursor
    FROM (
      SELECT id,agent_id,created_at started_at,ended_at,lead_number number,
        ${campaignOutcome} outcome,
        conversation_history turns,transcript,COALESCE(ai_recording_id,'')<>'' OR COALESCE(recording_url,'')<>'' AS recording,
        'campaign' kind,status,NULLIF(external_campaign_id,'') campaign_id,labels.reason end_reason
      FROM agent_calls
      ${campaignOutcomeLabels}
      WHERE agent_id=ANY($1::text[]) AND ${finishedCampaignCall} AND $2 IN ('all','campaign')
      UNION ALL
      SELECT id::text,agent_id,started_at,ended_at,'' number,CASE WHEN status='PASSED' THEN 'test_passed' ELSE 'test_failed' END,transcript,'',recording IS NOT NULL,'test',status,NULL::text,NULL::text
      FROM groq_console_tests WHERE agent_id=ANY($1::text[]) AND status<>'RUNNING' AND $2 IN ('all','test')
    ) h JOIN agents a ON a.id=h.agent_id
    LEFT JOIN LATERAL (
      SELECT NULLIF(count(*),0)::int groq_requests,sum(events.total_tokens)::text groq_tokens,
        count(*) FILTER(WHERE events.total_tokens IS NULL)::int groq_unreported,
        array_agg(DISTINCT COALESCE(k.label,'Removed key')) FILTER(WHERE events.credential_id IS NOT NULL) groq_keys
      FROM groq_console_usage_events events LEFT JOIN ai_credentials k ON k.id=events.credential_id
      WHERE events.kind=h.kind AND events.session_id=h.id AND events.agent_id=h.agent_id
    ) u ON true
    WHERE ($3='' OR h.outcome=$3 OR h.end_reason=$3 OR ($3='failed' AND h.outcome IN ('test_failed','transfer_failed','audio_failed','groq_rate_limit')))
      AND ($6='' OR strpos(lower(a.name),lower($6))>0)
    ORDER BY h.started_at DESC,h.id DESC LIMIT $5 OFFSET $4`,
    [agent ? [agent] : ids, kind, outcome, (page.data - 1) * pageSize, pageSize + 1, search]);
  return json({ calls: rows.slice(0, pageSize).map(row => ({ ...row, avatar: row.avatar_url || consoleAvatar(row.agent_id) })), more: rows.length > pageSize, total: rows[0]?.filtered_total ?? 0 });
}

export async function POST(request: Request) {
  const admin = await groqConsoleAdmin();
  if (!admin?.console || !isSameRequestOrigin(request)) return json({ error: "Console access required" }, 403);
  const view = new URL(request.url).searchParams.get("view");
  if (view === "import-keys") {
    if (!admin.credentials) return json({ error: "Credential permission required" }, 403);
    const size = Number(request.headers.get("content-length"));
    if (!size || size > 4_000_000) return json({ error: "Upload an Excel file under 4 MB" }, 413);
    const fields = await request.formData().catch(() => null);
    const agentId = z.uuid().safeParse(fields?.get("agentId"));
    const file = fields?.get("file");
    if (!agentId.success || !(file instanceof File) || !/\.xlsx$/i.test(file.name) || file.size > 3_900_000)
      return json({ error: "Choose one agent and an .xlsx file under 3.9 MB" }, 400);
    let keys: { label: string; apiKey: string }[];
    try {
      const book = read(await file.arrayBuffer(), { type: "array", sheets: 0, sheetRows: 1002 });
      const rows = utils.sheet_to_json<Record<string, unknown>>(book.Sheets[book.SheetNames[0]]);
      keys = z.array(z.object({
        label: z.string().trim().min(2).max(80),
        apiKey: z.string().trim().regex(/^gsk_[a-zA-Z0-9_-]{8,196}$/),
      })).min(1).max(1000).parse(rows.map(row => ({ label: row.Label, apiKey: row["API Key"] })));
      if (new Set(keys.map(key => key.apiKey)).size !== keys.length) throw Error("Duplicate");
    } catch {
      return json({ error: "Use Label and API Key columns in the first sheet, with 1–1000 unique Groq keys." }, 400);
    }
    const client = await (await db()).connect();
    try {
      await client.query("BEGIN");
      const existing = await client.query(`SELECT a.id FROM agents a WHERE a.id=$1 AND a.role='AGENT'
        AND a.status='APPROVED' AND a.deleted_at IS NULL AND a.reply_provider='groq'
        AND NOT EXISTS (SELECT 1 FROM bpo_created_agents b WHERE b.agent_id=a.id)
        AND ($2::boolean OR EXISTS(SELECT 1 FROM admin_agent_owners o WHERE o.agent_id=a.id AND o.owner_id=$3 AND o.verified)
          OR EXISTS(SELECT 1 FROM campaign_agent_assignments x WHERE x.agent_id=a.id AND x.owner_id=$3)) FOR UPDATE`,
        [agentId.data, admin.superAdmin, admin.id]);
      if (!existing.rowCount) {
        await client.query("ROLLBACK");
        return json({ error: "Agent not found" }, 404);
      }
      const {rows: [current]} = await client.query(`SELECT COALESCE(max(position),0) position,count(*)::int count FROM agent_groq_backup_keys WHERE agent_id=$1`, [agentId.data]);
      if (current.count + keys.length > 1000) {
        await client.query("ROLLBACK");
        return json({ error: "This agent can have up to 1,000 backup keys." }, 409);
      }
      const entries = keys.map(({ label, apiKey }, index) => ({ id: randomUUID(), label, secret: encryptCredential(apiKey), position: current.position + index + 1 }));
      await client.query(`WITH imported AS (
        SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(id text,label text,secret text,position int)
      ), saved AS (
        INSERT INTO ai_credentials(id,provider,label,secret_ciphertext,created_by,updated_by)
        SELECT id,'GROQ',label,secret,$2,$2 FROM imported RETURNING id
      )
      INSERT INTO agent_groq_backup_keys(agent_id,credential_id,position)
      SELECT $3,saved.id,imported.position FROM saved JOIN imported USING(id)`,
        [JSON.stringify(entries),admin.id,agentId.data]);
      await client.query("COMMIT");
      return json({ count: keys.length });
    } catch {
      await client.query("ROLLBACK");
      return json({ error: "Groq keys could not be imported." }, 500);
    } finally { client.release(); }
  }
  const body = await request.json().catch(() => null);
  if (view === "key-quota") {
    if (!admin.credentials) return json({ error: "Credential permission required" }, 403);
    const keyId = z.uuid().safeParse(body?.id);
    if (!keyId.success) return json({ error: "Invalid Groq key" }, 400);
    const ids = (await groqConsoleProfiles(admin)).map(profile => profile.id);
    const { rows: [key] } = await (await db()).query<{ secret_ciphertext: string }>(
      `SELECT k.secret_ciphertext FROM ai_credentials k WHERE k.id=$1 AND k.provider='GROQ'
       AND (EXISTS (SELECT 1 FROM agent_credentials a WHERE a.credential_id=k.id AND a.agent_id=ANY($2::text[]))
         OR EXISTS (SELECT 1 FROM agent_groq_backup_keys b WHERE b.credential_id=k.id AND b.agent_id=ANY($2::text[]))
         OR EXISTS (SELECT 1 FROM groq_console_usage_events u WHERE u.credential_id=k.id AND u.agent_id=ANY($2::text[])))`,
      [keyId.data, ids],
    );
    if (!key) return json({ error: "Groq key not found" }, 404);
    try {
      const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${decryptCredential(key.secret_ciphertext)}` },
        body: JSON.stringify({ model: "openai/gpt-oss-20b", reasoning_effort: "low",
          messages: [{ role: "user", content: "Reply OK." }], max_completion_tokens: 16 }),
        redirect: "error",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]),
      });
      const reading = usageRecord(null, response);
      await response.body?.cancel();
      return json({ reading, recorded_at: new Date().toISOString() });
    } catch {
      return json({ error: "Groq quota check unavailable" }, 502);
    }
  }
  const speed=z.number().min(minimumLaurenSpeed).max(maximumLaurenSpeed);
  if (view === "lauren-preview") {
    const parsed=z.object({text:z.string().trim().min(1).max(500),speed}).strict().safeParse(body);
    if(!parsed.success)return json({error:"Enter preview text and a speed between 0.5× and 2×."},400);
    try{
      const {renderLaurenPreview}=await import("@/lib/lauren-preview");
      return await renderLaurenPreview(parsed.data.text,parsed.data.speed,request.signal);
    }catch{return json({error:"Lauren preview is unavailable. Try shorter text or try again."},503);}
  }
  if (view === "lauren-speed") {
    const parsed=z.object({agentId:z.uuid(),speed}).strict().safeParse(body);
    if(!parsed.success)return json({error:"Choose an agent and a speed between 0.5× and 2×."},400);
    const profiles=await groqConsoleProfiles(admin);
    if(!profiles.some(profile=>profile.id===parsed.data.agentId&&profile.voice_id==="lauren"))return json({error:"Lauren agent not found."},404);
    const saved=await (await db()).query("UPDATE agents SET lauren_speed=$2,updated_at=NOW() WHERE id=$1 AND local_voice_id='lauren' AND deleted_at IS NULL RETURNING id",
      [parsed.data.agentId,parsed.data.speed]);
    return saved.rowCount?json({saved:true}):json({error:"Lauren agent not found."},404);
  }
  if (view === "test") {
    const parsed = z.object({ agentId: z.uuid() }).strict().safeParse(body);
    if (!parsed.success) return json({ error: "Invalid test request" }, 400);
    const profile = (await groqConsoleProfiles(admin)).find(row => row.id === parsed.data.agentId);
    if (!profile) return json({ error: "Agent not found" }, 404);
    if (!profile.script.trim()) return json({ error: "Save this agent’s campaign script before testing." }, 409);
    const result = await runGroqConsoleTest(profile, request.signal);
    return json(result, "error" in result ? 409 : 200);
  }

  if (view !== "credentials" || !admin.credentials) return json({ error: "Credential permission required" }, 403);
  if (body?.operation === "edit" || body?.operation === "remove") {
    const change = z.discriminatedUnion("operation",[
      z.object({operation:z.literal("edit"),credentialId:z.uuid(),label:z.string().trim().min(2).max(80),
        apiKey:z.string().trim().min(8).max(2000).regex(/^[\x21-\x7e]+$/).optional()}).strict(),
      z.object({operation:z.literal("remove"),credentialId:z.uuid()}).strict(),
    ]).safeParse(body);
    if (!change.success) return json({error:"Check the credential details."},400);
    const value=change.data;
    const client=await (await db({ensureSchema:false})).connect();
    try {
      await client.query("BEGIN");
      const key=await client.query(`SELECT id FROM ai_credentials WHERE id=$1 AND provider='GROQ'
        AND ($2::boolean OR created_by=$3) FOR UPDATE`,[value.credentialId,admin.superAdmin,admin.id]);
      if (!key.rowCount) {
        await client.query("ROLLBACK");
        return json({error:"Credential not found or you do not manage it."},404);
      }
      if (value.operation==="remove") {
        const used=await client.query("SELECT 1 FROM agent_credentials WHERE credential_id=$1 LIMIT 1",[value.credentialId]);
        if (used.rowCount) {
          await client.query("ROLLBACK");
          return json({error:"Assign another key to the agents using this key before removing it."},409);
        }
        await client.query("DELETE FROM ai_credentials WHERE id=$1",[value.credentialId]);
      } else {
        await client.query(`UPDATE ai_credentials SET label=$2,secret_ciphertext=COALESCE($3,secret_ciphertext),
          updated_by=$4,updated_at=NOW(),
          config=CASE WHEN $3::text IS NULL THEN config ELSE config||jsonb_build_object('groqSecretRotatedAt',NOW()) END
          WHERE id=$1`,[value.credentialId,value.label,value.apiKey?encryptCredential(value.apiKey):null,admin.id]);
      }
      await client.query("COMMIT");
      return json({saved:true});
    } catch {
      await client.query("ROLLBACK");
      return json({error:"Credential could not be updated."},500);
    } finally {client.release();}
  }
  const parsed = credentialSchema.safeParse(body);
  if (!parsed.success) return json({ error: "Choose a Groq credential or enter a label and key" }, 400);
  const value = parsed.data;
  const client = await (await db({ ensureSchema: false })).connect();
  try {
    await client.query("BEGIN");
    const targets = [...new Set(value.agentIds ?? (value.agentId ? [value.agentId] : []))];
    if ((value.scope === "custom" && !targets.length) || (value.scope === "campaign" && !value.campaignId)) {
      await client.query("ROLLBACK");
      return json({error:"Select agents or a campaign."},400);
    }
    const agents = await client.query<{id:string}>(`SELECT a.id FROM agents a
      WHERE a.role='AGENT' AND a.status='APPROVED' AND a.deleted_at IS NULL AND a.reply_provider='groq'
      AND NOT EXISTS(SELECT 1 FROM bpo_created_agents b WHERE b.agent_id=a.id)
      AND ($1::boolean OR EXISTS(SELECT 1 FROM admin_agent_owners o WHERE o.agent_id=a.id AND o.owner_id=$2 AND o.verified)
        OR EXISTS(SELECT 1 FROM campaign_agent_assignments x WHERE x.agent_id=a.id AND x.owner_id=$2))
      AND ($3<>'custom' OR a.id=ANY($4::text[]))
      AND ($3<>'campaign' OR EXISTS(SELECT 1 FROM campaign_agent_assignments x
        JOIN campaign_definitions d ON d.id=x.campaign_id AND d.owner_id=x.owner_id
        WHERE x.agent_id=a.id AND d.id=$5 AND d.deleted_at IS NULL AND ($1 OR d.owner_id=$2)))
      ORDER BY a.id FOR UPDATE OF a`,[admin.superAdmin,admin.id,value.scope,targets,value.campaignId??null]);
    if (!agents.rowCount || (value.scope==="custom" && agents.rowCount!==targets.length)) {
      await client.query("ROLLBACK");
      return json({error:"No matching accessible Groq agents."},404);
    }
    const key = value.credentialId
      ? await client.query("SELECT id,label FROM ai_credentials WHERE id=$1 AND provider='GROQ' FOR SHARE", [value.credentialId])
      : await client.query(`INSERT INTO ai_credentials(id,provider,label,secret_ciphertext,created_by,updated_by)
        VALUES($1,'GROQ',$2,$3,$4,$4) RETURNING id,label`, [randomUUID(), value.label, encryptCredential(value.apiKey!), admin.id]);
    if (!key.rows[0]) { await client.query("ROLLBACK"); return json({ error: "Groq credential not found" }, 404); }
    await client.query(`INSERT INTO agent_credentials(agent_id,provider,credential_id) SELECT id,'GROQ',$2 FROM unnest($1::text[]) AS target(id)
      ON CONFLICT(agent_id,provider) DO UPDATE SET credential_id=EXCLUDED.credential_id,assigned_at=NOW()`, [agents.rows.map(row=>row.id), key.rows[0].id]);
    await client.query("COMMIT");
    return json({ label: key.rows[0].label, count:agents.rowCount });
  } catch {
    await client.query("ROLLBACK");
    return json({ error: "Groq credential could not be assigned" }, 500);
  } finally { client.release(); }
}
