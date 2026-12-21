'use strict';
const {officeRequest}=require('./native-office.cjs');

function idle(body,remote){
 if(/^ERROR: logged_in_agents NO LOGGED IN AGENTS: [^\r\n]+$/.test(body))return true;
 const [head,...lines]=body.trim().split(/\r?\n/);
 const fields=head.toLowerCase().split('|').map(x=>x.trim());
 if(!lines.length||!fields.includes('user')||!fields.includes('status')||new Set(fields).size!==fields.length)return false;
 let found=false;
 for(const line of lines){
  const values=line.split('|').map(x=>x.trim());
  const user=values[fields.indexOf('user')];
  if(values.length!==fields.length||!user)return false;
  if(user!==remote)continue;
  if(found||!['READY','PAUSED'].includes(values[fields.indexOf('status')])||values[fields.indexOf('callerid')])return false;
  found=true;
 }
 return true;
}

// Run only after the exclusive worker listeners bind. Age alone never releases a lease.
async function recover(db,scope,busy,read=officeRequest){
 const {rows}=await db.query(`select l.agent_id,l.call_id,s.remote_agent,s.connection_id,v.server_url
 from sip_campaign_call_leases l join sip_disabled_reservations s using(agent_id)
 join voip_connections v on v.id=s.connection_id
 where v.owner_id=(select owner_id from voip_connections where id=$1)
 and l.acquired_at<now()-interval '15 seconds' and left(l.call_id,4)=s.reservation`,[scope.connection]);
 const snapshots=new Map();
 for(const r of rows){
  if(busy(r.agent_id)||!r.remote_agent)continue;
  if(!snapshots.has(r.connection_id)){
   const client=await read(db,{connection:r.connection_id,origin:new URL(r.server_url).origin});
   snapshots.set(r.connection_id,await client.api({function:'logged_in_agents',campaigns:'ALL',stage:'pipe',header:'YES'}));
  }
  if(!idle(snapshots.get(r.connection_id),r.remote_agent)||busy(r.agent_id))continue;
  const result=await db.query(`delete from sip_campaign_call_leases l where agent_id=$1 and call_id=$2
   and not exists(select 1 from ai_agent_runtime_states where agent_id=l.agent_id and call_id is not null)
   and not exists(select 1 from agent_calls where agent_id=l.agent_id and status in ('INITIATED','RINGING','ANSWERED'))`,[r.agent_id,r.call_id]);
  if(result.rowCount)console.info('Released abandoned Office lease',r.call_id);
 }
}
module.exports={idle,recover};
