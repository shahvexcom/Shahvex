import officeInventory from "../qaiser-gateway/office/inventory.json";
import { sipPilot } from "./verified-sip-campaign";
import { nonEmptyScriptText, scriptCharacterCount } from "./script-length";
import { isSameRequestOrigin } from "./request-origin";
import { saveAgentCampaign } from "./agent-campaign-assignment";
import { missingVicidialSetup } from "./vicidial-config";
import { extractCampaignScript } from "./campaign-script-extraction";
import { randomUUID,createHash } from "node:crypto";
import { z } from "zod";
import { db } from "./database";
import { principal,controllerAgentSQL } from "./voip-controller";
import { campaignSettings,campaignCallControls,parseVicidialTable,CAMPAIGN_SCRIPT_MAX_LENGTH,CAMPAIGN_AI_EXTRACTION_MAX_LENGTH,ENABLED_CAMPAIGN_SCRIPT_MAX_LENGTH,readCampaignSections } from "./campaign-config";
import { decryptCredential, encryptCredential } from "./credential-crypto";
import { vicidialRequest } from "./vicidial";

type Portal='admin'|'bpo';
const reply=(v:unknown,status=200)=>Response.json(v,{status,headers:{'cache-control':'no-store'}});
const uuid=z.string().uuid();
const category=z.object({action:z.literal('save-category'),id:uuid.optional(),name:z.string().trim().min(1).max(80),description:z.string().max(3000).default('')});
const campaignScript=nonEmptyScriptText;
const preparedScript=z.object({owner:z.string(),hash:z.string(),expires:z.number(),settings:campaignSettings}).strict();
const scriptError=`Enter a campaign script between 1 and ${CAMPAIGN_SCRIPT_MAX_LENGTH.toLocaleString('en-US')} characters.`;
const scriptHash=(script:string)=>createHash('sha256').update(script).digest('hex');
const definition=z.object({action:z.literal('save-campaign'),id:uuid.optional(),name:z.string().trim().min(1).max(100),categoryId:uuid.nullable().default(null),connectionId:uuid,externalId:z.string().regex(/^[\w-]{2,80}$/),enabled:z.boolean(),script:campaignScript,extractionToken:z.string().max(350_000).optional(),transferInGroup:z.string().trim().regex(/^[\w-]{0,80}$/).default(''),transferGroups:z.array(z.string().trim().regex(/^[\w-]{2,80}$/)).max(20).optional(),settings:campaignSettings.optional(),callControls:campaignCallControls.optional(),agentIds:z.array(z.string().min(1).max(100)).max(1000).optional()});
const assignments=z.object({action:z.enum(['assign','unassign']),campaignId:uuid,agentIds:z.array(z.string().min(1).max(100)).min(1).max(1000),expectedAssignments:z.record(z.string(),uuid.nullable()).optional()});
const control=z.object({action:z.enum(['validate','start','pause','stop','start-intake','pause-intake','stop-intake']),campaignId:uuid});
const sync=z.object({action:z.enum(['sync-campaigns','disconnect']),connectionId:uuid});

export async function getCampaigns(_request:Request,portal:Portal){
 const owner=await principal(portal);if(!owner)return reply({error:'Campaign management is not authorized'},403);
 const pool=await db();
 const selected=new URL(_request.url).searchParams.get('connectionId');
 const dynamic=portal==='admin' && process.env.SHAHVEX_SIP_DYNAMIC_ASSIGNMENTS==='1';
 const excludeSip=(id:string)=>dynamic?`AND NOT EXISTS (SELECT 1 FROM sip_verified_campaign_routes sr WHERE sr.agent_id=${id})`:'';
 const [categories,campaigns,agents,connections]=await Promise.all([
  pool.query('SELECT id,name,description FROM campaign_categories WHERE owner_id=$1 ORDER BY name',[owner]),
  pool.query(`SELECT d.*,EXISTS(SELECT 1 FROM sip_connection_settings cfg WHERE cfg.connection_id=d.connection_id) sip_managed,CASE WHEN c.deleted_at IS NULL THEN c.name ELSE c.name||' (deleted)' END connection_name,k.name category_name,
   (SELECT COUNT(*)::int FROM campaign_agent_assignments x JOIN agents member ON member.id=x.agent_id AND member.deleted_at IS NULL WHERE x.campaign_id=d.id) total_agents,
   (SELECT COUNT(*)::int FROM campaign_agent_assignments x JOIN agents member ON member.id=x.agent_id AND member.deleted_at IS NULL
    JOIN voip_agent_assignments va ON va.agent_id=member.id AND va.connection_id=d.connection_id AND va.campaign_id=d.external_campaign_id
    WHERE x.campaign_id=d.id AND NOT(d.id=$2 AND member.id=ANY($3::text[])) AND member.status='APPROVED' AND COALESCE(member.local_voice_id,'')<>'' AND c.enabled AND c.status='CONNECTED' AND c.media_verified_at IS NOT NULL
    ${excludeSip('member.id')} AND BTRIM(d.script)<>'' AND (SELECT COUNT(*) FROM agent_calls ac WHERE ac.agent_id=member.id AND ac.created_at>=date_trunc('day',NOW()))<member.daily_call_limit
    AND NOT EXISTS(SELECT 1 FROM agent_calls ac WHERE ac.agent_id=member.id AND ac.status IN ('INITIATED','RINGING','ANSWERED'))
    AND NOT EXISTS(SELECT 1 FROM ai_agent_runtime_states rs WHERE rs.agent_id=member.id AND rs.call_id IS NOT NULL)
    AND (COALESCE(c.live_config->>'directAudioMode','false')<>'true' OR EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(c.live_config->'directAudioLines','[]'::jsonb)) line WHERE line->>'agentId'=member.id))) ready_agents,
   (SELECT COUNT(*)::int FROM ai_agent_runtime_states r JOIN campaign_agent_assignments x ON x.agent_id=r.agent_id AND x.campaign_id=d.id AND x.enabled
    JOIN agents member ON member.id=r.agent_id AND member.deleted_at IS NULL AND member.status='APPROVED'
    JOIN vicidial_pool_agents q ON q.agent_id=r.agent_id AND q.ready WHERE r.campaign_id=d.id AND NOT(d.id=$2 AND member.id=ANY($3::text[])) ${excludeSip('member.id')} AND r.state='READY' AND r.call_id IS NULL) intake_agents,
   (SELECT COUNT(*)::int FROM ai_agent_runtime_states r WHERE r.campaign_id=d.id AND NOT(d.id=$2 AND r.agent_id=ANY($3::text[])) ${excludeSip('r.agent_id')} AND r.state IN ('BUSY','RESERVED','TRANSFERRING')) busy_agents
   FROM campaign_definitions d JOIN voip_connections c ON c.id=d.connection_id AND c.owner_id=d.owner_id AND c.deleted_at IS NULL LEFT JOIN campaign_categories k ON k.id=d.category_id AND k.owner_id=d.owner_id WHERE d.owner_id=$1 AND d.deleted_at IS NULL AND ($4::text IS NULL OR d.connection_id::text=$4) ORDER BY d.name`,[owner,officeInventory.campaignDefinitionId,officeInventory.agents.map(a=>a.id),selected]),
  pool.query(`SELECT a.id,a.name,a.local_voice_id,a.language,p.category_id preferred_category_id,p.external_campaign_id preferred_campaign_id,x.campaign_id,x.enabled,r.state runtime_state,r.last_seen_at,r.last_error,
   r.call_id,coalesce((SELECT COUNT(*) FROM agent_calls ac WHERE ac.agent_id=a.id AND ac.status='COMPLETED'),0)::int completed_calls,
   coalesce((SELECT COUNT(*) FROM agent_calls ac WHERE ac.agent_id=a.id AND ac.transfer_status='ANSWERED'),0)::int completed_transfers
   FROM agents a LEFT JOIN agent_campaign_preferences p ON p.agent_id=a.id AND p.owner_id=$1 LEFT JOIN campaign_agent_assignments x ON x.agent_id=a.id LEFT JOIN ai_agent_runtime_states r ON r.agent_id=a.id
   WHERE a.role='AGENT' AND a.deleted_at IS NULL
   AND ($2::text IS NULL OR NOT EXISTS(SELECT 1 FROM voip_agent_assignments va WHERE va.agent_id=a.id AND va.connection_id::text<>$2))
   AND ${portal==='admin'?controllerAgentSQL:'EXISTS(SELECT 1 FROM bpo_created_agents b WHERE b.agent_id=a.id AND b.bpo_id=$1)'} ORDER BY a.name`,[owner,selected]),
  pool.query('SELECT id,name,enabled,status,api_version,asterisk_version,media_verified_at,last_sync_at,last_sync_error,last_heartbeat_at,last_human_event_at FROM voip_connections WHERE owner_id=$1 AND deleted_at IS NULL AND ($2::text IS NULL OR id::text=$2) ORDER BY name',[owner,selected]),
 ]);
 if(selected!==null){
  const visible=new Set(campaigns.rows.map(c=>c.id));
  agents.rows=agents.rows.filter(a=>!a.campaign_id||visible.has(a.campaign_id));
 }
 if(!dynamic)return reply({categories:categories.rows,campaigns:campaigns.rows,agents:agents.rows,connections:connections.rows});
 const {routesForAssignment,sipIdentities}=await import('../gateway/sip-campaign-assignment.cjs');
 const ids=agents.rows.map(agent=>agent.id);
 const [routes,identities]=await Promise.all([routesForAssignment(pool,owner,ids),sipIdentities(pool,ids)]);
 if(selected!==null){
  const elsewhere=new Set(routes.filter((r:{connection_id:string})=>r.connection_id!==selected).map((r:{agent_id:string})=>r.agent_id));
  agents.rows=agents.rows.filter(a=>!elsewhere.has(a.id));
 }
 const byAgent=new Map<string,string[]>();
 for(const route of routes)if(selected===null||route.connection_id===selected)byAgent.set(route.agent_id,[...(byAgent.get(route.agent_id)??[]),route.campaign_id]);
 const officeCerebras=new Set<string>(routes.filter((route:{connection_id:string;evidence?:string})=>route.connection_id===officeInventory.connection &&
   route.evidence?.startsWith('office-sip-cerebras:cutover:')).map((route:{agent_id:string})=>route.agent_id));
 const names=new Map(campaigns.rows.map(campaign=>[campaign.id,campaign.name]));
 return reply({categories:categories.rows,campaigns:campaigns.rows,connections:connections.rows,dynamicSipAssignments:true,
  agents:agents.rows.map(agent=>({...agent,sip_provider:officeCerebras.has(agent.id)?"Cerebras":undefined,sip_campaigns:identities.has(agent.id)?byAgent.get(agent.id)??[]:undefined,campaign_name:names.get(agent.campaign_id)}))});
}

export async function postCampaigns(request:Request,portal:Portal){
 const owner=await principal(portal);if(!owner)return reply({error:'Campaign management is not authorized'},403);
 if(!isSameRequestOrigin(request))return reply({error:'Same-origin request required'},403);
 if(request.headers.get('content-type')?.startsWith('multipart/form-data')){
  const {readCampaignScriptFile,CAMPAIGN_FILE_MAX_BYTES}=await import('./campaign-script-upload');
  if(Number(request.headers.get('content-length'))>CAMPAIGN_FILE_MAX_BYTES+16384)return reply({error:'Choose a file up to 4 MB.'},413);
  try{
   const file=(await request.formData()).get('scriptFile');
   if(!(file instanceof File))return reply({error:'Choose a campaign script file.'},400);
   return reply({script:await readCampaignScriptFile(file)});
  }catch(error){
   const message=error instanceof Error?error.message:'';
   return reply({error:/^(Choose|No readable|The extracted script)/.test(message)?message:'The file could not be read. Check the file or paste the script text.'},400);
  }
 }
 const raw=await request.text();if(Buffer.byteLength(raw)>3_900_000)return reply({error:'Request too large'},413);
 let value;
 try{value=JSON.parse(raw);}catch{return reply({error:'Invalid request'},400);}
 if(!value||typeof value!=='object')return reply({error:'Invalid request'},400);
 if(value.action==='prepare-script'){
  const parsed=campaignScript.safeParse(value.script);
  if(!parsed.success)return reply({error:scriptError},400);
  try{
   const settings=await extractCampaignScript(owner,parsed.data,request.signal);
   const extractionToken=parsed.data.length<=CAMPAIGN_AI_EXTRACTION_MAX_LENGTH&&!readCampaignSections(parsed.data)
    ? encryptCredential(JSON.stringify({owner,hash:scriptHash(parsed.data),expires:Date.now()+3_600_000,settings}))
    : undefined;
   return reply({settings,extractionToken});
  }catch(error){
   console.error('Campaign script preview failed',{name:error instanceof Error?error.name:'Unknown'});
   return reply({error:'Script extraction could not finish. Your draft is still in the editor.'},503);
  }
 }
 const pool=await db();
 const dynamic=portal==='admin'&&process.env.SHAHVEX_SIP_DYNAMIC_ASSIGNMENTS==='1';
 const campaignHasSipRoutes=async(id:string)=>dynamic&&Boolean((await pool.query(
  'SELECT 1 FROM sip_verified_campaign_routes WHERE campaign_id=$1 AND revoked_at IS NULL LIMIT 1',[id])).rowCount);
 if(value.action==='set-interruptions'){
  if(portal!=='admin')return reply({error:'Administrator access required.'},403);
  const parsed=z.object({action:z.literal('set-interruptions'),campaignId:uuid,enabled:z.boolean()}).strict().safeParse(value);
  if(!parsed.success)return reply({error:'Invalid interruption setting.'},400);
  const {campaignId,enabled}=parsed.data;
  const result=await pool.query(`UPDATE campaign_definitions d
   SET settings=jsonb_set(COALESCE(d.settings,'{}'::jsonb),'{interruptionsEnabled}',to_jsonb($3::boolean)),updated_at=NOW()
   WHERE d.id=$1 AND d.owner_id=$2 AND d.deleted_at IS NULL
   AND EXISTS (SELECT 1 FROM sip_connection_settings s WHERE s.connection_id=d.connection_id)
   RETURNING id`,[campaignId,owner,enabled]);
  if(!result.rowCount)return reply({error:'SIP campaign unavailable.'},404);
  return reply({saved:true,message:`Interruption ${enabled?'on':'off'} for new calls.`});
 }
 if(value.action==='delete-category'&&uuid.safeParse(value.id).success){
  const tx=await pool.connect();try{await tx.query('BEGIN');
   const owned=await tx.query('SELECT id FROM campaign_categories WHERE id=$1 AND owner_id=$2 FOR UPDATE',[value.id,owner]);if(!owned.rows.length){await tx.query('ROLLBACK');return reply({error:'Category not found'},404);}
   await tx.query('UPDATE campaign_definitions SET category_id=NULL,updated_at=NOW() WHERE category_id=$1 AND owner_id=$2',[value.id,owner]);
   await tx.query('DELETE FROM campaign_categories WHERE id=$1 AND owner_id=$2',[value.id,owner]);await tx.query('COMMIT');return reply({saved:true,message:'Category removed. Campaigns and agents are preserved.'});
  }catch(e){await tx.query('ROLLBACK');throw e;}finally{tx.release();}
 }
 if(value.action==='delete-campaign'&&uuid.safeParse(value.campaignId).success){
  if(portal!=='admin')return reply({error:'Only the controller can delete campaigns'},403);
  if([sipPilot.campaignDefinitionId,officeInventory.campaignDefinitionId].includes(value.campaignId)||await campaignHasSipRoutes(value.campaignId))
   return reply({error:'Release the dedicated SIP bindings before deleting this campaign.'},409);
  const tx=await pool.connect();let campaign,ids:string[]=[];
  try{await tx.query('BEGIN');
   campaign=(await tx.query('SELECT * FROM campaign_definitions WHERE id=$1 AND owner_id=$2 FOR UPDATE',[value.campaignId,owner])).rows[0];
   if(!campaign){await tx.query('ROLLBACK');return reply({error:'Campaign not found'},404);}
   await tx.query("UPDATE campaign_definitions SET deleted_at=COALESCE(deleted_at,NOW()),enabled=FALSE,intake_state='STOPPED',last_error='Campaign removal in progress',updated_at=NOW() WHERE id=$1 AND owner_id=$2",[campaign.id,owner]);
   ids=(await tx.query('UPDATE campaign_agent_assignments SET enabled=FALSE WHERE campaign_id=$1 AND owner_id=$2 RETURNING agent_id',[campaign.id,owner])).rows.map(a=>a.agent_id);
   await tx.query('UPDATE vicidial_pool_agents SET ready=FALSE WHERE agent_id=ANY($1::text[])',[ids]);
   await tx.query('COMMIT');
  }catch(e){await tx.query('ROLLBACK');throw e;}finally{tx.release();}
  // Retain ownership bindings until native intake shutdown has been attempted.
  let pending=0;for(const id of ids)try{await (await import('./vicidial-live')).stopVicidialAgent(id);}catch{pending++;}
  const cleanup=await pool.connect();try{await cleanup.query('BEGIN');
   await cleanup.query('DELETE FROM voip_agent_assignments WHERE owner_id=$1 AND connection_id=$2 AND campaign_id=$3 AND agent_id=ANY($4::text[])',[owner,campaign.connection_id,campaign.external_campaign_id,ids]);
   await cleanup.query('DELETE FROM campaign_agent_assignments WHERE campaign_id=$1 AND owner_id=$2',[campaign.id,owner]);
   await cleanup.query("UPDATE ai_agent_runtime_states SET state='OFFLINE' WHERE agent_id=ANY($1::text[]) AND call_id IS NULL",[ids]);
   await cleanup.query('UPDATE campaign_definitions SET last_error=$1 WHERE id=$2 AND owner_id=$3',[pending?'Native intake shutdown needs verification':'',campaign.id,owner]);
   await cleanup.query('COMMIT');
  }catch(e){await cleanup.query('ROLLBACK');throw e;}finally{cleanup.release();}
  return reply({saved:true,message:`Campaign deleted. Agents and call history are preserved.${pending?' Native intake shutdown needs verification.':''}`},pending?207:200);
 }
 const cat=category.safeParse(value);
 if(cat.success){const v=cat.data;const result=v.id?await pool.query('UPDATE campaign_categories SET name=$1,description=$2,updated_at=NOW() WHERE id=$3 AND owner_id=$4 RETURNING id',[v.name,v.description,v.id,owner]):await pool.query('INSERT INTO campaign_categories(id,owner_id,name,description) VALUES($1,$2,$3,$4) RETURNING id',[randomUUID(),owner,v.name,v.description]);return result.rows[0]?reply({saved:true,id:result.rows[0].id}):reply({error:'Category not found'},404);}
 const save=definition.safeParse(value);
 if(value.action==='save-campaign'&&!save.success){
  const issue=save.error.issues[0];
  return reply({error:issue.path[0]==='script'?scriptError:`Check the campaign setting ${String(issue.path[0]||'form')} and try again.`},400);
 }
 if(save.success){const v=save.data;
  if(v.enabled&&scriptCharacterCount(v.script)>ENABLED_CAMPAIGN_SCRIPT_MAX_LENGTH)return reply({error:`Disable the campaign to save scripts longer than ${ENABLED_CAMPAIGN_SCRIPT_MAX_LENGTH.toLocaleString("en-US")} characters as drafts.`},400);
  const connection=(await pool.query('SELECT id FROM voip_connections WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL',[v.connectionId,owner])).rows[0];if(!connection)return reply({error:'Owned connection required'},404);
  if(v.categoryId&&!(await pool.query('SELECT id FROM campaign_categories WHERE id=$1 AND owner_id=$2',[v.categoryId,owner])).rows.length)return reply({error:'Category not found'},404);
  const previous=v.id?(await pool.query('SELECT * FROM campaign_definitions WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL',[v.id,owner])).rows[0]:null;
  if(v.id&&!previous)return reply({error:'Campaign not found'},404);
  if(previous&&previous.connection_id!==v.connectionId)return reply({error:'Create a separate campaign on the other connection.'},409);
  const sipScoped=previous&&(previous.id===sipPilot.campaignDefinitionId||previous.id===officeInventory.campaignDefinitionId||await campaignHasSipRoutes(previous.id));
  if(sipScoped&&(previous.connection_id!==v.connectionId||previous.external_campaign_id!==v.externalId))
   return reply({error:"The connection and campaign ID are fixed by the existing SIP route."},409);
  const inputs=v.transferGroups??(v.transferInGroup?[v.transferInGroup]:[]);
  let transferGroups:string[]=[];
  if(inputs.length){
   try{
    const {officeRequest}=await import('../qaiser-gateway/office/native-office.cjs');
    const {resolvePriority}=await import('../qaiser-gateway/office/transfer-priority.cjs');
    const {settingsFor}=await import('../qaiser-gateway/sip-config.cjs');
    const scope=await settingsFor(pool,v.connectionId,owner);
    const result=await resolvePriority(await officeRequest(pool,scope),inputs);
    if(!result.groups)return reply(result,result.destinations?409:422);
    transferGroups=result.groups;
   }catch{
    return reply({error:'Could not verify the human transfer in-group on this VICIdial connection. Check access and retry. No changes were saved.'},503);
   }
  }
  v.transferInGroup=transferGroups[0]??'';
  const extractionHash=scriptHash(v.script);
  let extracted;
  if(v.extractionToken){
   try{
    const preview=preparedScript.parse(JSON.parse(decryptCredential(v.extractionToken)));
    if(preview.owner!==owner||preview.hash!==extractionHash||preview.expires<Date.now())throw Error('Stale extraction');
    extracted=preview.settings;
   }catch{return reply({error:'The script preview has expired or changed. Extract the script again before saving.'},409);}
  }
  try {
   extracted??=previous?.script===v.script&&previous.script_extraction_hash===extractionHash&&(!readCampaignSections(v.script)||previous.settings?.scriptSections)
    ? campaignSettings.parse(previous.settings)
    : sipScoped && !readCampaignSections(v.script) ? campaignSettings.parse({})
    : await extractCampaignScript(owner,v.script,request.signal);
  } catch(error) {
   console.error('Campaign script extraction failed',{name:error instanceof Error?error.name:'Unknown'});
   return reply({error:'The AI service could not extract the campaign script. Your draft is still in the editor. Try saving again when the AI service is ready.'},503);
  }
  const settings={...extracted,transferGroups:transferGroups.length>1?transferGroups:undefined,callControls:v.callControls??previous?.settings?.callControls,leadFieldMap:previous?.settings?.leadFieldMap||{},commentLimit:previous?.settings?.commentLimit||255};
  if(v.id){
   const members=await pool.query(`SELECT q.agent_id FROM campaign_agent_assignments x
    JOIN vicidial_pool_agents q ON q.agent_id=x.agent_id WHERE x.campaign_id=$1 AND x.owner_id=$2`,[v.id,owner]);
   let nativePending=false;
   if(members.rows.length&&!sipScoped){
    const {stopVicidialAgent}=await import('./vicidial-live');
    for(const member of members.rows){
     if(!await stopVicidialAgent(member.agent_id,{allowUnverifiedNativeStop:true}))nativePending=true;
    }
   }
   const tx=await pool.connect();
   try{
    await tx.query('BEGIN');
    const updated=await tx.query(`UPDATE campaign_definitions SET name=$1,category_id=$2,connection_id=$3,external_campaign_id=$4::varchar(80),enabled=$5,script=$6,settings=($7::jsonb - 'interruptionsEnabled') || CASE WHEN settings ? 'interruptionsEnabled' THEN jsonb_build_object('interruptionsEnabled',settings->'interruptionsEnabled') ELSE '{}'::jsonb END,transfer_in_group=$8,script_extraction_hash=$11,validated_at=CASE WHEN connection_id=$3 AND external_campaign_id=$4::varchar(80) THEN validated_at ELSE NULL END,updated_at=NOW() WHERE id=$9 AND owner_id=$10 AND deleted_at IS NULL AND connection_id=$12 AND external_campaign_id=$13 AND script_extraction_hash=$14 RETURNING id`,[v.name,v.categoryId,v.connectionId,v.externalId,v.enabled,v.script,JSON.stringify(settings),v.transferInGroup,v.id,owner,extractionHash,previous.connection_id,previous.external_campaign_id,previous.script_extraction_hash]);
    if(!updated.rowCount){await tx.query('ROLLBACK');return reply({error:'Campaign changed while you were saving. Reopen it and try again.'},409);}
    if(previous.connection_id!==v.connectionId||previous.external_campaign_id!==v.externalId){
     await tx.query("UPDATE voip_agent_assignments SET connection_id=$1,campaign_id=$2,updated_at=NOW() WHERE agent_id IN (SELECT agent_id FROM campaign_agent_assignments WHERE campaign_id=$3) AND owner_id=$4",[v.connectionId,v.externalId,v.id,owner]);
    }
    await tx.query('COMMIT');
   }catch(error){await tx.query('ROLLBACK');throw error;}finally{tx.release();}
   return nativePending
    ? reply({saved:true,id:v.id,message:'Campaign script saved. VICIdial intake shutdown needs verification.'},207)
    : reply({saved:true,id:v.id,message:'Campaign saved. Active conversations keep their existing script; intake resumes through reconciliation.'});
  }
  const ids=[...new Set(v.agentIds||[])];
  if(ids.length){const allowed=await pool.query(`SELECT a.id FROM agents a WHERE a.id=ANY($1::text[]) AND a.role='AGENT' AND ${portal==='admin'?controllerAgentSQL:'EXISTS(SELECT 1 FROM bpo_created_agents b WHERE b.agent_id=a.id AND b.bpo_id=$2)'}`,portal==='admin'?[ids]:[ids,owner]);if(allowed.rows.length!==ids.length)return reply({error:'Only accessible agents may be assigned'},403);}
  if(ids.length&&(await pool.query('SELECT agent_id FROM campaign_agent_assignments WHERE agent_id=ANY($1::text[])',[ids])).rows.length)return reply({error:'An agent can belong to only one campaign. Remove its current assignment first.'},409);
  for(const agentId of ids)await (await import('./vicidial-live')).stopVicidialAgent(agentId);
  const tx=await pool.connect();try{await tx.query('BEGIN');
  const id=randomUUID();const created=await tx.query('INSERT INTO campaign_definitions(id,owner_id,category_id,name,connection_id,external_campaign_id,enabled,script,settings,transfer_in_group,script_extraction_hash) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11) ON CONFLICT(connection_id,external_campaign_id) DO UPDATE SET name=EXCLUDED.name,category_id=EXCLUDED.category_id,enabled=EXCLUDED.enabled,script=EXCLUDED.script,settings=EXCLUDED.settings,transfer_in_group=EXCLUDED.transfer_in_group,script_extraction_hash=EXCLUDED.script_extraction_hash,deleted_at=NULL,intake_state=\'STOPPED\',validated_at=NULL,updated_at=NOW() WHERE campaign_definitions.deleted_at IS NOT NULL AND campaign_definitions.last_error=\'\' AND campaign_definitions.owner_id=EXCLUDED.owner_id RETURNING id',[id,owner,v.categoryId,v.name,v.connectionId,v.externalId,v.enabled,v.script,JSON.stringify(settings),v.transferInGroup,extractionHash]);if(created.rowCount===0){await tx.query('ROLLBACK');return reply({error:'This campaign mapping already exists. Use Edit campaign.'},409);}const savedId=created.rows[0].id;for(const agentId of ids)await saveAgentCampaign(tx,agentId,owner,savedId);await tx.query('COMMIT');return reply({saved:true,id:savedId},201);
  }catch(e){await tx.query('ROLLBACK');if(e instanceof Error&&e.message.startsWith('An agent can belong to only one campaign.'))return reply({error:e.message},409);throw e;}finally{tx.release();}
 }
 const assign=assignments.safeParse(value);
 if(assign.success){const v=assign.data,d=(await pool.query('SELECT * FROM campaign_definitions WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL',[v.campaignId,owner])).rows[0];if(!d)return reply({error:'Campaign not found'},404);
  const ids=[...new Set(v.agentIds)],allowed=await pool.query(`SELECT a.id FROM agents a WHERE a.id=ANY($1::text[]) AND a.role='AGENT' AND ${portal==='admin'?controllerAgentSQL:'EXISTS(SELECT 1 FROM bpo_created_agents b WHERE b.agent_id=a.id AND b.bpo_id=$2)'}`,portal==='admin'?[ids]:[ids,owner]);if(allowed.rows.length!==ids.length)return reply({error:'Only accessible agents may be assigned'},403);
  const sipStore=dynamic?await import('../gateway/sip-campaign-assignment.cjs'):undefined;
  const sipIds=await sipStore?.sipIdentities(pool,ids)??new Set<string>();
  const audioIds=ids.filter(id=>!sipIds.has(id));
  if(v.action==='assign'&&audioIds.length){const conflicts=await pool.query('SELECT agent_id FROM campaign_agent_assignments WHERE agent_id=ANY($1::text[]) AND campaign_id<>$2',[audioIds,d.id]);if(conflicts.rows.length)return reply({error:'An agent can belong to only one campaign. Remove its current assignment first.'},409);}
  for(const id of audioIds)await (await import('./vicidial-live')).stopVicidialAgent(id);
  const tx=await pool.connect();try{await tx.query('BEGIN');const current=await tx.query('SELECT id FROM campaign_definitions WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL FOR SHARE',[d.id,owner]);if(!current.rows.length){await tx.query('ROLLBACK');return reply({error:'Campaign was deleted'},409);}await tx.query('SELECT id FROM agents WHERE id=ANY($1::text[]) ORDER BY id FOR UPDATE',[ids]);const currentRoutes=await sipStore?.routesForAssignment(tx,owner,ids)??[];
   for(const id of ids){
    if(sipIds.has(id)&&sipStore){
     await sipStore.changeSipAssignment(tx,{agentId:id,owner,campaign:d,remove:v.action==='unassign',expected:v.expectedAssignments?.[id],
      routes:currentRoutes.filter((route:{agent_id:string})=>route.agent_id===id)});
     continue;
    }
    if(v.action==='unassign'){await tx.query('DELETE FROM campaign_agent_assignments WHERE agent_id=$1 AND campaign_id=$2 AND owner_id=$3',[id,d.id,owner]);await tx.query('DELETE FROM voip_agent_assignments WHERE agent_id=$1 AND connection_id=$2 AND campaign_id=$3 AND owner_id=$4',[id,d.connection_id,d.external_campaign_id,owner]);await tx.query("UPDATE ai_agent_runtime_states SET state='OFFLINE',updated_at=NOW() WHERE agent_id=$1 AND call_id IS NULL",[id]);}
   else{await saveAgentCampaign(tx,id,owner,d.id);}}
   await tx.query('COMMIT');}catch(e){await tx.query('ROLLBACK');if(e instanceof Error&&(e.message.startsWith('An agent can belong to only one campaign.')||sipIds.size&&/^(Agent belongs|Agent assignment changed|The selected campaign|Finish the active call|This SIP assignment)/.test(e.message)))return reply({error:e.message},409);throw e;}finally{tx.release();}return reply({saved:true,message:'Assignment saved; active call snapshots are preserved.'});
 }
 const connectionAction=sync.safeParse(value);
 if(connectionAction.success){const v=connectionAction.data,c=(await pool.query('SELECT * FROM voip_connections WHERE id=$1 AND owner_id=$2',[v.connectionId,owner])).rows[0];if(!c)return reply({error:'Connection not found'},404);
  if(v.action==='disconnect'){const members=await pool.query('SELECT q.agent_id FROM vicidial_pool_agents q JOIN vicidial_pools p ON p.id=q.pool_id WHERE p.connection_id=$1',[c.id]);for(const a of members.rows)await (await import('./vicidial-live')).stopVicidialAgent(a.agent_id);await pool.query("UPDATE voip_connections SET enabled=FALSE,status='DISCONNECTED',media_verified_at=NULL WHERE id=$1 AND owner_id=$2",[c.id,owner]);return reply({saved:true,message:'Remote intake disabled and integration disconnected. Active calls are preserved.'});}
  if(c.deleted_at||!c.enabled||c.status!=="CONNECTED")return reply({error:"Connection unavailable"},409);
  const rows=parseVicidialTable(await vicidialRequest(c.server_url,c.username,decryptCredential(c.secret_ciphertext),{function:'campaigns_list',stage:'pipe',header:'YES'}));
  if(rows.some(r=>!r.campaign_id))return reply({error:'Unsupported campaigns_list response; engineer verification required'},409);
  for(const r of rows)await pool.query(`INSERT INTO campaign_definitions(id,owner_id,name,connection_id,external_campaign_id,native_active,validated_at,last_sync_at) VALUES($1,$2,$3,$4,$5,$6,NOW(),NOW()) ON CONFLICT(connection_id,external_campaign_id) DO UPDATE SET native_active=EXCLUDED.native_active,validated_at=NOW(),last_sync_at=NOW(),last_error=''`,[randomUUID(),owner,r.campaign_name||r.campaign_id,c.id,r.campaign_id,r.active==='Y']);
  await pool.query("UPDATE voip_connections SET last_sync_at=NOW(),last_sync_error='' WHERE id=$1",[c.id]);return reply({saved:true,message:`${rows.length} real VICIdial campaign(s) synchronized.`});
 }
 const command=control.safeParse(value);
 if(command.success){const v=command.data,d=(await pool.query('SELECT d.*,d.xmin::text version,c.server_url,c.username,c.secret_ciphertext,c.enabled connection_enabled,c.deleted_at connection_deleted_at,c.status connection_status,c.live_config,c.media_verified_at,c.bridge_secret_ciphertext FROM campaign_definitions d JOIN voip_connections c ON c.id=d.connection_id WHERE d.id=$1 AND d.owner_id=$2 AND d.deleted_at IS NULL',[v.campaignId,owner])).rows[0];if(!d)return reply({error:'Campaign not found'},404);
  const sip=dynamic && (await pool.query('SELECT verified_at FROM sip_connection_settings WHERE connection_id=$1',[d.connection_id])).rows[0];
  if(v.action.endsWith('-intake')&&!sip)return reply({error:'SIP intake is unavailable for this connection.'},409);
  if(sip && v.action!=='validate'){
   if(v.action==='start')return reply({error:'Start Calling is managed in VICIdial. Use Start Intake to allow incoming SIP calls.'},409);
   if(v.action!=='start-intake'){
    const state=v.action.startsWith('pause')?'PAUSED':'STOPPED';
    await pool.query('UPDATE campaign_definitions SET intake_state=$1 WHERE id=$2 AND owner_id=$3 AND deleted_at IS NULL',[state,d.id,owner]);
    return reply({saved:true,message:'Intake '+state.toLowerCase()+'. Active calls can finish.'});
   }
   if(!sip.verified_at)return reply({error:'SIP connectivity has not been verified. Intake remains closed.'},409);
   if(!d.enabled||!d.connection_enabled||d.connection_deleted_at||d.connection_status!=='CONNECTED')
    return reply({error:'Enable the campaign and connect VICIdial first.'},409);
   const {compileApprovedCampaign}=await import('../qaiser-gateway/unified-campaign.cjs');
   try{compileApprovedCampaign(d.script,d.settings?.scriptSections,true);}
   catch(error){return reply({error:error instanceof Error?error.message:'Campaign script is not executable.'},409);}
   const native=parseVicidialTable(await vicidialRequest(d.server_url,d.username,decryptCredential(d.secret_ciphertext),
    {function:'campaigns_list',campaign_id:d.external_campaign_id,stage:'pipe',header:'YES'}));
   if(!native.some(r=>r.campaign_id===d.external_campaign_id&&r.active==='Y'))
    return reply({error:'Native campaign is inactive or unavailable.'},409);
   const opened=await pool.query(`UPDATE campaign_definitions d SET intake_state='RUNNING',native_active=true,validated_at=now()
    WHERE d.id=$1 AND d.owner_id=$2 AND d.connection_id=$3 AND d.enabled AND d.deleted_at IS NULL AND d.xmin::text=$4
    AND EXISTS (SELECT 1 FROM sip_connection_settings cfg JOIN voip_connections c ON c.id=cfg.connection_id
      WHERE cfg.connection_id=d.connection_id AND cfg.verified_at IS NOT NULL AND c.enabled AND c.status='CONNECTED' AND c.deleted_at IS NULL AND c.owner_id=d.owner_id)
    AND EXISTS (SELECT 1 FROM sip_verified_campaign_routes r JOIN campaign_agent_assignments ca ON ca.agent_id=r.agent_id AND ca.campaign_id=r.campaign_id
      WHERE r.connection_id=d.connection_id AND r.campaign_id=d.id AND r.revoked_at IS NULL AND ca.owner_id=d.owner_id AND ca.enabled)`,[d.id,owner,d.connection_id,d.version]);
   if(!opened.rowCount)return reply({error:'Refresh campaign status and verify that an enabled agent has a valid SIP route.'},409);
   return reply({saved:true,message:'Intake open. Only eligible native agents can receive calls. Dialing unchanged.'});
  }
  const qaiserSip=d.id===sipPilot.campaignDefinitionId&&d.connection_id===sipPilot.connectionId;
  if(qaiserSip&&!dynamic&&v.action==='start'){
   if(process.env.SHAHVEX_SIP_UNIFIED_CAMPAIGNS!=='1')
    return reply({error:'The unified Qaiser SIP runtime is pending activation. Use the approved native controls for the existing connection.'},409);
   if(!d.enabled||!d.connection_enabled)return reply({error:'Enable the verified campaign and connection first.'},409);
   const [{qaiserNativeIntake},{compileApprovedCampaign}]=await Promise.all([
    import('./qaiser-native-intake'),import('../qaiser-gateway/unified-campaign.cjs'),
   ]);
   try{compileApprovedCampaign(d.script,d.settings?.scriptSections);}
   catch(error){return reply({error:error instanceof Error?error.message:'Campaign script is not executable.'},409);}
   if(await qaiserNativeIntake(owner)!=='READY')return reply({error:'Native campaign 204 intake has not been verified READY.'},409);
   await pool.query("UPDATE campaign_definitions SET intake_state='RUNNING' WHERE id=$1 AND enabled AND deleted_at IS NULL",[d.id]);
   return reply({saved:true,message:'The verified SIP route can accept eligible incoming calls.'});
  }
  if(v.action==='start'&&await campaignHasSipRoutes(d.id)&&!(await pool.query(`
   SELECT 1 FROM campaign_agent_assignments ca WHERE ca.campaign_id=$1 AND ca.enabled
    AND NOT EXISTS (SELECT 1 FROM sip_verified_campaign_routes sr WHERE sr.agent_id=ca.agent_id) LIMIT 1`,[d.id])).rowCount){
   if(!d.enabled||!d.connection_enabled)return reply({error:'Enable the verified campaign and connection first.'},409);
   const {compileApprovedCampaign}=await import('../qaiser-gateway/unified-campaign.cjs');
   try{compileApprovedCampaign(d.script,d.settings?.scriptSections,d.connection_id===officeInventory.connection);}
   catch(error){return reply({error:error instanceof Error?error.message:'Campaign script is not executable.'},409);}
   const native=parseVicidialTable(await vicidialRequest(d.server_url,d.username,decryptCredential(d.secret_ciphertext),
    {function:'campaigns_list',campaign_id:d.external_campaign_id,stage:'pipe',header:'YES'}))
    .find(row=>row.campaign_id===d.external_campaign_id);
   if(native?.active!=='Y')return reply({error:'Verify that this exact campaign is active on VICIdial.'},409);
   const target=await pool.query(`SELECT 1 FROM sip_verified_campaign_routes sr
    JOIN campaign_agent_assignments ca ON ca.agent_id=sr.agent_id AND ca.campaign_id=sr.campaign_id
    WHERE sr.campaign_id=$1 AND ca.owner_id=$2 AND sr.revoked_at IS NULL AND NOT sr.assignment_locked LIMIT 1`,[d.id,owner]);
   if(!target.rowCount)return reply({error:'Assign a verified SIP reservation and satisfy any pilot prerequisites first.'},409);
   await pool.query("UPDATE campaign_definitions SET intake_state='RUNNING' WHERE id=$1 AND enabled AND deleted_at IS NULL",[d.id]);
   return reply({saved:true,message:'SIP intake is open for enabled reservations on approved routes. VICIdial controls dialing.'});
  }
  if(v.action==='start'){
   if(!d.connection_enabled||d.connection_deleted_at||d.connection_status!=='CONNECTED')return reply({error:'Enable and test the campaign?s saved VICIdial connection first.'},409);
   const missing=missingVicidialSetup(d.live_config,Boolean(d.bridge_secret_ciphertext));
   if(!d.media_verified_at)missing.push('Test audio bridge');
   if(missing.length)return reply({error:`Complete the campaign?s calling connection: ${missing.join(', ')}`},409);
   if(!d.script?.trim())return reply({error:'Save the campaign script before starting calls.'},409);
  }
  const native=parseVicidialTable(await vicidialRequest(d.server_url,d.username,decryptCredential(d.secret_ciphertext),{function:'campaigns_list',campaign_id:d.external_campaign_id,stage:'pipe',header:'YES'})).find(r=>r.campaign_id===d.external_campaign_id);if(!native)return reply({error:'Exact VICIdial campaign not found; check server mapping and API permissions'},409);
  await pool.query('UPDATE campaign_definitions SET validated_at=NOW(),native_active=$1,last_sync_at=NOW(),last_error=\'\' WHERE id=$2',[native.active==='Y',d.id]);
  if(v.action==='validate')return reply({saved:true,message:`Exact external campaign verified (${native.active==='Y'?'active':'inactive'}).`});
  if(v.action==='start'&&(!d.enabled||native.active!=='Y'))return reply({error:'Enable this mapped campaign and activate it on VICIdial before starting AI intake'},409);
  const members=await pool.query(`SELECT x.agent_id,r.state runtime_state,r.call_id,q.ready FROM campaign_agent_assignments x JOIN agents member ON member.id=x.agent_id AND member.deleted_at IS NULL LEFT JOIN ai_agent_runtime_states r ON r.agent_id=x.agent_id LEFT JOIN vicidial_pool_agents q ON q.agent_id=x.agent_id WHERE x.campaign_id=$1 AND x.enabled=TRUE AND NOT($1=$2 AND x.agent_id=ANY($3::text[])) AND $1<>$4 ${dynamic?'AND NOT EXISTS (SELECT 1 FROM sip_verified_campaign_routes sr WHERE sr.agent_id=x.agent_id)':''}`,[d.id,officeInventory.campaignDefinitionId,officeInventory.agents.map(agent=>agent.id),sipPilot.campaignDefinitionId]);
  if(v.action==='start'&&!members.rows.length)return reply({error:'Assign at least one AI agent to this campaign before starting calls.'},409);
  const desired=v.action==='start'?'RUNNING':v.action==='pause'?'PAUSED':'STOPPED';await pool.query('UPDATE campaign_definitions SET intake_state=$1 WHERE id=$2 AND deleted_at IS NULL',[desired,d.id]);
  let confirmed=0,busyAgents=0;const failures:string[]=[];
  for(const a of members.rows){try{if(v.action==='start'&&a.call_id){busyAgents++;continue;}if(v.action==='start'&&a.ready&&a.runtime_state==='READY'){confirmed++;continue;}if(v.action==='start')await (await import('./vicidial-live')).startVicidialAgent(a.agent_id,portal==='bpo'?{bpoId:owner,dialingSource:'MANUAL'}:{});else await (await import('./vicidial-live')).stopVicidialAgent(a.agent_id);confirmed++;}catch{failures.push(a.agent_id);}}
  return reply({saved:true,scope:'AI_REMOTE_AGENT_INTAKE',confirmed,busyAgents,failed:failures,desired,message:v.action==='start'?`${confirmed} AI agent(s) ready for VICIdial campaign calls. ${busyAgents} already on a call. ${failures.length} pending/failed.`:`${confirmed} AI intake operation(s) confirmed. ${failures.length} pending/failed.`},failures.length?207:200);
 }
 return reply({error:'Invalid campaign operation'},400);
}
