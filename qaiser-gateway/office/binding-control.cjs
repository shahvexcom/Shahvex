'use strict';

const fs = require('node:fs');
const { Pool } = require('pg');
const { openCallingRegistry } = require('../../gateway/calling-registry.cjs');
const { publicationReader } = require('../../gateway/canonical-publication.cjs');
const { compile } = require('../campaign-scripts.cjs');
const {hasOfficeAssignment,assignOfficeCampaign}=require('./campaign-assignment.cjs');
const inventory = require('./inventory.json');

async function setEnabled({ registry, database, route, actor, expectedRevision, enabled }) {
  if (!inventory.agents.some(agent => agent.id === route.id && agent.remote === route.remote &&
      agent.reservation === route.reservation) || !actor || !expectedRevision || typeof enabled !== 'boolean')
    throw Error('Use an existing Office identity and its verified migration route.');
  const config = JSON.parse(registry.binding(route.id)?.config ?? 'null');
  if (config?.integration !== 'sip-groq' || config.connection !== inventory.connection ||
      config.campaign !== inventory.campaign || config.extension !== '9040')
    throw Error('Stage this Office SIP binding first.');
  registry.drain('agent:'+route.id, true);
  if (enabled && !await hasOfficeAssignment(database,route.id)) throw Error('Commit the approved FECPL assignment first.');
  const publication = enabled ? await publicationReader(database)(config.connection, config.campaign) : undefined;
  if (enabled && !publication) throw Error('The synchronized campaign needs an active publication.');
  if (enabled && route.scriptMode !== undefined) {
    if (!['inherit','override'].includes(route.scriptMode)) throw Error('Invalid Office script mode.');
    if (route.scriptMode === 'inherit') delete config.override;
    else {
      const {rows:[agent]}=await database.query(
        `SELECT a.agent_script FROM agents a JOIN voip_agent_assignments v ON v.agent_id=a.id
         WHERE a.id=$1 AND a.deleted_at IS NULL AND v.connection_id=$2 AND v.campaign_id IN ($3,$4)`,
        [route.id,config.connection,config.campaign,inventory.previousCampaign]);
      if (!agent?.agent_script?.trim()) throw Error('Save the approved override on the existing Office agent.');
      config.override=agent.agent_script;
    }
  }
  if (enabled) compile(config.override ?? publication.executionSource ?? publication.source);
  const revision = registry.change({ id:route.id, actor, expectedRevision, config:{...config,enabled},
    verifiedRoute:route, script:publication?.executionSource ?? publication?.source });
  // Opening admissions is and remains a separate operator action.
  return revision;
}

if (require.main === module) {
  const [action,routeFile,actor,expectedRevision] = process.argv.slice(2);
  const registryFile = process.env.SHAHVEX_SIP_RUNTIME_REGISTRY;
  const dbUrl = process.env.SHAHVEX_CANONICAL_SCRIPT_DATABASE_URL;
  if (!registryFile || !routeFile || !['drain','open','enable','disable','assign-fecpl'].includes(action) ||
      (['enable','assign-fecpl'].includes(action) && !dbUrl) || (['enable','disable'].includes(action) && (!actor || !expectedRevision))) {
    console.error('Supply the action, verified route JSON and explicit registry. Enable and disable also require the actor and expected revision.');
    process.exitCode = 1;
  } else {
    Promise.resolve().then(async () => {
      const route = JSON.parse(fs.readFileSync(routeFile,'utf8'));
      if (!inventory.agents.some(agent=>agent.id===route.id)) throw Error('Unknown Office agent.');
      const registry = openCallingRegistry(registryFile);
      try {
        if (action==='drain' || action==='open') {
          if (action==='open') {
            const binding=registry.binding(route.id);
            if (!route.verified || !binding?.enabled ||
                !['connection','campaign','extension','integration','remote','reservation'].every(field=>binding[field]===route[field]))
              throw Error('Verify and enable the exact binding before opening admissions.');
          }
          registry.drain('agent:'+route.id,action==='drain');
          console.log(JSON.stringify({id:route.id,active:registry.busy().filter(lease=>lease.agent===route.id)}));
          return;
        }
        const database = ['enable','assign-fecpl'].includes(action) ? new Pool({connectionString:dbUrl,max:1,connectionTimeoutMillis:2000,statement_timeout:5000}) : null;
        try {
          if (action==='assign-fecpl') {
            await assignOfficeCampaign(database,registry,route);
            console.log(JSON.stringify({id:route.id,campaign:inventory.campaign,admissionsDrained:true}));
            return;
          }
          const revision=await setEnabled({registry,database,route,actor,expectedRevision,enabled:action==='enable'});
          console.log(JSON.stringify({id:route.id,revision,admissionsDrained:true}));
        } finally { await database?.end(); }
      } finally { registry.close(); }
    }).catch(error=>{console.error('Office binding change rejected:',error.message);process.exitCode=1;});
  }
}

module.exports = { setEnabled };
