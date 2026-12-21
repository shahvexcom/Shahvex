import {groqConsoleAdmin} from "@/lib/groq-console";
import {db} from "@/lib/database";
import {isSameRequestOrigin} from "@/lib/request-origin";
import {settingsFor,validate,generate} from "@/qaiser-gateway/sip-config.cjs";
import {officeRequest} from "@/qaiser-gateway/office/native-office.cjs";
import {inboundGroups,readRoster} from "@/qaiser-gateway/office/native-roster.cjs";

const denied=()=>Response.json({error:"SIP administrator access required"},{status:403});
export async function GET(request:Request){
 const actor=await groqConsoleAdmin();
 if(!actor?.superAdmin)return denied();
 try{
  const connection=new URL(request.url).searchParams.get("connection");
  const scope=await settingsFor(await db({ensureSchema:false}),connection,actor.id);
  return Response.json({settings:scope.settings,verified:!!scope.verifiedAt,template:scope.settings&&generate(scope.settings)});
 }catch{return Response.json({error:"Verify this VICIdial connection before configuring SIP."},{status:409})}
}
export async function POST(request:Request){
 const actor=await groqConsoleAdmin();
 if(!actor?.superAdmin||!isSameRequestOrigin(request))return denied();
 try{
  const {connection,settings}=await request.json();
  const input=validate(settings);
  if(!/^\d{4}$/.test(settings.destination))return Response.json({error:"This gateway requires a four-digit SIP destination."},{status:400});
  const pool=await db({ensureSchema:false});
  const scope=await settingsFor(pool,connection,actor.id);
  const client=await officeRequest(pool,scope);
  const [groups,users]=await Promise.all([inboundGroups(client),readRoster(client,input)]);
  const saved=await pool.query(`insert into sip_connection_settings(connection_id,origin,settings)
   select id,$1,$2::jsonb from voip_connections where id=$3 and owner_id=$4 and enabled and deleted_at is null and status='CONNECTED'
   and not exists(select 1 from sip_campaign_call_leases l join voip_agent_assignments b using(agent_id) where b.connection_id=$3)
   on conflict(connection_id) do update set settings=excluded.settings,updated_at=now(),
    verified_at=case when sip_connection_settings.settings=excluded.settings then sip_connection_settings.verified_at end
   returning verified_at`,[scope.origin,input,connection,actor.id]);
  if(!saved.rowCount)throw Error();
  return Response.json({template:generate(input),verified:!!saved.rows[0].verified_at,groups,users:users.length});
 }catch{return Response.json({error:"Check SIP addresses, unique destination, active calls and native API permissions."},{status:409})}
}
