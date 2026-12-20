import { dialerReplyProvider } from "@/gateway/dialer-reply-provider.cjs";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "@/lib/database";
import { groqConsoleAdmin } from "@/lib/groq-console";
import { isSameRequestOrigin } from "@/lib/request-origin";
import { callingProfile, integrations, scriptSource } from "@/lib/calling-management";
import { publishCanonicalScript } from "@/lib/canonical-calling-script";
import { callingManagementSchema } from "@/lib/calling-management-schema";

const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
const uuid=z.string().uuid();
const changes=z.discriminatedUnion("action",[
  z.strictObject({action:z.literal("profile"),id:uuid.optional(),revision:uuid.optional(),profile:callingProfile}),
  z.strictObject({action:z.literal("assign-profile"),id:uuid,revision:uuid,campaignId:uuid.or(z.literal(""))}),
  z.strictObject({action:z.literal("save-draft"),campaignId:uuid,revision:uuid.nullable(),source:scriptSource}),
  z.strictObject({action:z.literal("publish"),campaignId:uuid,revision:uuid}),
  z.strictObject({action:z.literal("restore-draft"),campaignId:uuid,revision:uuid,version:uuid}),
]);
let schema:Promise<unknown>|undefined;
async function store() {
  const pool=await db({ensureSchema:false});
  schema ??= pool.query(callingManagementSchema).catch(error=>{schema=undefined;throw error;});
  await schema;
  return pool;
}

export async function GET(request:Request) {
  const admin=await groqConsoleAdmin();
  if(!admin?.superAdmin) return json({error:"Administrator access required."},403);
  try {
    const pool=await db({ensureSchema:false});
    const installed=(await pool.query("SELECT to_regclass('calling_profiles') IS NOT NULL installed")).rows[0]?.installed;
    const campaignId=new URL(request.url).searchParams.get("campaign");
    if(campaignId) {
      if(!uuid.safeParse(campaignId).success) return json({error:"Invalid campaign."},400);
      const campaign=(await pool.query(installed ? `SELECT d.script,w.revision,w.draft,w.published_revision
        FROM campaign_definitions d LEFT JOIN calling_script_workspaces w ON w.campaign_id=d.id
        WHERE d.id=$1 AND d.owner_id=$2 AND d.deleted_at IS NULL` :
        "SELECT script,NULL AS revision FROM campaign_definitions WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL",[campaignId,admin.id])).rows[0];
      if(!campaign) return json({error:"Campaign not found."},404);
      const {rows:versions}=installed ? await pool.query("SELECT id,created_at FROM calling_script_versions WHERE campaign_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100",[campaignId]) : {rows:[]};
      return json({workspace:campaign,versions});
    }
    const [profiles,connections,campaigns,linked]=await Promise.all([
      installed ? pool.query("SELECT id,revision,config FROM calling_profiles WHERE owner_id=$1 ORDER BY config->>'name',id",[admin.id]) : {rows:[]},
      pool.query("SELECT id,name FROM voip_connections WHERE owner_id=$1 AND deleted_at IS NULL ORDER BY name",[admin.id]),
      pool.query("SELECT id,name,connection_id,external_campaign_id FROM campaign_definitions WHERE owner_id=$1 AND deleted_at IS NULL ORDER BY name,id",[admin.id]),
      pool.query(`SELECT a.id,a.name,a.avatar_url portrait,d.id campaign_id,
        a.reply_provider, ${process.env.SHAHVEX_OFFICE_SIP_CEREBRAS==='1' ? `EXISTS(SELECT 1 FROM sip_verified_campaign_routes sr
          WHERE v.connection_id='20e610c4-2df2-411c-8405-bcf23baebf05'
            AND sr.connection_id=v.connection_id AND sr.agent_id=a.id AND sr.campaign_id=d.id
            AND sr.revoked_at IS NULL AND sr.evidence LIKE 'office-sip-cerebras:cutover:%')` : 'FALSE'} office_cerebras
        FROM agents a JOIN voip_agent_assignments v ON v.agent_id=a.id AND v.owner_id=$1
        LEFT JOIN campaign_agent_assignments x ON x.agent_id=a.id AND x.owner_id=$1
        LEFT JOIN campaign_definitions d ON d.id=x.campaign_id AND d.deleted_at IS NULL
        WHERE a.deleted_at IS NULL AND a.role='AGENT' ORDER BY a.name`,[admin.id]),
    ]);
    return json({profiles:profiles.rows,connections:connections.rows,campaigns:campaigns.rows,linked:linked.rows.map(({reply_provider,office_cerebras,...row})=>({...row,integration:office_cerebras?"sip-cerebras":dialerReplyProvider("vici-inventory",row.id,reply_provider)==="groq"?"audiosocket-groq":"audiosocket-ollama"}))});
  } catch {return json({error:"Calling management could not be loaded."},503);}
}

export async function POST(request:Request) {
  const admin=await groqConsoleAdmin();
  if(!admin?.superAdmin || !isSameRequestOrigin(request)) return json({error:"Administrator access required."},403);
  if(Number(request.headers.get("content-length"))>1100000) return json({error:"Request is too large."},413);
  const reader=request.body?.getReader();
  if(!reader) return json({error:"Invalid request."},400);
  const decoder=new TextDecoder();
  let text="",bytes=0;
  for(;;) {
    const chunk=await reader.read();
    if(chunk.done) break;
    bytes+=chunk.value.length;
    if(bytes>1100000) {await reader.cancel();return json({error:"Request is too large."},413);}
    text+=decoder.decode(chunk.value,{stream:true});
  }
  let input:unknown;
  try {input=JSON.parse(text+decoder.decode());} catch {return json({error:"Invalid request."},400);}
  const parsed=changes.safeParse(input);
  if(!parsed.success) return json({error:parsed.error.issues[0]?.message ?? "Invalid request."},400);
  const change=parsed.data;
  const tx=await store().then(pool=>pool.connect()).catch(()=>null);
  if(!tx) return json({error:"Calling management storage could not be opened."},503);
  const abort=async(message:string,status=409)=>{await tx.query("ROLLBACK");return json({error:message},status);};
  const audit=(subject:string,before:unknown,after:unknown)=>tx.query(
    "INSERT INTO calling_management_audit(id,actor,subject,action,before_state,after_state) VALUES($1,$2,$3,$4,$5,$6)",
    [randomUUID(),admin.id,subject,change.action,before?JSON.stringify(before):null,JSON.stringify(after)]);
  try {
    await tx.query("BEGIN");
    const revision=randomUUID();
    if(change.action==="profile" || change.action==="assign-profile") {
      const id=change.id || randomUUID();
      const old=(await tx.query("SELECT revision,config FROM calling_profiles WHERE id=$1 AND owner_id=$2 FOR UPDATE",[id,admin.id])).rows[0];
      if(change.id && (!old || old.revision!==change.revision)) return await abort("Profile changed. Reload it before saving.");
      const profile=callingProfile.parse(change.action==="profile"?change.profile:{...old.config,campaignId:change.campaignId});
      const connection=(await tx.query(`SELECT live_config FROM voip_connections WHERE id=$1 AND owner_id=$2
        AND deleted_at IS NULL FOR SHARE`,[profile.connectionId,admin.id])).rows[0];
      if(!connection) return await abort("Select an authorized dialer connection.",404);
      if(profile.campaignId && !(await tx.query(`SELECT 1 FROM campaign_definitions WHERE id=$1 AND owner_id=$2
        AND connection_id=$3 AND deleted_at IS NULL FOR SHARE`,[profile.campaignId,admin.id,profile.connectionId])).rowCount)
        return await abort("The campaign belongs to another connection or was removed.");
      const routes=Array.isArray(connection.live_config?.directAudioLines)?connection.live_config.directAudioLines:[];
      if(routes.some((route:{remoteUser?:string;prefix?:string})=>route.remoteUser?.toLowerCase()===profile.remoteAgent ||
        (integrations[profile.integration].transport==="AudioSocket" && route.prefix?.toUpperCase()===profile.extension)))
        return await abort("An existing dialer route reserves that extension or Remote Agent ID.");
      await tx.query(`INSERT INTO calling_profiles(id,owner_id,connection_id,campaign_id,integration,extension,remote_agent,config,revision)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT(id) DO UPDATE SET connection_id=EXCLUDED.connection_id,campaign_id=EXCLUDED.campaign_id,
        integration=EXCLUDED.integration,extension=EXCLUDED.extension,remote_agent=EXCLUDED.remote_agent,
        config=EXCLUDED.config,revision=EXCLUDED.revision,updated_at=now() WHERE calling_profiles.owner_id=EXCLUDED.owner_id`,
        [id,admin.id,profile.connectionId,profile.campaignId || null,profile.integration,profile.extension,profile.remoteAgent,JSON.stringify(profile),revision]);
      await audit(id,old?.config,profile);
      await tx.query("COMMIT");
      return json({id,revision,state:"CONFIGURATION_PENDING"});
    }
    const campaign=(await tx.query("SELECT id,script,connection_id,external_campaign_id FROM campaign_definitions WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL FOR UPDATE",[change.campaignId,admin.id])).rows[0];
    if(!campaign) return await abort("Campaign not found.",404);
    const old=(await tx.query("SELECT * FROM calling_script_workspaces WHERE campaign_id=$1",[campaign.id])).rows[0];
    if((old?.revision ?? null)!==change.revision) return await abort("Script changed. Reload it before saving.");
    let draft=change.action==="save-draft"?change.source:old?.draft;
    let published=old?.published_revision ?? null;
    if(change.action==="restore-draft"){
      const version=(await tx.query("SELECT source FROM calling_script_versions WHERE campaign_id=$1 AND id=$2",[campaign.id,change.version])).rows[0];
      if(!version) return await abort("Version not found.",404);
      draft=version.source;
    }
    if(change.action==="publish"){
      if(!scriptSource.safeParse(draft).success) return await abort("Save a valid draft first.");
      published=revision;
      if(process.env.SHAHVEX_CANONICAL_CALLING_PUBLICATION==="1") {
        const active=await tx.query<{revision:string}>("SELECT revision FROM canonical_calling_publications WHERE campaign_id=$1",[campaign.id]);
        await publishCanonicalScript(tx,{connection:campaign.connection_id,campaign:campaign.external_campaign_id,
          actor:admin.id,expectedRevision:active.rows[0]?.revision ?? null,source:draft});
      }
      await tx.query("INSERT INTO calling_script_versions(id,campaign_id,source,actor) VALUES($1,$2,$3,$4)",[published,campaign.id,draft,admin.id]);
    }
    await tx.query(`INSERT INTO calling_script_workspaces(campaign_id,revision,draft,published_revision) VALUES($1,$2,$3,$4)
      ON CONFLICT(campaign_id) DO UPDATE SET revision=EXCLUDED.revision,draft=EXCLUDED.draft,published_revision=EXCLUDED.published_revision`,[campaign.id,revision,draft,published]);
    await audit(campaign.id,old && {revision:old.revision,published:old.published_revision},{revision,published});
    await tx.query("COMMIT");
    return json({revision,published});
  } catch(error) {
    await tx.query("ROLLBACK");
    return (error as {code?:string}).code==="23505"?json({error:"That extension or Remote Agent ID is already reserved on this dialer."},409):
      json({error:"The change could not be saved."},503);
  } finally {tx.release();}
}
