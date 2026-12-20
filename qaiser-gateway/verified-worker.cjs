'use strict';
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {Pool}=require('pg');
const {createBackend}=require('./backend.cjs');
const {decryptCredential}=require('../gateway/credential-decryption.cjs');
const {withSipAdmission}=require('../gateway/sip-campaign-assignment.cjs');
const {readSipCerebrasKey}=require('./cerebras-credential.cjs');
const {unifiedCampaignReader}=require('./unified-campaign.cjs');
function resolveLive(body,scope,metadata,campaign){
 const [header,...lines]=body.trim().split(/\r?\n/);
 const names=header.toLowerCase().split('|').map(x=>x.trim());
 if(new Set(names).size!==names.length)return;
 const rows=[];
 for(const line of lines){
  const values=line.split('|').map(x=>x.trim());
  if(values.length!==names.length)return;
  const r=Object.fromEntries(names.map((k,i)=>[k,values[i]]));
  if(r.user===metadata.remote||r.callerid===metadata.nativeCallId)rows.push(r);
 }
 const [r]=rows;
 if(rows.length===1&&r.status==='INCALL'&&r.user===metadata.remote&&r.campaign_id===campaign&&
    r.lead_id===metadata.leadId&&r.callerid===metadata.nativeCallId&&
    (r.conf_exten??r.session_id)===scope.externalExtension)return r.user;
}
function adapter(db,scope,enabled,test){
 let rows=[];
 const running=new Map();
 const read=unifiedCampaignReader(db,true);
 async function loadAssignments(){
  const result=await db.query(`SELECT s.agent_id,s.remote_agent,s.destination,s.reservation,
   d.external_campaign_id,a.name,a.speaks_first,a.language,a.conversation_style,
   ($2::boolean AND v.status='CONNECTED' AND a.status='APPROVED' AND d.enabled AND d.intake_state='RUNNING'
    AND length(trim(d.script))>0 AND ca.enabled AND r.agent_id IS NOT NULL AND
    exists(select 1 from sip_cerebras_key_assignments k where k.connection_id=v.id and k.runtime_agent_id=a.id)) eligible
   FROM sip_disabled_reservations s JOIN voip_connections v ON s.connection_id=v.id AND v.enabled AND v.deleted_at IS NULL
   JOIN campaign_definitions d ON d.connection_id=v.id AND d.owner_id=v.owner_id AND d.id=s.campaign_id AND d.deleted_at IS NULL
   JOIN agents a ON a.id=s.agent_id AND a.deleted_at IS NULL
   JOIN campaign_agent_assignments ca ON ca.agent_id=a.id AND ca.owner_id=v.owner_id AND ca.campaign_id=d.id
   JOIN voip_agent_assignments b ON b.agent_id=a.id AND b.connection_id=v.id AND b.owner_id=v.owner_id AND b.campaign_id=d.external_campaign_id AND b.direction='INBOUND' AND b.routing_destination=s.destination
   LEFT JOIN sip_verified_campaign_routes r ON r.agent_id=a.id AND r.campaign_id=d.id AND r.connection_id=v.id AND r.destination=s.destination AND r.reservation=s.reservation AND r.remote_agent=s.remote_agent AND r.revoked_at IS NULL
   WHERE s.connection_id=$1 AND s.destination=$3`,[scope.connection,enabled,scope.extension]);
  rows=result.rows.map(r=>({...r,id:r.agent_id,remote:r.remote_agent,extension:r.destination,
   connection:scope.connection,campaign:r.external_campaign_id,enabled:test?test.allowed(r):!!r.eligible,
   config:JSON.stringify({session:{name:r.name,voice:'lauren',laurenSpeed:scope.connection===require('./office/inventory.json').connection?require('./office/bots.cjs').speed:1.10,replyProvider:'groq',
     first:r.speaks_first==='customer'?'customer':'ai',goal:'',task:'',instructions:'',knowledge:'',style:r.conversation_style||''}})}));
  return rows;
 }
 const callingAdapter={
  transportCandidates:(c,e)=>rows.filter(r=>r.connection===c&&r.extension===e),
  status:id=>running.has(id)?'BUSY':'OFFLINE',
  async admit(route){
   const row=rows.find(x=>x.id===route.id&&x.remote===route.remote&&x.campaign===route.campaign&&
    x.extension===route.extension&&x.connection===route.connection&&x.reservation===route.reservation);
   if(!row?.enabled||running.has(row.id))return;
   if(test)return test.reserve(route,row);
   if(!enabled)return;
   return withSipAdmission(db,route,async tx=>{
    const p=await read(route.connection,route.campaign,tx);
    if(!p||running.has(row.id))throw Error('Unavailable publication or profile');
    const callId=row.reservation+randomUUID().slice(4),config=JSON.parse(row.config);
    running.set(row.id,callId);
    return {callId,config,revision:p.revision,campaignExecution:p.compiled,callControls:p.callControls,
      workerConfig:config.session,release(){return running.get(row.id)===callId&&running.delete(row.id)}};
   });
  }
 };
 return {loadAssignments,callingAdapter,loadUnifiedCampaign:read};
}
function diagnosticStatus(body,scope,agent){
 if(!body)return 'OFFLINE';
 if(body.includes('NO LOGGED IN AGENTS'))return 'DISABLED';
 const [head,...lines]=body.trim().split(/\r?\n/);
 const fields=head.toLowerCase().split('|').map(x=>x.trim());
 if(new Set(fields).size!==fields.length||!fields.includes('user'))return 'OFFLINE';
 const matches=[];
 for(const line of lines){
  const values=line.split('|').map(x=>x.trim());
  if(values.length!==fields.length)return 'OFFLINE';
  const row=Object.fromEntries(fields.map((k,i)=>[k,values[i]]));
  if(row.user===agent.remoteAgent)matches.push(row);
 }
 if(!matches.length)return 'DISABLED';
 const [r]=matches;
 if(matches.length!==1||r.campaign_id!==agent.campaignId||
    (r.conf_exten??r.session_id)!==scope.externalExtension)return 'OFFLINE';
 return r.status==='READY'?'READY':['INCALL','QUEUE'].includes(r.status)?'BUSY':'DISABLED';
}
async function main(){
 const env=process.env, runtime=path.dirname(env.SHAHVEX_SIP_AGENTS);
 const configFile=path.join(runtime,'shared-worker.json'),config=JSON.parse(fs.readFileSync(configFile));
 const scope=config.scope, secret=env.CREDENTIAL_ENCRYPTION_KEY;
 if(!secret||scope.connection!==config.connectionId||!/^\d+$/.test(scope.externalExtension)||
   env.SHAHVEX_QAISER_TTS!=='pocket'||env.SHAHVEX_SIP_TEXT_PROVIDER!=='cerebras')throw Error('Invalid worker settings');
 const db=new Pool({connectionString:env.SHAHVEX_CANONICAL_SCRIPT_DATABASE_URL,max:6,connectionTimeoutMillis:3000,statement_timeout:5000});
 const enabled=env.SHAHVEX_SIP_ALLOW_INTAKE==='1';
 if(enabled&&env.SHAHVEX_SIP_ONE_CALL==='1')throw Error('Test and production modes are exclusive');
 const test=env.SHAHVEX_SIP_ONE_CALL==='1'?require('./one-call.cjs').oneCall(path.join(runtime,'one-call.json'),scope,db):undefined;
 const deps=adapter(db,scope,enabled,test);
 const officeDiagnosticPreAnswer = Boolean(test && config.connection === 'office-sip' &&
   scope.origin === 'https://nsbpo.srws.cc' && scope.extension === '9040' &&
   scope.externalExtension === '99370');
 async function resolveNativeRemote({metadata,campaign,preAnswer=false}){
  if(!enabled&&!test)return;
  const officeTest = officeDiagnosticPreAnswer && campaign === 'BOTS';
  if(officeTest){
   if((metadata.remote && metadata.remote!=='78601') || metadata.leadId!=='8' || metadata.listId!=='55002')return;
   // Use the authorized slot only as a lookup candidate. The authenticated
   // live allocation must still match the caller code, lead, campaign and extension.
   metadata={...metadata,remote:'78601'};
  }
  if(test&&!test.admission({metadata,campaign,remote:metadata.remote})){
   if(config.connection==='diagnostic-sip')console.info('diagnostic permit mismatch');
   return;
  }
  if(config.connection==='diagnostic-sip' || officeTest){
   const allowed=()=>test?.admission({metadata,campaign,remote:metadata.remote});
   return require('./diagnostic-correlation.cjs').correlate({scope,metadata,campaign,read:nativeRows,preAnswer,
    ...(officeTest && !preAnswer && {budget:8000,reads:20,readTimeout:1800}),
    valid:()=>Boolean(allowed()),log:(result,ms)=>console.info(officeTest?'Office test readback':'diagnostic readback',result,ms)});
  }
  const body=await nativeRows(campaign);
  if(body)return resolveLive(body,scope,metadata,campaign);
 }
 async function nativeRows(campaign,signal){
  const {rows:[v]}=await db.query("SELECT server_url,username,secret_ciphertext FROM voip_connections WHERE id=$1 AND enabled AND deleted_at IS NULL AND status='CONNECTED'",[scope.connection]);
  if(!v||new URL(v.server_url).origin!==scope.origin||!scope.origin.startsWith('https://'))return;
  const res=await fetch(scope.origin+'/vicidial/non_agent_api.php',{method:'POST',redirect:'error',signal:signal??AbortSignal.timeout(1800),
   body:new URLSearchParams({source:'shahvex',user:v.username,pass:decryptCredential(v.secret_ciphertext,secret),
     function:'logged_in_agents',campaigns:campaign,stage:'pipe',header:'YES'})});
  if(res.ok)return res.text();
 }
 if(config.connection==='diagnostic-sip'&&test){
  deps.callingAdapter.nativeStatus=async agent=>{
   try{return diagnosticStatus(await nativeRows(agent.campaignId),scope,agent)}
   catch{return 'OFFLINE'}
  };
 }
 let nativeHandoff;
 if(config.connection==='diagnostic-sip' && config.transfer){
  nativeHandoff=await require('./vicidial-handoff-client.cjs').loadVerifiedNativeHandoff(db,{
   ...config.transfer, connection:scope.connection, host:new URL(scope.origin).hostname
  },secret);
 }else if(config.connection==='office-sip' && scope.origin==='https://nsbpo.srws.cc'){
  const actions=require('./office/actions.cjs').actions(db,scope);
  deps.callingAdapter.suppress=actions.suppress;
  nativeHandoff=actions.handoff;
 }
 const backend=createBackend({...deps,nativeHandoff,config,runtime,configFile,verifiedInboundRoute:scope,resolveNativeRemote,pilotAdmission:test?.admission,officeDiagnosticPreAnswer,
   loadCerebrasKey:readSipCerebrasKey(db,secret),key:fs.readFileSync(env.SHAHVEX_SIP_KEY),dashboardKey:fs.readFileSync(path.join(runtime,'dashboard.key'))});
 const check=process.argv.includes('--check');
 const ports=check?await backend.start(0,0):await backend.start();
 const stop=async()=>{await backend.stop();await db.end()};
 if(check){
  try{
   const response=await fetch('http://127.0.0.1:'+ports.control+'/status');
   const states=Object.values(await response.json());
   if(!response.ok||!states.length||states.some(s=>s!=='DISABLED'))throw Error('Unexpected worker states');
   console.log('disabled profiles',states.length);
  }finally{await stop()}
 }else for(const signal of ['SIGTERM','SIGINT'])process.once(signal,stop);
}
if(require.main===module)main().catch(e=>{console.error(e.name,e.code||'startup failed',e.stack.split('\n')[1]);process.exit(1)});
module.exports={adapter,resolveLive,diagnosticStatus};
