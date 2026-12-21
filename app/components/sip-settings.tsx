"use client";
import {useEffect,useState} from "react";
const fields={server:"Asterisk server IP",peer:"SIP peer",signalingSource:"Signaling source IP",rtpSource:"RTP source IP",publicAddress:"Public relay IP",port:"SIP port",externalExtension:"External extension",destination:"SIP destination"};
export function SipSettings({connection}:{connection:string}){
 const [settings,set]=useState<Record<string,string>>({});
 const [template,show]=useState<{peer:string;dialplan:string}>();
 const [message,notify]=useState("");
 const [busy,wait]=useState(true);
 useEffect(()=>{
  const controller=new AbortController();
  fetch("/api/admin/sip-settings?connection="+encodeURIComponent(connection),{signal:controller.signal,cache:"no-store"}).then(r=>r.json()).then(d=>{
   set(d.settings??{});show(d.template);notify(d.error||(d.verified?"Verified":"SIP connectivity unverified"));
  }).catch(()=>notify("Configuration unavailable")).finally(()=>wait(false));
  return ()=>controller.abort();
 },[connection]);
 return <details className="admin-card sv-voip-card"><summary>SIP configuration</summary>
  <form className="sv-voip-form-body" onSubmit={async e=>{
   e.preventDefault();wait(true);
   try{
    const r=await fetch("/api/admin/sip-settings",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({connection,settings:{...settings,port:Number(settings.port)}})});
    const d=await r.json();
    if(!r.ok)throw Error(d.error);
    show(d.template);
    const sync=await fetch("/api/admin/campaigns",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"sync-campaigns",connectionId:connection})});
    if(!sync.ok)throw Error("Settings saved. Campaign sync failed.");
    const users=await fetch("/api/admin/groq-console/sip?view=manage",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({connection,action:"sync"})});
    notify("Settings saved. "+d.groups.length+" transfer groups. "+(users.ok?"Native users synchronized. ":"Retry native sync. ")+(d.verified?"SIP verified.":"SIP connectivity unverified."));
   }catch(error){notify(error instanceof Error?error.message:"Unable to save")}
   finally{wait(false)}
  }}>
  {Object.entries(fields).map(([key,label])=><label key={key}>{label}<input required value={settings[key]??""} onChange={e=>{set({...settings,[key]:e.target.value});show(undefined)}}/></label>)}
  <button className="admin-primary" disabled={busy}>Save and synchronize</button>
  <p role="status">{message}</p>
  {template&&<><label className="sv-voip-wide">SIP peer configuration<textarea readOnly rows={8} value={template.peer}/></label><label className="sv-voip-wide">Carrier dialplan<textarea readOnly rows={12} value={template.dialplan}/></label></>}
  </form></details>
}
