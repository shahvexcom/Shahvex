'use strict';
const {decryptCredential}=require('../../gateway/credential-decryption.cjs');
const {validateScript}=require('../../gateway/script-budget.cjs');

function usableKey(values){
 return (values||[]).some(value=>{
  try{return /^[!-~]{8,2000}$/.test(decryptCredential(value,process.env.CREDENTIAL_ENCRYPTION_KEY||process.env.AUTH_SECRET))}
  catch{return false}
 });
}

function prerequisites(row){
 if(!row.remote)return 'No native user or remote-agent slot assigned';
 if(!row.active)return 'Native user missing or inactive';
 if(!row.campaign||!row.assigned)return 'No matching campaign assignment';
 if(row.native_campaign!==row.campaign)return 'Native remote-agent block does not match the assigned campaign';
 if(!row.mapped)return 'Native route unverified. Sync native users';
 if(!row.approved)return 'Profile not approved';
 if(!row.connected)return 'VICIdial connection unavailable';
 if(!row.campaign_enabled)return 'Campaign disabled';
 if(!row.script?.trim())return 'Campaign script missing';
 try{validateScript(row.script)}catch{return 'Invalid campaign script'}
 if(!row.keyed)return 'Missing or unreadable Cerebras credential';
 return '';
}

async function setAvailability(tx,owner,connection,ids,enable,scope,client,service){
 const query=async(sql,...args)=>(await tx.query(sql,args)).rows;
 const rows=await query(`select a.id,a.name,s.remote_agent remote,d.external_campaign_id campaign,
  d.enabled campaign_enabled,d.script,a.status='APPROVED' approved,v.status='CONNECTED' connected,
  ca.campaign_id=d.id and s.campaign_id=d.id assigned,ca.enabled configured,
  s.destination=b.routing_destination and s.destination=cfg.settings->>'destination' mapped,
  array(select k.secret_ciphertext from sip_cerebras_key_assignments l join sip_cerebras_keys k on k.id=l.key_id
   where l.connection_id=v.id and l.runtime_agent_id=a.id) credentials
  from agents a join voip_agent_assignments b on b.agent_id=a.id
  join voip_connections v on v.id=b.connection_id and v.owner_id=b.owner_id
  left join sip_connection_settings cfg on cfg.connection_id=v.id
  left join sip_disabled_reservations s on s.agent_id=a.id and s.connection_id=v.id
  left join campaign_definitions d on d.connection_id=v.id and d.external_campaign_id=b.campaign_id and d.owner_id=v.owner_id and d.deleted_at is null
  left join campaign_agent_assignments ca on ca.owner_id=b.owner_id and ca.agent_id=b.agent_id
  where a.id=any($1) and b.owner_id=$2 and v.id=$3 and b.direction='INBOUND'`,ids,owner,connection);
 const skipped=[],eligible=[];
 if(enable){
  const {readRoster,campaigns}=require('./native-roster.cjs');
  const [native,list]=await Promise.all([readRoster(client,scope.settings,rows.map(r=>r.remote).filter(Boolean)),campaigns(client)]);
  const users=new Map(native.map(n=>[n.remote,n]));
  await query(`insert into office_native_users select $1,remote,active,campaign,inactive,now()
    from jsonb_to_recordset($2) as x(remote text,active boolean,campaign text,inactive boolean)
    on conflict(connection_id,remote_agent) do update set active=excluded.active,native_campaign=excluded.native_campaign,
    block_inactive=excluded.block_inactive,checked_at=now()`,connection,JSON.stringify(native));
  for(const row of rows){
   const user=users.get(row.remote);
   const reason=prerequisites({...row,keyed:usableKey(row.credentials),active:user?.active,native_campaign:user?.campaign})||
    (list.filter(c=>c.campaign_id===row.campaign).length!==1?'Campaign missing on VICIdial':'')||
    (!service?.healthy?'AI media service unavailable':!service.profiles.some(p=>p.id===row.id&&p.connection===connection&&p.remoteAgent===row.remote&&p.campaignId===row.campaign)?'Worker mapping unavailable':'');
   if(reason)skipped.push({id:row.id,name:row.name,reason});
   else eligible.push(row.id);
  }
  await query(`insert into sip_verified_campaign_routes(agent_id,campaign_id,connection_id,destination,remote_agent,reservation,evidence)
   select s.agent_id,s.campaign_id,s.connection_id,s.destination,s.remote_agent,s.reservation,'Native user and block verified'
   from sip_disabled_reservations s where s.agent_id=any($1) and s.connection_id=$2
   on conflict(agent_id,campaign_id) do update set verified_at=now(),revoked_at=null,evidence=excluded.evidence,
   remote_agent=excluded.remote_agent,destination=excluded.destination,reservation=excluded.reservation`,eligible,connection);
 }
 const changed=await query(`update campaign_agent_assignments ca set enabled=$1,updated_at=now()
  from campaign_definitions d where d.id=ca.campaign_id and d.connection_id=$2 and ca.owner_id=$3
   and ca.agent_id=any($4) and ca.enabled is distinct from $1 returning ca.agent_id`,enable,connection,owner,enable?eligible:ids);
 return {changed:changed.length,skipped};
}
module.exports={setAvailability,prerequisites,usableKey};
