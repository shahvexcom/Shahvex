import "server-only";
import { cookies } from "next/headers";
import { groqDialerAgentIds, qaiserGroqAgentIds, dialerReplyProvider } from "../gateway/dialer-reply-provider.cjs";
import { ADMIN_SESSION_COOKIE, readSession } from "./session";
import { db } from "./database";
import { decryptCredential } from "./credential-crypto";
import { readNativeRemoteAgents } from "./vicidial-admin-lead";
import { requestBridge } from "./vicidial-bridge";

export const consoleAvatars = ["isabella", "ella", "madison", "victoria", "sophia"].map(
  (name) => `/avatars/agents/${name}.svg`,
);
export function consoleAvatar(id: string) {
  const qaiserIndex = qaiserGroqAgentIds.indexOf(id);
  if (qaiserIndex >= 0) return `/avatars/agents/qaiser/${2001 + qaiserIndex}.webp`;
  const dialerIndex = groqDialerAgentIds.indexOf(id);
  return consoleAvatars[Math.max(0, dialerIndex) % consoleAvatars.length];
}

export async function groqConsoleAdmin() {
  const session = await readSession((await cookies()).get(ADMIN_SESSION_COOKIE)?.value);
  if (session?.role !== "ADMIN") return null;
  const { rows } = await (await db({ ensureSchema: false })).query<{ admin_role: string; admin_permissions: string[] }>(
    "SELECT admin_role,admin_permissions FROM agents WHERE id=$1 AND role='ADMIN' AND status='APPROVED' AND deleted_at IS NULL",
    [session.agentId],
  );
  const row = rows[0];
  if (!row) return null;
  const superAdmin = row.admin_role === "SUPER_ADMIN";
  const credentials = superAdmin || row.admin_permissions?.includes("credentials") === true;
  return { id: session.agentId, superAdmin, credentials, console: superAdmin || credentials || row.admin_permissions?.includes("agents") === true };
}

type Admin = NonNullable<Awaited<ReturnType<typeof groqConsoleAdmin>>>;

export async function groqConsoleProfiles(admin: Admin) {
  const { rows } = await (await db({ ensureSchema: false })).query<{
    id: string; name: string; avatar_url: string | null; voice: string; voice_id: string; config: object | null;
    script: string; style: string; first: string; remote_user: string | null; extension: string | null;
    reply_provider:string; readiness: string; ready: boolean; connection_id: string; connection: string; campaign_id: string | null; campaign_name: string | null;
    server_url: string; username: string; secret_ciphertext: string; bridge_secret_ciphertext: string;
    bridge_url: string;
  }>(`SELECT a.id,a.name,a.avatar_url,a.local_voice_id voice_id,COALESCE(v.name,a.local_voice_id) voice,
      CASE WHEN x.agent_id IS NOT NULL THEN COALESCE(d.script,'') ELSE '' END script,a.conversation_style style,a.speaks_first first,q.config,
      line->>'remoteUser' remote_user,line->>'prefix' extension,
      COALESCE(x.enabled AND q.ready AND c.enabled AND d.enabled AND d.intake_state='RUNNING',FALSE) ready,
      a.reply_provider,COALESCE(r.state,'OFFLINE') readiness,c.id connection_id,c.name connection,NULLIF(va.campaign_id,'') campaign_id,d.name campaign_name,
      c.server_url,c.username,c.secret_ciphertext,c.bridge_secret_ciphertext,c.live_config->>'bridgeUrl' bridge_url
    FROM agents a
    JOIN voip_agent_assignments va ON va.agent_id=a.id
    JOIN voip_connections c ON c.id=va.connection_id AND c.owner_id=va.owner_id
    LEFT JOIN campaign_definitions d ON d.connection_id=c.id AND d.owner_id=c.owner_id
      AND d.external_campaign_id=va.campaign_id AND d.deleted_at IS NULL
    LEFT JOIN campaign_agent_assignments x ON x.campaign_id=d.id AND x.agent_id=a.id AND x.owner_id=d.owner_id
    LEFT JOIN LATERAL jsonb_array_elements(c.live_config->'directAudioLines') line ON line->>'agentId'=a.id
    LEFT JOIN local_voice_registry v ON v.id=a.local_voice_id
    LEFT JOIN vicidial_pool_agents q ON q.agent_id=a.id AND q.remote_user=line->>'remoteUser'
      AND EXISTS(SELECT 1 FROM vicidial_pools p WHERE p.id=q.pool_id AND p.connection_id=c.id AND p.campaign_id=d.external_campaign_id)
    LEFT JOIN ai_agent_runtime_states r ON r.agent_id=a.id
    WHERE a.role='AGENT' AND a.status='APPROVED' AND a.deleted_at IS NULL AND a.reply_provider='groq'
      AND c.deleted_at IS NULL AND ($1::boolean OR c.owner_id=$2)
      AND NOT (va.direction='INBOUND' AND va.routing_destination ~ '^[0-9]{4}$' AND line IS NULL)
      ${process.env.SHAHVEX_OFFICE_SIP_CEREBRAS==='1' ? `AND NOT EXISTS (SELECT 1 FROM sip_verified_campaign_routes sip
        WHERE c.id='20e610c4-2df2-411c-8405-bcf23baebf05' AND sip.connection_id=c.id
          AND sip.agent_id=a.id AND sip.campaign_id=d.id AND sip.revoked_at IS NULL
          AND sip.evidence LIKE 'office-sip-cerebras:cutover:%')` : ''}
      AND NOT EXISTS (SELECT 1 FROM bpo_created_agents b WHERE b.agent_id=a.id)
    ORDER BY c.name,c.id,LENGTH(line->>'remoteUser'),line->>'remoteUser',a.name,a.id`, [admin.superAdmin, admin.id]);
  return rows;
}
type Profile = Awaited<ReturnType<typeof groqConsoleProfiles>>[number];

type Check<T> = { checked: number; last: string | null; values: T | null; pending?: Promise<void> };
const native = new Map<string, Check<Map<string, string>>>();
const audio = new Map<string, Check<Set<string>>>();

async function check<T>(cache: Map<string, Check<T>>, id: string, interval: number, read: () => Promise<T>) {
  let item = cache.get(id);
  if (!item) {
    item = { checked: 0, last: null, values: null };
    cache.set(id, item);
  }
  if (!item.pending && Date.now() - item.checked >= interval) {
    const entry = item;
    entry.checked = Date.now();
    entry.pending = read().then(values => {
      entry.values = values;
      entry.last = new Date().toISOString();
    }, () => { entry.values = null; }).finally(() => { entry.pending = undefined; });
  }
  await item.pending;
  return item;
}

function parseRemoteRows(html: string) {
  if (!html.includes("REMOTE AGENTS LISTINGS:")) throw Error("Invalid native listing");
  const map = new Map<string, string>();
  for (const [_, row] of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = row.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").trim().split(/\s+/);
    if (!/^\d+$/.test(cells[0]) || cells[1] !== "1") continue;
    if (!["ACTIVE", "INACTIVE"].includes(cells[5])) continue;
    const pair = `${cells[0]}:${cells[3]}:${cells[6]}`;
    map.set(pair, map.has(pair) ? "Unknown" : cells[5]);
  }
  return map;
}

async function connectionStatus(profiles: Profile[]) {
  const first = profiles[0];
  const ids = profiles.map(row => row.id);
  const [nativeState, mediaState, current] = await Promise.all([
    check(native, first.connection_id, 12000, async () => parseRemoteRows(
      await readNativeRemoteAgents(first.server_url, first.username, decryptCredential(first.secret_ciphertext)),
    )),
    check(audio, first.connection_id, 2200, async () => {
      const health = await requestBridge(first.bridge_url, decryptCredential(first.bridge_secret_ciphertext), "/health", undefined, 2200);
      if (health.testOnly !== false || !Array.isArray(health.streams)) throw Error("Bridge state unavailable");
      return new Set<string>(health.streams.map(stream => stream.callId).filter(id => typeof id === "string"));
    }),
    (await db({ ensureSchema: false })).query<{ id: string; agent_id: string; lead_number: string; status: string; started_at: string | null; ai_leg_released: boolean; transfer_status: string; recording_active: boolean }>(
      `SELECT DISTINCT ON (agent_id) id,agent_id,lead_number,status,COALESCE(answered_at,created_at) started_at,ai_leg_released,transfer_status,recording_active
       FROM agent_calls WHERE agent_id=ANY($1::text[]) AND voip_connection_id=$2
       AND telephony_provider IN ('AUDIOSOCKET','VICIDIAL')
       AND status IN ('INITIATED','RINGING','ANSWERED') AND NOT customer_ended
       ORDER BY agent_id,created_at DESC,id DESC`, [ids, first.connection_id],
    ),
  ]);
  return {
    id: first.connection_id,
    name: first.connection,
    profiles: profiles.map(profile => {
      const call = current.rows.find(row => row.agent_id === profile.id);
      const audioStatus = !mediaState.values ? "Unknown" : !call ? "Idle" :
        call.ai_leg_released ? "Released" : mediaState.values.has(call.id) ? "Linked" :
          call.status === "ANSWERED" ? "Unlinked" : "Linking";
      return { id: profile.id, name: profile.name, voice: profile.voice, avatar: profile.avatar_url || consoleAvatar(profile.id),
        remote: profile.remote_user, extension: profile.extension,
        provider: dialerReplyProvider("vici-inventory",profile.id,profile.reply_provider),
        campaignId: profile.campaign_id, campaignName: profile.campaign_name,
        website: profile.ready ? profile.readiness : "Pending",
        call: call ? { id: call.id, number: call.lead_number, startedAt: call.started_at, status: call.status, recording: call.recording_active } : null,
        native: nativeState.values?.get(`${profile.remote_user}:${profile.extension}:${profile.campaign_id}`) ?? "Unknown",
        nativeAt: nativeState.last, audio: audioStatus, audioAt: mediaState.last };
    }),
  };
}

export async function consoleStatus(profiles: Profile[]) {
  const byConnection = new Map<string, Profile[]>();
  for (const profile of profiles) {
    const group = byConnection.get(profile.connection_id) ?? [];
    group.push(profile);
    byConnection.set(profile.connection_id, group);
  }
  const groups = await Promise.all(Array.from(byConnection.values(), connectionStatus));
  return { groups };
}
