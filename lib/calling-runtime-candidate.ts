import { randomUUID } from "node:crypto";
import { prepareCallingRegistration } from "./calling-provisioning";
import type { Integration } from "./calling-management";

type Inputs = Parameters<typeof prepareCallingRegistration>[0];
type Prepared = ReturnType<typeof prepareCallingRegistration>;
type RuntimeOptions = {
  loadPublished(connectionId:string,campaignId:string):Promise<Inputs["published"]>;
  respond:Record<Integration,(input:{script:string; utterance:string; revision:string})=>Promise<string>>;
};

/** Registry candidate for isolated runtime workers. Adapters must supply authenticated route identities. */
export function createCallingRuntime({loadPublished,respond}:RuntimeOptions) {
  const registry = new Map<string,Inputs>();
  const locks = new Set<string>();
  const calls = new Map<string,Prepared>();

  function bindings() {
    return [...registry].map(([agentId,entry])=>({agentId,route:entry.route,active:calls.has(agentId)}));
  }

  async function register(input:Omit<Inputs,"bindings">) {
    if (locks.has(input.agentId) || calls.has(input.agentId)) throw Error("The agent has an active call or update.");
    locks.add(input.agentId);
    try {
      const verified=prepareCallingRegistration({...input,bindings:bindings()});
      registry.set(input.agentId,{...input,config:verified.profile,route:verified.route,bindings:[]});
      return {agentId:input.agentId,enabled:verified.profile.enabled};
    } finally {locks.delete(input.agentId);}
  }

  async function admit({agentId,connectionId,campaignId,reservationId}:{
    agentId:string;connectionId:string;campaignId:string;reservationId:string;
  }) {
    if (locks.has(agentId) || calls.has(agentId)) throw Error("Reservation already busy.");
    const entry=registry.get(agentId);
    if (!entry || entry.route.connectionId!==connectionId || entry.route.reservationId!==reservationId)
      throw Error("No verified agent binding for this route.");
    locks.add(agentId);
    try {
      const prepared=prepareCallingRegistration({...entry,bindings:bindings(),
        published:await loadPublished(connectionId,campaignId)});
      if (!prepared.profile.enabled || prepared.profile.campaignId!==campaignId)
        throw Error("Agent disabled or assigned to another campaign.");
      const id=randomUUID();
      calls.set(agentId,prepared);
      let active=true;
      return {
        id,agentId,connectionId,campaignId,integration:prepared.profile.integration,revision:prepared.scriptRevision,
        async turn(utterance:string) {
          if(!active) throw Error("Call ended.");
          return respond[prepared.profile.integration]({script:prepared.script,utterance,revision:prepared.scriptRevision});
        },
        end() {if(active){active=false;calls.delete(agentId);}},
      };
    } finally {locks.delete(agentId);}
  }
  return {register,admit,status:(id:string)=>calls.has(id)?"BUSY":locks.has(id)?"RESERVED":
    registry.has(id) ? (registry.get(id)?.config as Prepared["profile"]).enabled ? "READY" : "DISABLED" : "OFFLINE"};
}
