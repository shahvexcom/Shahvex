'use strict';

const fs = require('node:fs');
const { Pool } = require('pg');
const { openCallingRegistry } = require('../../gateway/calling-registry.cjs');
const { publicationReader } = require('../../gateway/canonical-publication.cjs');
const { compile } = require('../campaign-scripts.cjs');
const inventory = require('./inventory.json');

async function stageOfficeBinding({ database, registry, route, actor, backupFile }) {
  const mapping = inventory.agents.find(agent => agent.id === route.id);
  if (!mapping || !actor || !route.verified || route.connection !== inventory.connection ||
      route.campaign !== inventory.campaign || route.extension !== '9040' || route.integration !== 'sip-groq' ||
      route.remote !== mapping.remote || route.reservation !== mapping.reservation) {
    throw Error('Supply the independently verified Office route for the existing agent.');
  }
  if (registry.binding(mapping.id)) throw Error('This registry already has a binding for the agent.');
  const { rows: [current] } = await database.query(`
    SELECT a.id,a.name,a.avatar_url,a.local_voice_id,a.agent_script,a.reply_provider,a.lauren_speed,
      campaign.settings->'callControls' controls,
      to_jsonb(assignment) assignment, to_jsonb(old_assignment) canonical_assignment, to_jsonb(q) queue, line audio_route,
      EXISTS (SELECT 1 FROM agent_calls calls WHERE calls.agent_id=a.id
        AND calls.status IN ('INITIATED','RINGING','ANSWERED')) active
    FROM agents a
    JOIN voip_agent_assignments assignment ON assignment.agent_id=a.id
      AND assignment.connection_id=$2 AND assignment.campaign_id=$6
    JOIN voip_connections vc ON vc.id=assignment.connection_id AND vc.owner_id=assignment.owner_id
    JOIN campaign_agent_assignments old_assignment ON old_assignment.agent_id=a.id AND old_assignment.owner_id=vc.owner_id
    JOIN campaign_definitions old_campaign ON old_campaign.id=old_assignment.campaign_id AND old_campaign.connection_id=vc.id
      AND old_campaign.external_campaign_id=$6
    JOIN campaign_definitions campaign ON campaign.connection_id=vc.id AND campaign.owner_id=vc.owner_id
      AND campaign.external_campaign_id=$3 AND campaign.id=$7 AND campaign.enabled AND campaign.deleted_at IS NULL
    JOIN vicidial_pool_agents q ON q.agent_id=a.id AND q.remote_user=$4
    JOIN vicidial_pools p ON p.id=q.pool_id AND p.connection_id=vc.id AND p.campaign_id=$6
    CROSS JOIN LATERAL jsonb_array_elements(vc.live_config->'directAudioLines') line
    WHERE a.id=$1 AND a.deleted_at IS NULL AND a.role='AGENT' AND a.status='APPROVED'
      AND vc.deleted_at IS NULL AND vc.enabled
      AND line->>'agentId'=a.id AND line->>'remoteUser'=$4 AND line->>'prefix'=$5`,
  [mapping.id, inventory.connection, inventory.campaign, mapping.remote, mapping.audio, inventory.previousCampaign, inventory.campaignDefinitionId]);
  if (!current || current.active || current.queue.ready)
    throw Error('Verify the current route, pause this agent’s AudioSocket admissions and let its calls finish.');
  if (current.local_voice_id !== 'lauren') throw Error('Reconcile the current voice with the approved SIP profile.');
  const publication = await publicationReader(database)(inventory.connection, inventory.campaign);
  if (!publication) throw Error('Publish the approved Office campaign script before staging.');
  // Legacy storage retains scripts even when inherited. Require the operator to confirm which source applies.
  if (!['inherit','override'].includes(route.scriptMode)) throw Error('Confirm the existing agent’s effective script mode.');
  const override = route.scriptMode === 'override' ? current.agent_script : undefined;
  compile(override ?? publication.executionSource ?? publication.source);
  const { silenceSeconds, maxDurationSeconds } = current.controls ?? {};
  const speed = route.approvedSpeed ?? require('./bots.cjs').speed;
  if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) throw Error('Invalid authorized SIP speaking speed.');
  const snapshot = { capturedAt: new Date().toISOString(), current, publicationRevision: publication.revision, route };
  fs.writeFileSync(backupFile, JSON.stringify(snapshot, null, 2), { flag: 'wx', mode: 0o600, flush: true });
  const config = {
    integration: 'sip-groq', connection: inventory.connection, campaign: inventory.campaign,
    extension: route.extension, remote: mapping.remote, reservation: mapping.reservation, enabled: false,
    model: 'openai/gpt-oss-20b', budget: { mandatoryBytes: 16000, referenceBytes: 10000 },
    session: { name: current.name, voice: 'lauren', laurenSpeed: speed, first: 'ai',
      goal: '', task: '', instructions: '', knowledge: '', style: '' },
    media: { adaptiveSpeech: true, minimumConfidence: 0.15, playbackGainDb: 3, initialSpeechSeconds: 22,
      ...(Number.isInteger(silenceSeconds) && silenceSeconds >= 1 && silenceSeconds <= 600 && { silenceSeconds }) },
    ...(Number.isInteger(maxDurationSeconds) && maxDurationSeconds >= 1 &&
      { maxCallDurationSeconds: Math.min(maxDurationSeconds,900) }),
    recording: false,
    ...(override === undefined ? {} : { override }),
  };
  return registry.change({ id: mapping.id, actor, expectedRevision: null, config, verifiedRoute: route, script: publication.executionSource ?? publication.source });
}

if (require.main === module) {
  const [routeFile, backupFile, actor] = process.argv.slice(2);
  const dbUrl = process.env.SHAHVEX_CANONICAL_SCRIPT_DATABASE_URL;
  const registryFile = process.env.SHAHVEX_SIP_RUNTIME_REGISTRY;
  if (!routeFile || !backupFile || !actor || !dbUrl || !registryFile) {
    console.error('Supply route JSON, a new private backup path and actor, with explicit database and registry settings.');
    process.exitCode = 1;
  } else {
    const database = new Pool({ connectionString: dbUrl, max: 1, connectionTimeoutMillis: 2000, statement_timeout: 5000 });
    Promise.resolve().then(async () => {
      const route = JSON.parse(fs.readFileSync(routeFile, 'utf8'));
      const registry = openCallingRegistry(registryFile);
      try {
        const revision = await stageOfficeBinding({ database, registry, route, actor, backupFile });
        console.log(JSON.stringify({ id: route.id, revision, enabled: false }));
      } finally { registry.close(); }
    }).catch(error => {
      console.error('Office staging rejected:', error.message);
      process.exitCode = 1;
    }).finally(() => database.end());
  }
}

module.exports = { stageOfficeBinding };
