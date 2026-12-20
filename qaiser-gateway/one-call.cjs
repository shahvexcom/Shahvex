'use strict';
const fs=require('node:fs');
const {createHash,randomUUID}=require('node:crypto');
const {withAssignmentLock}=require('../gateway/sip-campaign-assignment.cjs');
const {publication}=require('./shared-sip.cjs');
const {compileApprovedCampaign}=require('./unified-campaign.cjs');

// Installer creates a private expiring permit only after native dialing isolation is confirmed.
function oneCall(file,scope,db){
 function read(){
  try{
   const st=fs.lstatSync(file);
   if(!st.isFile()||st.uid!==process.getuid()||(st.mode&0o077)||st.nlink!==1)return;
   const p=JSON.parse(fs.readFileSync(file,'utf8'));
   if(p.connection!==scope.connection||p.destination!==scope.extension||p.externalExtension!==scope.externalExtension||
    !p.recordingConsent||p.recordingConsent!==true||p.manualIsolation!==true||
    !/^[1-9][0-9]{0,11}$/.test(p.leadId)||!/^\d{2,12}$/.test(p.remote)||
    !/^[1-9][0-9]{0,11}$/.test(p.listId)||!Number.isSafeInteger(p.expiresAt)||p.expiresAt<=Date.now()||p.expiresAt>Date.now()+600000||
    !/^[a-f0-9]{64}$/.test(p.revision))return;
   return p;
  }catch{return;}
 }
 function matches(p,row){
  return !!p&&row.agent_id===p.agentId&&row.external_campaign_id===p.campaign&&row.remote_agent===p.remote&&
   row.destination===p.destination&&row.reservation===p.reservation;
 }
 function admission({metadata,campaign,remote}){
  const p=read();
  if(!p||p.remote!==remote||p.campaign!==campaign||!metadata.nativeCallId||metadata.listId!==p.listId||metadata.leadId!==p.leadId)return;
  if(scope.origin==='https://nsbpo.srws.cc' && campaign==='BOTS'){
   const phone=metadata.phoneNumber;
   if(typeof phone!=='string'||!/^\d{10}$/.test(phone)||
      createHash('sha256').update(phone).digest('hex')!==p.phoneDigest)return;
  }
  return ()=>{
   if(JSON.stringify(read())!==JSON.stringify(p))return false;
   fs.linkSync(file,file+'.used');
   fs.unlinkSync(file);
   return true;
  };
 }
 async function reserve(route,row){
  const p=read();
  if(!matches(p,row)||!route.nativeCallId)return;
  const callId=row.reservation+randomUUID().slice(4);
  const pin=await withAssignmentLock(db,async tx=>{
   const {rows}=await tx.query(`SELECT d.script,d.settings,d.transfer_in_group FROM sip_disabled_reservations s
    JOIN voip_connections v ON s.connection_id=v.id AND v.enabled AND v.deleted_at IS NULL AND v.status='CONNECTED'
    JOIN campaign_definitions d ON d.id=s.campaign_id AND d.owner_id=v.owner_id AND d.connection_id=v.id
    JOIN campaign_agent_assignments ca ON ca.agent_id=s.agent_id AND ca.campaign_id=d.id AND ca.owner_id=v.owner_id
    JOIN voip_agent_assignments b ON b.agent_id=s.agent_id AND b.owner_id=v.owner_id AND b.connection_id=v.id AND b.campaign_id=d.external_campaign_id AND b.direction='INBOUND' AND b.routing_destination=s.destination
    JOIN agents a ON a.id=s.agent_id AND a.deleted_at IS NULL AND a.status='APPROVED'
    WHERE v.id=$1 AND s.agent_id=$2 AND s.remote_agent=$3 AND s.destination=$4 AND s.reservation=$5
     AND d.external_campaign_id=$6 AND d.enabled AND d.intake_state='STOPPED' AND d.deleted_at IS NULL AND NOT ca.enabled
     AND NOT EXISTS(SELECT 1 FROM sip_campaign_call_leases)
     AND NOT EXISTS(SELECT 1 FROM agent_calls WHERE agent_id=a.id AND status IN ('INITIATED','RINGING','ANSWERED'))
     AND NOT EXISTS(SELECT 1 FROM ai_agent_runtime_states WHERE agent_id=a.id AND call_id IS NOT NULL)
     AND NOT EXISTS(SELECT 1 FROM vicidial_pool_agents WHERE agent_id=a.id AND ready)
     AND NOT EXISTS(SELECT 1 FROM sip_verified_campaign_routes WHERE connection_id=v.id AND revoked_at IS NULL)
    FOR UPDATE OF a`,[p.connection,p.agentId,p.remote,p.destination,p.reservation,p.campaign]);
   if(rows.length!==1)throw Error('Test mapping unavailable');
   const revision=publication(p.connection,p.campaign,rows[0]);
   if(revision.revision!==p.revision)throw Error('Test revision changed');
   const compiled=compileApprovedCampaign(rows[0].script,undefined,true);
   await tx.query('INSERT INTO sip_campaign_call_leases(agent_id,call_id) VALUES($1,$2)',[p.agentId,callId]);
   compiled.transferGroup=rows[0].transfer_in_group;
   return {revision:p.revision,campaignExecution:compiled,callControls:revision.controls};
  });
  const config=JSON.parse(row.config);
  return {...pin,callId,config:{...config,recording:true},workerConfig:config.session,
   release(){void db.query('DELETE FROM sip_campaign_call_leases WHERE agent_id=$1 AND call_id=$2',[p.agentId,callId])
    .catch(e=>console.error('Test lease cleanup failed',e.code));return true;}};
 }
 return {admission,reserve,allowed:row=>matches(read(),row)};
}
module.exports={oneCall};
