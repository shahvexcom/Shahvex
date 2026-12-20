'use strict';

// Run locally after an operator verifies the carrier, exact remote identity, and campaign.
const { readFileSync } = require('node:fs');
const { Pool } = require('pg');
const { openCallingRegistry } = require('../gateway/calling-registry.cjs');
const { sipPool, eligibleReservation } = require('./sip-pools.cjs');
const { withAssignmentLock } = require('../gateway/sip-campaign-assignment.cjs');

async function provision({database, registry, pool, connection, input}) {
  const { agentId, campaignId, evidence, remote, reservation, session, budget, assignmentLocked=false }=input;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(agentId) || !campaignId || typeof evidence!=='string' ||
      !evidence.trim() || !eligibleReservation(pool,{remote,reservation},true))
    throw Error('Supply a provisioned reservation and verified dialer evidence.');
  await withAssignmentLock(database, async tx => {
    await tx.query('SELECT id FROM agents WHERE id=$1 FOR UPDATE',[agentId]);
    const {rows:[campaign]}=await tx.query(`
      SELECT d.external_campaign_id FROM campaign_definitions d
      JOIN voip_connections v ON v.id=d.connection_id AND v.owner_id=d.owner_id AND v.deleted_at IS NULL
      JOIN agents a ON a.id=$1 AND a.role='AGENT' AND a.status='APPROVED' AND a.deleted_at IS NULL
      WHERE d.id=$2 AND d.connection_id=$3 AND d.deleted_at IS NULL
    `,[agentId,campaignId,connection]);
    if (!campaign) throw Error('Campaign or approved agent is unavailable.');
    const binding=registry.binding(agentId);
    const config={connection,campaign:campaign.external_campaign_id,extension:pool.destination,
      remote,reservation,integration:'sip-groq',enabled:false,session,budget};
    if (binding && !['connection','extension','remote','reservation','integration'].every(field=>binding[field]===config[field]))
      throw Error('Existing reservation differs. Explicitly migrate the transport before verifying another route.');
    if (!binding) {
      if (!session?.name || !session?.voice || !Number.isSafeInteger(budget?.mandatoryBytes) ||
          budget.mandatoryBytes<1 || !Number.isSafeInteger(budget?.referenceBytes) || budget.referenceBytes<0)
        throw Error('New reservations need an approved voice and context budget.');
      registry.change({id:agentId,actor:'verified-route-provisioning',expectedRevision:null,config,
        verifiedRoute:{...config,verified:true}});
    }
    await tx.query(`
      INSERT INTO sip_verified_campaign_routes
        (agent_id,campaign_id,connection_id,destination,remote_agent,reservation,evidence,assignment_locked)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (agent_id,campaign_id) DO UPDATE SET evidence=EXCLUDED.evidence,
        verified_at=NOW(),revoked_at=NULL,assignment_locked=EXCLUDED.assignment_locked
    `,[agentId,campaignId,connection,pool.destination,remote,reservation,evidence,assignmentLocked]);
  });
}

if (require.main===module) {
  (async()=>{
    const [poolName,file]=process.argv.slice(2);
    const pool=sipPool(poolName,process.env.SHAHVEX_SIP_QAISER_EXPANDED==='1');
    const registryFile=process.env.SHAHVEX_SIP_RUNTIME_REGISTRY;
    const routeFile=process.env.SHAHVEX_SIP_VERIFIED_ROUTE;
    const databaseUrl=process.env.SHAHVEX_CANONICAL_SCRIPT_DATABASE_URL;
    if (!pool||!file||!registryFile||!routeFile||!databaseUrl)
      throw Error('Supply a pool name, private verification JSON, and the existing runtime unit configuration.');
    const route=JSON.parse(readFileSync(routeFile,'utf8'));
    if (route.extension!==pool.destination || !route.connection) throw Error('Wrong runtime connection.');
    const database=new Pool({connectionString:databaseUrl,max:1});
    const registry=openCallingRegistry(registryFile);
    try{
      await provision({database,registry,pool,connection:route.connection,input:JSON.parse(readFileSync(file,'utf8'))});
    } finally {registry.close();await database.end();}
  })().catch(error=>{console.error(error.message);process.exitCode=1;});
}

module.exports={provision};
