'use strict';
// systemd ExecCondition skips a deleted or disabled native connection.
// Temporary database failures remain retryable with Restart=on-failure.
const { Client } = require('pg');
const { qaiserConnection } = require('./sip-pools.cjs');
async function check() {
  const config = JSON.parse(require('fs').readFileSync(process.env.SHAHVEX_SIP_AGENTS, 'utf8'));
  if (config.connection !== 'qaiser-sip' || !config.syncNative) return;
  const url = process.env.SHAHVEX_CANONICAL_SCRIPT_DATABASE_URL;
  if (!url) throw Error('missing database');
  const client = new Client({connectionString:url, connectionTimeoutMillis:5000, statement_timeout:5000});
  try {
    await client.connect();
    const result = await client.query(
      'SELECT 1 FROM voip_connections WHERE id=$1 AND enabled AND deleted_at IS NULL',
      [qaiserConnection]);
    if (!result.rowCount) {
      console.warn('Qaiser SIP intake blocked. Native connection is missing, disabled or deleted.');
      process.exitCode = 1;
    }
  } finally {
    await client.end();
  }
}
check().catch(() => {
  console.error('Qaiser SIP connection check unavailable.');
  process.exitCode = 255;
});
