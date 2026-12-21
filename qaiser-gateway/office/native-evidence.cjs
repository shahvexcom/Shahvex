'use strict';
const {nativeRow}=require('./native-office.cjs');
const {setTimeout:wait}=require('node:timers/promises');

function rows(html){
  return Array.from(html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi),m=>
    Array.from(m[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi),c=>
      c[1].replace(/<[^>]+>|&nbsp;/gi,' ').replace(/\s+/g,' ').trim()));
}

// XFER on the outbound row indicates remote agent allocation. Group arrival requires separate evidence.
function evidence(html,metadata,campaign,group,acceptedAt){
  const records=rows(html).filter(r=>r.length<48 && r.includes(metadata.leadId) &&
    r.some(x=>/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(x)));
  const exact=r=>r.some(x=>x.split(' ')[0]===metadata.nativeCallId);
  const source=records.find(r=>exact(r)&&r[5]===campaign&&r[4]===metadata.remote&&
    r[6]===metadata.listId&&r[7]===metadata.leadId&&/^\d+\.\d+$/.test(r[11]));
  const targets=group?records.filter(r=>r[5]===group&&r[6]===metadata.listId&&r[7]===metadata.leadId):[];
  let arrival=targets.find(r=>exact(r)||source&&r.includes(source[11]));
  // Remote transfers create a new Y caller code and Asterisk uniqueid.
  // Require both clocks, the lead suffix, server, and a unique incoming leg.
  if(!arrival&&source?.[3]==='RAXFER'&&source[12]&&/^\d+$/.test(source[2])&&acceptedAt){
    const localSeconds=row=>Date.parse(row[1].replace(' ','T')+'Z')/1000;
    const ended=localSeconds(source)+Number(source[2]);
    const candidates=targets.filter(r=>r[13]===source[12]&&/^Y\d+$/.test(r[10])&&
      r[10].endsWith(metadata.leadId.padStart(10,'0'))&&/^\d+\.\d+$/.test(r[12])&&
      Math.abs(Number(r[12].split('.')[0])-Date.parse(acceptedAt)/1000)<=4&&
      Math.abs(localSeconds(r)-ended)<=4);
    if(candidates.length===1)arrival=candidates[0];
  }
  return {uniqueId:source?.[11],disposition:source?.[3],termination:source?.[8],
    arrived:Boolean(arrival),groupDisposition:arrival?.[3],
    groupUniqueId:arrival?.[12],groupCallerId:arrival?.[10],groupTermination:arrival?.[9]};
}

async function verify(api,call,group,report){
  const m=call.metadata,campaign=call.agent.campaignId;
  const until=Date.now()+18000;
  for(let i=0;i<10&&Date.now()<until;i++){
    if(i)await wait(Math.min(2000,300*i));
    try{
      const [agents,html,info]=await Promise.all([
        api.api({function:'logged_in_agents',campaigns:campaign,stage:'pipe',header:'YES'}),
        api.leadHistory(m.leadId),
        api.api({function:'callid_info',call_id:m.nativeCallId,stage:'pipe',header:'YES',detail:'YES'}).catch(()=>'')
      ]);
      const row=nativeRow(info);
      const accepted=call.history.nativeActions?.find(x=>['accepted','ambiguous','response_lost'].includes(x.phase)&&x.group===group);
      const result=evidence(html,m,campaign,group,accepted?.at);
      const [head,...lines]=agents.trim().split(/\r?\n/);
      const keys=head.toLowerCase().split('|').map(k=>k.trim());
      const absent=/^ERROR: logged_in_agents NO LOGGED IN AGENTS:/.test(head)&&!lines.length ||
        ['user','callerid','status','lead_id'].every(k=>keys.includes(k))&&new Set(keys).size===keys.length&&
        lines.length>0&&lines.every(line=>{
          const cells=line.split('|').map(s=>s.trim());
          return cells.length===keys.length&&cells[keys.indexOf('callerid')]!==m.nativeCallId&&
            !(cells[keys.indexOf('user')]===m.remote&&['INCALL','QUEUE'].includes(cells[keys.indexOf('status')]));
        });
      const linked=row.call_id===m.nativeCallId&&row.list_id===m.listId&&row.phone===m.phoneNumber;
      const arrived=group&&(result.arrived||linked&&row.campaign_id===group&&/^INBOUND/.test(row.call_type));
      const ended=!group&&absent&&['AGENT','CALLER','ABANDON','AFTERHOURS','QUEUETIMEOUT','NONE_AGENT'].includes(result.termination);
      report('readback',{...result,agentReleased:absent,groupArrival:Boolean(arrived),status:linked?row.status:undefined});
      if(arrived&&absent)return 'transferred';
      if(ended)return 'native_hangup';
    }catch{report('readback_unavailable');}
  }
  return group?'transfer_unconfirmed':'hangup_unconfirmed';
}
function reconcile(history,html){
  const events=history.nativeActions||[];
  const accepted=events.find(x=>['accepted','ambiguous','response_lost'].includes(x.phase)&&x.stage==='INGROUPTRANSFER');
  if(history.connection!=='office-sip'||history.endReason!=='transfer_unconfirmed'||!accepted)return false;
  const result=evidence(html,history.metadata,history.campaignId,accepted.group,accepted.at);
  if(!result.arrived||!result.uniqueId||!events.some(x=>x.phase==='readback'&&x.agentReleased&&
    x.group===accepted.group&&x.uniqueId===result.uniqueId))return false;
  events.push({...result,phase:'transferred',group:accepted.group,groupArrival:true,agentReleased:true,
    at:new Date().toISOString(),source:'native_history'});
  history.endReason=history.nativeOutcome='transferred';
  return true;
}
module.exports={verify,evidence,reconcile};
