import "server-only";
import { db } from "./database";
import { decryptCredential } from "./credential-crypto";

export async function assignedGroqCredential(agentId: string) {
  const { rows } = await (await db()).query<{ id:string; secret_ciphertext: string }>(
    `WITH candidates AS (
       SELECT credential_id,0 priority FROM agent_credentials WHERE agent_id=$1 AND provider='GROQ'
       UNION ALL SELECT credential_id,position FROM agent_groq_backup_keys WHERE agent_id=$1
     )
     SELECT k.id,k.secret_ciphertext FROM candidates c
     JOIN ai_credentials k ON k.id=c.credential_id AND k.provider='GROQ'
     LEFT JOIN LATERAL (
       SELECT u.http_status,u.remaining_tokens FROM groq_console_usage_events u
       WHERE u.credential_id=k.id AND u.recorded_at >= GREATEST(
         NOW()-INTERVAL '1 minute',COALESCE((k.config->>'groqSecretRotatedAt')::timestamptz,'-infinity'))
       AND (u.http_status=429 OR u.remaining_tokens IS NOT NULL OR u.http_status BETWEEN 200 AND 299)
       ORDER BY u.recorded_at DESC,u.ordinal DESC LIMIT 1
     ) recent ON true
     ORDER BY COALESCE(recent.http_status=429 OR recent.remaining_tokens=0,FALSE),c.priority LIMIT 1`, [agentId],
  );
  return rows[0] ? { id:rows[0].id, key:decryptCredential(rows[0].secret_ciphertext) } : undefined;
}

export async function assignedGroqKey(agentId:string) {
  return (await assignedGroqCredential(agentId))?.key;
}
