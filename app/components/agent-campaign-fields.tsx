"use client";
import { useEffect, useState } from "react";
import { CustomSelect } from "./custom-select";

export type SipRouteRequest = {connectionId:string;campaignId:string|null;destination:string;remote:string};
type Assignment = {
  sip_route_request?:SipRouteRequest|null;
  campaign_definition_id?: string;
  preferred_category_id?: string;
  preferred_campaign_id?: string;
};
type Campaign = { id: string; name: string; category_id: string | null; external_campaign_id: string; connection_id:string };
type Category = { id: string; name: string };
export function AgentCampaignFields({ value, onChange }: { value: Assignment; onChange: (next: Assignment) => void }) {
  const [data, setData] = useState<{ campaigns: Campaign[]; categories: Category[]; dynamicSipAssignments?:boolean; connections:{id:string;name:string}[] } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/admin/campaigns", { cache: "no-store", signal: controller.signal })
      .then(async response => { const result = await response.json(); if (!response.ok) throw Error(result.error || "Unable to load campaigns"); setData(result); })
      .catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, []);
  const current = data?.campaigns.find(c => c.id === value.campaign_definition_id);
  const category = value.preferred_category_id || current?.category_id || "";
  const route=value.sip_route_request;
  const updateRoute=(next:Partial<SipRouteRequest>)=>onChange({sip_route_request:{
    campaignId:null,connectionId:"",destination:"",remote:"",...route,...next,
  }});
  return <>
    <div className="agent-form-section"><span>Campaign assignment<small>Assign a campaign now, or select a category and campaign ID for a future campaign.</small></span></div>
    {error && <p role="alert" className="agent-form-error">{error}</p>}
    {data?.dynamicSipAssignments&&<label>Calling integration<CustomSelect value={route?"sip":"audio"} onChange={event=>{
      if(event.target.value==="sip")updateRoute({connectionId:current?.connection_id??"",campaignId:current?.id??null});
      else onChange({sip_route_request:null});
    }}><option value="audio">AudioSocket</option><option value="sip">SIP</option></CustomSelect></label>}
    {data?.dynamicSipAssignments&&route&&<>
      <label>Dialer connection<CustomSelect required value={route.connectionId} onChange={event=>updateRoute({connectionId:event.target.value,campaignId:null})}>
        <option value="">Select a saved dialer</option>{data.connections.map(connection=><option key={connection.id} value={connection.id}>{connection.name}</option>)}
      </CustomSelect></label>
      <label>SIP destination<input required inputMode="numeric" pattern="[0-9]{4}" maxLength={4} value={route.destination} onChange={event=>updateRoute({destination:event.target.value})}/></label>
      <label>Remote Agent ID<input required pattern="[a-z0-9_\-]{2,20}" maxLength={20} value={route.remote} onChange={event=>updateRoute({remote:event.target.value})}/></label>
      <label>Requested campaign<CustomSelect value={route.campaignId??""} onChange={event=>updateRoute({campaignId:event.target.value||null})}>
        <option value="">Unassigned</option>{data.campaigns.filter(c=>c.connection_id===route.connectionId).map(c=><option key={c.id} value={c.id}>{c.name} · {c.external_campaign_id}</option>)}
      </CustomSelect><small>New routing requests become selectable in VoIP after the reservation and dialer route are verified.</small></label>
    </>}
    <label>Category<CustomSelect disabled={!data} value={category} onChange={event => onChange({ preferred_category_id: event.target.value, campaign_definition_id: "", preferred_campaign_id: "" })}>
      <option value="">No category preference</option>{data?.categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
    </CustomSelect></label>
    <label>Campaign<CustomSelect disabled={!data} value={value.campaign_definition_id || ""} onChange={event => {
      const campaign = data?.campaigns.find(c => c.id === event.target.value);
      onChange({ campaign_definition_id: event.target.value, preferred_category_id: campaign?.category_id || category, preferred_campaign_id: campaign?.external_campaign_id || "" });
    }}><option value="">Future campaign / unassigned</option>{data?.campaigns.filter(c => !category || c.category_id === category).map(c => <option key={c.id} value={c.id}>{c.name} · {c.external_campaign_id}</option>)}</CustomSelect></label>
    {!value.campaign_definition_id && <label>Future VICIdial campaign ID (optional)<input maxLength={80} pattern="[A-Za-z0-9_-]*" placeholder="e.g. CPA_01" value={value.preferred_campaign_id || ""} onChange={event => onChange({ preferred_campaign_id: event.target.value })} /><small>Matching campaigns will show this agent selected when you create them. Leave blank to match any new campaign in this category.</small></label>}
  </>;
}
