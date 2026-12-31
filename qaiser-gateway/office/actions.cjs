'use strict';
const {classify}=require('../diagnostic-correlation.cjs');
const {officeRequest}=require('./native-office.cjs');

function actions(db,scope,client=()=>officeRequest(db,scope)){
  if(!scope.connection||!scope.origin.startsWith('https://')||!/^\d+$/.test(scope.extension))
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
    return Boolean(call.compiled.transferGroup)&&
      item&&item.consent===undefined&&item.scriptQualified===true&&item.stage==='submitting'&&
      Object.keys(item.qualifications||{}).length>0;
  }
  function silentRoute(call,item){
    if(!require('./bots.cjs').usesPitchFlow(call.agent.campaignId,call.agent.connectionId)||item.stage!=='submitting'||item.consent!==undefined||
       !call.compiled.transferGroup||!call.compiled.mandatory||!Number.isInteger(item.position))return false;
    const plan=require('./bots.cjs').campaignPlan(call.compiled.mandatory,call.agent.campaignId,call.agent.connectionId);
    if(!plan.allowTransfer||plan.explicitConsent||plan.requireQualifiedRequest)return false;
    const step=plan.steps[item.position];
    const value=item.answers?.[step?.id];
    if(item.reason==='qualification_speech')return Boolean(plan.pitchRules&&step?.qualifying&&
      value==='UNKNOWN'&&item.qualifications?.[step.id]==='UNKNOWN'&&item.verifiedSpeech===true);
    if(item.reason==='qualification_reply')return Boolean(step?.qualifying&&
      typeof value==='string'&&value.trim()&&value!=='UNKNOWN'&&item.qualifications?.[step.id]==='UNKNOWN');
    const target=step?.qualifying?step:plan.steps.find(q=>q.qualifying);
    if(!plan.pitchRules||!target||item.qualifications?.[target.id]!=='UNKNOWN')return false;
    if(item.reason==='script_silence')return false;
    return ['rebuttal_complete','unmatched_question'].includes(item.reason)&&
      (step||item.position===-1)&&Boolean(call.history.transcript?.some(t=>t.role==='user'&&t.text.trim()));
  }
  function ageAllowed(call,item){
    if(call.agent.campaignId!=='BOTS1')return true;
    const plan=require('./bots.cjs').campaignPlan(call.compiled.mandatory,'BOTS1',call.agent.connectionId);
    if(!plan.steps.some(q=>q.id==='age'))return true;
    return item.agePlayed===true&&item.asked?.age>0&&item.qualifications?.age==='PASS'&&
      ['yes','no'].includes(item.answers?.age);
  }
  function completedScript(call,item){
    const {campaignId,connectionId}=call.agent;
    const bots=require('./bots.cjs');
    if(!call.compiled.mandatory||
       item.stage!=='submitting'||item.consent===false)return false;
    const plan=bots.campaignPlan(call.compiled.mandatory,campaignId,connectionId,false);
    if(!plan.allowTransfer||plan.explicitConsent&&item.consent!==true||
       item.position!==plan.steps.length||!Array.isArray(item.completed))return false;
    const {norm}=require('./script-plan.cjs');
    const steps=plan.steps.filter(q=>!q.when||norm(item.answers?.[q.when.id])===q.when.value);
    return steps.length>0&&steps.length===item.completed.length&&steps.every((q,i)=>
      item.completed[i]===q.id&&item.asked?.[q.id]===1&&typeof item.answers?.[q.id]==='string'&&
      item.answers[q.id].trim()&&(q.id!=='age'||item.agePlayed===true));
  }
  function authorized(call,turn){
    if(!bound(call)||!turn||call.handoffTurn!==turn||call.closing)return false;
    const item=call.history.actions?.at(-1);
    if(item?.action!=='transfer'||item.turnId!==turn)return false;
    if(require('./bots.cjs').uninterrupted(call.agent.campaignId,call.compiled.faqInterruptions))
      return item.reason==='script_complete'&&completedScript(call,item);
    return item.reason!=='script_complete'&&ageAllowed(call,item)&&
      (silentRoute(call,item)||transferAuthorized(call,item)&&
       Object.values(item.qualifications||{}).every(value=>value==='PASS'));
  }
  async function prepare(call,turn){
    const group=call.compiled?.transferGroup;
    if(!authorized(call,turn)||!group||!/^[\w-]{2,20}$/.test(group))return;
    const {rows}=await db.query("SELECT d.transfer_in_group,d.settings->'transferGroups' AS priorities FROM campaign_definitions d JOIN voip_connections v ON v.id=d.connection_id AND v.owner_id=d.owner_id WHERE d.connection_id=$1 AND d.external_campaign_id=$2 AND d.enabled AND d.deleted_at IS NULL AND v.enabled AND v.deleted_at IS NULL",[scope.connection,call.agent.campaignId]);
    if(rows.length===1&&rows[0].transfer_in_group===group){
      const pinned=call.compiled.transferGroups??[group];
      if(pinned[0]!==group||JSON.stringify(rows[0].priorities??[group])!==JSON.stringify(pinned))return;
      const api=await client();
      const active=await require('./native-roster.cjs').inboundGroups(api);
      const groups=pinned.filter(id=>active.includes(id));
      if(groups.length)return {api,groups};
    }
  }
  async function execute(call,turn,transfer){
    const campaign=call.agent.campaignId,m=call.metadata;
    let group=transfer?call.compiled.transferGroup:undefined;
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
      if(!bound(call)||call.closing||!/^\d+$/.test(scope.externalExtension)||
        !/^[A-Za-z0-9_-]{2,20}$/.test(m.remote)||
        (transfer&&!group))return fail('invalid_route');
      report('checking',{turn});
      const prepared=await (transfer?(call.handoffPreparation?.turn===turn?call.handoffPreparation.ready:prepare(call,turn)):client());
      if(!prepared)return fail('route_unavailable');
      const api=transfer?prepared.api:prepared;
      if(transfer){
        const route=await require('./transfer-priority.cjs').selectGroup(api,prepared.groups);
        call.transferDestination=group=route.group;
        report('selected',route);
      }
      const body=await api.api({function:'logged_in_agents',campaigns:campaign,stage:'pipe',header:'YES'});
      if(classify(body,scope,m,campaign)!=='matched'||call.closing||transfer&&!authorized(call,turn))return fail('identity_changed');
      const blocked=transfer && call.transferBlocked?.();
      if(blocked)return fail(blocked);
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
      const group=transfer?(call.transferDestination??call.compiled.transferGroup):undefined;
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
    if(history.endReason!=='transfer_unconfirmed'||!history.nativeActions?.some(e=>['accepted','ambiguous','response_lost'].includes(e.phase)))return;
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
