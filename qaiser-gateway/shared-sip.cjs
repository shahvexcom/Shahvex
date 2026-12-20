'use strict';
const {createHash}=require('node:crypto');
const {compileApprovedCampaign,campaignControls}=require('./unified-campaign.cjs');
const {warmHybrid}=require('./hybrid-reply.cjs');
const {withSipAdmission}=require('../gateway/sip-campaign-assignment.cjs');
const {readSipCerebrasKey}=require('./cerebras-credential.cjs');
const {cerebrasSpeechStream,model}=require('../gateway/cerebras-reply.cjs');

// The connection comes from the authenticated ingress mapping, never a SIP header.
function publication(connection,campaign,row){
  const revision=createHash('sha256').update(JSON.stringify([connection,campaign,row.script,row.settings,row.transfer_in_group])).digest('hex');
  const {mandatory,index}=compileApprovedCampaign(row.script,undefined,true);
  return Object.freeze({connection,campaign,revision,mandatory,index,
    controls:campaignControls(row.settings),transfer:row.transfer_in_group});
}
async function prepareSpeech(pin,speed){
  if(!Number.isFinite(speed)||speed<0.5||speed>2)throw Error('Missing approved playback speed');
  return warmHybrid({mandatory:pin.mandatory},8782,speed,pin.campaign,pin.revision);
}
async function admitShared(database,secret,route,native,start){
  if(!native || native.connection!==route.connection || native.remote!==route.remote ||
      native.campaign!==route.campaign || native.destination!==route.extension ||
      !native.callId || native.callId!==route.nativeCallId || native.status!=='INCALL')
    throw Error('Native call allocation mismatch');
  return withSipAdmission(database,route,async tx=>{
    const {rows}=await tx.query(`SELECT script,settings,transfer_in_group FROM campaign_definitions
      WHERE connection_id=$1 AND external_campaign_id=$2 AND deleted_at IS NULL
      AND enabled AND intake_state='RUNNING' FOR SHARE`,[route.connection,route.campaign]);
    if(rows.length!==1)throw Error('No unique running campaign');
    const pin=publication(route.connection,route.campaign,rows[0]);
    const key=await readSipCerebrasKey(tx,secret)({agentId:route.id,connection:route.connection,campaign:route.campaign});
    return start({pin,model,reply:(dialog,signal,usage)=>cerebrasSpeechStream(
      [{role:'system',content:pin.mandatory},...dialog],key,signal,usage,false,true)},tx);
  });
}
module.exports={publication,prepareSpeech,admitShared};
