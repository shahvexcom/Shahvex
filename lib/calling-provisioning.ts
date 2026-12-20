import * as office from "../qaiser-gateway/office/inventory.json";
import { compile } from "../qaiser-gateway/campaign-scripts.cjs";
import { createHash } from "node:crypto";
import { callingProfile, integrations, scriptSource, type Integration } from "./calling-management";

type VerifiedRoute = {
  connectionId:string; extension:string; remoteAgent:string; integration:Integration;
  /** Adapter reservation ID from trusted route inventory, never supplied by the configuration form. */
  reservationId:string; verified:boolean;
};
type Binding = {agentId:string; route:VerifiedRoute; active:boolean};
type Adapter = {integration:Integration; available:boolean; contextBytes:number; supportedModels:ReadonlySet<string>};
type PublishedScript = {campaignId:string; connectionId:string; revision:string; source:string};

/** Side-effect-free admission for an isolated adapter. Live binding changes require a runtime lease. */
export function prepareCallingRegistration({
  agentId,config,route,adapter,published,bindings,
}:{
  agentId:string; config:unknown; route:VerifiedRoute; adapter:Adapter;
  published?:PublishedScript; bindings:readonly Binding[];
}) {
  const profile=callingProfile.parse(config);
  if(bindings.some(binding=>binding.agentId===agentId && binding.active))
    throw Error("Finish the active call before changing the runtime binding.");
  if(!adapter.available || adapter.integration!==profile.integration || !adapter.supportedModels.has(profile.model))
    throw Error("The requested runtime adapter or model has not been verified.");
  if(!route.verified || route.connectionId!==profile.connectionId || route.integration!==profile.integration ||
      route.extension!==profile.extension || route.remoteAgent!==profile.remoteAgent || !route.reservationId)
    throw Error("Verify the exact dialer route before registration.");
  const others=bindings.filter(binding=>binding.agentId!==agentId);
  const transport=integrations[profile.integration].transport;
  if(others.some(({route:current})=>
    (transport==="SIP" && integrations[current.integration].transport==="SIP" && current.reservationId===route.reservationId) ||
    (current.connectionId===route.connectionId &&
      (current.remoteAgent===route.remoteAgent ||
       (integrations[current.integration].transport===transport &&
        (current.reservationId===route.reservationId || (transport==="AudioSocket" && current.extension===route.extension)))))))
    throw Error("The dialer route or runtime reservation is already bound.");
  const sipLimit=profile.integration==="sip-cerebras" ? 110 : profile.connectionId===office.connection ? 10 : 5;
  if(transport==="SIP" && others.filter(({route:current})=>integrations[current.integration].transport==="SIP" &&
      current.connectionId===profile.connectionId).length>=sipLimit)
    throw Error(`The SIP runtime has ${sipLimit===5 ? "five" : sipLimit===10 ? "ten" : sipLimit} provisioned slots on this connection.`);
  if(profile.scriptMode==="inherit" && (!published || published.connectionId!==profile.connectionId || published.campaignId!==profile.campaignId))
    throw Error("Publish a script for the selected dialer and campaign.");
  const script=scriptSource.parse(profile.scriptMode==="override"?profile.script:published?.source);
  const contextSource=transport==="SIP" && script.includes("## Reference FAQ (optional, non-binding)") ? compile(script).core : script;
  if(!Number.isSafeInteger(adapter.contextBytes) || adapter.contextBytes<1 || Buffer.byteLength(contextSource)>adapter.contextBytes)
    throw Error("The script exceeds this adapter’s verified context budget. Preserve mandatory instructions and revise the script before registration.");
  const scriptRevision=profile.scriptMode==="override"?createHash("sha256").update(script).digest("hex"):published!.revision;
  return {agentId,route:{...route},provider:integrations[profile.integration].provider,
    profile:{...profile},script,scriptRevision};
}

type Registration = ReturnType<typeof prepareCallingRegistration>;
type BoundAdapter = {
  /** Atomically enroll a disabled binding and return its immutable runtime binding handle. */
  stage(registration:Registration):Promise<string>;
  enable(handle:string):Promise<void>;
  disable(handle:string):Promise<void>;
  remove(handle:string):Promise<void>;
};
type CurrentBinding = {adapter:BoundAdapter;handle:string;enabled:boolean};

export async function replaceCallingBinding({
  registration,target,current,withLease,commit,
}:{
  registration:Registration; target:BoundAdapter; current?:CurrentBinding;
  /** The adapter implementation must exclude admissions and verify idleness while holding this lease. */
  withLease:<T>(agentId:string,operation:()=>Promise<T>)=>Promise<T>;
  commit:(handle:string)=>Promise<void>;
}) {
  return withLease(registration.agentId,async()=>{
    const staged=await target.stage(registration);
    try {
      if(current?.enabled) await current.adapter.disable(current.handle);
      if(registration.profile.enabled) await target.enable(staged);
      await commit(staged);
    } catch(error) {
      const rollback:unknown[]=[];
      try { await target.disable(staged); await target.remove(staged); } catch(failure) { rollback.push(failure); }
      // Keep the previous binding disabled when the staged binding could not be cleared.
      if(!rollback.length && current?.enabled) {
        try { await current.adapter.enable(current.handle); } catch(failure) { rollback.push(failure); }
      }
      if(rollback.length) throw new AggregateError([error,...rollback],"Runtime rollback needs operator reconciliation.");
      throw error;
    }
    if(current) {
      try {await current.adapter.remove(current.handle);}
      catch {return {handle:staged,retiredBindingCleanupPending:true};}
    }
    return {handle:staged,retiredBindingCleanupPending:false};
  });
}
