'use strict';

const { createDecipheriv, createHash } = require('node:crypto');

function decryptCredential(value, secret) {
  if (!secret) throw Error('Credential encryption key is unavailable.');
  const [iv, tag, data] = value.split('.');
  if (!iv || !tag || !data) throw Error('Invalid encrypted credential.');
  const key = createHash('sha256').update(secret).digest();
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}

module.exports = { decryptCredential };
