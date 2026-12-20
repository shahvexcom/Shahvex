import { createHash, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { prepareExecution, validateExecution } from "../qaiser-gateway/office/script-compatibility.cjs";
import { compile } from "../qaiser-gateway/campaign-scripts.cjs";
import officeInventory from "../qaiser-gateway/office/inventory.json";
import { qaiserConnection } from "../qaiser-gateway/sip-pools.cjs";
import { publishCanonicalScript } from "./canonical-calling-script";
import { nonEmptyScriptText } from "./script-length";
import { sipPilot } from "./verified-sip-campaign";

type Source = {source:string; execution?:string; at:string; actor:string};
type Mutation = {
  action:"script-draft"|"script-publish"|"script-restore"|"script-prepare";
  revision:string; source?:string; version?:string; execution?:string; approveExecution?:boolean;
};
type Workspace = { suggestedSource?:string; revision:string; draft:Source|null; published:(Source & {id:string})|null;
  versions:{id:string;at:string;actor:string}[] };

class SipPublicationError extends Error {
  override name = "SipPublicationError";
}

async function view(tx:PoolClient,campaignId:string):Promise<Workspace> {
  const {rows:[row]}=await tx.query(
    `SELECT d.script existing_source,w.source draft_source,w.execution_source draft_execution,
       w.updated_at draft_at,w.actor_id draft_actor,w.revision draft_revision, v.id, v.source, to_jsonb(v)->>'execution_source' execution, v.created_at at, v.actor_id actor
     FROM campaign_definitions d LEFT JOIN canonical_sip_script_drafts w ON w.campaign_id=d.id
     LEFT JOIN canonical_calling_publications p ON p.campaign_id=d.id
     LEFT JOIN canonical_calling_script_versions v ON v.campaign_id=d.id AND v.id=p.revision
     WHERE d.id=$1`,[campaignId]);
  const {rows:versions}=await tx.query(
    `SELECT id,created_at at,actor_id actor FROM canonical_calling_script_versions
     WHERE campaign_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100`,[campaignId]);
  const revision=createHash("sha256").update(JSON.stringify([row.draft_revision,row.id])).digest("hex");
  const draft=row.draft_source ? {source:row.draft_source,execution:row.draft_execution ?? undefined,at:row.draft_at,actor:row.draft_actor} : null;
  return {revision,...(row.existing_source&&{suggestedSource:row.existing_source}),draft,published:row.id ? {id:row.id,source:row.source,execution:row.execution ?? undefined,at:row.at,actor:row.actor} : null,
    versions:versions.reverse()};
}

export async function sipPublicationWorkspace({pool,campaignId,actor,office,mutation}:{
  pool:Pick<Pool,"connect">; campaignId:string; actor:string; office:boolean; mutation?:Mutation;
}) {
  const connection=office ? officeInventory.connection : qaiserConnection;
  const campaign=office ? officeInventory.campaign : sipPilot.externalId;
  const tx=await pool.connect();
  try {
    await tx.query("BEGIN");
    const allowed=await tx.query(
      `SELECT id FROM campaign_definitions WHERE id=$1 AND owner_id=$2 AND connection_id=$3
       AND external_campaign_id=$4 AND deleted_at IS NULL FOR UPDATE`,[campaignId,actor,connection,campaign]);
    if (!allowed.rowCount || (office && campaignId!==officeInventory.campaignDefinitionId)) throw new SipPublicationError("Synchronized SIP campaign not found.");
    const current=await view(tx,campaignId);
    if (!mutation) {
      await tx.query("COMMIT");
      return current;
    }
    if (mutation.revision!==current.revision) throw new SipPublicationError("Campaign script changed. Reload before saving.");
    const restored=mutation.action==="script-restore" ? (await tx.query(
      "SELECT v.source,to_jsonb(v)->>'execution_source' execution FROM canonical_calling_script_versions v WHERE id=$1 AND campaign_id=$2",
      [mutation.version,campaignId])).rows[0] : undefined;
    const source=nonEmptyScriptText.safeParse(mutation.action==="script-restore" ? restored?.source : mutation.source);
    if (!source.success) throw new SipPublicationError("Enter 1–200,000 Unicode characters or select an existing revision.");
    if (mutation.action==="script-prepare") {
      if (!office) throw new SipPublicationError("Script preparation is available for Office SIP.");
      const preparation=prepareExecution(source.data);
      await tx.query("COMMIT");
      return preparation;
    }
    if (mutation.action==="script-draft") {
      await tx.query(`INSERT INTO canonical_sip_script_drafts(campaign_id,revision,source,execution_source,actor_id)
        VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(campaign_id) DO UPDATE SET revision=excluded.revision,source=excluded.source,
        execution_source=excluded.execution_source,actor_id=excluded.actor_id,updated_at=now()`,
      [campaignId,randomUUID(),source.data,office ? mutation.execution ?? null : null,actor]);
    } else {
      const execution:string|undefined=mutation.action==="script-restore" ? restored?.execution ?? undefined : mutation.execution;
      try {
        if (office) {
          if (execution && mutation.action!=="script-restore" && !mutation.approveExecution)
            throw Error("Review the structured draft beside the original and approve it before publishing.");
          validateExecution(execution ?? source.data);
        } else {
          if (execution) throw Error("This campaign uses its existing script format.");
          compile(source.data);
        }
      } catch(error) { throw new SipPublicationError(error instanceof Error ? error.message : "Invalid SIP script."); }
      await publishCanonicalScript(tx,{connection,campaign,actor,expectedRevision:current.published?.id ?? null,
        source:source.data,executionSource:execution});
      if (current.draft?.source===source.data)
        await tx.query("DELETE FROM canonical_sip_script_drafts WHERE campaign_id=$1",[campaignId]);
    }
    const result=await view(tx,campaignId);
    await tx.query("COMMIT");
    return result;
  } catch(error) {
    await tx.query("ROLLBACK");
    throw error;
  } finally { tx.release(); }
}
