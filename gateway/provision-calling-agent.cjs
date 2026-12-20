'use strict';

const fs=require('node:fs');
const { Pool }=require('pg');
const { openCallingRegistry }=require('./calling-registry.cjs');
const { publicationReader }=require('./canonical-publication.cjs');

/** Operator-only import from saved dashboard profile and independently verified route evidence. */
async function provision({database,registryFile,id,actor,expectedRevision,verifiedRoute}) {
  if (!database || !registryFile || !id || !actor) throw Error('Missing provisioning configuration.');
  const rows = (await database.query(`
    SELECT p.config,c.external_campaign_id FROM calling_profiles p
    JOIN campaign_definitions c ON c.id=p.campaign_id AND c.connection_id=p.connection_id AND c.owner_id=p.owner_id
    WHERE p.id=$1 AND p.owner_id=$2 AND c.deleted_at IS NULL`,[id,actor])).rows;
  const row=rows[0];
  if (!row) throw Error('Owned dashboard profile with an assigned campaign required.');
  const saved=row.config;
  const config={
    connection:saved.connectionId,campaign:row.external_campaign_id,extension:saved.extension,remote:saved.remoteAgent,
    integration:saved.integration,reservation:verifiedRoute.reservation,enabled:saved.enabled,
    budget:verifiedRoute.budget,model:saved.model,recording:saved.recording,
    session:{name:saved.name,voice:saved.voice,first:'ai',goal:'',task:'',instructions:'',knowledge:'',style:'',
      laurenSpeed:saved.speed},
    media:{playbackGainDb:saved.gainDb,silenceSeconds:saved.silenceSeconds,interruptionMs:saved.interruptionMs,stt:saved.stt},
    ...(saved.scriptMode==='override' && {override:saved.script}),
  };
  if (!Array.isArray(verifiedRoute.supportedModels) || !verifiedRoute.supportedModels.includes(saved.model))
    throw Error('The configured model has not been verified on this adapter.');
  if (saved.greeting?.trim())
    throw Error('Put the exact approved greeting in the effective script before provisioning.');
  const publication=await publicationReader(database)(config.connection,config.campaign);
  const registry=openCallingRegistry(registryFile);
  try {
    return registry.change({id,actor,expectedRevision,config,verifiedRoute,script:config.integration==='sip-groq' ? publication?.executionSource ?? publication?.source : publication?.source});
  } finally {registry.close();}
}

if(require.main===module) {
  const [file,id,actor,revision]=process.argv.slice(2);
  const pool=new Pool({connectionString:process.env.SHAHVEX_CANONICAL_SCRIPT_DATABASE_URL,max:1,
    connectionTimeoutMillis:2000,statement_timeout:5000});
  Promise.resolve().then(async()=>{
    const verifiedRoute=JSON.parse(fs.readFileSync(file,'utf8'));
    const binding=await provision({database:pool,registryFile:process.env.SHAHVEX_CALLING_RUNTIME_REGISTRY,id,actor,
      expectedRevision:revision==='new'?null:revision,verifiedRoute});
    console.log(JSON.stringify({id,binding}));
  }).catch(error=>{console.error('Provisioning rejected:',error.message);process.exitCode=1;}).finally(()=>pool.end());
}
module.exports={provision};
