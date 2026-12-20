'use strict';

const inventory = require('./inventory.json');

async function hasOfficeAssignment(database, agentId) {
  const {rowCount} = await database.query(`
    SELECT 1 FROM campaign_agent_assignments a
    JOIN campaign_definitions d ON d.id=a.campaign_id AND d.owner_id=a.owner_id
    JOIN voip_connections vc ON vc.id=d.connection_id AND vc.owner_id=d.owner_id AND vc.enabled AND vc.deleted_at IS NULL
    JOIN voip_agent_assignments v ON v.agent_id=a.agent_id AND v.owner_id=a.owner_id
      AND v.connection_id=d.connection_id AND v.campaign_id=d.external_campaign_id
    WHERE a.agent_id=$1 AND d.id=$2 AND d.connection_id=$3 AND d.external_campaign_id=$4
      AND d.enabled AND d.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM vicidial_pool_agents q WHERE q.agent_id=a.agent_id AND q.ready)
      AND NOT EXISTS (SELECT 1 FROM ai_agent_runtime_states r WHERE r.agent_id=a.agent_id AND r.call_id IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM agent_calls c WHERE c.agent_id=a.agent_id AND c.status IN ('INITIATED','RINGING','ANSWERED'))`,
  [agentId,inventory.campaignDefinitionId,inventory.connection,inventory.campaign]);
  return rowCount === 1;
}

async function assignOfficeCampaign(database, registry, route, {pauseVerifiedInactive=false}={}) {
  const id = route.id;
  const binding = registry.binding(id);
  const mapped = inventory.agents.some(agent => agent.id===id && agent.remote===route.remote && agent.reservation===route.reservation);
  if (!mapped || !route.verified || !binding || binding.enabled || registry.status(id)!=='DISABLED' ||
      binding.integration!=='sip-groq' || binding.connection!==inventory.connection || binding.campaign!==inventory.campaign ||
      !['connection','campaign','extension','remote','reservation','integration'].every(field=>route[field]===binding[field]))
    throw Error('Verify the exact Office route and stage its disabled binding first.');
  registry.drain('agent:'+id,true);

  const tx = await database.connect();
  try {
    await tx.query('BEGIN');
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['vicidial:'+inventory.connection]);
    await tx.query('SELECT id FROM agents WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',[id]);
    const {rows:[current]}=await tx.query(`
      SELECT v.owner_id, v.campaign_id, a.campaign_id assigned_id, previous.external_campaign_id previous_campaign
      FROM voip_agent_assignments v JOIN campaign_agent_assignments a ON a.agent_id=v.agent_id AND a.owner_id=v.owner_id
      JOIN campaign_definitions previous ON previous.id=a.campaign_id AND previous.connection_id=v.connection_id
      WHERE v.agent_id=$1 AND v.connection_id=$2 FOR UPDATE OF v,a`,[id,inventory.connection]);
    if (!current) throw Error('Existing Office assignment is missing.');
    if (await hasOfficeAssignment(tx,id)) { await tx.query('COMMIT'); return; }
    if (current.campaign_id!==inventory.previousCampaign || current.previous_campaign!==inventory.previousCampaign)
      throw Error('Existing campaign changed. Verify the assignment before retrying.');
    const {rowCount:eligible}=await tx.query(`
      SELECT 1 FROM campaign_definitions d WHERE d.id=$1 AND d.connection_id=$2 AND d.external_campaign_id=$3
      AND d.owner_id=$4 AND d.enabled AND d.deleted_at IS NULL FOR SHARE`,
    [inventory.campaignDefinitionId,inventory.connection,inventory.campaign,current.owner_id]);
    const {rows:[queue]}=await tx.query('SELECT ready FROM vicidial_pool_agents WHERE agent_id=$1 FOR UPDATE',[id]);
    const {rowCount:busy}=await tx.query(`SELECT 1 FROM agent_calls WHERE agent_id=$1 AND status IN ('INITIATED','RINGING','ANSWERED')
      UNION ALL SELECT 1 FROM ai_agent_runtime_states WHERE agent_id=$1 AND call_id IS NOT NULL LIMIT 1`,[id]);
    if (eligible!==1 || !queue || (queue.ready && !pauseVerifiedInactive) || busy) throw Error('Verify FECPL ownership, pause legacy intake and wait for active calls to finish.');
    if (queue.ready) {
      await tx.query('UPDATE vicidial_pool_agents SET ready=false,updated_at=NOW() WHERE agent_id=$1',[id]);
      await tx.query("UPDATE ai_agent_runtime_states SET state='OFFLINE',updated_at=NOW() WHERE agent_id=$1 AND call_id IS NULL",[id]);
    }
    await tx.query('UPDATE campaign_agent_assignments SET campaign_id=$1,enabled=false,updated_at=NOW() WHERE agent_id=$2 AND owner_id=$3',
      [inventory.campaignDefinitionId,id,current.owner_id]);
    await tx.query('UPDATE voip_agent_assignments SET campaign_id=$1,updated_at=NOW() WHERE agent_id=$2 AND owner_id=$3',
      [inventory.campaign,id,current.owner_id]);
    await tx.query('COMMIT');
  } catch(error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {tx.release();}
}

module.exports = {hasOfficeAssignment,assignOfficeCampaign};
