import type {Pool} from "pg";
import {decryptCredential} from "./credential-crypto";
import {vicidialRequest} from "./vicidial";
import {parseVicidialTable} from "./campaign-config";

const cache=new Map<string,{until:number,rows:Promise<Record<string,string>[]|null>}>();
async function presence(row:Record<string,string>){
  const key=JSON.stringify([row.connection,row.revision,row.campaign]);
  const hit=cache.get(key);
  if(hit&&hit.until>Date.now())return hit.rows;
  const rows=vicidialRequest(row.server_url,row.username,decryptCredential(row.secret_ciphertext),
    {function:"logged_in_agents",campaigns:row.campaign,stage:"pipe",header:"YES"},false,3000)
    .then(raw=>/NO LOGGED IN AGENTS/i.test(raw)?[]:/^ERROR/i.test(raw)?null:parseVicidialTable(raw))
    .catch(()=>null);
  cache.set(key,{rows,until:Date.now()+5000});
  for(const [id,value] of cache)if(value.until<Date.now())cache.delete(id);
  return rows;
}

export async function sipRoster(pool:Pick<Pool,"query">,owner:string){
  const {rows}=await pool.query(`
    SELECT v.id connection,v.name dialer,v.revision,v.server_url,v.username,v.secret_ciphertext,
      a.id,a.name,a.avatar_url avatar,a.local_voice_id voice,
      coalesce(r.remote_agent,req.remote_agent,staged.remote_agent) remote,
      coalesce(r.destination,req.destination,case when b.direction='INBOUND' then b.routing_destination end,staged.destination) destination,
      d.external_campaign_id campaign,
      exists(select 1 from sip_cerebras_key_assignments k where k.connection_id=v.id and k.runtime_agent_id=a.id) keyed,
      (r.agent_id is not null and d.enabled and d.intake_state='RUNNING' and ca.campaign_id=d.id and ca.enabled
       and v.status='CONNECTED' and a.status='APPROVED' and b.campaign_id=d.external_campaign_id) eligible,
      l.call_id, l.acquired_at started_at
    FROM voip_agent_assignments b
    JOIN voip_connections v ON v.id=b.connection_id and v.owner_id=b.owner_id and v.enabled and v.deleted_at is null
    JOIN agents a ON a.id=b.agent_id and a.deleted_at is null and a.role='AGENT'
    LEFT JOIN campaign_agent_assignments ca ON ca.agent_id=a.id and ca.owner_id=v.owner_id
    LEFT JOIN campaign_definitions d ON d.external_campaign_id=b.campaign_id and d.connection_id=v.id and d.owner_id=v.owner_id and d.deleted_at is null
    LEFT JOIN sip_verified_campaign_routes r ON r.agent_id=a.id and r.connection_id=v.id and r.campaign_id=d.id and r.revoked_at is null
    LEFT JOIN sip_agent_route_requests req ON req.agent_id=a.id and req.owner_id=v.owner_id and req.connection_id=v.id
    LEFT JOIN sip_disabled_reservations staged ON staged.agent_id=a.id and staged.connection_id=v.id and staged.campaign_id=d.id
    LEFT JOIN sip_campaign_call_leases l ON l.agent_id=r.agent_id
    WHERE b.owner_id=$1 and (req.agent_id is not null or r.agent_id is not null or
      staged.agent_id is not null or (b.direction='INBOUND' and b.routing_destination ~ '^[0-9]{4}$'))
    ORDER BY v.name,v.id,remote,a.id`,[owner]);
  return Promise.all(rows.map(async row=>{
    const {id,name,avatar,voice,connection,dialer,remote,destination,campaign,keyed}=row;
    let state="DISABLED";
    if(row.call_id)state="BUSY";
    else if(row.eligible&&keyed){
      const online=await presence(row);
      const matches=online?.filter(x=>x.user===remote&&x.campaign_id===campaign);
      state=matches?.length===1 ? matches[0].status==="INCALL"?"BUSY":matches[0].status==="READY"?"READY":"NOT_READY":"OFFLINE";
    }
    return {id,name,avatar,voice,connection,dialer,remote,destination,campaign,keyed,state,
      callId:row.call_id,startedAt:row.started_at};
  }));
}
