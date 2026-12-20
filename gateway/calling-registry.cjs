'use strict';

const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const { compileCallingScript, validateScript } = require('./script-budget.cjs');
const officeConnection = require('../qaiser-gateway/office/inventory.json').connection;
const isSip = integration => integration === 'sip-groq' || integration === 'sip-cerebras';
const integrationProviders = Object.freeze({
  'audiosocket-ollama': 'ollama', 'audiosocket-groq': 'groq', 'sip-groq': 'groq', 'sip-cerebras': 'cerebras',
});

/** Shared single-host runtime registry. Open only from authenticated adapter processes. */
function openCallingRegistry(file, { sipPools = JSON.parse(process.env.SHAHVEX_SIP_POOLS || 'null') } = {}) {
  if (sipPools !== null && (typeof sipPools !== 'object' || Array.isArray(sipPools) ||
      Object.values(sipPools).some(limit => !Number.isInteger(limit) || limit < 1 || limit > 110))) {
    throw Error('Invalid SIP pool configuration.');
  }
  const sipLimit = connection => sipPools === null
    ? (connection === officeConnection ? 110 : 5) :
    Object.hasOwn(sipPools, connection) ? sipPools[connection] : 0;
  if (file!==':memory:') {
    const fd=fs.openSync(file,fs.constants.O_CREAT|fs.constants.O_RDWR|fs.constants.O_NOFOLLOW,0o600);
    try {if ((fs.fstatSync(fd).mode & 0o077)!==0) throw Error('Registry file must be private.');}
    finally {fs.closeSync(fd);}
  }
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS runtime_binding(
      id TEXT PRIMARY KEY, connection TEXT NOT NULL, campaign TEXT NOT NULL, integration TEXT NOT NULL,
      extension TEXT NOT NULL, remote TEXT NOT NULL, reservation TEXT NOT NULL, enabled INTEGER NOT NULL,
      revision TEXT NOT NULL, config TEXT NOT NULL, UNIQUE(connection,remote)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS audio_route ON runtime_binding(connection,extension)
      WHERE integration IN ('audiosocket-ollama','audiosocket-groq');
    CREATE UNIQUE INDEX IF NOT EXISTS audio_reservation ON runtime_binding(connection,reservation)
      WHERE integration IN ('audiosocket-ollama','audiosocket-groq');
    CREATE UNIQUE INDEX IF NOT EXISTS sip_reservation ON runtime_binding(reservation) WHERE integration='sip-groq';
    CREATE UNIQUE INDEX IF NOT EXISTS sip_provider_reservation ON runtime_binding(reservation)
      WHERE integration IN ('sip-groq','sip-cerebras');
    CREATE TABLE IF NOT EXISTS runtime_call(
      id TEXT PRIMARY KEY, agent TEXT NOT NULL REFERENCES runtime_binding(id), connection TEXT NOT NULL,
      campaign TEXT NOT NULL, integration TEXT NOT NULL, dialog TEXT NOT NULL, revision TEXT NOT NULL,
      source TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER,
      UNIQUE(connection,integration,dialog)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS active_reservation ON runtime_call(agent) WHERE ended IS NULL;
    CREATE TABLE IF NOT EXISTS runtime_audit(
      id TEXT PRIMARY KEY, agent TEXT NOT NULL, actor TEXT NOT NULL, before_state TEXT, after_state TEXT NOT NULL,
      created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS runtime_drain (scope TEXT PRIMARY KEY);
  `);
  const getBinding = db.prepare('SELECT * FROM runtime_binding WHERE id=?');
  const active = db.prepare('SELECT id FROM runtime_call WHERE agent=? AND ended IS NULL');
  const drain = db.prepare('SELECT 1 FROM runtime_drain WHERE scope IN (?,?,?,?)');
  const sipCount = db.prepare("SELECT count(*) n FROM runtime_binding WHERE integration IN ('sip-groq','sip-cerebras') AND connection=? AND id<>?");
  const busySipCount = db.prepare("SELECT count(*) n FROM runtime_call WHERE integration IN ('sip-groq','sip-cerebras') AND connection=? AND ended IS NULL");
  const transportCandidates = db.prepare("SELECT * FROM runtime_binding WHERE connection=? AND extension=? AND integration IN ('sip-groq','sip-cerebras') ORDER BY reservation");
  const sipCandidates = db.prepare("SELECT * FROM runtime_binding WHERE connection=? AND campaign=? AND extension=? AND integration IN ('sip-groq','sip-cerebras') ORDER BY reservation");
  function transaction(operation) {
    db.exec('BEGIN IMMEDIATE');
    try { const result=operation(); db.exec('COMMIT'); return result; }
    catch(error) { db.exec('ROLLBACK'); throw error; }
  }
  function change({id, actor, expectedRevision, config, verifiedRoute, script}) {
    if (!actor || !id || !config || !Object.hasOwn(integrationProviders,config.integration))
      throw Error('Invalid binding identity.');
    for (const key of ['connection','campaign','extension','remote','reservation']) {
      if (typeof config[key] !== 'string' || !config[key] || config[key].length > 128)
        throw Error('Invalid binding route.');
    }
    if (!/^[0-9A-F]{2,12}$/.test(config.extension) || !/^[a-z0-9_-]{2,20}$/.test(config.remote))
      throw Error('Invalid normalized extension or Remote Agent ID.');
    if (typeof config.enabled !== 'boolean'  || !verifiedRoute?.verified ||
        !['connection','campaign','integration','extension','remote','reservation'].every(key=>verifiedRoute[key]===config[key]))
      throw Error('The selected binding does not match a verified dialer route.');
    if (config.integration === 'sip-cerebras' &&
        !(config.model === 'gpt-oss-120b' && /^\d{4}$/.test(config.extension) && /^\d{4}$/.test(config.reservation)) &&
        (config.connection !== officeConnection || config.extension !== '9040' ||
        !/^(?:904[0-9]|91[0-9]{2})$/.test(config.reservation) || config.model !== 'qwen-3.8-27b'))
      throw Error('Invalid Office SIP Cerebras binding.');
    if (config.override !== undefined) validateScript(config.override);
    const budget={...config.budget,provider:integrationProviders[config.integration]};
    if (config.enabled || config.override !== undefined || script !== undefined)
      compileCallingScript(config.override ?? script,budget);
    return transaction(()=>{
      const old=getBinding.get(id);
      if ((old?.revision ?? null)!==expectedRevision) throw Error('Binding revision conflict.');
      if (active.get(id)) throw Error('Agent is handling an active call.');
      if (isSip(config.integration) && sipCount.get(config.connection,id).n >=
          (config.integration==='sip-groq' && config.connection===officeConnection ? Math.min(10,sipLimit(config.connection)) : sipLimit(config.connection)))
        throw Error('SIP connection reservation capacity reached.');
      const revision=randomUUID();
      const persisted={...config,budget};
      db.prepare(`INSERT INTO runtime_binding VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET connection=excluded.connection,campaign=excluded.campaign,integration=excluded.integration,
        extension=excluded.extension,remote=excluded.remote,reservation=excluded.reservation,enabled=excluded.enabled,
        revision=excluded.revision,config=excluded.config`).run(id,config.connection,config.campaign,
          config.integration,config.extension,config.remote,config.reservation,Number(config.enabled),revision,JSON.stringify(persisted));
      db.prepare('INSERT INTO runtime_audit VALUES (?,?,?,?,?,?)').run(revision,id,actor,old?.config ?? null,JSON.stringify(persisted),Date.now());
      return revision;
    });
  }
  function rollback({id,actor,changeId,expectedRevision,verifiedRoute,script}) {
    const audit=db.prepare('SELECT before_state FROM runtime_audit WHERE id=? AND agent=?').get(changeId,id);
    if(!audit?.before_state) throw Error('No previous binding to restore.');
    return change({id,actor,expectedRevision,config:JSON.parse(audit.before_state),verifiedRoute,script});
  }
  function isDrained({connection,integration,id}) {
    return Boolean(drain.get(connection,integration,`${connection}:${integration}`,`agent:${id}`));
  }
  function status(id) {
    const row=getBinding.get(id);
    if (!row) return 'DISABLED';
    if (active.get(id)) return 'BUSY';
    return row.enabled && !isDrained(row) ? 'READY' : 'DISABLED';
  }
  function admit({id, connection, campaign, integration, extension, remote, reservation, dialog, publication, expectedBinding, bindingCampaign=campaign}) {
    if (!dialog || dialog.length>255) throw Error('Invalid session identity.');
    return transaction(()=>{
      const row=getBinding.get(id);
      if (!row?.enabled || row.revision!==expectedBinding || isDrained(row) || active.get(id) ||
          !Object.entries({connection,campaign:bindingCampaign,integration,extension,remote,reservation}).every(([key,value])=>row[key]===value))
        throw Error('Binding unavailable for this call.');
      if (isSip(integration) && busySipCount.get(connection).n>=sipLimit(connection))
        throw Error('SIP connection admission capacity reached.');
      const config=JSON.parse(row.config);
      if ((isSip(integration) || config.override===undefined) && (!publication?.revision || publication.connection!==connection || publication.campaign!==campaign))
        throw Error('No matching published script.');
      const source=config.override ?? (integration==='sip-groq' ? publication.executionSource ?? publication.source : publication.source);
      const compiled=compileCallingScript(source,config.budget);
      const revision=config.override===undefined ? publication.revision : compiled.revision;
      const callId=randomUUID();
      db.prepare('INSERT INTO runtime_call VALUES (?,?,?,?,?,?,?,?,?,NULL)')
        .run(callId,id,connection,campaign,integration,dialog,revision,source,Date.now());
      return {callId,revision,source,compiled,config};
    });
  }
  return {
    change,rollback,admit,status,
    transportCandidates:(connection,extension)=>transportCandidates.all(connection,extension),
    sipCandidates:(connection,campaign,extension)=>sipCandidates.all(connection,campaign,extension),
    binding:getBinding.get.bind(getBinding),
    release:(callId,id)=>db.prepare('UPDATE runtime_call SET ended=? WHERE id=? AND agent=? AND ended IS NULL').run(Date.now(),callId,id).changes===1,
    drain:(scope, enabled)=>transaction(()=>enabled
      ? db.prepare('INSERT OR IGNORE INTO runtime_drain VALUES (?)').run(scope)
      : db.prepare('DELETE FROM runtime_drain WHERE scope=?').run(scope)),
    busy:()=>db.prepare('SELECT id,agent,connection,integration FROM runtime_call WHERE ended IS NULL').all(),
    close:()=>db.close(),
  };
}
module.exports = {openCallingRegistry};
