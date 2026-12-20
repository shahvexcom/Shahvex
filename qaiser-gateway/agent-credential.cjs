'use strict';

const { decryptCredential } = require('../gateway/credential-decryption.cjs');

function readAgentGroqKey(database, encryptionKey) {
  if (!encryptionKey) throw Error('SIP credential vault configuration missing.');
  return async ({ agentId, connection, campaign }) => {
    const { rows } = await database.query(`
      SELECT key.secret_ciphertext
      FROM sip_groq_credentials credential
      JOIN ai_credentials key ON key.id=credential.credential_id AND key.provider='GROQ'
      JOIN campaign_definitions d ON d.connection_id=credential.connection_id
      JOIN voip_connections connection ON connection.id=d.connection_id AND connection.enabled AND connection.deleted_at IS NULL
      WHERE credential.runtime_agent_id=$1 AND d.connection_id=$2 AND d.external_campaign_id=$3
        AND d.enabled AND d.deleted_at IS NULL
    `, [agentId, connection, campaign]);
    if (rows.length !== 1) throw Error('Assign a Groq key to this SIP agent in the credential vault.');
    const key = decryptCredential(rows[0].secret_ciphertext, encryptionKey);
    if (!/^[!-~]{8,2000}$/.test(key)) throw Error('Invalid SIP Groq credential.');
    return key;
  };
}

module.exports = { readAgentGroqKey };
