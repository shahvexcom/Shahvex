'use strict';

const fs = require('node:fs');
const { Pool } = require('pg');
const { openCallingRegistry } = require('../../gateway/calling-registry.cjs');
const { connection } = require('./inventory.json');
const { compileApprovedCampaign } = require('../unified-campaign.cjs');

async function main() {
  const [action,id,actor] = process.argv.slice(2);
  const file=process.env.SHAHVEX_SIP_RUNTIME_REGISTRY;
  const manifest=process.env.SHAHVEX_SIP_AGENTS;
  if (!['prepare','drain','open'].includes(action) || !id || !actor || !file || !manifest)
    throw Error('Provide prepare, drain or open, an Office agent ID, the operator identity and the candidate environment.');
  const deployment=JSON.parse(fs.readFileSync(manifest,'utf8'));
  if (deployment.connection!=='office-sip' || deployment.capacity!==1)
    throw Error('Expected the dedicated one-call Office instance.');
  const registry=openCallingRegistry(file);
  let database;
  try {
    const row=registry.binding(id);
    if (row?.connection!==connection || row.integration!=='sip-cerebras' || row.extension!=='9040')
      throw Error('No matching Office SIP Cerebras reservation.');
    if (action==='drain') {
      registry.drain('agent:'+id,true);
      console.log(JSON.stringify({id,active:registry.busy().some(call=>call.agent===id)}));
      return;
    }
    if (deployment.pilot!==false && row.remote!=='78601')
      throw Error('The candidate admits only the approved pilot identity.');
    const connectionString=process.env.SHAHVEX_CANONICAL_SCRIPT_DATABASE_URL;
    if (!connectionString) throw Error('Missing campaign database.');
    database=new Pool({connectionString,max:1,connectionTimeoutMillis:3000});
    const {rows}=await database.query(`
      SELECT d.script FROM sip_verified_campaign_routes r
      JOIN campaign_definitions d ON d.id=r.campaign_id AND d.connection_id=r.connection_id
      JOIN campaign_agent_assignments a ON a.agent_id=r.agent_id AND a.campaign_id=d.id AND a.owner_id=d.owner_id
      JOIN voip_agent_assignments v ON v.agent_id=r.agent_id AND v.connection_id=r.connection_id
        AND v.campaign_id=d.external_campaign_id AND v.owner_id=d.owner_id
      WHERE r.agent_id=$1 AND r.connection_id=$2 AND d.external_campaign_id=$3 AND d.deleted_at IS NULL
        AND r.destination=$4 AND r.remote_agent=$5 AND r.reservation=$6 AND r.revoked_at IS NULL
        AND r.evidence LIKE 'office-sip-cerebras:cutover:%'
        AND NOT EXISTS (SELECT 1 FROM sip_campaign_call_leases l WHERE l.agent_id=r.agent_id)
        AND NOT EXISTS (SELECT 1 FROM vicidial_pool_agents q WHERE q.agent_id=r.agent_id AND q.ready)
        AND NOT EXISTS (SELECT 1 FROM ai_agent_runtime_states s WHERE s.agent_id=r.agent_id AND s.call_id IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM agent_calls c WHERE c.agent_id=r.agent_id AND c.status IN ('INITIATED','RINGING','ANSWERED'))
    `,[id,connection,row.campaign,row.extension,row.remote,row.reservation]);
    if (rows.length!==1 || registry.busy().some(call=>call.agent===id))
      throw Error('Verify the exact SIP route, drain the legacy binding and confirm the agent is idle.');
    const config=JSON.parse(row.config);
    if (action==='prepare') {
      compileApprovedCampaign(config.override ?? rows[0].script,undefined,true);
      registry.drain('agent:'+id,true);
      const revision=registry.change({id,actor,expectedRevision:row.revision,config:{...config,enabled:true},
        verifiedRoute:{...config,verified:true},script:rows[0].script});
      console.log(JSON.stringify({id,revision,drained:true}));
      return;
    }
    if (!row.enabled) throw Error('Prepare the exact binding before opening it.');
    if (deployment.pilot!==false && !fs.existsSync(require('node:path').join(require('node:path').dirname(manifest),'pilot-permit.json')))
      throw Error('Arm the consenting one-call permit before opening the pilot.');
    registry.drain('agent:'+id,false);
    registry.drain(connection,false);
    console.log(JSON.stringify({id,admission:'open'}));
  } finally {
    registry.close();
    await database?.end();
  }
}

if (require.main === module) void main().catch(error=>{
  console.error('Office reservation control stopped:',error.code ?? error.message);
  process.exitCode=1;
});
