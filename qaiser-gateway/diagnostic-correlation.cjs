'use strict';
const {setTimeout: sleep}=require('node:timers/promises');

// Only sample the same authenticated dialer. A state transition is not proof of identity.
function classify(body,scope,m,campaign) {
  if(typeof body!=='string')return 'unavailable';
  const [head,...lines]=body.trim().split(/\r?\n/);
  const keys=head.toLowerCase().split('|').map(s=>s.trim());
  const extensions=['conf_exten','session_id'].filter(k=>keys.includes(k));
  if(!extensions.length || new Set(keys).size!==keys.length ||
    !['user','lead_id','campaign_id','callerid','status'].every(k=>keys.includes(k)))return 'invalid_schema';
  const rows=[];
  for(const line of lines){
    const values=line.split('|').map(s=>s.trim());
    if(values.length!==keys.length)return 'invalid_row';
    const r=Object.fromEntries(keys.map((k,i)=>[k,values[i]]));
    if(r.user===m.remote||r.callerid===m.nativeCallId||r.lead_id===m.leadId)rows.push(r);
  }
  if(rows.length!==1)return rows.length?'ambiguous':'missing';
  const [r]=rows;
  if(r.user!==m.remote)return 'agent_mismatch';
  if(r.campaign_id!==campaign)return 'campaign_mismatch';
  if(extensions.some(k=>r[k]!==scope.externalExtension))return 'extension_mismatch';
  const pending=['READY','QUEUE','INCALL'].includes(r.status);
  if(!pending)return 'inactive';
  if(r.lead_id!==m.leadId&&r.lead_id&&!/^0+$/.test(r.lead_id))return 'lead_mismatch';
  if(r.callerid!==m.nativeCallId&&r.callerid&&r.callerid!=='0')return 'callerid_mismatch';
  if(r.status==='QUEUE' && r.lead_id===m.leadId && r.callerid===m.nativeCallId)return 'queue_matched';
  if(r.status!=='INCALL')return r.status;
  return r.lead_id===m.leadId&&r.callerid===m.nativeCallId?'matched':'incomplete';
}

async function correlate({scope,metadata,campaign,read,valid,log,wait=sleep,budget=2200,preAnswer=false,retryTransport=false,reads=6,readTimeout=budget,inspect=classify}){
  const start=performance.now(),elapsed=()=>Math.round(performance.now()-start);
  for(let i=0;i<reads;i++){
    if(!valid()){log('permit_invalid',elapsed());return}
    const remaining=budget-elapsed();
    if(remaining<50)break;
    const signal=AbortSignal.timeout(Math.min(remaining,readTimeout));
    let body;
    try{body=await read(campaign,signal)}catch{
      if(signal.aborted&&elapsed()>=budget-5){log('allocation_timeout',elapsed());return;}
      log('native_read_failed',elapsed());
      if((!signal.aborted&&!(retryTransport))||readTimeout>=budget||elapsed()+120>=budget)return;
      retryTransport=false;
      await wait(100);
      continue;
    }
    if(elapsed()>=budget)break;
    // A shared roster request may resolve after this caller's shorter deadline.
    // Discard that sample and allow a fresh bounded retry.
    if(signal.aborted){
      if(!retryTransport||elapsed()+120>=budget)break;
      retryTransport=false;
      log('native_read_failed',elapsed());
      await wait(100);
      continue;
    }
    const result=inspect(body,scope,metadata,campaign);
    log(result,elapsed());
    if(result==='matched'||(preAnswer&&result==='queue_matched'))return valid()?metadata.remote:undefined;
    if(!['READY','QUEUE','queue_matched','incomplete'].includes(result))return;
    if(elapsed()+120>=budget)break;
    await wait(100);
  }
  log('allocation_timeout',elapsed());
}
module.exports={classify,correlate};
