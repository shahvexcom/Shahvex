'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {officeRequest,nativeRow}=require('./native-office.cjs');

function createPilotAdmission(database,runtime) {
  return async ({metadata,remote,campaign})=>{
    if(remote!=='78601'||campaign!=='FECPL'||metadata.listId!=='1077') return null;
    const filename=path.join(runtime,'pilot-permit.json');
    let permit,raw;
    try { raw=fs.readFileSync(filename,'utf8');permit=JSON.parse(raw); } catch { return null; }
    if(permit.leadId!==metadata.leadId||permit.recordingConsent!==true||!Number.isFinite(permit.expiresAt)||Date.now()>=permit.expiresAt) return null;
    const native=await officeRequest(database);
    const status=nativeRow(await native.api({function:'agent_status',agent_user:remote,stage:'pipe',header:'YES'}));
    if(status.status!=='INCALL'||status.campaign_id!==campaign||status.lead_id!==metadata.leadId) return null;
    return ()=>{
      if(fs.readFileSync(filename,'utf8')!==raw || Date.now()>=permit.expiresAt) return false;
      const consumed=filename+'.used';
      fs.linkSync(filename,consumed);
      fs.unlinkSync(filename);
      return true;
    };
  };
}

module.exports={createPilotAdmission};
