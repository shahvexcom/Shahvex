'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { Pool } = require('pg');
const { connection } = require('./inventory.json');
const { openCallingRegistry } = require('../../gateway/calling-registry.cjs');
const { compileApprovedCampaign } = require('../unified-campaign.cjs');
const { model } = require('../../gateway/office-cerebras.cjs');

async function main() {
  const [inventoryFile, candidatePath] = process.argv.slice(2);
  const databaseUrl = process.env.SHAHVEX_CANONICAL_SCRIPT_DATABASE_URL || process.env.DATABASE_URL;
  if (!inventoryFile || !candidatePath || !databaseUrl)
    throw Error('Supply the Office inventory, a new candidate directory and a server-side database URL.');
  const inventory = JSON.parse(fs.readFileSync(inventoryFile, 'utf8'));
  if (inventory.connection !== connection || !Array.isArray(inventory.agents) || !inventory.agents.length)
    throw Error('Invalid Office inventory.');
  const database = new Pool({connectionString:databaseUrl, max:1, connectionTimeoutMillis:4000});
  let rows;
  try {
    rows = (await database.query(`
      SELECT a.id,a.name,a.speaks_first,a.conversation_style,va.campaign_id AS campaign,
        d.id AS "campaignId",d.script,line->>'remoteUser' remote,line->>'prefix' audio,
        COALESCE(NULLIF(trim(a.agent_script),''),(
          SELECT x.script_text FROM script_assignments x WHERE x.agent_id=a.id ORDER BY x.created_at DESC LIMIT 1
        )) AS override,
        (SELECT to_jsonb(q) FROM vicidial_pool_agents q JOIN vicidial_pools p ON p.id=q.pool_id
          WHERE p.connection_id=v.id AND p.campaign_id=va.campaign_id AND q.agent_id=a.id
            AND q.remote_user=line->>'remoteUser') pool_agent,
        to_jsonb(va) voip_assignment,to_jsonb(ca) campaign_assignment
      FROM voip_agent_assignments va
      JOIN agents a ON a.id=va.agent_id AND a.deleted_at IS NULL
      JOIN voip_connections v ON v.id=va.connection_id AND v.owner_id=va.owner_id AND v.deleted_at IS NULL
      JOIN campaign_definitions d ON d.connection_id=v.id AND d.owner_id=v.owner_id
        AND d.external_campaign_id=va.campaign_id AND d.deleted_at IS NULL
      LEFT JOIN campaign_agent_assignments ca ON ca.agent_id=a.id AND ca.owner_id=v.owner_id
      JOIN LATERAL jsonb_array_elements(v.live_config->'directAudioLines') line ON line->>'agentId'=a.id
      WHERE v.id=$1 ORDER BY line->>'remoteUser', a.id
    `, [connection])).rows;
  } finally { await database.end(); }

  if (rows.length !== inventory.agents.length ||
      new Set(rows.map(row=>row.id)).size !== rows.length ||
      new Set(rows.map(row=>row.remote)).size !== rows.length)
    throw Error('The Office roster changed or has ambiguous identities.');
  const byId=new Map(inventory.agents.map(item=>[item.id,item]));
  for (const row of rows) {
    const route=byId.get(row.id);
    if (!route || ['remote','audio','campaignId','campaign'].some(field=>route[field]!==row[field]) ||
        !/^(?:904[0-9]|91[0-9]{2})$/.test(route.reservation))
      throw Error('An Office route differs from the inventory.');
    compileApprovedCampaign(row.override ?? row.script,undefined,true);
  }
  const runtime=path.resolve(candidatePath);
  fs.mkdirSync(runtime,{mode:0o700});
  const save=(file,value)=>fs.writeFileSync(path.join(runtime,file),value,{flag:'wx',mode:0o600});
  save('agents.json',JSON.stringify({connection:'office-sip',capacity:1,agents:[],pilot:true,expandedReservations:true},null,2));
  save('verified-route.json',JSON.stringify({connection,extension:'9040'}));
  save('admission.key',randomBytes(32));
  save('dashboard.key',randomBytes(32));
  save('source-snapshot.json',JSON.stringify(rows,null,2));

  const registry=openCallingRegistry(path.join(runtime,'registry.sqlite'));
  try {
    registry.drain(connection,true);
    for (const row of rows) {
      const route={connection,campaign:row.campaign,integration:'sip-cerebras',extension:'9040',
        remote:row.remote,reservation:byId.get(row.id).reservation};
      const config={...route,enabled:false,model,
        budget:{mandatoryBytes:800_000,referenceBytes:2500},
        session:{name:row.name,voice:'lauren',laurenSpeed:require('./bots.cjs').speed,first:'ai',
          goal:'',task:'',instructions:'',knowledge:'',style:row.conversation_style ?? ''},
        ...(row.override?.trim() && {override:row.override}),
        ...(row.pool_agent?.max_call_duration_seconds && {maxCallDurationSeconds:row.pool_agent.max_call_duration_seconds}),
        recording:row.remote==='78601'};
      // This registers a disabled reservation in an offline directory. Production
      // admission additionally requires the verified campaign route and an exact native leg.
      registry.change({id:row.id,actor:'office-cerebras-candidate',expectedRevision:null,config,
        verifiedRoute:{...route,verified:true},script:row.script});
    }
  } finally { registry.close(); }
  console.log(`Prepared ${rows.length} disabled Office reservations. The candidate is drained.`);
}

if (require.main === module) void main().catch(error=>{
  console.error('Office staging stopped:',error.code ?? error.message);
  process.exitCode=1;
});
