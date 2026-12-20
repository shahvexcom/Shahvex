'use strict';

const { canonicalCallingScriptSchema } = require('../../gateway/canonical-publication-schema.cjs');

async function main() {
  if (process.argv[2] === '--print') {
    console.log(canonicalCallingScriptSchema.trim());
    return;
  }
  const connectionString=process.env.SHAHVEX_CANONICAL_SCRIPT_DATABASE_URL;
  if (process.argv[2] !== '--apply' || !connectionString)
    throw Error('Run with --print to review the SQL, or --apply with the approved database connection.');
  const {Client}=require('pg');
  const client=new Client({connectionString,connectionTimeoutMillis:3000,statement_timeout:10000});
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout='2s'");
    await client.query(canonicalCallingScriptSchema);
    await client.query('COMMIT');
    console.log('Canonical SIP script schema installed.');
  } catch(error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {await client.end();}
}

void main().catch(error=>{
  console.error('Canonical SIP schema failed:',error.code ?? error.message);
  process.exitCode=1;
});
