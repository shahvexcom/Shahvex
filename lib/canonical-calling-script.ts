import { createHash,randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { publicationSql } from "../gateway/canonical-publication.cjs";
import { nonEmptyScriptText } from "./script-length";

/** Apply separately before enabling any adapters. Existing campaign/script tables stay intact. */
export { canonicalCallingScriptSchema } from "../gateway/canonical-publication-schema.cjs";
type Queryable=Pick<PoolClient,"query">;

export async function resolveCanonicalPublication(client:Queryable,connection:string,campaign:string) {
  const {rows}=await client.query<{connection:string;campaign:string;revision:string;source:string;executionSource?:string}>(publicationSql,[connection,campaign]);
  return rows[0];
}

/** Caller owns the transaction. Compare the last published revision while holding the campaign row lock. */
export async function publishCanonicalScript(tx:Queryable,{connection,campaign,actor,expectedRevision,source,executionSource}:{
  connection:string;campaign:string;actor:string;expectedRevision:string|null;source:string;executionSource?:string;
}) {
  nonEmptyScriptText.parse(source);
  if(executionSource!==undefined) nonEmptyScriptText.parse(executionSource);
  const {rows}=await tx.query<{id:string}>(`SELECT id FROM campaign_definitions
    WHERE connection_id=$1 AND external_campaign_id=$2 AND owner_id=$3 AND deleted_at IS NULL FOR UPDATE`,[connection,campaign,actor]);
  if (!rows[0]) throw Error("Campaign not found on this dialer.");
  const id=rows[0].id;
  const current=await tx.query<{revision:string}>("SELECT revision FROM canonical_calling_publications WHERE campaign_id=$1",[id]);
  if((current.rows[0]?.revision ?? null)!==expectedRevision) throw Error("Campaign revision changed.");
  const revision=randomUUID();
  const digest=createHash("sha256").update(source).digest("hex");
  await tx.query("INSERT INTO canonical_calling_script_versions(id,campaign_id,source,digest,actor_id) VALUES($1,$2,$3,$4,$5)",
    [revision,id,source,digest,actor]);
  if(executionSource!==undefined)
    await tx.query("UPDATE canonical_calling_script_versions SET execution_source=$1 WHERE id=$2",[executionSource,revision]);
  await tx.query(`INSERT INTO canonical_calling_publications(campaign_id,revision) VALUES($1,$2)
    ON CONFLICT(campaign_id) DO UPDATE SET revision=EXCLUDED.revision`,[id,revision]);
  return {connection,campaign,revision,source};
}
