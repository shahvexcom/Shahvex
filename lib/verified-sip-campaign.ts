/** Existing verified pilot bridge. Future routes require an explicit connection-scoped binding. */
export const sipPilot = {
  connectionId:"18c899af-be4c-451e-bf31-ade688788dba",
  campaignDefinitionId:"d06df5da-c2db-447e-9025-58c765eec624",
  dialerHost:"ahleads.callairhosting.com",
  externalId:"204",
} as const;

export function isVerifiedSipCampaign(row:{id:string; external_campaign_id:string; server_url:string}) {
  if(row.id!==sipPilot.campaignDefinitionId || row.external_campaign_id!==sipPilot.externalId) return false;
  try {return new URL(row.server_url).hostname===sipPilot.dialerHost;} catch {return false;}
}
