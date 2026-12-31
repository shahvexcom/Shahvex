'use strict';
// Compare VICIdial remote agent blocks against the same enabled routes as the SIP worker.
const { Client } = require('pg');
const { officeRequest } = require('../qaiser-gateway/office/native-office.cjs');
const { parseBlocks } = require('../qaiser-gateway/office/blocks.cjs');
const { scope } = require('../.data/office-sip-runtime/shared-worker.json');

async function check() {
  const db = new Client({connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 8000});
  await db.connect();
  try {
    const client = await officeRequest(db, scope);
    const blocks = parseBlocks(await client.view({ADD:10000}))
      .filter(b => b.extension === scope.externalExtension && b.status === 'ACTIVE');
    if (!blocks.length) throw Error('No active remote blocks found');
    const {rows} = await db.query(`
      select r.remote_agent, d.external_campaign_id campaign
      from sip_verified_campaign_routes r
      join campaign_definitions d on d.id=r.campaign_id and d.connection_id=r.connection_id
      join campaign_agent_assignments ca on ca.agent_id=r.agent_id and ca.campaign_id=d.id
      where r.connection_id=$1 and r.revoked_at is null and ca.enabled
      and d.enabled and d.intake_state='RUNNING' and d.deleted_at is null`, [scope.connection]);
    for (const block of blocks) {
      const missing = [];
      for (let i=0; i<block.count; i++) {
        const id = String(block.start+i).padStart(block.user.length,'0');
        const routes = rows.filter(r => r.remote_agent===id && r.campaign===block.campaign);
        if (routes.length!==1) missing.push(id);
      }
      console.log(block.server, block.campaign, block.user, 'to', block.start+block.count-1,
        missing.length ? 'Route mismatch: '+missing.join(', ') : 'OK');
      if (missing.length) process.exitCode=2;
    }
  } finally { await db.end(); }
}
check().catch(e => { console.error('Route check failed', e.code || e.name); process.exitCode=1; });
