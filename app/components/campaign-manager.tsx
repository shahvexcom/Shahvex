"use client";
import { useCallback,useEffect,useId,useRef,useState,type ReactNode } from 'react';
import { scriptCharacterCount, SCRIPT_MAX_CHARACTERS } from "@/lib/script-length";
import officeRoute from "@/qaiser-gateway/office/route.example.json";
import { sipPilot } from "@/lib/verified-sip-campaign";
import { CampaignCallingControls } from "./calling-management";
import { suggestedCampaignAgents } from "@/lib/campaign-agent-selection";
import toast from "react-hot-toast";
import { CampaignScriptEditor, useCampaignScript } from "./campaign-script-editor";
import { campaignScriptSections,readCampaignSections } from "@/lib/campaign-config";
import { ToastProvider } from "./toast-provider";
type CallControls={maxDurationSeconds:number|null;silenceSeconds:number|null};
type SipMember={campaignId?:string;id:string;name?:string;state:string;remoteAgent?:string};
type Campaign={total_agents?:number;id:string;name:string;category_id:string|null;connection_id:string;external_campaign_id:string;enabled:boolean;script:string;settings:Record<string,unknown>&{callControls?:CallControls};transfer_in_group:string;intake_state:string;connection_name:string;ready_agents:number;intake_agents?:number;busy_agents:number;last_error?:string};
type Category={id:string;name:string;description:string};
type Agent={sip_provider?:string;sip_campaigns?:string[];campaign_name?:string;enabled?:boolean;preferred_category_id?:string;preferred_campaign_id?:string;id:string;name:string;campaign_id?:string;runtime_state?:string;call_id?:string;local_voice_id:string;completed_calls:number;completed_transfers:number};
type Connection={id:string;name:string;enabled:boolean;status:string};
const defaultCallControls:CallControls={maxDurationSeconds:null,silenceSeconds:null};
const empty={callControls:defaultCallControls,id:'',name:'',categoryId:null as string|null,connectionId:'',externalId:'',enabled:true,script:'',transferInGroup:''};
export function CampaignManager({portal,connectionId}:{portal:'admin'|'bpo';connectionId?:string}){
 const endpoint=`/api/${portal}/campaigns`;
 const listing=connectionId?endpoint+'?connectionId='+encodeURIComponent(connectionId):endpoint;
 const [categories,setCategories]=useState<Category[]>([]),[campaigns,setCampaigns]=useState<Campaign[]>([]),[agents,setAgents]=useState<Agent[]>([]),[connections,setConnections]=useState<Connection[]>([]);
 const [form,setForm]=useState(empty),[editing,setEditing]=useState(false),[category,setCategory]=useState({id:'',name:'',description:''}),[picked,setPicked]=useState<Record<string,string[]>>({}),[busy,setBusy]=useState(false);
 const scriptEditor=useCampaignScript(endpoint,form.script,editing);
 const [showCategoryManager,setShowCategoryManager]=useState(false);
 const [newAgentSelection,setNewAgentSelection]=useState<string[]|null>(null);
 const isPilot=(c:Campaign)=>portal==='admin' && c.id===sipPilot.campaignDefinitionId && c.connection_id===sipPilot.connectionId && c.external_campaign_id===sipPilot.externalId;
 const isOfficeSip=(c:Campaign)=>portal==="admin" && c.connection_id===officeRoute.connection ;
 const selectedCampaign=campaigns.find(c=>c.id===form.id);
 const optionalExtraction=Boolean(selectedCampaign&&(isPilot(selectedCampaign)||isOfficeSip(selectedCampaign)||
  agents.some(agent=>agent.sip_campaigns?.includes(selectedCampaign.id))));
 const scriptReady=Boolean(form.script.trim())&&(Boolean(scriptEditor.preview)||optionalExtraction)
  &&!scriptEditor.upload.name&&scriptCharacterCount(form.script)<=SCRIPT_MAX_CHARACTERS;
 const [dynamicSip,setDynamicSip]=useState(false);
 const [dynamicProfiles,setDynamicProfiles]=useState<SipMember[]>([]);
 const [nativeIntake,setNativeIntake]=useState("UNVERIFIED");
 const [sipMembers,setSipMembers]=useState<Record<string,SipMember[]>>({});
 const sipCampaigns=campaigns.filter(c=>isPilot(c)||isOfficeSip(c));
 const sipScope=sipCampaigns.map(c=>`${c.id}:${isOfficeSip(c)?"office":"qaiser"}`).join(",");
 useEffect(()=>{
  if(!sipScope)return;
  const abort=new AbortController();
  let timer:ReturnType<typeof setTimeout>;
  async function read(){
   await Promise.all(sipScope.split(",").map(async scope=>{
    const [id,pool]=scope.split(":");
    try{
     const r=await fetch(`/api/admin/groq-console/sip?view=canonical-agents&campaignDefinitionId=${id}&pool=${pool}`,{cache:"no-store",signal:abort.signal});
     const data=r.ok?await r.json():null;
     if(!abort.signal.aborted && pool==="qaiser")setNativeIntake(data?.nativeIntake ?? "UNVERIFIED");
     if(!abort.signal.aborted)setSipMembers(current=>{const next={...current};if(data)next[id]=data.agents;else delete next[id];return next;});
    }catch{if(!abort.signal.aborted && pool==="qaiser")setNativeIntake("UNVERIFIED");if(!abort.signal.aborted)setSipMembers(current=>{const next={...current};delete next[id];return next;});}
   }));
   if(!abort.signal.aborted)timer=setTimeout(()=>void read(),5000);
  }
  void read();
  return()=>{abort.abort();clearTimeout(timer);};
 },[sipScope]);
 const stats=(c:Campaign)=>{
  if(dynamicSip){
   const assigned=agents.filter(agent=>agent.campaign_id===c.id);
   const sip=assigned.filter(agent=>agent.sip_campaigns);
   const status=(state:string)=>sip.filter(agent=>dynamicProfiles.some(profile=>profile.id===agent.id&&profile.state===state)).length;
   return {assigned:c.total_agents??assigned.length,ready:c.ready_agents+status("READY"),busy:c.busy_agents+status("BUSY"),
    disabled:assigned.filter(agent=>!agent.sip_campaigns&&agent.enabled===false).length+status("DISABLED")};
  }
  const sip=sipMembers[c.id];
  const other=agents.filter(a=>a.campaign_id===c.id&&!sip?.some(member=>member.id===a.id));
  if(isPilot(c))return {assigned:sip?.length??"—",ready:sip?.filter(a=>a.state==="READY").length??"—",busy:sip?.filter(a=>a.state==="BUSY").length??"—",disabled:sip?.filter(a=>a.state==="DISABLED").length??"—"};
  const overlap=agents.length===0?0:agents.filter(a=>a.campaign_id===c.id).length-other.length;
  return {assigned:(c.total_agents??other.length+overlap)-overlap+(sip?.length??0),
   ready:c.ready_agents+(sip?.filter(a=>a.state==="READY").length??0),busy:c.busy_agents+(sip?.filter(a=>a.state==="BUSY").length??0),
   disabled:other.filter(a=>a.enabled===false).length+(sip?.filter(a=>a.state==="DISABLED").length??0)};
 };
 const [assigning,setAssigning]=useState(''),[viewing,setViewing]=useState('');
 const modalOpen=useRef(false),lastLoadError=useRef('');
 useEffect(()=>{modalOpen.current=editing||showCategoryManager||Boolean(assigning)||Boolean(viewing);},[editing,showCategoryManager,assigning,viewing]);
 const showError=useCallback((message:string)=>{toast.error(message,{id:`campaign-error-${message}`,toasterId:modalOpen.current?'campaign-modal':undefined});},[]);
 const load=useCallback(async()=>{const r=await fetch(listing,{cache:'no-store',signal:AbortSignal.timeout(15000)}),d=await r.json();if(!r.ok)throw Error(d.error);setCategories(d.categories);setCampaigns(d.campaigns.filter((c:Campaign)=>!connectionId||c.connection_id===connectionId));setAgents(d.agents);setConnections(d.connections.filter((c:Connection)=>!connectionId||c.id===connectionId));setDynamicSip(Boolean(d.dynamicSipAssignments));lastLoadError.current='';},[listing,connectionId]);
 useEffect(()=>{let active=true;const run=()=>void load().catch(e=>{if(active&&lastLoadError.current!==e.message){lastLoadError.current=e.message;showError(e.message);}});run();const timer=setInterval(run,5000);return()=>{active=false;clearInterval(timer);};},[load,showError]);
 useEffect(()=>{
  if(!dynamicSip)return;
  const abort=new AbortController();
  let timer:ReturnType<typeof setTimeout>;
  async function read(){
   const profiles=await Promise.all(["qaiser","office"].map(async pool=>{
    try{
     const response=await fetch(`/api/admin/groq-console/sip?view=status&pool=${pool}`,{signal:abort.signal,cache:"no-store"});
     return response.ok?(await response.json()).profiles as SipMember[]:[];
    }catch{return [];}
   }));
   if(!abort.signal.aborted){
    setDynamicProfiles(profiles.flat());
    timer=setTimeout(()=>void read(),5000);
   }
  }
  void read();
  return()=>{abort.abort();clearTimeout(timer);};
 },[dynamicSip]);
 const act=async(value:object)=>{setBusy(true);try{const r=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(value),signal:AbortSignal.timeout(150000)}),d=await r.json();if(!r.ok)throw Error(d.error);const action='action' in value?value.action:'',closesModal=['save-category','save-campaign','assign'].includes(String(action));const options={toasterId:modalOpen.current&&!closesModal?'campaign-modal':undefined};let refreshFailed=false;try{await load();}catch{refreshFailed=true;}if(refreshFailed)toast('Saved, but the list could not refresh. Please refresh the page.',{...options,icon:'!'});else if(r.status===207)toast(d.message||'Saved; some operations need verification.',{...options,icon:'!'});else toast.success(d.message||'Saved.',options);return true;}catch(e){showError(e instanceof Error?e.message:'Operation failed');return false;}finally{setBusy(false);}};
 const edit=(c?:Campaign)=>{scriptEditor.reset();setNewAgentSelection(null);setForm(c?{id:c.id,name:c.name,categoryId:c.category_id,connectionId:c.connection_id,externalId:c.external_campaign_id,enabled:c.enabled,script:c.script,transferInGroup:c.transfer_in_group,callControls:c.settings?.callControls??defaultCallControls}:{...empty,connectionId:connectionId??''});setEditing(true);
 if(c&&isPilot(c)&&!c.script)void fetch(`/api/admin/groq-console/sip?view=canonical-script&campaignDefinitionId=${c.id}`,{cache:"no-store"})
   .then(response=>response.ok?response.json():null)
   .then(data=>{if(data?.published?.source)setForm(current=>current.id===c.id&&!current.script?{...current,script:data.published.source}:current);})
   .catch(()=>{});
 };
 const viewScript=(c:Campaign)=>{
  setViewing(c.id);
  if(isPilot(c)&&!c.script)void fetch(`/api/admin/groq-console/sip?view=canonical-script&campaignDefinitionId=${c.id}`,{cache:"no-store"})
   .then(response=>response.ok?response.json():null)
   .then(data=>{if(data?.published?.source)setCampaigns(current=>current.map(row=>row.id===c.id&&!row.script?{...row,script:data.published.source}:row));})
   .catch(()=>{});
 };
 const groups=[...categories,{id:'',name:'Uncategorized',description:''}];
 const assignedCampaign=campaigns.find(c=>c.id===assigning),viewedCampaign=campaigns.find(c=>c.id===viewing);
 const sipState=(id:string)=>dynamicProfiles.find(profile=>profile.id===id)?.state;
 const available=agents.filter(a=>!a.call_id&&(a.sip_campaigns
  ? a.campaign_id!==assigning&&a.sip_campaigns.includes(assigning)&&Boolean(sipState(a.id))&&!["BUSY","RESERVED","TRANSFERRING"].includes(sipState(a.id)!)
  : !a.campaign_id)),selection=picked[assigning]||[];
 const suggested=suggestedCampaignAgents(agents,form.categoryId,form.externalId);
 const newAgentIds=(newAgentSelection??suggested).filter(id=>agents.some(a=>a.id===id&&!a.call_id&&!a.campaign_id));
 const agentsToAssign=selection.filter(id=>available.some(a=>a.id===id));
 const campaignChoices=agents.filter(a=>!a.call_id&&!a.campaign_id);
 return <section className="admin-card sv-campaigns"><header><div><h2>Campaigns &amp; agents</h2><p>Add your script, choose a saved connection, then assign your AI agents.</p></div><div className="sv-campaign-header-actions"><button type="button" className="admin-outline" onClick={()=>{setCategory({id:'',name:'',description:''});setShowCategoryManager(true);}}>Create campaign category</button><button className="admin-primary" onClick={()=>{edit();}}>New campaign</button></div></header>

 {showCategoryManager&&<CampaignModal title={category.id?'Edit campaign category':'Create campaign category'} busy={busy} onClose={()=>setShowCategoryManager(false)}><form onSubmit={async e=>{e.preventDefault();if(await act({action:'save-category',...category,id:category.id||undefined}))setShowCategoryManager(false);}}><div className="sv-campaign-modal-body"><label>Category name<input required maxLength={80} value={category.name} onChange={e=>setCategory({...category,name:e.target.value})}/></label><label>Description<textarea rows={3} maxLength={3000} value={category.description} onChange={e=>setCategory({...category,description:e.target.value})}/></label></div><footer><button type="button" disabled={busy} onClick={()=>setShowCategoryManager(false)}>Cancel</button><button className="admin-primary" disabled={busy}>{busy?'Saving?':'Save category'}</button></footer></form></CampaignModal>}
 {editing&&<CampaignModal title={form.id?'Edit campaign':'New campaign'} busy={busy} onClose={()=>setEditing(false)}><form className="sv-campaign-editor" onSubmit={async e=>{e.preventDefault();if(!scriptReady||busy)return;if(await act({action:'save-campaign',...form,id:form.id||undefined,agentIds:form.id?undefined:newAgentIds,extractionToken:scriptEditor.preview?.extractionToken}))setEditing(false);}}><div className="sv-campaign-modal-body"><div className="sv-campaign-fields"><label>Campaign name<input required maxLength={100} value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label><label>Category<select value={form.categoryId||''} onChange={e=>{setForm({...form,categoryId:e.target.value||null});setNewAgentSelection(null);}}><option value="">Uncategorized</option>{categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label><label>Assign saved connection<select required disabled={Boolean(connectionId||form.id)} value={form.connectionId} onChange={e=>setForm({...form,connectionId:e.target.value})}><option value="">Choose connection</option>{connections.map(c=><option key={c.id} value={c.id}>{c.name}{c.enabled?'':' (disabled)'}</option>)}</select></label><label>VICIdial campaign ID<input required maxLength={80} value={form.externalId} onChange={e=>{setForm({...form,externalId:e.target.value});setNewAgentSelection(null);}}/></label><label><input type="checkbox" checked={form.enabled} onChange={e=>setForm({...form,enabled:e.target.checked})}/>Campaign enabled</label></div>
 <fieldset className="sv-campaign-call-controls">
  <legend>Call controls</legend>
  <label>Human transfer in-group<input value={form.transferInGroup} maxLength={80} onChange={e=>setForm({...form,transferInGroup:e.target.value})}/></label>
  <label>Maximum call duration (seconds)<input type="number" min={1} max={86400} placeholder="Use dialer default" value={form.callControls.maxDurationSeconds??''} onChange={e=>setForm({...form,callControls:{...form.callControls,maxDurationSeconds:e.target.value?e.target.valueAsNumber:null}})}/></label>
  <label>Silence timeout (seconds)<input type="number" min={1} max={600} placeholder="Use dialer default" value={form.callControls.silenceSeconds??''} onChange={e=>setForm({...form,callControls:{...form.callControls,silenceSeconds:e.target.value?e.target.valueAsNumber:null}})}/><small>SIP changes apply to subsequent calls after the unified runtime is enabled. The Office pilot uses its isolated test settings. SIP duration is capped at 900 seconds. SIP transfer requires a verified native handoff.</small></label>
 </fieldset><CampaignScriptEditor script={form.script} state={scriptEditor} onText={script=>setForm(current=>({...current,script}))} saving={busy} enabled={form.enabled}/>{!form.id&&<fieldset className="sv-campaign-preselected"><legend>Campaign agents <span>{newAgentIds.length} selected</span></legend><p>Agents matching the saved category and campaign ID are selected automatically. You can adjust this team before saving.</p><div className="sv-campaign-agent-list">{campaignChoices.map(a=><label key={a.id}><input type="checkbox" checked={newAgentIds.includes(a.id)} onChange={()=>setNewAgentSelection(newAgentIds.includes(a.id)?newAgentIds.filter(id=>id!==a.id):[...newAgentIds,a.id])}/><span>{a.name}<small>{suggested.includes(a.id)?'Matches saved assignment':'Available'}</small></span></label>)}</div>{!campaignChoices.length&&<p>No agents available. Agents on active calls can be assigned after their calls end.</p>}</fieldset>}</div><footer><button type="button" disabled={busy} onClick={()=>setEditing(false)}>Cancel</button><button className="admin-primary" disabled={busy||!scriptReady}>{busy?'Saving campaign…':'Save campaign'}</button></footer></form></CampaignModal>}
 {assignedCampaign&&<CampaignModal title={`Assign agents ? ${assignedCampaign.name}`} busy={busy} onClose={()=>setAssigning('')}><form onSubmit={async e=>{e.preventDefault();if(await act({action:'assign',campaignId:assigning,agentIds:agentsToAssign,expectedAssignments:Object.fromEntries(agents.filter(agent=>agentsToAssign.includes(agent.id)).map(agent=>[agent.id,agent.campaign_id??null]))})){setPicked(p=>({...p,[assigning]:[]}));setAssigning('');}}}><div className="sv-campaign-modal-body"><p>{assignedCampaign.connection_name} ? {assignedCampaign.external_campaign_id}</p>{portal==="admin" && <CampaignCallingControls campaignId={assignedCampaign.id} />}<h3>Available agents</h3><p>Each agent can belong to one campaign. Eligible idle SIP agents can move directly. For AudioSocket agents, remove the current assignment before moving. Active calls must finish first.</p>{!available.length&&<p>No eligible agents are currently available.</p>}<div className="sv-campaign-agent-list">{available.map(a=><label key={a.id}><input type="checkbox" disabled={a.campaign_id===assigning&&a.enabled} checked={selection.includes(a.id)} onChange={()=>setPicked(p=>({...p,[assigning]:selection.includes(a.id)?selection.filter(id=>id!==a.id):[...selection,a.id]}))}/><span>{a.name}<small>{a.sip_campaigns ? `SIP ${a.sip_provider ?? "Groq"}` : "AudioSocket"} · {a.campaign_name||"Unassigned"}</small></span></label>)}</div><h3>Assigned agents</h3>{!dynamicSip&&sipMembers[assignedCampaign.id]?.map(member=><div className="sv-category-row" key={member.id}><span><strong>{member.name||member.id}</strong><small>SIP Groq · {member.state}</small></span></div>)}{agents.filter(a=>a.campaign_id===assigning&&(dynamicSip||!sipMembers[assigning]?.some(member=>member.id===a.id))).map(a=><div className="sv-category-row" key={a.id}><span><strong>{a.name}</strong><small>{a.sip_campaigns?`SIP ${a.sip_provider ?? "Groq"} · ${sipState(a.id)||'UNVERIFIED'}`:`AudioSocket · ${a.runtime_state||'OFFLINE'}`} · {a.completed_calls} calls ? {a.completed_transfers} transfers</small></span><button type="button" disabled={busy||Boolean(a.call_id)||(Boolean(a.sip_campaigns)&&(!sipState(a.id)||["BUSY","RESERVED","TRANSFERRING"].includes(sipState(a.id)!)))} onClick={async()=>{if(await act({action:'unassign',campaignId:assigning,agentIds:[a.id]}))setPicked(p=>({...p,[assigning]:(p[assigning]||[]).filter(id=>id!==a.id)}));}}>Remove agent</button></div>)}</div><footer><button type="button" disabled={busy} onClick={()=>setAssigning('')}>Cancel</button><button className="admin-primary" disabled={busy||!agentsToAssign.length}>{busy?'Assigning?':`Assign selected agents${selection.length?` (${selection.length})`:''}`}</button></footer></form></CampaignModal>}
 {viewedCampaign&&<CampaignModal title={`View script · ${viewedCampaign.name}`} busy={false} onClose={()=>setViewing("")}>
 <div className="sv-campaign-modal-body"><p className="sv-script-preview">{viewedCampaign.script||"No campaign script saved."}</p>
 {campaignScriptSections.map(([key,label])=>{const sections=viewedCampaign.settings.scriptSections as Record<string,string>|undefined;
 const text=(sections??readCampaignSections(viewedCampaign.script))?.[key];
 return text?<details key={key} className="sv-script-accordion"><summary>{label}</summary><p className="sv-script-preview">{text}</p></details>:null;})}</div></CampaignModal>}
 {!campaigns.length&&!categories.length&&<p>No campaigns yet. Create one or synchronize a saved VICIdial connection.</p>}
 <div className="sv-category-cards">{groups.map(g=>{const list=campaigns.filter(c=>(c.category_id||'')===g.id);if(!g.id&&!list.length)return null;return <section className={`sv-category-card ${!list.length?'is-reserve':''}`} key={g.id||'uncategorized'}><header><div><h3>{g.name}</h3><p>{list.length} campaigns · {agents.filter(a=>list.some(c=>c.id===a.campaign_id)||(!a.campaign_id&&a.preferred_category_id===g.id)).length} agents</p>{g.description&&<p>{g.description}</p>}</div>{g.id&&<div className="sv-campaign-header-actions"><button disabled={busy} onClick={()=>{setCategory(g);setShowCategoryManager(true);}}>Edit category</button><button disabled={busy} onClick={()=>void act({action:'delete-category',id:g.id})}>Delete category</button></div>}</header>{!list.length&&<p>{agents.some(a=>!a.campaign_id&&a.preferred_category_id===g.id)?'Agents in this category are reserved for future campaign assignment.':'No campaigns in this category.'}</p>}<div className="sv-campaign-grid">{list.map(c=><article className="sv-campaign-card" key={c.id}><header><div><small className="sv-campaign-code">{c.external_campaign_id}</small><h4>{c.name}</h4></div><span className="sv-campaign-state">{isPilot(c)?"Website intake · "+c.intake_state:c.intake_state}</span></header><p>{c.connection_name}</p><div className="sv-campaign-card-stats"><span><strong>{stats(c).assigned}</strong> assigned</span><span><strong>{stats(c).ready}</strong> ready</span><span><strong>{isPilot(c)?nativeIntake:c.intake_agents||0}</strong> {isPilot(c)?'native intake':'intake active'}</span><span><strong>{stats(c).busy}</strong> busy</span><span><strong>{stats(c).disabled}</strong> disabled</span></div>{c.last_error&&<div className="sv-campaign-runtime-notice" role="status"><strong>Intake needs attention</strong><p>{c.last_error}</p><small>Use Validate to check the campaign before restarting intake.</small></div>}<div className="sv-campaign-card-actions"><button className="admin-primary" disabled={busy} onClick={()=>{setPicked(p=>({...p,[c.id]:[]}));setAssigning(c.id);}}>Assign agents</button><button disabled={busy} onClick={()=>{edit(c);}}>Edit campaign</button><button onClick={()=>viewScript(c)}>View script</button>{portal==="admin" && <button onClick={()=>edit(c)}>Edit script</button>}{portal==='admin'&&<button className="sv-campaign-delete" disabled={busy} onClick={()=>void act({action:"delete-campaign",campaignId:c.id})}>Delete campaign</button>}</div><footer>{['validate','start','pause','stop'].map(action=><button key={action} disabled={busy} onClick={()=>void act({action,campaignId:c.id})}>{action==='validate'?'Validate':action==='start'?'Start calling':`${action[0].toUpperCase()+action.slice(1)} intake`}</button>)}</footer></article>)}</div></section>;})}</div>
 </section>;
}
function CampaignModal({title,busy,onClose,children}:{title:string;busy:boolean;onClose:()=>void;children:ReactNode}){
 const ref=useRef<HTMLDialogElement>(null),titleId=useId();
 useEffect(()=>{const dialog=ref.current,previous=document.activeElement as HTMLElement|null,overflow=document.body.style.overflow;dialog?.showModal();document.body.style.overflow='hidden';return()=>{dialog?.close();toast.removeAll('campaign-modal');document.body.style.overflow=overflow;previous?.focus();};},[]);
 return <dialog ref={ref} className="sv-campaign-modal" aria-labelledby={titleId} onCancel={e=>{e.preventDefault();if(!busy)onClose();}}><header><div><small>CAMPAIGN MANAGEMENT</small><h2 id={titleId}>{title}</h2></div><button type="button" aria-label="Close dialog" disabled={busy} onClick={onClose}>?</button></header>{children}<ToastProvider toasterId="campaign-modal"/></dialog>;
}
