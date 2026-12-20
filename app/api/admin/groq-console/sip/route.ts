import officeInventory from "@/qaiser-gateway/office/inventory.json";
import { isVerifiedSipCampaign, sipPilot } from "@/lib/verified-sip-campaign";
import { nonEmptyScriptText, scriptText } from "@/lib/script-length";
import { officeSipKeyFile, qaiserBulkDashboardEnabled, qaiserBulkRuntime, sipHistoryOverview } from "@/lib/sip-history-overview";
import { createHmac, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { encryptCredential } from "@/lib/credential-crypto";
import { db } from "@/lib/database";
import { groqConsoleAdmin } from "@/lib/groq-console";
import { isSameRequestOrigin } from "@/lib/request-origin";

export const runtime = "nodejs";
const privateHeaders = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: privateHeaders });
const id = z.string().regex(/^qaiser-sip-(202[6-9]|2030)$/);
const call = z.string().regex(/^(?:903[0-4]|904[0-9]|905[0-9]|91[0-9]{2})[a-f0-9]{4}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
const campaignIdSchema = z.string().regex(/^[1-9][0-9]{0,9}$/);
const revisionSchema = z.string().regex(/^[a-f0-9]{64}$/);
const profileChange = z.strictObject({
  id, revision: z.string().regex(/^[a-f0-9]{64}$/), action: z.enum(["update", "rollback"]),
  patch: z.record(z.string(), z.unknown()).optional(), recordingConsent: z.boolean().optional(),
});

const campaignChange = z.strictObject({
  action: z.enum(["script-draft", "script-publish", "script-restore"]), campaignId: campaignIdSchema,
  revision: revisionSchema, source: nonEmptyScriptText.optional(), version: z.string().max(64).optional(),
});
const canonicalChange = campaignChange.omit({campaignId:true}).extend({
  campaignDefinitionId:z.uuid(), action:z.enum(["script-draft","script-publish","script-restore","script-prepare"]),
  execution:nonEmptyScriptText.optional(), approveExecution:z.boolean().optional(),
});
const change = z.union([profileChange, campaignChange, canonicalChange]);

async function pilotCampaign(actor:string,campaignId:string) {
  if(campaignId!==sipPilot.campaignDefinitionId) return false;
  const result=await (await db({ensureSchema:false})).query(`SELECT d.id,d.external_campaign_id,c.server_url
    FROM campaign_definitions d JOIN voip_connections c ON c.id=d.connection_id AND c.owner_id=d.owner_id
    WHERE d.id=$1 AND d.owner_id=$2 AND d.connection_id=$3 AND d.deleted_at IS NULL AND c.deleted_at IS NULL`,[campaignId,actor,sipPilot.connectionId]);
  return !!result.rows[0] && isVerifiedSipCampaign(result.rows[0]);
}

async function runtimeRequest(actor: string, data: {id?:string; action:string; [field:string]:unknown}, signal?: AbortSignal, pool?: "office") {
  const office = pool === "office" || Boolean(data.id && /^(?:904|91)/.test(data.id));
  const keyFile = office ? officeSipKeyFile() : process.env.SHAHVEX_SIP_DASHBOARD_KEY_FILE ||
    join(process.cwd(), ".data", "qaiser-sip-runtime", "dashboard.key");
  if (!keyFile) return json({state:"OFFLINE",error:"Office SIP configuration pending"},503);
  async function send(port:number, file:string) {
    const key = await readFile(file);
    if (key.length !== 32) throw Error("Invalid runtime key");
    const body = JSON.stringify({ ...data, actor, nonce: randomUUID(), timestamp: Math.floor(Date.now() / 1000) });
    const signature = createHmac("sha256", key).update("dashboard:v1\n").update(body).digest("hex");
    return fetch(`http://127.0.0.1:${port}/dashboard`, {
      method: "POST", body, headers: { "x-shahvex-signature": signature, "Content-Type": "application/json" },
      cache: "no-store", redirect: "error", signal: signal ?? AbortSignal.timeout(8000),
    });
  }
  if (office || !qaiserBulkDashboardEnabled()) return send(office ? 19161 : 19061, keyFile);
  const bulkKey = join(qaiserBulkRuntime(), "dashboard.key");
  if (data.action === "status") {
    const [main, bulk] = await Promise.all([send(19061,keyFile),send(19361,bulkKey).catch(()=>null)]);
    if (!main.ok || !bulk?.ok) return main;
    const [primary,batch] = await Promise.all([main.json(),bulk.json()]);
    if (primary.syncNative) return json(primary);
    type Profile={id:string;enabled:boolean;state:string;remoteAgent?:string;provider?:string};
    const first = (primary.profiles as Profile[]).find(profile=>profile.id==="qaiser-sip-2026");
    const profiles = (batch.profiles as Profile[]).map(profile=>profile.id===first?.id
      ? {...first,remoteAgent:"2026",provider:profile.provider} : profile);
    const count = (state:string)=>profiles.filter(profile=>profile.state===state).length;
    return json({...primary,profiles,controlledBatch:true,capacity:{...primary.capacity,total:profiles.length,
      enabled:profiles.filter(profile=>profile.enabled).length,ready:count("READY"),busy:count("BUSY"),
      disabled:count("DISABLED"),concurrent:primary.capacity.concurrent+batch.capacity.concurrent,
      available:Math.min(primary.capacity.available,1)+batch.capacity.available,
      completed:primary.capacity.completed+batch.capacity.completed}});
  }
  const main = await send(19061,keyFile);
  if (data.id && ["call","recording","live-call","listen","hangup"].includes(data.action) &&
      (main.status===404 || main.status===409)) {
    const batch = await send(19361,bulkKey).catch(()=>null);
    if (batch?.ok || batch?.status===416) {
      await main.body?.cancel();
      return batch;
    }
    await batch?.body?.cancel();
  }
  return main;
}

async function credentialProfiles(actor:string) {
  const snapshots=await Promise.allSettled([
    runtimeRequest(actor,{action:"status"}), runtimeRequest(actor,{action:"status"},undefined,"office"),
  ]);
  const connections=[sipPilot.connectionId,officeInventory.connection];
  return (await Promise.all(snapshots.map(async (result,index)=>{
    if(result.status!=="fulfilled"||!result.value.ok)return [];
    const snapshot=await result.value.json() as {profiles:{id:string;name:string;remoteAgent?:string}[]};
    return snapshot.profiles.map(profile=>({id:profile.id,name:profile.name,username:profile.remoteAgent??profile.id,
      connection:connections[index]}));
  }))).flat();
}

async function cerebrasProfiles(actor:string) {
  const {sipRoster}=await import("@/lib/sip-roster");
  const inventory=await sipRoster(await db({ensureSchema:false}),actor);
  return inventory.map(row=>({id:row.id,name:row.name,username:row.remote??row.id,connection:row.connection}));
}

const cerebrasAssignment=z.strictObject({
  agentIds:z.array(z.string().min(1).max(128)).min(1).max(100),
  keyIds:z.array(z.uuid()).max(10),
  replace:z.boolean().default(false),
  newKey:z.strictObject({label:z.string().trim().min(2).max(80),secret:z.string().trim().regex(/^[!-~]{8,2000}$/)}).optional(),
});

async function saveCerebrasAssignments(actor:string,request:Request) {
  const parsed=cerebrasAssignment.safeParse(await request.json().catch(()=>null));
  if(!parsed.success)return json({message:"Select agents and up to ten Cerebras keys."},400);
  const {agentIds,keyIds,replace,newKey}=parsed.data;
  const agents=await cerebrasProfiles(actor);
  const selected=[...new Set(agentIds)].map(id=>agents.filter(agent=>agent.id===id));
  if(selected.some(matches=>matches.length!==1))return json({message:"One or more SIP profiles are unavailable."},409);
  const requested=[...new Set(keyIds)];
  if(requested.length+Number(Boolean(newKey))>10)return json({message:"A SIP profile can have up to ten Cerebras keys."},400);
  const client=await (await db({ensureSchema:false})).connect();
  try{
    await client.query("BEGIN");
    if(requested.length){
      const keys=await client.query("SELECT id FROM sip_cerebras_keys WHERE id=ANY($1::text[]) FOR SHARE",[requested]);
      if(keys.rowCount!==requested.length)throw Error("A selected Cerebras key is unavailable.");
    }
    if(newKey){
      const id=randomUUID();
      await client.query("INSERT INTO sip_cerebras_keys(id,label,secret_ciphertext,created_by) VALUES($1,$2,$3,$4)",
        [id,newKey.label,encryptCredential(newKey.secret),actor]);
      requested.push(id);
    }
    const targets=selected.flat().sort((a,b)=>a.id.localeCompare(b.id));
    for(const agent of targets){
      const scope=[agent.connection,agent.id];
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["sip-cerebras:"+scope.join(":")]);
      const {rows}=await client.query("SELECT key_id FROM sip_cerebras_key_assignments WHERE connection_id=$1 AND runtime_agent_id=$2 ORDER BY priority",scope);
      const keys=[...new Set([...(replace?[]:rows.map(row=>row.key_id)),...requested])];
      if(keys.length>10)throw Error("At least one selected agent would exceed ten keys.");
      await client.query("DELETE FROM sip_cerebras_key_assignments WHERE connection_id=$1 AND runtime_agent_id=$2",scope);
      if(keys.length)await client.query(`
        INSERT INTO sip_cerebras_key_assignments(connection_id,runtime_agent_id,key_id,priority,assigned_by)
        SELECT $1,$2,id,priority,$4 FROM unnest($3::text[]) WITH ORDINALITY keys(id,priority)
      `,[...scope,keys,actor]);
    }
    await client.query("COMMIT");
    return json({message:`Cerebras assignments saved for ${targets.length} SIP agent(s).`});
  }catch(error){
    await client.query("ROLLBACK");
    const message=error instanceof Error&&/^(A selected|At least one)/.test(error.message)?error.message:"Cerebras assignments could not be saved.";
    return json({message},409);
  }finally{client.release();}
}

export async function PUT(request:Request) {
  const admin=await groqConsoleAdmin();
  if(!admin?.superAdmin||!admin.credentials||!isSameRequestOrigin(request))return json({message:"Credential permission required."},403);
  const view=new URL(request.url).searchParams.get("view");
  if(view==="cerebras-credentials"){
    try{return await saveCerebrasAssignments(admin.id,request);}catch{return json({message:"Cerebras vault unavailable."},503);}
  }
  if(view!=="agent-credentials")return json({message:"Unknown SIP view."},404);
  const parsed=z.strictObject({agentId:z.string().min(1).max(128),groqCredentialId:z.uuid().nullable(),
    newKey:z.strictObject({label:z.string().trim().min(2).max(80),secret:z.string().trim().regex(/^[!-~]{8,2000}$/)}).optional(),
  }).refine(value=>!value.newKey||!value.groqCredentialId).safeParse(await request.json().catch(()=>null));
  if(!parsed.success)return json({message:"Invalid credential assignment."},400);
  try {
    const {agentId,groqCredentialId,newKey}=parsed.data;
    const matching=(await credentialProfiles(admin.id)).filter(profile=>profile.id===agentId);
    if(matching.length!==1)return json({message:"The exact SIP profile is unavailable."},409);
    const pool=await db({ensureSchema:false});
    if(newKey){
      await pool.query(`WITH saved AS (
        INSERT INTO ai_credentials(id,provider,label,secret_ciphertext,created_by,updated_by)
        VALUES($1,'GROQ',$2,$3,$4,$4) RETURNING id
      ) INSERT INTO sip_groq_credentials(connection_id,runtime_agent_id,credential_id,assigned_by)
      SELECT $5,$6,id,$4 FROM saved
      ON CONFLICT(connection_id,runtime_agent_id) DO UPDATE SET
        credential_id=EXCLUDED.credential_id,assigned_by=EXCLUDED.assigned_by,assigned_at=NOW()
      `,[randomUUID(),newKey.label,encryptCredential(newKey.secret),admin.id,matching[0].connection,agentId]);
    }else if(!groqCredentialId){
      await pool.query("DELETE FROM sip_groq_credentials WHERE connection_id=$1 AND runtime_agent_id=$2",[matching[0].connection,agentId]);
    }else{
      const result=await pool.query(`
        INSERT INTO sip_groq_credentials(connection_id,runtime_agent_id,credential_id,assigned_by)
        SELECT $1,$2,id,$4 FROM ai_credentials WHERE id=$3 AND provider='GROQ'
        ON CONFLICT(connection_id,runtime_agent_id) DO UPDATE SET
          credential_id=EXCLUDED.credential_id,assigned_by=EXCLUDED.assigned_by,assigned_at=NOW()
      `,[matching[0].connection,agentId,groqCredentialId,admin.id]);
      if(result.rowCount!==1)return json({message:"The selected Groq key is unavailable."},404);
    }
    return json({message:"SIP Groq key assignment saved for subsequent calls."});
  }catch{return json({message:"SIP credential storage is unavailable."},503);}
}

export async function GET(request: Request) {
  const admin = await groqConsoleAdmin();
  if (!admin?.superAdmin) return json({ error: "SIP administrator access required" }, 403);
  const query = new URL(request.url).searchParams;
  const view = query.get("view") ?? "status";
  const office = query.get("pool") === "office";
  if(view==="inventory"){
    try {
      const {sipRoster}=await import("@/lib/sip-roster");
      const profiles=await sipRoster(await db({ensureSchema:false}),admin.id);
      type WorkerProfile={id:string;remoteAgent:string;enabled:boolean;startedAt?:string;previous?:string;
        activeCall?:{id:string;phase?:string;customer?:string;lead?:string}};
      const workers=new Map<string,WorkerProfile>();
      if(profiles.some(p=>p.connection===officeInventory.connection)){
        const result=await runtimeRequest(admin.id,{action:"status",historyPage:1},AbortSignal.timeout(3500),"office").catch(()=>null);
        if(result?.ok){
          const snapshot=await result.json() as {profiles:WorkerProfile[]};
          for(const w of snapshot.profiles)workers.set(w.id,w);
        }
      }
      return json({profiles:profiles.map(p=>{
        if(p.connection!==officeInventory.connection)return p;
        const w=workers.get(p.id);
        if(!w||w.remoteAgent!==p.remote)return {...p,state:"OFFLINE",callId:null,startedAt:null};
        const active=w.activeCall;
        return {...p,previous:w.previous,phase:active?.phase,customer:active?.customer,lead:active?.lead,
          state:active?"BUSY":!w.enabled?"DISABLED":p.callId?"NOT_READY":p.state,
          callId:active?.id,startedAt:active?w.startedAt:null};
      })});
    } catch {return json({error:"Unable to load SIP assignments."},503);}
  }
  if(view==="cerebras-credentials"){
    if(!admin.credentials)return json({message:"Credential permission required."},403);
    try{
      const pool=await db({ensureSchema:false});
      const [agents,keys,links]=await Promise.all([cerebrasProfiles(admin.id),
        pool.query("SELECT id,label FROM sip_cerebras_keys ORDER BY label,id"),
        pool.query("SELECT runtime_agent_id agent_id,connection_id,key_id FROM sip_cerebras_key_assignments ORDER BY priority"),
      ]);
      return json({agents,credentials:keys.rows,assignments:links.rows.filter(link=>agents.some(agent=>
        link.agent_id===agent.id&&link.connection_id===agent.connection))});
    }catch{return json({message:"Cerebras vault unavailable."},503);}
  }
  if(view==="agent-credentials"){
    if(!admin.credentials)return json({message:"Credential permission required."},403);
    try{
      const pool=await db({ensureSchema:false});
      const [agents,keys,links]=await Promise.all([credentialProfiles(admin.id),
        pool.query("SELECT id,provider,label FROM ai_credentials WHERE provider='GROQ' ORDER BY label"),
        pool.query("SELECT runtime_agent_id agent_id,connection_id,credential_id,'GROQ' provider FROM sip_groq_credentials"),
      ]);
      return json({agents,credentials:keys.rows,assignments:links.rows.filter(link=>agents.some(agent=>
        agent.id===link.agent_id&&agent.connection===link.connection_id))});
    }catch{return json({message:"SIP credential storage is unavailable."},503);}
  }
  if(view==="qaiser-reservations"){
    try {
      const runtime=await runtimeRequest(admin.id,{action:"status"});
      if(!runtime.ok)return json({error:"Qaiser SIP status is unavailable."},503);
      const {rows}=await (await db({ensureSchema:false})).query(`
        SELECT a.id,a.name,a.avatar_url avatar,r.remote_agent remote,r.reservation,
         target.external_campaign_id campaign,
         EXISTS(SELECT 1 FROM sip_cerebras_key_assignments key WHERE key.connection_id=r.connection_id AND key.runtime_agent_id=a.id) "keyStaged"
        FROM sip_disabled_reservations r
        JOIN voip_connections v ON v.id=r.connection_id AND v.deleted_at IS NULL
        JOIN campaign_definitions target ON target.id=r.campaign_id AND target.connection_id=v.id
          AND target.owner_id=v.owner_id AND target.deleted_at IS NULL
        JOIN agents a ON a.id=r.agent_id AND a.deleted_at IS NULL
        WHERE v.id=$1 AND v.owner_id=$2 ORDER BY r.remote_agent
      `,[sipPilot.connectionId,admin.id]);
      return json({agents:rows});
    }catch{return json({error:"Qaiser SIP reservations are unavailable."},503);}
  }
  if (view === "office-identities") {
    try {
      const {default:officeInventory}=await import("@/qaiser-gateway/office/inventory.json");
      const {rows}=await (await db({ensureSchema:false})).query(
        `SELECT a.id,a.name,a.avatar_url avatar FROM agents a
         JOIN voip_agent_assignments v ON v.agent_id=a.id AND v.owner_id=$1 AND v.connection_id=$2
         WHERE a.deleted_at IS NULL`,
        [admin.id,officeInventory.connection]);
      return json({profiles:rows});
    } catch { return json({error:"Office SIP identities could not be loaded"},503); }
  }
  if (view === "canonical-script" || view === "canonical-agents") {
    try {
      const campaignId=query.get("campaignDefinitionId") ?? "";
      if (view === "canonical-script" && (office || process.env.SHAHVEX_QAISER_SIP_CANONICAL === "1")) {
        const { sipPublicationWorkspace }=await import("@/lib/sip-publication-workspace");
        return json(await sipPublicationWorkspace({pool:await db({ensureSchema:false}),campaignId,actor:admin.id,office}));
      }
      if (office && view === "canonical-agents") {
        const {default:inventory}=await import("@/qaiser-gateway/office/inventory.json");
        const {rows:[campaign]}=await (await db({ensureSchema:false})).query(
          "SELECT external_campaign_id FROM campaign_definitions WHERE id=$1 AND owner_id=$2 AND connection_id=$3 AND deleted_at IS NULL",
          [campaignId,admin.id,inventory.connection]);
        if (!campaign) return json({error:"Synchronized campaign not found"},404);
        const upstream=await runtimeRequest(admin.id,{action:"status"},undefined,"office");
        if (!upstream.ok) return json({error:"Office SIP status unavailable"},upstream.status);
        const {profiles}=await upstream.json();
        return json({agents:profiles.filter((profile:{campaignId:string})=>profile.campaignId===campaign.external_campaign_id)
          .map((profile:{id:string;name:string;state:string;remoteAgent?:string;provider?:string})=>({id:profile.id,name:profile.name,state:profile.state,remoteAgent:profile.remoteAgent,provider:profile.provider}))});
      }
      if(!await pilotCampaign(admin.id,campaignId)) return json({error:"Verified campaign route not found"},404);
      const upstream=await runtimeRequest(admin.id,{action:view==="canonical-script"?"script-status":"status",campaignId:sipPilot.externalId,historyPage:1});
      const payload=await upstream.json();
      if(view==="canonical-script" || !upstream.ok) return json(payload,upstream.status);
      const {readSipDisplayProfiles}=await import("@/lib/sip-display-profiles");
      const {qaiserNativeIntake}=await import("@/lib/qaiser-native-intake");
      const [identities,nativeIntake]=await Promise.all([readSipDisplayProfiles(),qaiserNativeIntake(admin.id)]);
      return json({nativeIntake,agents:payload.profiles.filter((profile:{campaignId:string})=>profile.campaignId===sipPilot.externalId)
        .map((profile:{id:string;state:string})=>({...identities.find(item=>item.id===profile.id),id:profile.id,state:profile.state}))});
    } catch(error) {return json({error:error instanceof Error && error.name==="SipPublicationError" ? error.message : "Campaign script could not be loaded"},503);}
  }
  if (view === "history") {
    const filter = z.object({
      page: z.coerce.number().int().min(1).max(100000),
      size: z.coerce.number().int().refine(value=>[10,25,50].includes(value)),
      outcome:z.string().max(80), search:z.string().trim().max(100),
    }).safeParse({page:query.get("page") ?? 1,size:query.get("pageSize") ?? 10,
      outcome:query.get("outcome") ?? "",search:query.get("search") ?? ""});
    if (!filter.success) return json({error:"Invalid history filters"},400);
    try { return json(await sipHistoryOverview({...filter.data,actor:admin.id,search:filter.data.search.toLowerCase(),...(office && {office}),...(query.get("pool")==="all" && {all:true})})); }
    catch { return json({error:"Call history could not be loaded"},503); }
  }
  if (view === "scripts") {
    const { rows } = await (await db({ ensureSchema: false })).query(
      "SELECT id, name FROM campaign_definitions WHERE deleted_at IS NULL AND COALESCE(script,'') <> '' ORDER BY name,id LIMIT 250",
    );
    return json({ scripts: rows });
  }
  if (view === "live-events" || view === "listen") {
    const selected = call.safeParse(query.get("id"));
    if (!selected.success) return json({ error: "Invalid call ID" }, 400);
    if (view === "listen") {
      if (!isSameRequestOrigin(request) && request.headers.get("sec-fetch-site") !== "same-origin")
        return json({ error: "Same-origin access required" }, 403);
      try {
        const result = await runtimeRequest(admin.id, { action: "listen", id: selected.data,
          consent: query.get("consent") === "1" }, request.signal);
        return new Response(result.body, { status: result.status, headers: {
          ...privateHeaders, "Content-Type": result.headers.get("content-type") || "application/json",
          "X-Accel-Buffering": "no", "Cache-Control": "private, no-store, no-transform",
        } });
      } catch { return json({ error: "Live audio unavailable" }, 503); }
    }
    const encoder = new TextEncoder();
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wake: (() => void) | undefined;
    const stop = () => { stopped = true; clearTimeout(timer); wake?.(); };
    request.signal.addEventListener("abort", stop, { once: true });
    return new Response(new ReadableStream({
      async start(controller) {
        let previous = "";
        try {
          // Reopen periodically so the normal administrator authorization is rechecked.
          const until = Date.now() + 45000;
          while (!stopped && Date.now() < until) {
            const result = await runtimeRequest(admin.id, { action: "live-call", id: selected.data },
              AbortSignal.any([request.signal, AbortSignal.timeout(5000)]));
            if (!result.ok) { await result.body?.cancel(); break; }
            const snapshot = await result.json();
            const data = JSON.stringify(snapshot);
            if (!stopped) controller.enqueue(encoder.encode(data === previous ? ": keepalive\n\n" : `data: ${data}\n\n`));
            if (!snapshot.active) break;
            previous = data;
            await new Promise<void>(resolve => { wake = resolve; timer = setTimeout(resolve, 1500); });
          }
        } catch { /* The browser reconnects and receives an authoritative snapshot. */ }
        finally {
          request.signal.removeEventListener("abort", stop);
          if (!stopped) controller.close();
        }
      },
      cancel: stop,
    }), { headers: { ...privateHeaders, "Content-Type": "text/event-stream", "X-Accel-Buffering": "no",
      "Cache-Control": "private, no-store, no-transform" } });
  }
  if (!["status", "call", "recording", "script-status"].includes(view)) return json({ error: "Unknown SIP view" }, 400);
  const callId = call.safeParse(query.get("id"));
  const campaign = campaignIdSchema.safeParse(query.get("campaignId"));
  if (view === "script-status" && !campaign.success) return json({ error: "Invalid campaign ID" }, 400);
  if (["call", "recording"].includes(view) && !callId.success) return json({ error: "Invalid call ID" }, 400);
  const historyPage = z.coerce.number().int().min(1).max(100000).optional().safeParse(query.get("historyPage") ?? undefined);
  if (!historyPage.success) return json({ error: "Invalid history page" }, 400);
  try {
    if(callId.success&&(view==="call"||view==="recording")){
      const {archivedSipCall}=await import("@/lib/sip-history-overview");
      const archived=await archivedSipCall(callId.data,view==="recording",request,admin.id);
      if(archived)return archived;
    }
    const result = await runtimeRequest(admin.id, {
      action: view, historyPage: historyPage.data, campaignId: campaign.data, id: callId.data, range: request.headers.get("range") ?? undefined,
      download: query.get("download") === "1",
    }, undefined, office ? "office" : undefined);
    if(view==="status" && result.ok && (office || query.get("admission")==="1")) {
      const snapshot=await result.json();
      if(office) {
        // An idle worker is insufficient evidence to advertise native admission.
        const runtime=dirname(officeSipKeyFile());
        const active=snapshot.profiles.some((profile:{activeCall?:unknown})=>Boolean(profile.activeCall));
        const permit=await readFile(join(runtime,"pilot-permit.json"),"utf8").then(text=>JSON.parse(text)).catch(()=>null);
        const armed=permit?.recordingConsent===true && Number.isFinite(permit.expiresAt) && permit.expiresAt>Date.now();
        const pilot=await readFile(join(runtime,"pilot-publication.json"),"utf8").then(text=>JSON.parse(text)).catch(()=>null);
        return json({...snapshot,pilotScript:pilot?.revision?.startsWith?.("office-fecpl-internal-pilot-")===true,admissible:0,dialerState:active?"Verified on call":armed?"Permit armed · dialer unverified":"Pilot gate closed"});
      }
      if (snapshot.syncNative) return json({...snapshot,admissible:snapshot.capacity.available});
      const {qaiserNativeIntake}=await import("@/lib/qaiser-native-intake");
      const native=await qaiserNativeIntake(admin.id);
      return json({...snapshot,admissible:native==="READY"?Math.min(snapshot.capacity.available,snapshot.controlledBatch?1:Infinity):0,
        dialerState:snapshot.controlledBatch?"Expanded roster requires a controlled call permit":native==="UNVERIFIED"?"Dialer unverified":native});
    }
    const headers = new Headers(privateHeaders);
    for (const name of ["content-type", "content-length", "content-range", "accept-ranges", "content-disposition"]) {
      const value = result.headers.get(name);
      if (value) headers.set(name, value);
    }
    if (view === "status" && result.status === 404) return json({ state: "ERROR", error: "SIP dashboard runtime is not available" }, 503);
    return new Response(result.body, { status: result.status, headers });
  } catch {
    return json({ state: "OFFLINE", error: "Dedicated SIP runtime is unreachable" }, 503);
  }
}

export async function PATCH(request: Request) {
  const admin = await groqConsoleAdmin();
  if (!admin?.superAdmin || !isSameRequestOrigin(request)) return json({ error: "SIP administrator access required" }, 403);
  // Bound the request even when the client omits Content-Length.
  const reader = request.body?.getReader();
  if (!reader) return json({ error: "Configuration required" }, 400);
  const decoder = new TextDecoder();
  let input = "", bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 2500000) { await reader.cancel(); return json({ error: "Configuration is too large" }, 413); }
      input += decoder.decode(value, { stream: true });
    }
    input += decoder.decode();
  } catch { return json({ error: "Invalid configuration" }, 400); }
  let data: z.infer<typeof change>;
  try { data = change.parse(JSON.parse(input)); }
  catch { return json({ error: "Invalid configuration" }, 400); }
  if (data.action === "update" && typeof data.patch?.scriptId === "string") {
    const scriptId = z.uuid().safeParse(data.patch.scriptId);
    if (!scriptId.success) return json({ error: "Invalid script assignment" }, 400);
    const { rows } = await (await db({ ensureSchema: false })).query(
      "SELECT script FROM campaign_definitions WHERE id=$1 AND deleted_at IS NULL", [scriptId.data],
    );
    if (!rows[0]?.script) return json({ error: "Script unavailable" }, 404);
    data.patch = { ...data.patch, script: rows[0].script };
  }
  if (data.action==="update" && data.patch?.script!==undefined && !scriptText.safeParse(data.patch.script).success)
    return json({error:"Scripts must contain at most 200,000 Unicode characters."},400);
  try {
    if ("campaignDefinitionId" in data) {
      const {campaignDefinitionId,...mutation}=data;
      const office=new URL(request.url).searchParams.get("pool")==="office";
      if (office || process.env.SHAHVEX_QAISER_SIP_CANONICAL === "1") {
        const { sipPublicationWorkspace }=await import("@/lib/sip-publication-workspace");
        return json(await sipPublicationWorkspace({pool:await db({ensureSchema:false}),campaignId:campaignDefinitionId,
          actor:admin.id,office,mutation}));
      }
      if(mutation.action==="script-prepare" || mutation.execution) return json({error:"Structured preparation requires Office SIP"},400);
      if(!await pilotCampaign(admin.id,campaignDefinitionId)) return json({error:"Verified campaign route not found"},404);
      const result=await runtimeRequest(admin.id,{...mutation,campaignId:sipPilot.externalId});
      return json(await result.json(),result.status);
    }
    const result = await runtimeRequest(admin.id, data);
    if (result.status === 404) return json({ error: "SIP profile or dashboard runtime not available" }, 404);
    return json(await result.json(), result.status);
  } catch(error) {
    if (error instanceof Error && error.name==="SipPublicationError") return json({error:error.message},409);
    return json({ error: "Dedicated SIP runtime is unreachable" }, 503);
  }
}


export async function POST(request: Request) {
  const admin = await groqConsoleAdmin();
  if (!admin?.superAdmin || !isSameRequestOrigin(request)) return json({ error: "SIP administrator access required" }, 403);
  const id = call.safeParse(new URL(request.url).searchParams.get("id"));
  if (!id.success) return json({ error: "Invalid call ID" },400);
  try {
    const result = await runtimeRequest(admin.id, { action: "hangup", id: id.data });
    return json(await result.json(), result.status);
  } catch { return json({ error: "Call termination could not connect" },503); }
}
