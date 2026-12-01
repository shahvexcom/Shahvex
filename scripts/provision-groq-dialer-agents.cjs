/* eslint-disable @typescript-eslint/no-require-imports -- Standalone CommonJS provisioning command. */
'use strict';

const { randomUUID } = require('node:crypto');
const { hash } = require('bcryptjs');
const { Client } = require('pg');
const { loadEnvConfig } = require('@next/env');
const { groqDialerRoutes } = require('../gateway/dialer-reply-provider.cjs');

async function provision() {
  const campaignId = process.argv[2];
  const sourceAgentId = process.argv[3];
  const expansion = process.argv.includes("--expansion");
  if (!campaignId || !sourceAgentId) {
    throw new Error('Pass the DIALER campaign ID and its current Lauren agent ID.');
  }

  loadEnvConfig(process.cwd());
  const connectionString = process.env.DATABASE_URL || process.env.DIRECT_URL;
  if (!connectionString) throw new Error('Database connection is unavailable.');

  const client = new Client({ connectionString, connectionTimeoutMillis: 10000 });
  const passwordHash = await hash(randomUUID(), 12);
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout = '5s'");
    const source = (await client.query(`
      SELECT d.owner_id, d.script, d.settings, d.connection_id, c.live_config, a.*
      FROM campaign_definitions d
      JOIN campaign_agent_assignments x ON x.campaign_id=d.id AND x.owner_id=d.owner_id
      JOIN agents a ON a.id=x.agent_id
      JOIN voip_connections c ON c.id=d.connection_id AND c.owner_id=d.owner_id
      WHERE d.id=$1 AND d.external_campaign_id='DIALER' AND d.deleted_at IS NULL
        AND c.deleted_at IS NULL AND a.id=$2 AND a.local_voice_id='lauren'
        AND a.deleted_at IS NULL AND BTRIM(d.script)<>''
      FOR UPDATE OF d,c
    `, [campaignId, sourceAgentId])).rows[0];
    if (!source) throw new Error('The DIALER campaign and Lauren voice source must match a current assignment.');

    const routes = groqDialerRoutes.map((route,index)=>({...route,index})).slice(expansion?5:0,expansion?20:5);
    const lines = [...(source.live_config.directAudioLines || [])];
    const users = new Set(source.live_config.remoteUsers || []);
    if (expansion && !source.live_config.directAudioMode) throw Error('DIALER direct audio is disabled.');

    for (const {index,agentId:id,remoteUser,prefix} of routes) {
      const label = String(index + 1).padStart(2, '0');
      const name = `DIALER Groq ${label}`;
      const username = `dialer-groq-${label}`;
      const created = await client.query(`
        INSERT INTO agents (id, name, username, password_hash, gender, accent, avatar_url,
          status, role, approved_at, local_voice_id, speaks_first, conversation_style, language,
          agent_script, company_name, conversation_config, reply_provider, daily_call_limit, call_limit_minutes)
        VALUES ($1,$2,$3,$4,$5,$6,$7,'APPROVED','AGENT',NOW(),$8,$9,$10,$11,$12,$13,$14,'groq',$15,$16)
        ON CONFLICT (id) DO NOTHING
      `, [
        id, name, username, passwordHash, source.gender, source.accent, source.avatar_url,
        source.local_voice_id, "ai", source.conversation_style, source.language,
        source.script, source.company_name || source.settings.companyName || '',
        source.conversation_config, source.daily_call_limit, source.call_limit_minutes,
      ]);

      if (created.rowCount === 1) {
        await client.query(`
          INSERT INTO campaign_agent_assignments (agent_id, campaign_id, owner_id, enabled)
          VALUES ($1,$2,$3,FALSE)
        `, [id, campaignId, source.owner_id]);
      } else {
        const existing = await client.query(`
          UPDATE agents a SET speaks_first='ai'
          FROM campaign_agent_assignments x
          WHERE a.id=$1 AND a.username=$2 AND a.reply_provider='groq' AND a.deleted_at IS NULL
            AND x.agent_id=a.id AND x.campaign_id=$3 AND x.owner_id=$4
        `, [id, username, campaignId, source.owner_id]);
        if (!existing.rowCount) throw new Error(`Profile ID conflict for ${name}.`);
      }
      if (expansion) {
        const conflicts = lines.filter(line=>line.agentId===id||line.prefix===prefix||line.remoteUser===remoteUser);
        if (conflicts.some(line=>line.agentId!==id||line.prefix!==prefix||line.remoteUser!==remoteUser))
          throw Error(`Conflicting DIALER route for agent ${label}, extension ${prefix} or remote user ${remoteUser}.`);
        if (!conflicts.length) lines.push({agentId:id,prefix,remoteUser});
        users.add(remoteUser);
        const existingRoute = await client.query(`
          INSERT INTO voip_agent_assignments(id,owner_id,agent_id,connection_id,direction,campaign_id)
          VALUES($1,$2,$3,$4,'OUTBOUND','DIALER')
          ON CONFLICT(owner_id,agent_id) DO UPDATE SET updated_at=NOW()
          WHERE voip_agent_assignments.connection_id=EXCLUDED.connection_id AND voip_agent_assignments.campaign_id=EXCLUDED.campaign_id
          RETURNING id
        `,[randomUUID(),source.owner_id,id,source.connection_id]);
        if (!existingRoute.rowCount) throw Error(`Conflicting connection assignment for ${label}.`);
        await client.query(`
          INSERT INTO agent_credentials(agent_id,provider,credential_id)
          SELECT $1,'GROQ',k.id FROM ai_credentials k
          WHERE k.provider='GROQ'
            AND NOT EXISTS (SELECT 1 FROM agent_credentials x WHERE x.credential_id=k.id)
            AND NOT EXISTS (SELECT 1 FROM agent_credentials x WHERE x.agent_id=$1 AND x.provider='GROQ')
          ORDER BY k.created_at,k.id LIMIT 1 FOR UPDATE OF k SKIP LOCKED
          ON CONFLICT(agent_id,provider) DO NOTHING
        `,[id]);
      }
    }
    if (expansion) {
      await client.query(`
        UPDATE voip_connections SET live_config=live_config||jsonb_build_object('directAudioLines',$2::jsonb,'remoteUsers',$3::jsonb),updated_at=NOW()
        WHERE id=$1
      `,[source.connection_id,JSON.stringify(lines),JSON.stringify([...users])]);
    }
    await client.query('COMMIT');
    console.log(`${routes.length} Groq profiles are provisioned and assigned to DIALER.`);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

provision().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
