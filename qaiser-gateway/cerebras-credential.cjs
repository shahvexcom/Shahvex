'use strict';

const {decryptCredential}=require('../gateway/credential-decryption.cjs');

function readSipCerebrasKey(database, secret) {
  if (!secret) throw Error('SIP credential vault configuration missing.');
  return async ({agentId,connection,campaign})=>{
    const {rows}=await database.query(`
      SELECT key.secret_ciphertext FROM sip_cerebras_key_assignments assignment
      JOIN sip_cerebras_keys key ON key.id=assignment.key_id
      JOIN campaign_definitions d ON d.connection_id=assignment.connection_id
      JOIN voip_connections dialer ON dialer.id=d.connection_id AND dialer.enabled AND dialer.deleted_at IS NULL
      WHERE assignment.runtime_agent_id=$1 AND d.connection_id=$2 AND d.external_campaign_id=$3
        AND d.enabled AND d.deleted_at IS NULL
      ORDER BY assignment.priority
    `,[agentId,connection,campaign]);
    for(const row of rows){
      try {
        const key=decryptCredential(row.secret_ciphertext,secret);
        if (/^[!-~]{8,2000}$/.test(key)) return key;
      } catch { /* Skip an unreadable credential before the call starts. */ }
    }
    throw Error('No usable Cerebras key assigned to this SIP profile.');
  };
}
module.exports={readSipCerebrasKey};
