"use client";

import Image from "next/image";
import { useCallback, useEffect, useState } from "react";
import { integrations, type CallingProfile, type Integration } from "@/lib/calling-management";
import { sipPilot } from "@/lib/verified-sip-campaign";
import { ConsoleModal } from "@/app/controler/groq-agents/console";
import { CustomSelect } from "./custom-select";

const endpoint="/api/admin/calling-management";
type Row={id:string;revision:string;config:CallingProfile};
type Campaign={id:string;name:string;connection_id:string;external_campaign_id:string};
type Inventory={profiles:Row[];connections:{id:string;name:string}[];campaigns:Campaign[];
  linked:{id:string;name:string;campaign_id:string;integration:Integration}[]};
const blank:CallingProfile={name:"",portrait:"",integration:"sip-groq",connectionId:"",campaignId:"",extension:"",
  remoteAgent:"",model:"openai/gpt-oss-20b",voice:"lauren",speed:1.1,gainDb:3,greeting:"",scriptMode:"inherit",
  script:"",enabled:false,recording:"off",stt:"parakeet",silenceSeconds:22,interruptionMs:220};

async function request<T>(url=endpoint,payload?:object,signal?:AbortSignal):Promise<T>{
  const response=await fetch(url,{cache:"no-store",signal,...(payload && {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)})});
  const data=await response.json();
  if(!response.ok) throw Error(data.error || "Request failed.");
  return data;
}
function useInventory(){
  const [data,setData]=useState<Inventory>();
  const [error,setError]=useState("");
  const reload=useCallback((signal?:AbortSignal)=>request<Inventory>(endpoint,undefined,signal).then(setData)
    .catch(error=>{if(!signal?.aborted)setError(error.message);}),[]);
  useEffect(()=>{const abort=new AbortController();void reload(abort.signal);return ()=>abort.abort();},[reload]);
  return {data,error,reload};
}

export function CallingProfiles({readOnly=false,transport}: {readOnly?:boolean;transport?:"SIP"|"AudioSocket"}) {
  const {data,error,reload}=useInventory();
  const [editing,setEditing]=useState<Row|null>();
  const [form,setForm]=useState(blank);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const [uploading,setUploading]=useState(false);
  function open(row:Row|null) {
    setForm(row?.config ?? {...blank,connectionId:data?.connections[0]?.id ?? ""});setEditing(row);setMessage("");
  }
  function field<K extends keyof CallingProfile>(key:K,value:CallingProfile[K]) {
    setForm(previous=>({...previous,[key]:value}));
  }
  async function uploadPortrait(file?:File) {
    if(!file) return;
    setUploading(true);setMessage("");
    const payload=new FormData();
    payload.append("avatar",file);
    try {
      const response=await fetch("/api/upload/avatar",{method:"POST",body:payload});
      const data=await response.json();
      if(!response.ok) throw Error(data.message || "Portrait upload failed.");
      field("portrait",data.url);
    } catch(error){setMessage(error instanceof Error?error.message:"Portrait upload failed.");}
    finally{setUploading(false);}
  }
  async function save(event:React.FormEvent) {
    event.preventDefault();setBusy(true);setMessage("");
    try {
      await request(endpoint,{action:"profile",id:editing?.id,revision:editing?.revision,profile:form});
      setEditing(undefined);await reload();
    } catch(error){setMessage(error instanceof Error?error.message:"Save failed.");}
    finally{setBusy(false);}
  }
  const rows=data?.profiles.filter(row=>!transport || integrations[row.config.integration].transport===transport);
  if(readOnly && !rows?.length) return null;
  return <section className="admin-card sv-campaigns" aria-label="Calling profiles">
    <header><div><h2>Calling profiles</h2>{!readOnly && <p>Configure new AI agents for dialer provisioning.</p>}</div>
      {!readOnly && <button className="admin-primary" disabled={!data?.connections.length} onClick={()=>open(null)}>Create calling agent</button>}</header>
    {error && !readOnly && <p role="alert">{error}</p>}
    {rows?.map(row=><div className="sv-category-row" key={row.id}>
      <span><strong>{row.config.name}</strong><small>{integrations[row.config.integration].label} · {data?.connections.find(c=>c.id===row.config.connectionId)?.name} · Configuration pending</small></span>
      {!readOnly && <button className="admin-outline" onClick={()=>open(row)}>Edit agent</button>}
    </div>)}
    {!rows?.length && !readOnly && !error && <p>{data?"No new calling profiles.":"Loading calling profiles…"}</p>}
    {editing!==undefined && <ConsoleModal title={editing?"Edit calling agent":"Create calling agent"} close={()=>{if(!busy)setEditing(undefined);}}>
      <form className="sv-campaign-editor sv-calling-profile-form" onSubmit={event=>void save(event)}>
        {editing && <p>Agent ID {editing.id}</p>}
        <div className="sv-campaign-fields">
          <label>Display name<input required value={form.name} onChange={event=>field("name",event.target.value)} /></label>
          <label>Professional portrait
            {form.portrait && <Image src={form.portrait} alt="Agent portrait preview" unoptimized width={52} height={52} />}
            <input type="file" accept="image/png,image/jpeg,image/webp" disabled={uploading} onChange={event=>void uploadPortrait(event.target.files?.[0])} />
          </label>
          <label>Integration type<CustomSelect aria-label="Integration type" value={form.integration} onChange={event=>{
            const integration=event.target.value as Integration;
            setForm(previous=>({...previous,integration,model:integration==="audiosocket-ollama"?"qwen3:4b-instruct":"openai/gpt-oss-20b",
              ...(integrations[integration].transport==="SIP" && {voice:"lauren",stt:"parakeet"})}));
          }}>{Object.entries(integrations).map(([id,type])=><option key={id} value={id}>{type.label}</option>)}</CustomSelect></label>
          <label>Dialer connection<CustomSelect aria-label="Dialer connection" value={form.connectionId} onChange={event=>setForm(previous=>({...previous,connectionId:event.target.value,campaignId:""}))}>
            {data?.connections.map(connection=><option key={connection.id} value={connection.id}>{connection.name}</option>)}
          </CustomSelect></label>
          <label>Campaign<CustomSelect aria-label="Campaign" value={form.campaignId} onChange={event=>field("campaignId",event.target.value)}>
            <option value="">Unassigned</option>{data?.campaigns.filter(c=>c.connection_id===form.connectionId).map(c=><option key={c.id} value={c.id}>{c.name} · {c.external_campaign_id}</option>)}
          </CustomSelect></label>
          <label>Extension<input required value={form.extension} onChange={event=>field("extension",event.target.value)} /></label>
          <label>Remote Agent ID<input required value={form.remoteAgent} onChange={event=>field("remoteAgent",event.target.value)} /></label>
          <label>Model<input required value={form.model} onChange={event=>field("model",event.target.value)} /></label>
          {integrations[form.integration].transport!=="SIP" && <label>Voice<input required value={form.voice} onChange={event=>field("voice",event.target.value)} /></label>}
          <label>Speaking speed<input type="number" step=".01" min=".5" max="2" value={form.speed} onChange={event=>field("speed",Number(event.target.value))} /></label>
          <label>Playback gain (dB)<input type="number" step=".1" min="-12" max="12" value={form.gainDb} onChange={event=>field("gainDb",Number(event.target.value))} /></label>
          <label>Silence timeout (seconds)<input type="number" min="5" max="180" value={form.silenceSeconds} onChange={event=>field("silenceSeconds",Number(event.target.value))} /></label>
          <label>Interruption (ms)<input type="number" min="80" max="3000" value={form.interruptionMs} onChange={event=>field("interruptionMs",Number(event.target.value))} /></label>
          {integrations[form.integration].transport!=="SIP" && <label>Speech recognition<CustomSelect aria-label="Speech recognition" value={form.stt} onChange={event=>field("stt",event.target.value as CallingProfile["stt"])}>
            <option value="auto">Adapter default</option><option value="parakeet">Parakeet</option></CustomSelect></label>}
          <label>Recording policy<CustomSelect aria-label="Recording policy" value={form.recording} onChange={event=>field("recording",event.target.value as CallingProfile["recording"])}>
            <option value="off">Off</option><option value="consent">Consenting participants</option></CustomSelect></label>
          <label>Script<CustomSelect aria-label="Script" value={form.scriptMode} onChange={event=>field("scriptMode",event.target.value as CallingProfile["scriptMode"])}>
            <option value="inherit">Campaign script</option><option value="override">Individual override</option></CustomSelect></label>
        </div>
        <label>Greeting<textarea rows={2} value={form.greeting} onChange={event=>field("greeting",event.target.value)} /></label>
        {form.scriptMode==="override" && <label>Individual script<textarea rows={8} value={form.script} onChange={event=>field("script",event.target.value)} /></label>}
        <label><span><input type="checkbox" checked={form.enabled} onChange={event=>field("enabled",event.target.checked)} /> Request enablement after route verification</span></label>
        <p>Provider: {integrations[form.integration].provider}. Runtime status remains Configuration pending until provisioning is verified.</p>
        {message && <p role="alert">{message}</p>}
        <footer><button className="admin-primary" disabled={busy || uploading}>Save calling profile</button></footer>
      </form>
    </ConsoleModal>}
  </section>;
}

export function CampaignCallingControls({campaignId}: {campaignId:string}) {
  const {data,reload}=useInventory();
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const [selection,setSelection]=useState("");
  const [legacySip,setLegacySip]=useState<{id:string;name?:string;avatar?:string;state:string}[]>([]);
  useEffect(()=>{
    if(campaignId!==sipPilot.campaignDefinitionId) return;
    const abort=new AbortController();
    const url="/api/admin/groq-console/sip?view=canonical-agents&campaignDefinitionId="+encodeURIComponent(campaignId);
    async function refresh() {
      try {
        const {agents}=await request<{agents:typeof legacySip}>(url,undefined,abort.signal);
        if(!abort.signal.aborted) setLegacySip(agents);
      } catch {if(!abort.signal.aborted) setLegacySip([]);}
    }
    void refresh();
    const clock=setInterval(()=>void refresh(),5000);
    return ()=>{abort.abort();clearInterval(clock);};
  },[campaignId]);
  const campaign=data?.campaigns.find(c=>c.id===campaignId);
  const attached=data?.profiles.filter(row=>row.config.campaignId===campaignId) ?? [];
  const available=data?.profiles.filter(row=>!row.config.campaignId && row.config.connectionId===campaign?.connection_id) ?? [];
  async function assign(row:Row,nextCampaign:string){
    setBusy(true);setMessage("");
    try {await request(endpoint,{action:"assign-profile",id:row.id,revision:row.revision,campaignId:nextCampaign});setSelection("");await reload();}
    catch(error){setMessage((error as Error).message);}finally{setBusy(false);}
  }
  if(!legacySip.length && !attached.length && !available.length) return null;
  return <section className="sv-campaign-script">
    <h4>Calling profiles</h4>
    {legacySip.map(row=><div className="sv-category-row" key={row.id}>
      {row.avatar && <Image src={row.avatar} alt="" unoptimized width={36} height={36}/>}
      <span><strong>{row.name ?? row.id}</strong><small>SIP Groq · {row.state}</small></span>
    </div>)}
    {attached.map(row=><div className="sv-category-row" key={row.id}>
      {row.config.portrait && <Image src={row.config.portrait} alt="" unoptimized width={36} height={36}/>}
      <span>{row.config.name} · {integrations[row.config.integration].label} · Configuration pending</span>
      <button type="button" className="admin-outline" disabled={busy} onClick={()=>void assign(row,"")}>Remove assignment</button>
    </div>)}
    {!!available.length && <div className="sv-category-row"><CustomSelect aria-label="Calling profile" value={selection} onChange={event=>setSelection(event.target.value)}>
      <option value="">Choose existing calling profile</option>{available.map(row=><option key={row.id} value={row.id}>{row.config.name} · {integrations[row.config.integration].label}</option>)}
    </CustomSelect><button type="button" className="admin-outline" disabled={!selection || busy} onClick={()=>{
      const row=available.find(item=>item.id===selection);if(row)void assign(row,campaignId);
    }}>Assign profile</button></div>}
    {message && <p role="alert">{message}</p>}
  </section>;
}
