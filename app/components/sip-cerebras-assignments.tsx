"use client";

import { useCallback, useEffect, useState } from "react";
import styles from "./sip-cerebras-assignments.module.css";

type Vault = {
  agents: { id:string; name:string; username:string }[];
  credentials: { id:string; label:string }[];
  assignments: { agent_id:string; key_id:string }[];
};

const empty:Vault={agents:[],credentials:[],assignments:[]};
const endpoint="/api/admin/groq-console/sip?view=cerebras-credentials";

export function SipCerebrasAssignments(){
  const [loading,setLoading]=useState(true);
  const [vault,setVault]=useState<Vault>(empty);
  const [agents,setAgents]=useState<string[]>([]);
  const [keys,setKeys]=useState<string[]>([]);
  const [replace,setReplace]=useState(false);
  const [create,setCreate]=useState(false);
  const [label,setLabel]=useState("");
  const [secret,setSecret]=useState("");
  const [message,setMessage]=useState("");
  const [search,setSearch]=useState("");
  const [busy,setBusy]=useState(false);

  const load=useCallback(async(signal?:AbortSignal):Promise<Vault>=>{
    const response=await fetch(endpoint,{cache:"no-store",signal});
    const data=await response.json();
    if(!response.ok)throw Error(data.message||"Cerebras vault unavailable.");
    return data;
  },[]);
  useEffect(()=>{
    const controller=new AbortController();
    void load(controller.signal)
      .then(data=>{if(!controller.signal.aborted)setVault(data);})
      .catch(error=>{if(!controller.signal.aborted)setMessage(error.message);})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>controller.abort();
  },[load]);

  const edit=(id:string)=>{
    setAgents([id]);
    setKeys(vault.assignments.filter(link=>link.agent_id===id).map(link=>link.key_id));
    setReplace(true);
  };

  async function save(event:React.FormEvent){
    event.preventDefault();
    setBusy(true);setMessage("");
    try{
      const response=await fetch(endpoint,{
        method:"PUT",headers:{"content-type":"application/json"},
        body:JSON.stringify({agentIds:agents,keyIds:keys,replace,newKey:create?{label,secret}:undefined}),
      });
      const result=await response.json();
      if(!response.ok)throw Error(result.message||"Cerebras assignment failed.");
      setSecret("");setLabel("");setCreate(false);setMessage(result.message);
      setVault(await load());
    }catch(error){
      setMessage(error instanceof Error?error.message:"Cerebras assignment failed.");
    }finally{setBusy(false);}
  }

  const toggle=(values:string[],id:string)=>values.includes(id)?values.filter(value=>value!==id):[...values,id];
  const valid=agents.length>0&&keys.length+Number(create)<=10&&(replace||keys.length>0||create)&&
    (!create||(label.trim().length>=2&&secret.trim().length>=8));

  const filtered=vault.agents.filter(agent=>`${agent.name} ${agent.username}`.toLowerCase().includes(search.trim().toLowerCase()));
  if(loading)return <p role="status" className={styles.loading}>Loading agents and Cerebras keys…</p>;
  if(vault===empty)return <p role="alert">{message}</p>;
  return <form onSubmit={save} className={styles.form}>
    <div className={styles.columns}>
      <fieldset className={styles.panel}>
        <legend>SIP agents · {vault.agents.length}</legend>
        <div className={styles.tools}>
          <input aria-label="Search SIP agents" placeholder="Search name or agent ID" value={search} onChange={event=>setSearch(event.target.value)}/>
          <button type="button" className="admin-outline" onClick={()=>setAgents(agents.length===vault.agents.length?[]:vault.agents.map(agent=>agent.id))}>
            {agents.length===vault.agents.length&&agents.length>0?"Clear selection":"Select all"}
          </button>
        </div>
        <div className={styles.agents}>
          {!filtered.length&&<p>No matching agents</p>}
          {filtered.map(agent=><div className={styles.agent} key={agent.id}>
            <label>
              <input type="checkbox" checked={agents.includes(agent.id)} onChange={()=>setAgents(toggle(agents,agent.id))}/>
              <span><strong>{agent.name}</strong><small>{agent.username} · {vault.assignments.filter(link=>link.agent_id===agent.id).length} keys</small></span>
            </label>
            <button type="button" className="admin-outline" onClick={()=>edit(agent.id)}>Edit keys</button>
          </div>)}
        </div>
      </fieldset>
      <fieldset className={styles.panel}>
        <legend>Cerebras vault</legend>
        {vault.credentials.map(key=><label className={styles.check} key={key.id}>
          <input type="checkbox" checked={keys.includes(key.id)} onChange={()=>setKeys(toggle(keys,key.id))}/>
          {key.label}{keys.includes(key.id)?` · priority ${keys.indexOf(key.id)+1}`:""}
        </label>)}
        {vault.credentials.length===0&&<p>No Cerebras keys saved.</p>}
        <label className={styles.check}><input type="checkbox" checked={replace} onChange={event=>setReplace(event.target.checked)}/> Replace existing keys</label>
        <label className={styles.check}><input type="checkbox" checked={create} onChange={event=>{setCreate(event.target.checked);setSecret("");}}/> Add a new Cerebras key</label>
        {create&&<div className={styles.keyFields}>
          <label>Key label<input maxLength={80} value={label} onChange={event=>setLabel(event.target.value)}/></label>
          <label>Cerebras API key<input type="password" autoComplete="new-password" maxLength={2000} value={secret} onChange={event=>setSecret(event.target.value)}/></label>
        </div>}
      </fieldset>
    </div>
    <footer className={styles.footer}>
      <span>{agents.length} selected · {keys.length+Number(create)} of 10 keys</span>
      <button className="admin-primary" disabled={!valid||busy}>{busy?"Saving…":"Save assignments"}</button>
    </footer>
    {message&&<p role="status">{message}</p>}
  </form>;
}
