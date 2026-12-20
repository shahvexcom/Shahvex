'use strict';
const {classify}=require('../diagnostic-correlation.cjs');
const {officeRequest}=require('./native-office.cjs');
const inventory=require('./inventory.json');
function actions(db,scope,client=()=>officeRequest(db)){
  if(scope.connection!==inventory.connection||scope.origin!=='https://nsbpo.srws.cc'||scope.extension!=='9040')
    throw Error('Office actions require the verified Office connection');
  function bound(call){
    return call.compiled?.officeBots && call.agent.connectionId===scope.connection &&
      Boolean(call.agent.campaignId) && call.metadata.remote===call.agent.remoteAgent &&
      call.metadata.nativeCallId && call.metadata.leadId;
  }
  async function suppress(call){
    if(!bound(call)||!/^\d{10}$/.test(call.metadata.phoneNumber))throw Error('Missing verified Office phone');
    await db.query("INSERT INTO do_not_call(phone_number,reason) VALUES ($1,'Office customer opt-out') ON CONFLICT(phone_number) DO NOTHING",[call.metadata.phoneNumber]);
  }
  function transferAuthorized(call,item){
    if(item?.consent===true)return true;
    return call.agent.campaignId==='BOTS'&&call.compiled.transferGroup==='Closerinbound'&&
      item&&item.consent===undefined&&item.scriptQualified===true&&item.stage==='submitting'&&
      Object.keys(item.qualifications||{}).length>0;
  }
  const authorized=(call,turn)=>bound(call)&&turn&&call.handoffTurn===turn&&!call.closing&&
    transferAuthorized(call,call.history.actions?.at(-1))&&call.history.actions.at(-1).action==='transfer'&&
    call.history.actions.at(-1).turnId===turn&&
    Object.values(call.history.actions.at(-1).qualifications||{}).every(value=>value==='PASS');
  async function prepare(call,turn){
    const group=call.compiled?.transferGroup;
    if(!authorized(call,turn)||!group||!/^[\w-]{2,20}$/.test(group))return;
    const {rows}=await db.query("SELECT d.transfer_in_group FROM campaign_definitions d JOIN voip_connections v ON v.id=d.connection_id AND v.owner_id=d.owner_id WHERE d.connection_id=$1 AND d.external_campaign_id=$2 AND d.enabled AND d.deleted_at IS NULL AND v.enabled AND v.deleted_at IS NULL",[scope.connection,call.agent.campaignId]);
    if(rows.length===1&&rows[0].transfer_in_group===group)return client();
  }
  async function execute(call,turn,transfer){
    const campaign=call.agent.campaignId,m=call.metadata;
    const group=transfer?call.compiled.transferGroup:undefined;
    const stage=transfer?'INGROUPTRANSFER':'HANGUP';
    const report=(phase,data={})=>{
      const entry={stage,group,phase,at:new Date().toISOString(),...data};
      (call.history.nativeActions??=[]).push(entry);
      call.saveNative?.();
    };
    const fail=(reason)=>{
      if(transfer)call.transferState='rejected';
      report(reason);
      return transfer?{resumeVoice:true,transferRejected:true}:{nativeFailure:true};
    };
    let dispatched=false;
    try{
      if(!bound(call)||call.closing||scope.externalExtension!=='99370'||
        !/^786(?:0[1-9]|[1-4]\d|5[0-5])$/.test(m.remote)||
        (campaign==='BOTS'&&transfer&&group!=='Closerinbound'))return fail('invalid_route');
      report('checking',{turn});
      const api=await (transfer?(call.handoffPreparation?.turn===turn?call.handoffPreparation.ready:prepare(call,turn)):client());
      if(!api)return fail('route_unavailable');
      const body=await api.api({function:'logged_in_agents',campaigns:campaign,stage:'pipe',header:'YES'});
      if(classify(body,scope,m,campaign)!=='matched'||call.closing||transfer&&!authorized(call,turn))return fail('identity_changed');
      report('dispatching',{turn});
      dispatched=true;
      const response=await api.api({function:'ra_call_control',agent_user:m.remote,value:m.nativeCallId,stage,
        ...(transfer?{ingroup_choices:group}:{})});
      const reply=response.split('\n')[0].replace(/\d{7,}/g,'[id]').slice(0,220);
      if(/^ERROR\b/.test(response)){
        report('api_error',{reply});
        return fail('rejected');
      }
      const accepted=response.startsWith('SUCCESS: ra_call_control ');
      report(accepted?'accepted':'ambiguous',{reply});
      if(transfer)call.transferState=accepted?'submitted':'uncertain';
    }catch{
      if(!dispatched)return fail('check_failed');
      report('response_lost');
      if(transfer)call.transferState='uncertain';
    }
    return transfer?{transferSubmitted:call.transferState==='submitted',transferUncertain:call.transferState==='uncertain'}:{hangupSubmitted:true};
  }
  function start(call,turn,transfer){
    const task=execute(call,turn,transfer);
    call.nativeCompletion=task.then(async result=>{
      const group=transfer?call.compiled.transferGroup:undefined;
      const report=(phase,data={})=>{
        (call.history.nativeActions??=[]).push({phase,group,at:new Date().toISOString(),...data});
        call.saveNative?.();
      };
      if(result.nativeFailure){
        call.history.nativeOutcome='hangup_unconfirmed';
        if(call.history.endReason!=='transfer_failed')call.history.endReason='hangup_unconfirmed';
        report('hangup_unconfirmed');
        return result;
      }
      if(result.transferRejected){
        call.history.endReason='transfer_failed';
        report('transfer_failed');
        return result;
      }
      let outcome=transfer?'transfer_unconfirmed':'hangup_unconfirmed';
      try{
        const api=await client();
        if(api.leadHistory)outcome=await require('./native-evidence.cjs').verify(api,call,group,report);
      }catch{report('verification_error');}
      if(transfer)call.transferState=outcome;
      call.history.nativeOutcome=outcome;
      if(call.history.endReason!=='transfer_failed')call.history.endReason=outcome;
      report(outcome);
      return {...result,outcome};
    });
    return task;
  }
  function handoff(call,turn){
    if(call.transferTask)return call.transferTask;
    if(!authorized(call,turn)||call.hangupTask||call.transferState)return Promise.resolve({resumeVoice:true});
    call.transferState='checking';
    return call.transferTask=start(call,turn,true);
  }
  handoff.hangup=call=>{
    if(call.hangupTask)return call.hangupTask;
    if(call.transferState&&call.transferState!=='rejected')return Promise.resolve({protectedTransfer:true});
    return call.hangupTask=start(call,undefined,false);
  };
  // Queue history can be published after the AI leg has already closed.
  // Poll history only. Never replay a transfer or hold a reservation here.
  handoff.reconcileLater=(history,save)=>{
    if(history.endReason!=='transfer_unconfirmed'||!history.nativeActions?.some(e=>e.phase==='accepted'))return;
    const {reconcile}=require('./native-evidence.cjs');
    const delays=[5000,15000,40000,120000];
    const schedule=()=>{
      if(!delays.length)return;
      setTimeout(async()=>{
        try{
          const api=await client();
          const html=await api.leadHistory(history.metadata.leadId);
          if(save(latest=>reconcile(latest,html)))return;
        }catch{/* Missing readback leaves the original outcome intact. */}
        schedule();
      },delays.shift()).unref();
    };
    schedule();
  };
  handoff.prepare=prepare;
  return {handoff,suppress};
}
module.exports={actions};
