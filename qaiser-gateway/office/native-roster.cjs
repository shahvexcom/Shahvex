'use strict';
function records(html) {
 return html.split(/<tr\b/i).slice(1).map(row=>row.split(/<\/tr>/i)[0].split(/<td\b[^>]*>/i).slice(1).map(cell=>cell.split(/<\/td>/i)[0].replace(/<[^>]*>/g,'').trim()));
}
async function readRoster(client,settings,requested=[]){
 const [users,html]=await Promise.all(['0A',10000].map(ADD=>client.view({ADD})));
 if(!users.includes('ADD=3&user=')||!html.includes('ADMINISTRATION: Remote Agents'))throw Error('Native inventory unavailable');
 const people=records(users),blocks=require('./blocks.cjs').parseBlocks(html);
 const ids=new Set(requested);
 for(const b of blocks)if(b.server===settings.server&&b.extension===settings.externalExtension)
   for(let i=0;i<b.count;i++)ids.add(String(b.start+i).padStart(b.user.length,'0'));
 return Array.from(ids,remote=>{
  const matches=people.filter(r=>r[0]===remote);
  const active=matches.length===1&&matches[0][4]==='Y';
  const covering=blocks.filter(b=>b.start<=+remote&&+remote<b.start+b.count);
  const block=covering.length===1?covering[0]:null;
  const campaign=block&&block.server===settings.server&&block.extension===settings.externalExtension?block.campaign:null;
  return {remote,active,campaign,inactive:block?.status==='INACTIVE'};
 });
}
async function groupInventory(client){
 const html=await client.view({ADD:1000});
 if(!html.includes('ADMINISTRATION: In-Groups'))throw Error('Inbound groups unavailable');
 return records(html).filter(r=>!['AGENTDIRECT','AGENTDIRECT_CHAT'].includes(r[0])&&/^[\w-]{2,20}$/.test(r[0]))
  .map(r=>({id:r[0],name:r[1],active:/^Y(?:\s|&nbsp;|$)/.test(r[4]||'')}));
}
async function inboundGroups(client){
 return (await groupInventory(client)).filter(g=>g.active).map(g=>g.id);
}
async function campaigns(client){
 const text=await client.api({function:'campaigns_list',stage:'pipe',header:'YES'});
 const [header,...lines]=text.trim().split(/\r?\n/);
 const keys=header.toLowerCase().split('|').map(k=>k.trim());
 if(!['campaign_id','campaign_name','active'].every(k=>keys.includes(k)))throw Error('Campaigns unavailable');
 return lines.map(line=>{
  const fields=line.split('|');
  return Object.fromEntries(keys.map((k,i)=>[k,fields[i]?.trim()]));
 });
}
async function resolveTransfer(client,input){
 const groups=await groupInventory(client);
 const exact=groups.find(g=>g.id===input);
 if(exact)return exact.active?[exact.id]:[];
 const targets=(await campaigns(client)).filter(c=>c.campaign_id===input&&c.active==='Y');
 if(targets.length!==1)return [];
 const html=await client.view({ADD:31,campaign_id:input});
 const inputs=html.match(/<input\b[^>]*>/ig)||[];
 const attr=(tag,key)=>tag.match(new RegExp('\\b'+key+'=["\x27]?([^"\x27\\s>]+)','i'))?.[1];
 if(!inputs.some(tag=>attr(tag,'name')==='campaign_id'&&attr(tag,'value')===input))throw Error('Campaign readback unavailable');
 const assigned=inputs.filter(tag=>attr(tag,'name')==='groups[]'&&/\schecked(?:\s|=|>)/i.test(tag)).map(tag=>attr(tag,'value'));
 const name=targets[0].campaign_name;
 // Some dialers use an exact shared display name instead of checked inbound groups.
 const candidates=groups.filter(g=>g.active&&(assigned.length?assigned.includes(g.id):name&&g.name===name));
 return [...new Set(candidates.map(g=>g.id))];
}
module.exports={readRoster,inboundGroups,resolveTransfer,campaigns};
