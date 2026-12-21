'use strict';
function parseBlocks(html){
 const blocks=[];
 for(const row of html.split(/<tr\b/i).slice(1)){
  const line=row.split(/<\/tr>/i)[0];
  const id=line.match(/remote_agent_id=(\d+)/)?.[1];
  if(!id)continue;
  const [user,count,server,extension,group,status,campaign]=line.split(/<td\b[^>]*>/i).slice(1).map(c=>c.replace(/<[^>]*>/g,'').trim());
  if(!/^\d{1,9}$/.test(user)||!/^\d{1,3}$/.test(count)||!+count||!campaign)throw Error('Unknown remote block format');
  blocks.push({id,user,start:+user,count:+count,server,extension,group,status,campaign});
 }
 return blocks;
}
function planBlocks(blocks,settings,changes){
 const plans=[];
 for(const block of blocks){
  const {start,count}=block;
  const users=Array.from({length:count},(_,i)=>String(start+i).padStart(block.user.length,'0'));
  if(!users.some(u=>changes.has(u)))continue;
  if(block.server!==settings.server||block.extension!==settings.externalExtension||
     blocks.some(b=>b!==block&&b.start<start+count&&start<b.start+b.count))throw Error('Conflicting native range');
  const segments=[];
  for(const user of users){
   const campaign=changes.get(user)||block.campaign;
   if(segments.at(-1)?.campaign===campaign)segments.at(-1).count++;
   else segments.push({user,count:1,campaign});
  }
  if(segments.length===1&&segments[0].campaign===block.campaign)continue;
  if(block.status!=='INACTIVE'||block.group!=='NONE')throw Error('Block must be inactive and dedicated');
  plans.push({block,segments,users});
 }
 return plans;
}
async function adjust(client,settings,changes,owned){
 const load=async()=>parseBlocks(await client.view({ADD:10000}));
 const original=await load();
 const plans=planBlocks(original,settings,changes);
 for(const {block,users} of plans){
  if(users.some(u=>!owned.has(u)))throw Error('Unmanaged users in range');
  const form=await client.view({ADD:31111,remote_agent_id:block.id});
  if(!/name=ADD value=41111/i.test(form)||/groups\[\][^>]*checked/i.test(form)||
    !/name=on_hook_ring_time[^>]*value="15"/i.test(form)||!/<option value='N' SELECTED>N/i.test(form))throw Error('Unsupported block settings');
 }
 if(!plans.length)return;
 const add=await client.view({ADD:11111});
 if(!/name=ADD value=21111/i.test(add))throw Error('Unsupported native editor');
 for(const {block,segments} of plans){
  for(const [index,segment] of segments.entries()){
   const before=await load();
   if(index===0&&!before.some(b=>JSON.stringify(b)===JSON.stringify(block)))throw Error('Block changed');
   if(before.some(b=>(index||b.id!==block.id)&&b.start<+segment.user+segment.count&&+segment.user<b.start+b.count))throw Error('Overlap');
   await client.writeBlock({...(index?{ADD:21111}:{ADD:41111,DB:0,remote_agent_id:block.id,extension_group:'NONE',on_hook_agent:'N',on_hook_ring_time:15}),
     user_start:segment.user,number_of_lines:segment.count,server_ip:settings.server,conf_exten:settings.externalExtension,
     status:'INACTIVE',campaign_id:segment.campaign,SUBMIT:'SUBMIT'});
   const matches=(await load()).filter(b=>b.start<+segment.user+segment.count&&+segment.user<b.start+b.count);
   const [b]=matches;
   if(matches.length!==1||b.user!==segment.user||b.count!==segment.count||b.campaign!==segment.campaign||
     b.status!=='INACTIVE'||b.server!==settings.server||b.extension!==settings.externalExtension)throw Error('Verify native range before retrying');
  }
 }
}
module.exports={parseBlocks,planBlocks,adjust};
