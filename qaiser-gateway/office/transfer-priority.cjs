'use strict';
const {resolveTransfer}=require('./native-roster.cjs');

async function resolvePriority(client,inputs){
 const groups=[];
 for(const [index,input] of inputs.entries()){
  const matches=await resolveTransfer(client,input);
  if(!matches.length)return {index,error:'No active inbound group matches “'+input+'” on this connection.'};
  if(matches.length>1)return {index,error:'Choose an inbound group for '+input+'.',destinations:matches};
  if(groups.includes(matches[0]))return {index,error:'Duplicate destination '+matches[0]+'.'};
  groups.push(matches[0]);
 }
 return {groups};
}

async function waiting(api,id){
 try{
  // Multi-group queries return aggregate counts, not availability per destination.
  const body=await api.api({function:'in_group_status',in_groups:id,stage:'pipe',header:'YES'},AbortSignal.timeout(1500));
  const [head,row,...extra]=body.trim().split(/\r?\n/);
  const keys=head.toLowerCase().split('|').map(k=>k.trim());
  const values=row?.split('|').map(v=>v.trim());
  if(extra.length||keys.length!==values?.length||new Set(keys).size!==keys.length||
     values[keys.indexOf('ingroups')]!==id)return null;
  const count=values[keys.indexOf('agents_waiting')];
  return /^\d+$/.test(count)?Number(count):null;
 }catch{return null}
}

async function selectGroup(api,groups){
 if(groups.length===1)return {group:groups[0]};
 const counts=await Promise.all(groups.map(id=>waiting(api,id)));
 const index=counts.findIndex(n=>n>0);
 return {group:groups[Math.max(0,index)],availability:groups.map((id,i)=>({id,waiting:counts[i]})),
  decision:index>=0?'available':counts.includes(null)?'availability_unconfirmed':'primary_queue'};
}
module.exports={resolvePriority,selectGroup};
