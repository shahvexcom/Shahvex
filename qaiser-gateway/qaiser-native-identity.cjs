'use strict';

const { decryptCredential } = require('../gateway/credential-decryption.cjs');
const fs = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const path = require('node:path');
const { loadVicidialClient } = require('./vicidial-handoff-client.cjs');
const { qaiserConnection } = require('./sip-pools.cjs');
const roster = require('./qaiser-204-roster.json');

const approvedUsers = new Set(roster.agents.map(agent => agent.remote));
const extension = '99360';
const nativeId = /^[A-Za-z0-9_-]{3,64}$/;

function parseLiveRows(body) {
  const [header, ...rows] = body.trim().split(/\r?\n/);
  const fields = header.toLowerCase().split('|').map(value => value.trim());
  const session = fields.includes('conf_exten') ? 'conf_exten' : 'session_id';
  const required = ['user', 'lead_id', 'callerid', 'campaign_id', 'status', session];
  if (!required.every(field => fields.indexOf(field) >= 0 && fields.indexOf(field) === fields.lastIndexOf(field)))
    throw Error('Invalid Qaiser live-agent response.');
  return rows.filter(row => row.trim()).map(row => {
    const values = row.split('|').map(value => value.trim());
    if (values.length !== fields.length) throw Error('Invalid Qaiser live-agent row.');
    return Object.fromEntries(required.map(field => [field === session ? 'extension' : field, values[fields.indexOf(field)]]));
  });
}

function qaiserPresence(rows) {
  const users = new Map();
  for (const row of rows) {
    if (!approvedUsers.has(row.user) || row.campaign_id !== roster.campaign || row.extension !== extension) continue;
    users.set(row.user, users.has(row.user) ? 'AMBIGUOUS' : row.status);
  }
  return users;
}

function validCall({ leadId, nativeCallId, campaign }) {
  return /^[1-9][0-9]{0,11}$/.test(leadId ?? '') && nativeId.test(nativeCallId ?? '') && campaign === roster.campaign;
}

function resolveRows(rows, { leadId, nativeCallId, campaign }) {
  const matches = rows.filter(row => row.callerid === nativeCallId && row.lead_id === leadId && row.campaign_id === campaign);
  if (matches.length !== 1) return;
  const [row] = matches;
  if (['QUEUE', 'INCALL'].includes(row.status) && qaiserPresence(rows).get(row.user) === row.status) return row.user;
}

function resolveQaiserUser(body, call) {
  if (!validCall(call)) return;
  try { return resolveRows(parseLiveRows(body), call); } catch { return undefined; }
}

function createNativeReadback(read) {
  let pending, retry;
  const readRows = () => {
    pending ??= Promise.resolve().then(read).then(parseLiveRows).finally(() => { pending = undefined; });
    return pending;
  };
  return Object.assign(async ({ metadata, campaign }) => {
    const call = { ...metadata, campaign };
    if (!validCall(call)) return;
    const remote = resolveRows(await readRows(), call);
    if (remote) return remote;
    retry ??= delay(150).then(readRows).finally(() => { retry = undefined; });
    return resolveRows(await retry, call);
  }, { presence: async () => qaiserPresence(await readRows()) });
}

function createQaiserPilotPermit(runtime, batch = false) {
  return ({ metadata, remote, campaign }) => {
    if (!/^[1-9][0-9]{0,11}$/.test(metadata.leadId ?? '') ||
        !/^[1-9][0-9]{0,11}$/.test(metadata.listId ?? '') || !metadata.nativeCallId) return;
    const filename = batch
      ? path.join(runtime, 'qaiser-bulk-permits', `${metadata.leadId}-${metadata.listId}.json`)
      : path.join(runtime, 'qaiser-pilot-permit.json');
    let raw, permit;
    try {
      raw = fs.readFileSync(filename, 'utf8');
      permit = JSON.parse(raw);
    } catch { return; }
    if (!permit || !/^[a-f0-9]{32}$/.test(permit.id) || permit.recordingConsent !== true ||
        !Number.isSafeInteger(permit.expiresAt) || permit.expiresAt <= Date.now() ||
        permit.expiresAt > Date.now() + 15 * 60_000 || campaign !== roster.campaign ||
        permit.leadId !== metadata.leadId || permit.listId !== metadata.listId ||
        (!batch || permit.remote !== undefined) && permit.remote !== remote)
      return;
    return () => {
      if (Date.now() >= permit.expiresAt || fs.readFileSync(filename, 'utf8') !== raw) return false;
      fs.linkSync(filename, filename + '.' + permit.id + '.used');
      fs.unlinkSync(filename);
      return true;
    };
  };
}

async function loadQaiserNativeResolver(database, secret) {
  const { rows: [connection] } = await database.query(`
    SELECT server_url, username, secret_ciphertext FROM voip_connections
    WHERE id=$1 AND enabled AND deleted_at IS NULL
  `, [qaiserConnection]);
  if (!connection || new URL(connection.server_url).hostname !== 'ahleads.callairhosting.com')
    throw Error('Verified Qaiser VICIdial connection is unavailable.');
  const key = decryptCredential(connection.secret_ciphertext, secret);
  const { vicidialRequest } = loadVicidialClient();
  return createNativeReadback(() => vicidialRequest(connection.server_url, connection.username, key,
    { function:'logged_in_agents', campaigns:roster.campaign, stage:'pipe', header:'YES' }, false, 1100));
}

module.exports = { loadQaiserNativeResolver, resolveQaiserUser, createNativeReadback, createQaiserPilotPermit, nativeId };
