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
const {classify,correlate}=require('./diagnostic-correlation.cjs');
function inspectOffice(body,scope,m,campaign){
 if(typeof body!=='string')return 'unavailable';
 const [head,...lines]=body.trim().split(/\r?\n/);
 const keys=head.toLowerCase().split('|').map(k=>k.trim());
 if(!keys.includes('callerid')||!keys.includes('user')||new Set(keys).size!==keys.length)return 'invalid_schema';
 const rows=lines.map(line=>line.split('|').map(v=>v.trim())).filter(v=>v[keys.indexOf('callerid')]===m.nativeCallId);
 if(rows.length!==1)return rows.length?'ambiguous':'native_call_missing';
 const remote=rows[0][keys.indexOf('user')];
 if(!remote||!/^[A-Za-z0-9_-]{2,20}$/.test(remote)||(m.remote&&m.remote!==remote))return 'agent_mismatch';
 for(const [key,value] of [['list_id',m.listId],['phone_number',m.phoneNumber]]){
   if(!value||!keys.includes(key)||rows[0][keys.indexOf(key)]!==value)return key+'_mismatch';
 }
 const result=classify(body,scope,{...m,remote},campaign);
 if(result==='matched'||result==='queue_matched')m.remote=remote;
 else if(['READY','QUEUE','incomplete'].includes(result))return 'incomplete_identity';
 return result;
}
function officeIdentity(body,scope,metadata,campaign,preAnswer=false){
 const m={...metadata},status=inspectOffice(body,scope,m,campaign);
 if(status==='matched'||(preAnswer&&status==='queue_matched'))return m.remote;
}
async function verifiedIdentity(client,scope,m,campaign,preAnswer,log=()=>{},schema={},valid=()=>true){
 // Each sample shares one deadline across the live row and optional lead lookup.
 const metadata={...m},pendingQueue=Symbol();
 let needsLead=schema.needsLead===true, waitingForBridge=false, queueSamples=needsLead ? 1 : 0;
 return correlate({scope,metadata,campaign,preAnswer,retryTransport:true,inspect(body,...args){
     if(body===pendingQueue)return 'queue_matched';
     const result=inspectOffice(body,...args);
     if(preAnswer) schema.verifiedQueue=result==='queue_matched';
     waitingForBridge=!preAnswer&&result==='queue_matched'&&++queueSamples>=2;
     return result;
   },log,
   budget:preAnswer?3000:(schema.verifiedQueue?11500:8000),reads:preAnswer?2:116,readTimeout:1800,valid,
   async read(campaign,signal){
     // When the live endpoint omits identity columns, overlap fresh reads
     // on subsequent polls. Never reuse a previous sample's lead data.
     const lookup=()=>client.api({function:'lead_all_info',lead_id:m.leadId,stage:'pipe',header:'YES'},signal);
     const [body,parallelLead]=await Promise.all([
       client.api({function:'logged_in_agents',campaigns:campaign,stage:'pipe',header:'YES'},signal),
       needsLead&&!waitingForBridge?lookup():undefined
     ]);
     const [header,...lines]=body.trim().split(/\r?\n/);
     const keys=header.toLowerCase().split('|').map(k=>k.trim());
     const missing=['phone_number','list_id'].filter(k=>!keys.includes(k));
     if(!missing.length)return body;
     if(!/^[1-9]\d*$/.test(m.leadId)||!lines.length||!keys.includes('callerid'))return body;
     schema.needsLead=needsLead=true;
     // Count preflight discovery toward the two samples before roster-only polling.
     // QUEUE cannot authorize audio. INCALL always requires a fresh lead read.
     if(waitingForBridge&&classify(body,scope,metadata,campaign)==='queue_matched'){
       return pendingQueue;
     }
     const lead=require('./office/native-office.cjs').nativeRow(parallelLead??await lookup());
     if(lead.lead_id!==m.leadId||lead.phone_number!==m.phoneNumber||lead.list_id!==m.listId){
       log('lead_lookup_mismatch');return;
     }
     return [header+'|'+missing.join('|'),...lines.map(line=>line+'|'+missing.map(k=>lead[k]).join('|'))].join('\n');
   }});
}
// Batch only callers waiting BEFORE dispatch. A late arrival must never
// inherit a snapshot taken before its INVITE or its answer.
function createRosterBatcher(){
 const rosters=new Map();
 return function sharedRoster(client,scope,campaign){
   const key=JSON.stringify([scope.connection,scope.origin,campaign]);
   return {api(fields,signal){
     if(fields.function!=='logged_in_agents')return client.api(fields,signal);
     if(!rosters.has(key)){
       const pending=new Promise(resolve=>setTimeout(resolve,35)).then(()=>{
         rosters.delete(key);
         return client.api(fields,AbortSignal.timeout(1750));
       });
       rosters.set(key,pending);
     }
     return rosters.get(key);
   }};
 };
}
function officeChecks(){
 const pending=new Map();
 return async function check(client,scope,metadata,campaign,preAnswer,log,valid){
   const key=JSON.stringify([scope.connection,scope.origin,scope.extension,scope.externalExtension,campaign,
     metadata.nativeCallId,metadata.leadId,metadata.listId,metadata.phoneNumber]);
   const now=performance.now();
   for(const [k,v] of pending)if(v.until<=now)pending.delete(k);
   const prior=pending.get(key);
   if(!preAnswer){
     if(!prior||metadata.remote&&metadata.remote!==prior.remote){log('precheck_mismatch');return}
     pending.delete(key);
   }else if(prior||pending.size>=4096){log('duplicate_or_full');return}
   // Only carry the endpoint shape between checks, never the lead values.
   const schema=prior?.schema??{};
   const remote=await verifiedIdentity(client,scope,prior?{...metadata,remote:prior.remote}:metadata,campaign,preAnswer,log,schema,valid);
   if(remote&&preAnswer)pending.set(key,{remote,schema,until:performance.now()+15000});
   return remote;
 };
}
function adapter(db,scope,enabled,test){
 let rows=[];
 const running=new Map();
 const read=unifiedCampaignReader(db,true);
 async function loadAssignments(){
  const result=await db.query(`SELECT s.connection_id,s.agent_id,s.remote_agent,s.destination,s.reservation,
   d.external_campaign_id,a.name,a.local_voice_id,a.speaks_first,a.language,a.conversation_style,
   ($2::boolean AND ($4::boolean=false OR cfg.verified_at IS NOT NULL) AND v.status='CONNECTED' AND a.status='APPROVED' AND d.enabled AND d.intake_state='RUNNING'
    AND length(trim(d.script))>0 AND ca.enabled AND r.agent_id IS NOT NULL AND
    exists(select 1 from sip_cerebras_key_assignments k where k.connection_id=v.id and k.runtime_agent_id=a.id)) eligible
   FROM sip_disabled_reservations s JOIN voip_connections v ON s.connection_id=v.id AND v.enabled AND v.deleted_at IS NULL
   JOIN campaign_definitions d ON d.connection_id=v.id AND d.owner_id=v.owner_id AND d.id=s.campaign_id AND d.deleted_at IS NULL
   JOIN agents a ON a.id=s.agent_id AND a.deleted_at IS NULL
   JOIN campaign_agent_assignments ca ON ca.agent_id=a.id AND ca.owner_id=v.owner_id AND ca.campaign_id=d.id
   JOIN voip_agent_assignments b ON b.agent_id=a.id AND b.connection_id=v.id AND b.owner_id=v.owner_id AND b.campaign_id=d.external_campaign_id AND b.direction='INBOUND' AND b.routing_destination=s.destination
   LEFT JOIN sip_verified_campaign_routes r ON r.agent_id=a.id AND r.campaign_id=d.id AND r.connection_id=v.id AND r.destination=s.destination AND r.reservation=s.reservation AND r.remote_agent=s.remote_agent AND r.revoked_at IS NULL
   LEFT JOIN sip_connection_settings cfg ON cfg.connection_id=s.connection_id
   WHERE (NOT $4 AND s.connection_id=$1 AND s.destination=$3)
    OR ($4 AND cfg.settings->>'destination'=s.destination AND v.owner_id=(select owner_id from voip_connections where id=$1))`,
   [scope.connection,enabled,scope.extension,!!scope.multi]);
  rows=result.rows.map(r=>({...r,id:r.agent_id,remote:r.remote_agent,extension:r.destination,
   connection:r.connection_id??scope.connection,campaign:r.external_campaign_id,enabled:test?test.allowed(r):!!r.eligible,
   config:JSON.stringify({...(scope.multi && {recording:true}),session:{name:r.name,voice:r.local_voice_id||'lauren',laurenSpeed:require('./office/bots.cjs').speed,replyProvider:'groq',
     first:r.speaks_first==='customer'?'customer':'ai',goal:'',task:'',instructions:'',knowledge:'',style:r.conversation_style||''}})}));
  return rows;
 }
 const callingAdapter={
  allCandidates:()=>rows,
  busy:id=>running.has(id),
  transportCandidates:(c,e)=>rows.filter(r=>r.connection===c&&r.extension===e),
  status:id=>running.has(id)?'BUSY':'OFFLINE',
  async admit(route){
   const row=rows.find(x=>x.id===route.id&&x.remote===route.remote&&x.campaign===route.campaign&&
    x.extension===route.extension&&x.connection===route.connection&&x.reservation===route.reservation);
   if(!row?.enabled||running.has(row.id))return;
   if(test)return test.reserve(route,row);
   if(!enabled)return;
   return withSipAdmission(db,{...route,capacity:require('../gateway/sip-capacity.cjs').savedCapacity},async (tx,locked)=>{
    const p=await read(route.connection,route.campaign,tx,locked);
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
 scope.multi=config.connection==='office-sip';
 const deps=adapter(db,scope,enabled,test);
 const officeDiagnosticPreAnswer=false;
 if(config.connection==='office-sip'){
   const registered=await require('./sip-config.cjs').settingsFor(db,scope.connection);
   if(test||!registered.settings||registered.origin!==scope.origin)throw Error('Unverified SIP scope');
   config.liveCapacity=true;
   config.capacity=require('../gateway/sip-capacity.cjs').savedCapacity();
 }
 const checkOffice=officeChecks();
 // Each pre/post request owns a fresh binding. Keep authentication out of
 // the serializable binding, campaign state and all later native actions.
 const admissionRows=new WeakMap();
 const sharedRoster=createRosterBatcher();
 async function resolveNativeRemote({metadata,campaign,binding,preAnswer=false,valid}){
  if(!enabled&&!test)return;
  if(config.connection==='office-sip'){
   if(!binding)return;
   const scope=binding;
   const row=admissionRows.get(binding);
   admissionRows.delete(binding);
   if(!row)return;
   const client=require('./office/native-office.cjs').fromVerifiedRow(scope,row);
   const log=(result,ms)=>console.info('Office admission',scope.connection,campaign,metadata.nativeCallId,
     preAnswer?'pre':'post',result,ms??'-');
   // Route membership and the native read are independent. The locked
   // admission transaction still verifies the exact route after INCALL.
   const [remote,{rows:routes}]=await Promise.all([
     checkOffice(sharedRoster(client,scope,campaign),scope,metadata,campaign,preAnswer,log,valid),
     db.query(`select r.remote_agent from sip_verified_campaign_routes r
       join campaign_definitions d on d.id=r.campaign_id and d.connection_id=r.connection_id
       join campaign_agent_assignments ca on ca.agent_id=r.agent_id and ca.campaign_id=d.id
       where r.connection_id=$1 and r.revoked_at is null and ca.enabled
         and d.external_campaign_id=$2 and d.enabled and d.intake_state='RUNNING' and d.deleted_at is null`,
       [scope.connection,campaign])
   ]);
   if(!remote)return;
   if(routes.filter(r=>r.remote_agent===remote).length!==1){log('route_mismatch');return}
   return remote;
  }
  if(test&&!test.admission({metadata,campaign,remote:metadata.remote})){
   if(config.connection==='diagnostic-sip')console.info('diagnostic permit mismatch');
   return;
  }
  if(config.connection==='diagnostic-sip'){
   const allowed=()=>test?.admission({metadata,campaign,remote:metadata.remote});
   return require('./diagnostic-correlation.cjs').correlate({scope,metadata,campaign,read:nativeRows,preAnswer,

    valid:()=>Boolean(allowed()),log:(result,ms)=>console.info('diagnostic readback',result,ms)});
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
 }else if(config.connection==='office-sip'){
  deps.callingAdapter.nativeStatuses=async profiles=>{
    const batches=new Map(),result=new Map();
    for(const agent of profiles){
      if(!agent.enabled)continue;
      const key=JSON.stringify([agent.connectionId,agent.campaignId]);
      if(!batches.has(key))batches.set(key,[]);
      batches.get(key).push(agent);
    }
    await Promise.all([...batches.values()].map(async agents=>{
      const first=agents[0];
      try{
        const cfg=await require('./sip-config.cjs').settingsFor(db,first.connectionId);
        if(!cfg?.settings||!cfg.verifiedAt)return;
        const client=await require('./office/native-office.cjs').officeRequest(db,cfg);
        const body=await client.api({function:'logged_in_agents',campaigns:first.campaignId,stage:'pipe',header:'YES'},AbortSignal.timeout(1800));
        for(const a of agents)result.set(a.id,diagnosticStatus(body,{externalExtension:cfg.settings.externalExtension},a));
      }catch{/* Do not infer READY from an unavailable native roster. */}
    }));
    return result;
  };
  const handlers=new Map();
  deps.callingAdapter.binding=async destination=>{
   if(!enabled||!/^\d{2,20}$/.test(destination))return;
   let verified;
   const profile=await require('./sip-config.cjs').destinationProfile(db,scope.connection,destination,row=>{verified=row});
   if(!profile)return;
   const binding={connection:profile.connection,origin:profile.origin,extension:destination,externalExtension:profile.settings.externalExtension};
   admissionRows.set(binding,verified);
   handlers.set(binding.connection,require('./office/actions.cjs').actions(db,binding));
   return binding;
  };
  const actions=call=>handlers.get(call.agent.connectionId);
  deps.callingAdapter.suppress=call=>actions(call).suppress(call);
  nativeHandoff=(call,...args)=>actions(call).handoff(call,...args);
  nativeHandoff.hangup=call=>actions(call).handoff.hangup(call);
  nativeHandoff.prepare=(call,turn)=>actions(call).handoff.prepare(call,turn);
  nativeHandoff.reconcileLater=(history,save)=>handlers.get(history.dialerId)?.handoff.reconcileLater(history,save);
 }
 const backend=createBackend({...deps,nativeHandoff,config,runtime,configFile,verifiedInboundRoute:scope,resolveNativeRemote,pilotAdmission:test?.admission,officeDiagnosticPreAnswer,
   loadCerebrasKey:readSipCerebrasKey(db,secret),key:fs.readFileSync(env.SHAHVEX_SIP_KEY),dashboardKey:fs.readFileSync(path.join(runtime,'dashboard.key'))});
 const check=process.argv.includes('--check');
 const ports=check?await backend.start(0,0):await backend.start();
 let timer, pending;
 if(!check&&scope.multi){
  const sweep=()=>{
   if(pending)return;
   pending=require('./office/recover-leases.cjs').recover(db,scope,deps.callingAdapter.busy)
    .catch(e=>console.warn('Office lease verification unavailable',e.code||e.name))
    .finally(()=>{pending=undefined});
  };
  sweep();
  timer=setInterval(sweep,10000);
 }
 const stop=async()=>{clearInterval(timer);await backend.stop();await pending;await db.end()};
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
module.exports={createRosterBatcher,officeChecks,verifiedIdentity,officeIdentity,adapter,resolveLive,diagnosticStatus};
