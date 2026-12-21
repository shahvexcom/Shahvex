import {prerequisites,usableKey} from "../qaiser-gateway/office/availability.cjs";
import type {Pool} from "pg";
import {decryptCredential} from "./credential-crypto";
import {vicidialRequest} from "./vicidial";
import {parseVicidialTable} from "./campaign-config";

const cache=new Map<string,{until:number,rows:Promise<Record<string,string>[]|null>}>();
async function presence(row:Record<string,string>,campaigns=false){
  const key=JSON.stringify([row.connection,row.revision,campaigns?null:row.campaign]);
  const hit=cache.get(key);
  if(hit&&hit.until>Date.now())return hit.rows;
  const rows=vicidialRequest(row.server_url,row.username,decryptCredential(row.secret_ciphertext),
    campaigns?{function:"campaigns_list",stage:"pipe",header:"YES"}:{function:"logged_in_agents",campaigns:row.campaign,stage:"pipe",header:"YES"},false,3000)
    .then(raw=>/NO LOGGED IN AGENTS/i.test(raw)?[]:/^ERROR/i.test(raw)?null:parseVicidialTable(raw))
    .catch(()=>null);
  cache.set(key,{rows,until:Date.now()+1000});
  for(const [id,value] of cache)if(value.until<Date.now())cache.delete(id);
  return rows;
}

export async function sipRoster(pool:Pick<Pool,"query">,owner:string){
  const {rows}=await pool.query(`
    SELECT v.id connection,v.name dialer,v.revision,v.server_url,v.username,v.secret_ciphertext,
      a.id,a.name,a.avatar_url avatar,a.local_voice_id voice,
      coalesce(r.remote_agent,staged.remote_agent,req.remote_agent) remote,
      coalesce(r.destination,staged.destination,req.destination,case when b.direction='INBOUND' then b.routing_destination end) destination,
      d.external_campaign_id campaign,coalesce(ca.enabled,false) as configured,
      case when staged.agent_id is null then 'Unallocated spare'
        when n.active is not true then 'Pending native user'
        when n.native_campaign is distinct from d.external_campaign_id or d.id is null then 'Pending native campaign'
        when n.block_inactive then 'Mapped · block inactive' else 'Mapped' end as mapping,
      array(select k.secret_ciphertext from sip_cerebras_key_assignments ka join sip_cerebras_keys k on k.id=ka.key_id
        where ka.connection_id=v.id and ka.runtime_agent_id=a.id) credentials,
      n.active,n.native_campaign,n.block_inactive,d.native_active,d.script,d.enabled campaign_enabled,d.intake_state,
      cfg.verified_at,cfg.settings->>'externalExtension' external_extension,
      a.status='APPROVED' approved,v.status='CONNECTED' connected,
      ca.campaign_id=d.id and staged.campaign_id=d.id assigned,
      r.agent_id is not null and r.remote_agent=staged.remote_agent and r.reservation=staged.reservation
        and r.destination=b.routing_destination and r.destination=cfg.settings->>'destination' mapped,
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
    LEFT JOIN sip_disabled_reservations staged ON staged.agent_id=a.id and staged.connection_id=v.id
    LEFT JOIN sip_connection_settings cfg on cfg.connection_id=v.id
    LEFT JOIN office_native_users n ON n.connection_id=v.id and n.remote_agent=staged.remote_agent
    LEFT JOIN sip_campaign_call_leases l ON l.agent_id=a.id
    WHERE b.owner_id=$1 and (req.agent_id is not null or r.agent_id is not null or
      staged.agent_id is not null or (b.direction='INBOUND' and b.routing_destination ~ '^[0-9]{4}$'))
    ORDER BY v.name,v.id,remote,a.id`,[owner]);
  return Promise.all(rows.map(async row=>{
    const {id,name,avatar,voice,connection,dialer,remote,destination,campaign}=row;
    const keyed=usableKey(row.credentials);
    const pending=!!remote&&!row.active;
    let reason=prerequisites({...row,keyed})||(!row.configured?'Disabled by administrator':
      row.intake_state!=='RUNNING'?'Intake '+String(row.intake_state).toLowerCase():
      !row.verified_at?'SIP connectivity not verified':'');
    let state=pending?'PENDING':!remote?'SPARE':!row.configured?'DISABLED':'NOT_READY';
    if(row.call_id){state='BUSY';reason='Call in progress'}
    else if(!reason&&row.eligible){
      const [online,campaigns]=await Promise.all([presence(row),presence(row,true)]);
      const matches=online?.filter(x=>x.user===remote);
      const native=campaigns?.filter(c=>c.campaign_id===campaign);
      if(!native||native.length!==1)reason='Native campaign not verified';
      else if(native[0].active!=='Y')reason='Native campaign inactive';
      else if(!online)reason='Native presence unavailable';
      else if(matches?.length!==1)reason=matches?.length?'Duplicate native sessions':row.block_inactive?'Native block last synced inactive. User not logged in':'Native user not logged in';
      else {
        const live=matches[0];
        if(live.campaign_id!==campaign)reason='Native session on another campaign';
        else if((live.conf_exten??live.session_id)!==row.external_extension)reason='Native session extension mismatch';
        else if(live.status==='READY')state='READY';
        else if(['INCALL','QUEUE'].includes(live.status)){state='BUSY';reason='Native call in progress'}
        else reason='Native status '+(live.status||'unknown');
      }
    }
    const mapping=row.mapping==="Mapped · block inactive"&&(state==="READY"||state==="BUSY")?"Mapped":row.mapping;
    return {id,name,avatar,voice,connection,dialer,remote,destination,campaign,keyed,state,reason,
      configured:row.configured,mapping,callId:row.call_id,startedAt:row.started_at};
  }));
}
