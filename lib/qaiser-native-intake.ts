import "server-only";
import { db } from "./database";
import { decryptCredential } from "./credential-crypto";
import { isVerifiedSipCampaign, sipPilot } from "./verified-sip-campaign";
import { parseVicidialTable } from "./campaign-config";
import { vicidialRequest } from "./vicidial";

type IntakeState = "READY" | "INCALL" | "PAUSED" | "QUEUE" | "CLOSER" | "DEAD" | "DISPO" | "OFFLINE" | "UNVERIFIED";
let cached: {owner:string;expires:number;result:Promise<IntakeState>} | undefined;

async function readNativeIntake(owner:string):Promise<IntakeState> {
  const {rows:[route]}=await (await db({ensureSchema:false})).query(
    `SELECT d.id,d.external_campaign_id,c.server_url,c.username,c.secret_ciphertext
     FROM campaign_definitions d JOIN voip_connections c ON c.id=d.connection_id AND c.owner_id=d.owner_id
     WHERE d.id=$1 AND c.id=$2 AND d.owner_id=$3 AND d.deleted_at IS NULL AND c.deleted_at IS NULL`,
    [sipPilot.campaignDefinitionId,sipPilot.connectionId,owner]);
  if(!route || !isVerifiedSipCampaign(route)) return "UNVERIFIED";
  const body=await vicidialRequest(route.server_url,route.username,decryptCredential(route.secret_ciphertext),
    {function:"agent_status",agent_user:"2026",stage:"pipe",header:"YES"},false,2500);
  if(/^ERROR: agent_status AGENT NOT LOGGED IN\b/i.test(body.trim())) return "OFFLINE";
  const row=parseVicidialTable(body).find(item=>item.campaign_id===sipPilot.externalId);
  const status=row?.status;
  if(status==="READY" || status==="INCALL" || status==="PAUSED" || status==="QUEUE" ||
      status==="CLOSER" || status==="DEAD" || status==="DISPO") return status;
  return "UNVERIFIED";
}

export function qaiserNativeIntake(owner:string) {
  if(cached?.owner!==owner || cached.expires<=Date.now()) {
    const result=readNativeIntake(owner).catch(()=>"UNVERIFIED" as const);
    cached={owner,expires:Date.now()+15000,result};
  }
  return cached.result;
}
