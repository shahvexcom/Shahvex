'use strict';
const {settingsFor}=require('../sip-config.cjs');
const {officeRequest}=require('./native-office.cjs');
const {readRoster}=require('./native-roster.cjs');

async function manage(pool,owner,{connection,action,ids=[],campaign='',remote=''},service=null) {
 if(!connection||!['sync','assign','enable','disable','map'].includes(action)||!Array.isArray(ids)||ids.length>1000||
    ids.some(id=>typeof id!=='string')||typeof campaign!=='string'||(action!=='sync'&&!ids.length))throw Error('Invalid selection');
 const tx=await pool.connect();
 try{
  await tx.query('begin');
  const q=async(sql,...args)=>(await tx.query(sql,args)).rows;
  if(!(await q("select id from voip_connections where owner_id=$1 and id=$2 and deleted_at is null and ($3 or (enabled and status='CONNECTED')) for update",owner,connection,action==='disable')).length)throw Error('Unavailable');

  const selected=await q(`select a.id from agents a join voip_agent_assignments b on b.agent_id=a.id
    where b.owner_id=$1 and b.connection_id=$2 and b.direction='INBOUND' and a.deleted_at is null
    and ($3 or a.id=any($4)) order by a.id for update of a,b`,owner,connection,action==='sync',ids);
  if(action!=='sync'&&selected.length!==ids.length)throw Error('Invalid selection');
  ids=selected.map(x=>x.id);
  if(action==='disable'||action==='enable'){
   const enable=action==='enable';
   const scope=enable?await settingsFor(tx,connection,owner):null;
   const client=enable?await officeRequest(tx,scope):null;
   const result=await require('./availability.cjs').setAvailability(tx,owner,connection,ids,enable,scope,client,service);
   await tx.query('commit');
   return result;
  }
  const scope=await settingsFor(tx,connection,owner);
  if((await q('select 1 from sip_campaign_call_leases where agent_id=any($1)',ids)).length)throw Error('Busy');
  if(!scope.settings)throw Error('Configure SIP first');
  const client=await officeRequest(tx,scope);
  if(action==='map'){
   if(ids.length!==1||!/^\d{2,9}$/.test(remote))throw Error('Invalid mapping');
   const inventory=await readRoster(client,scope.settings);
   if(!inventory.some(x=>x.remote===remote&&x.inactive&&x.campaign))throw Error('No dedicated inactive slot');
   const updated=await q('update sip_disabled_reservations set remote_agent=$1 where connection_id=$2 and agent_id=$3 returning agent_id',remote,connection,ids[0]);
   if(!updated.length){
    await tx.query("select pg_advisory_xact_lock(hashtext('sip-reservation'))");
    const created=await q(`insert into sip_disabled_reservations(connection_id,agent_id,campaign_id,remote_agent,destination,reservation)
      select $1,ca.agent_id,ca.campaign_id,$2,$3,slot::text from campaign_agent_assignments ca cross join generate_series(9100,9199) slot
      where ca.agent_id=$4 and ca.owner_id=$5 and not exists(select 1 from sip_disabled_reservations where reservation=slot::text)
      order by slot limit 1 returning agent_id`,connection,remote,scope.settings.destination,ids[0],owner);
    if(!created.length)throw Error('No available reservation');
   }
   await q('update campaign_agent_assignments set enabled=false where agent_id=$1',ids[0]);
  }
  const mapped=await q('select s.agent_id,s.remote_agent from sip_disabled_reservations s join voip_agent_assignments b using(agent_id,connection_id) where s.connection_id=$1 and b.owner_id=$2',connection,owner);
  if(action==='assign'&&campaign){
   if(!(await q('select id from campaign_definitions where connection_id=$1 and owner_id=$2 and external_campaign_id=$3 and deleted_at is null for update',connection,owner,campaign)).length)throw Error('Invalid campaign');
   if(action==='disable'||action==='enable'){
   const enable=action==='enable';
   const scope=enable?await settingsFor(tx,connection,owner):null;
   const client=enable?await officeRequest(tx,scope):null;
   const result=await require('./availability.cjs').setAvailability(tx,owner,connection,ids,enable,scope,client,service);
   await tx.query('commit');
   return result;
  }
  const scope=await settingsFor(tx,connection,owner);
  if((await q('select 1 from sip_campaign_call_leases where agent_id=any($1)',mapped.map(m=>m.agent_id))).length)throw Error('Active block');
   const changes=new Map(mapped.filter(m=>ids.includes(m.agent_id)).map(m=>[m.remote_agent,campaign]));
   await require('./blocks.cjs').adjust(client,scope.settings,changes,new Set(mapped.map(m=>m.remote_agent)));
  }
  const native=action==='disable'?null:await readRoster(client,scope.settings,mapped.map(m=>m.remote_agent));
  if(native){
   await q(`insert into office_native_users select $1,remote,active,campaign,inactive,now()
     from jsonb_to_recordset($2) as x(remote text,active boolean,campaign text,inactive boolean)
     on conflict(connection_id,remote_agent) do update set active=excluded.active,native_campaign=excluded.native_campaign,
      block_inactive=excluded.block_inactive,checked_at=now()`,connection,JSON.stringify(native));
  }
  if(action==='assign'){
   const [d]=await q('select id from campaign_definitions where connection_id=$1 and owner_id=$2 and external_campaign_id=$3 and deleted_at is null for update',connection,owner,campaign);
   if(campaign&&!d)throw Error('Unknown campaign');
   await q("update voip_agent_assignments set campaign_id=$1,updated_at=now() where agent_id=any($2) and connection_id=$3",campaign,ids,connection);
   await q("delete from campaign_agent_assignments where agent_id=any($1) and owner_id=$2",ids,owner);
   if(d){
    await q('insert into campaign_agent_assignments(agent_id,owner_id,campaign_id,enabled,updated_at) select unnest($1::text[]),$2,$3,false,now()',ids,owner,d.id);
    await q('update sip_disabled_reservations set campaign_id=$1 where agent_id=any($2) and connection_id=$3',d.id,ids,connection);
   }
  }
  await q('update sip_verified_campaign_routes set revoked_at=now() where connection_id=$1 and agent_id=any($2) and revoked_at is null',connection,ids);
  if(native){
   await q(`insert into sip_verified_campaign_routes(agent_id,campaign_id,connection_id,destination,remote_agent,reservation,evidence)
    select s.agent_id,s.campaign_id,s.connection_id,s.destination,s.remote_agent,s.reservation,'VICIdial user and remote block readback'
    from sip_disabled_reservations s join office_native_users n using(connection_id,remote_agent)
    join campaign_agent_assignments ca using(agent_id,campaign_id)
    join campaign_definitions d on d.id=s.campaign_id and d.connection_id=s.connection_id and d.deleted_at is null
    join voip_agent_assignments b on b.connection_id=s.connection_id and b.agent_id=s.agent_id and b.campaign_id=d.external_campaign_id
    where s.connection_id=$1 and s.agent_id=any($2) and n.active and n.native_campaign=d.external_campaign_id
    on conflict(agent_id,campaign_id) do update set verified_at=now(),revoked_at=null,evidence=excluded.evidence,
    remote_agent=excluded.remote_agent,reservation=excluded.reservation,destination=excluded.destination`,connection,ids);
  }
  await tx.query('commit');
 }catch(e){await tx.query('rollback');throw e}finally{tx.release()}
}
module.exports={manage};
