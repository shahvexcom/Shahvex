"use client";

import { useEffect, useRef, useState } from "react";

import { AdminSkeleton } from "@/app/components/admin-skeleton";

type Agent = {id:string;name:string};
const endpoint="/api/admin/groq-console";

export function LaurenSpeed({agents}: {agents:Agent[]}) {
  const [loading,setLoading]=useState(true);
  const [selected,setSelected]=useState("");
  const [saved,setSaved]=useState<Record<string,number>>({});
  const [speed,setSpeed]=useState(1);
  const [text,setText]=useState("");
  const [audio,setAudio]=useState("");
  const [delivery,setDelivery]=useState("");
  const [status,setStatus]=useState("");
  const [busy,setBusy]=useState(false);
  const active=useRef<AbortController|null>(null);

  useEffect(()=>{
    const abort=new AbortController();
    void fetch(endpoint+"?view=lauren-speed",{signal:abort.signal}).then(async response=>{
      if(!response.ok)throw Error("Could not load saved Lauren speeds.");
      const result=await response.json() as {agents:{id:string;speed:number}[]};
      setSaved(Object.fromEntries(result.agents.map(agent=>[agent.id,agent.speed])));
    }).catch(error=>{if(!abort.signal.aborted)setStatus(error.message);}).finally(()=>{if(!abort.signal.aborted)setLoading(false);});
    return ()=>{abort.abort();active.current?.abort();};
  },[]);
  useEffect(()=>()=>{if(audio)URL.revokeObjectURL(audio);},[audio]);

  async function submit(mode:"preview"|"speed") {
    if(active.current)return;
    const abort=new AbortController();
    active.current=abort;
    setBusy(true);
    setStatus("");
    try{
      const response=await fetch(endpoint+"?view=lauren-"+mode,{
        method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify(mode==="preview"?{text,speed}:{agentId:selected,speed}),signal:abort.signal,
      });
      if(!response.ok)throw Error((await response.json()).error||"Request failed.");
      if(mode==="preview"){
        setAudio(URL.createObjectURL(await response.blob()));
        setDelivery(response.headers.get("X-Lauren-Delivery")||"");
        setStatus(`Preview at ${speed.toFixed(2)}×.`);
      }else{
        setSaved(current=>({...current,[selected]:speed}));
        setStatus(`Saved ${speed.toFixed(2)}× for the agent’s next call.`);
      }
    }catch(error){
      if(!abort.signal.aborted)setStatus(error instanceof Error?error.message:"Request failed.");
    }finally{
      active.current=null;
      if(!abort.signal.aborted)setBusy(false);
    }
  }

  if (loading) return <AdminSkeleton rows={3} label="Loading Lauren settings" compact />;

  return <div className="sv-lauren-speed">
    <div className="sv-lauren-speed-fields">
      <label>Agent
        <select value={selected} disabled={busy} onChange={event=>{
          const id=event.target.value;
          setSelected(id);setSpeed(saved[id]??1);
        }}>
          <option value="">Preview without saving</option>
          {agents.map(agent=><option key={agent.id} value={agent.id}>{agent.name}</option>)}
        </select>
      </label>
      <label>Speed <output>{speed.toFixed(2)}×</output>
        <input type="range" min={0.5} max={2} step={0.05} value={speed} disabled={busy}
          onChange={event=>setSpeed(event.target.valueAsNumber)}/>
      </label>
      <label>Preview text
        <textarea rows={3} maxLength={500} value={text} disabled={busy}
          placeholder="Got it. [reassuring] I’m here. Let’s take it one step at a time."
          onChange={event=>setText(event.target.value)} />
      </label>
      <small>Use everyday phrases or cues like [warm] and [patient]. Lauren uses approved filler recordings where they match.</small>
      <div className="sv-lauren-speed-actions">
        <button type="button" disabled={busy||!text.trim()} onClick={()=>void submit("preview")}>Generate preview</button>
        <button type="button" disabled={busy||!selected} onClick={()=>void submit("speed")}>Save to agent</button>
      </div>
      {audio&&<audio controls src={audio} aria-label="Lauren speed preview"/>}
      {delivery&&<small>Preview delivery · {delivery}</small>}
      {busy && <AdminSkeleton rows={1} label="Processing Lauren settings" compact />}
      {status&&<small role="status">{status}</small>}
    </div>
  </div>;
}
