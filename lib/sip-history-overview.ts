import "server-only";
import { db } from "./database";
import { readdir, readFile } from "node:fs/promises";
import { existsSync, createReadStream } from "node:fs";
import { dirname, join } from "node:path";
import { readSipDisplayProfiles, sipDisplayIds } from "./sip-display-profiles";
import { readyStats } from "@/app/controler/groq-agents/ready-stats";
import { sipOutcome, hangupCause } from "@/app/controler/groq-agents/ready-outcomes";

import officeInventory from "../qaiser-gateway/office/inventory.json";

const officeCallId = /^(?:904[0-9]|91[0-9]{2})[a-f0-9]{4}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const qaiserCallId = /^(?:903[0-4]|905[0-9])[a-f0-9]{4}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type Entry = { dialerId?:string; id:string; agentId:string; campaignId?:string; startedAt:string; endedAt:string; duration?:number; cause?:string; reason?:string };

export function officeSipKeyFile() {
  return process.env.SHAHVEX_OFFICE_SIP_DASHBOARD_KEY_FILE || join(process.cwd(),".data","office-sip-runtime","dashboard.key");
}

function diagnosticRuntime() {
  return join(process.cwd(), ".data", "qaiser-diagnostic-runtime");
}

function isDiagnosticRecord(record: { connection?: string; campaignId?: string; callId?: string; agentId?: string }) {
  return record.connection === "diagnostic-sip" && record.campaignId === "204" &&
    typeof record.callId === "string" && /^9030/.test(record.callId) &&
    typeof record.agentId === "string" && /^[a-f0-9-]{36}$/.test(record.agentId);
}

async function diagnosticProfiles(actor?: string) {
  if (!actor) return new Set<string>();
  const { rows } = await (await db({ensureSchema:false})).query(
    "SELECT b.agent_id FROM voip_agent_assignments b JOIN voip_connections v ON v.id=b.connection_id AND v.owner_id=b.owner_id WHERE b.owner_id=$1 AND b.agent_id='ddb9dbd9-e1e6-41e3-a3e0-42e9f4f02e5f' AND v.deleted_at IS NULL",
    [actor],
  );
  return new Set<string>(rows.map(row=>row.agent_id));
}

export function qaiserBulkRuntime() {
  return join(process.cwd(),".data","qaiser-sip-expanded-staged");
}

export function qaiserBulkDashboardEnabled() {
  return process.env.SHAHVEX_QAISER_BULK_DASHBOARD==="1" ||
    existsSync(join(qaiserBulkRuntime(),"dashboard.active"));
}

async function sipHistoryEntries({outcome,search,office,actor}: {outcome:string;search:string;office:boolean;actor?:string}) {
  const keyFile = office ? officeSipKeyFile() : process.env.SHAHVEX_SIP_DASHBOARD_KEY_FILE;
  const runtime = keyFile ? dirname(keyFile) : join(process.cwd(),".data","qaiser-sip-runtime");
  const diagnosticIds = office ? new Set<string>() : await diagnosticProfiles(actor);
  const dirs = [join(runtime,"history")];
  if (!office) dirs.push(join(diagnosticRuntime(),"history"));
  if (!office && qaiserBulkDashboardEnabled()) dirs.push(join(qaiserBulkRuntime(),"history"));
  const [fileSets,profiles] = await Promise.all([
    Promise.all(dirs.map(async dir => {
      const files = await readdir(dir,{withFileTypes:true}).catch(error=>{if(error.code==="ENOENT")return [];throw error;});
      return files.map(file=>({dir,file}));
    })),
    office ? officeInventory.agents : readSipDisplayProfiles(),
  ]);
  const agentIds = new Set<string>(office ? officeInventory.agents.map(agent=>agent.id) : sipDisplayIds);
  const callId = office ? officeCallId : qaiserCallId;
  const names = new Map<string,string>(profiles.map(profile=>[profile.id,profile.name.toLowerCase()]));
  const entries:Entry[] = [];
  const ids = fileSets.flat().filter(({file})=>file.isFile() && file.name.endsWith(".json") && callId.test(file.name.slice(0,-5)));
  // Limit simultaneous reads and return list metadata only, leaving transcripts to the call-details API.
  for (let offset=0; offset<ids.length; offset+=32) {
    const batch = await Promise.all(ids.slice(offset,offset+32).map(async ({dir,file})=>{
      try {
        const record = JSON.parse(await readFile(join(dir,file.name),"utf8"));
        const expandedIdentity = (!office && dir===join(diagnosticRuntime(),"history") && isDiagnosticRecord(record) && diagnosticIds.has(record.agentId)) || (office
          ? record.connection==="office-sip" && /^91[0-9]{2}/.test(record.callId)
          : record.connection==="qaiser-sip" && /^905[0-9]/.test(record.callId)) &&
          /^[A-Za-z0-9_-]{1,128}$/.test(record.agentId);
        if (dir===join(diagnosticRuntime(),"history") && (!isDiagnosticRecord(record) || !diagnosticIds.has(record.agentId))) return;
        if (record.callId !== file.name.slice(0,-5) || (!agentIds.has(record.agentId) && !expandedIdentity)
          || !Number.isFinite(Date.parse(record.startedAt)) || !Number.isFinite(Date.parse(record.endedAt))) return;
        return {id:record.callId,dialerId:record.dialerId,agentId:record.agentId,startedAt:record.startedAt,endedAt:record.endedAt,
          campaignId:typeof record.campaignId==="string" ? record.campaignId : undefined,
          duration:Number.isFinite(record.durationSeconds) ? record.durationSeconds : undefined,
          cause:hangupCause(record),reason:typeof record.endReason==="string" ? record.endReason : undefined} satisfies Entry;
      } catch { /* Skip incomplete or unreadable records. */ }
    }));
    for (const entry of batch) if (entry) entries.push(entry);
  }
  return entries.filter(entry=> (!outcome || sipOutcome(entry.reason).filter === outcome)
    && (!search || names.get(entry.agentId)?.includes(search) || entry.agentId.includes(search)));
}

export async function sipHistoryOverview({page,size,outcome,search,office=false,all=false,actor,connection}: {
  page:number;size:number;outcome:string;search:string;office?:boolean;all?:boolean;actor?:string;connection?:string;
}) {
  const matches=(await Promise.all((all ? [false,true] : [office]).map(pool=>sipHistoryEntries({outcome,search,office:pool,actor})))).flat();
  if(connection){
    const {rows}=await (await db({ensureSchema:false})).query('SELECT agent_id FROM voip_agent_assignments WHERE owner_id=$1 AND connection_id=$2',[actor,connection]);
    const ids=new Set(rows.map(row=>row.agent_id));
    for(let i=matches.length-1;i>=0;i--){
      const item=matches[i];
      if(item.dialerId?item.dialerId!==connection:connection!==officeInventory.connection&&!ids.has(item.agentId))matches.splice(i,1);
    }
  }
  matches.sort((a,b)=>Date.parse(b.startedAt)-Date.parse(a.startedAt) || b.id.localeCompare(a.id));
  return {calls:matches.slice((page-1)*size,page*size),total:matches.length,stats:readyStats(matches)};
}

// Completed calls remain accessible to the authorized dashboard when a dialer retires.
function customerPhone(record:{metadata?:{phoneNumber?:unknown}}) {
  const phone=record.metadata?.phoneNumber;
  return typeof phone==="string" && /^\+?[0-9]{3,20}$/.test(phone) ? phone : undefined;
}

// The SIP worker persists the same call record at connection and completion.
export async function liveCustomerPhone(id:string,agentId:string) {
  const office=officeCallId.test(id);
  if(!office&&!qaiserCallId.test(id))return;
  const home=office?dirname(officeSipKeyFile()):dirname(process.env.SHAHVEX_SIP_DASHBOARD_KEY_FILE||join(process.cwd(),".data","qaiser-sip-runtime","dashboard.key"));
  for(const dir of office?[home]:[home,qaiserBulkRuntime()]){
    const item=await readFile(join(dir,"history",id+".json"),"utf8").then(raw=>JSON.parse(raw)).catch(()=>null);
    if(item?.callId===id&&item.agentId===agentId&&item.connection===(office?"office-sip":"qaiser-sip"))return customerPhone(item);
  }
}

export async function archivedSipCall(id:string, recording:boolean, request:Request, actor?:string) {
  if(!qaiserCallId.test(id)&&!officeCallId.test(id))return null;
  const office=officeCallId.test(id);
  const file=office?officeSipKeyFile():process.env.SHAHVEX_SIP_DASHBOARD_KEY_FILE;
  const home=file?dirname(file):join(process.cwd(),".data","qaiser-sip-runtime");
  const headers:Record<string,string>={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"};
  for(const dir of office?[home]:[home,qaiserBulkRuntime(),diagnosticRuntime()]){
    const raw=await readFile(join(dir,"history",id+".json"),"utf8").catch(()=>null);
    if(!raw)continue;
    const item=JSON.parse(raw);
    if(item.callId!==id||!Number.isFinite(Date.parse(item.endedAt))||
      (dir===diagnosticRuntime() ? !isDiagnosticRecord(item) : (item.connection&&item.connection!==(office?"office-sip":"qaiser-sip"))))return null;
    if(dir===diagnosticRuntime() && !(await diagnosticProfiles(actor)).has(item.agentId))return null;
    const audio=join(dir,"bridge","recordings",id+".wav");
    const {stat}=await import("node:fs/promises");
    const size=item.recordingId===id?(await stat(audio).catch(()=>null))?.size:0;
    if(!recording)return Response.json({id,customerPhone:customerPhone(item),agentId:item.agentId,startedAt:item.startedAt,endedAt:item.endedAt,
      duration:item.durationSeconds,campaignId:item.campaignId,cause:hangupCause(item),reason:item.endReason,requests:item.providerRequests??item.groqRequests,
      latency:item.latency??[],recording:!!size&&size>44,transcript:item.transcript??[]},{headers});
    if(!size||size<=44)return null;
    const range=request.headers.get("range");
    const parts=range?.match(/^bytes=(\d*)-(\d*)$/);
    const start=parts?.[1]?Number(parts[1]):parts?.[2]?Math.max(0,size-Number(parts[2])):0;
    const end=parts?.[1]&&parts[2]?Math.min(size-1,Number(parts[2])):size-1;
    if(range&&(!parts||(!parts[1]&&!parts[2])||start>end||!Number.isSafeInteger(start)))
      return new Response(null,{status:416,headers:{...headers,"Content-Range":"bytes */"+size}});
    const source=createReadStream(audio,{start,end});
    const chunks=source[Symbol.asyncIterator]();
    const body=new ReadableStream<Uint8Array>({
      async pull(controller){
        const chunk=await chunks.next();
        if(chunk.done)controller.close();
        else controller.enqueue(chunk.value);
      },
      cancel(){source.destroy();}
    });
    const download=new URL(request.url).searchParams.get("download")==="1";
    return new Response(body,{status:range?206:200,
      headers:{...headers,"Content-Type":"audio/wav","Content-Length":String(end-start+1),"Accept-Ranges":"bytes",
       "Content-Disposition":(download?"attachment":"inline")+'; filename="SIP-'+id+'.wav"',
       ...(range?{"Content-Range":"bytes "+start+"-"+end+"/"+size}:{})}});
  }
  return null;
}
