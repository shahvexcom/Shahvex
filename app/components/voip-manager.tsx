"use client";
import { useEffect, useRef, useState } from "react";
import { FiPhoneCall, FiPlus, FiRefreshCw, FiSave, FiX, FiUsers, FiCheck, FiActivity, FiChevronDown, FiServer, FiShield, FiHeadphones } from "react-icons/fi";
import { AdminSkeleton } from "./admin-skeleton";
import toast from "react-hot-toast";
import "./voip-manager.css";
import { CustomDropdown } from "./custom-dropdown";
import { CampaignManager } from "./campaign-manager";

type LiveConfig = { directAudioLines?:{agentId:string;remoteUser:string;prefix:string}[]; enabled:boolean; listId:string; phoneCode:string; remoteUsers:string[]; transferInGroup:string; bridgeUrl:string; recordingBaseUrl:string; recordingUsername:string; recordingEnabled:boolean };
const emptyLive:LiveConfig = {enabled:true,listId:"",phoneCode:"1",remoteUsers:[],transferInGroup:"",bridgeUrl:"",recordingBaseUrl:"",recordingUsername:"",recordingEnabled:true};
type Connection = { live_config?:LiveConfig; hasBridgeSecret?:boolean; media_verified_at?:string; id:string; name:string; server_url:string; username:string; enabled:boolean; status:string; status_message:string; last_tested_at?:string };
type Assignment = { agent_id:string; connection_id:string; direction:"INBOUND"|"OUTBOUND"; campaign_id:string; inbound_did:string; in_group:string; routing_destination:string };
const blank = {liveConfig:emptyLive,recordingSecret:'',bridgeUrlInput:undefined as string | undefined,bridgeSecret:'',hasBridgeSecret:false,id:'',name:'',serverUrl:'',username:'',secret:'',method:'NON_AGENT_API',enabled:true};
type AgentRouteOption = {
 connectionId:string; connectionName:string; agentId:string; agentName:string;
 workspaceName?:string; remoteUser?:string|null; prefix?:string|null;
};
export function VoipManager({portal="admin"}:{portal?:"admin"|"bpo"}) {
 const endpoint=portal==="bpo"?"/api/bpo/voip":"/api/admin/voip";
 const [connections,setConnections]=useState<Connection[]>([]),[agents,setAgents]=useState<{id:string;name:string}[]>([]),[assignments,setAssignments]=useState<Assignment[]>([]);
 const [bridgeDefaults,setBridgeDefaults]=useState({url:"",configured:false});
 const [bpoRoutes,setBpoRoutes]=useState<AgentRouteOption[]>([]);
 const [selectedAccount,setSelectedAccount]=useState("");
 const account=connections.find(c=>c.id===selectedAccount)??connections[0];
 const [routeIndex,setRouteIndex]=useState("");
 const [routeValues,setRouteValues]=useState({remoteUser:"",prefix:""});
 const [form,setForm]=useState(blank),[open,setOpen]=useState(false),[loading,setLoading]=useState(true),[busy,setBusy]=useState(""),[refresh,setRefresh]=useState(0);
 const [capacity,setCapacity]=useState<{limit:number;consistent:boolean;bridges:{name:string;limit:number;activeCalls:number;startingCalls:number}[]}|null>(null),[capacityInput,setCapacityInput]=useState(''),[capacityError,setCapacityError]=useState(''),[capacityBusy,setCapacityBusy]=useState(false);
 const loadCapacity=async()=>{try{const r=await fetch('/api/admin/call-capacity',{cache:'no-store'}),d=await r.json();if(!r.ok)throw Error(d.error);setCapacity(d);setCapacityInput(String(d.limit));setCapacityError('');}catch(e){setCapacityError(e instanceof Error?e.message:'Capacity unavailable');}};
 useEffect(()=>{if(portal==='admin')void loadCapacity();},[portal]);
 const saveCapacity=async(e:React.FormEvent)=>{e.preventDefault();const limit=Number(capacityInput);if(!Number.isInteger(limit)||limit<1||limit>300){setCapacityError('Choose a whole number from 1 to 300');return;}setCapacityBusy(true);setCapacityError('');try{const r=await fetch('/api/admin/call-capacity',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({limit})}),d=await r.json();if(!r.ok)throw Error(d.error);setCapacity(d);setCapacityInput(String(d.limit));toast.success(`Concurrent call limit set to ${d.limit}.`);}catch(e){setCapacityError(e instanceof Error?e.message:'Capacity update failed');}finally{setCapacityBusy(false);}};
 const dialog=useRef<HTMLFormElement>(null),returnFocus=useRef<HTMLElement|null>(null);
 const savedBridgeUrl = form.hasBridgeSecret ? form.liveConfig.bridgeUrl : "";
 const bridgeUrl = form.bridgeUrlInput ?? (savedBridgeUrl || bridgeDefaults.url || "");
 const bridgeChanged = bridgeUrl !== (savedBridgeUrl || bridgeDefaults.url || "");
 const needsBridgeSecret = bridgeChanged || (!savedBridgeUrl && !bridgeDefaults.configured);
 useEffect(()=>{const control=new AbortController();let valid=true;fetch(portal==='admin'?endpoint+'?bpoRoutes=1':endpoint,{signal:AbortSignal.any([control.signal,AbortSignal.timeout(20000)]),cache:'no-store'}).then(async r=>{const d=await r.json();if(!r.ok)throw Error(d.error);if(valid){setConnections(d.connections);setAssignments(d.assignments);setAgents(d.agents);setBridgeDefaults({url:d.bridgeDefaults?.url ?? "",configured:Boolean(d.bridgeDefaults?.configured)});setBpoRoutes(d.bpoRoutes);}}).catch(e=>{if(valid)toast.error(e.message,{id:"voip-load-error"});}).finally(()=>{if(valid)setLoading(false);});return()=>{valid=false;control.abort();};},[refresh,endpoint,portal]);
 useEffect(()=>{if(!open)return;returnFocus.current=document.activeElement as HTMLElement;const previous=document.body.style.overflow;document.body.style.overflow='hidden';dialog.current?.querySelector<HTMLInputElement>('input')?.focus();const key=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!busy&&!document.querySelector('.custom-dropdown-menu')){e.preventDefault();setOpen(false);}if(e.key==='Tab'){const nodes=Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),[tabindex="0"]')||[]).filter(n=>n.getClientRects().length);const first=nodes[0],last=nodes[nodes.length-1];if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}}};document.addEventListener('keydown',key);return()=>{document.body.style.overflow=previous;document.removeEventListener('keydown',key);returnFocus.current?.focus();};},[open,busy]);
 const edit=(c?:Connection)=>{setForm(c?{...blank,liveConfig:{...emptyLive,...c.live_config,enabled:true},hasBridgeSecret:Boolean(c.hasBridgeSecret),id:c.id,name:c.name,serverUrl:c.server_url,username:c.username,enabled:c.enabled}:{...blank,liveConfig:{...emptyLive}});setOpen(true);};
 const mutate=async(payload:object,key:string)=>{setBusy(key);try{const r=await fetch('action' in payload&&payload.action==='sync-campaigns'?`/api/${portal}/campaigns`:endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(25000)});const d=await r.json();if(!r.ok)throw Error(d.error);if(key==='save'&&portal==='admin'&&d.connection?.enabled){
  setOpen(false);setSelectedAccount(d.connection.id);setRefresh(v=>v+1);
  const verified=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'test',id:d.connection.id})});
  const result=await verified.json();
  if(!verified.ok||!result.verified)throw Error('Saved. Check VICIdial API credentials and permissions.');
  setRefresh(v=>v+1);
  const sync=await fetch('/api/admin/campaigns',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'sync-campaigns',connectionId:d.connection.id})});
  if(!sync.ok)throw Error('Connection verified. Retry campaign synchronization.');
  toast.success('API verified and campaigns synchronized.');
  return;
 }if(d.verified===false)toast.error(d.connection?.status_message||'Verification failed');else if(r.status===207)toast(d.message||'Some operations need verification.',{icon:'!'});else toast.success(d.message||(key==='save'?'Connection saved.':key.startsWith('media:')?'Audio bridge verified. A live route test is still required.':'Connection updated.'));setRefresh(v=>v+1);if(key==='save')setOpen(false);}catch(e){toast.error(e instanceof Error?e.message:'Unable to save connection');}finally{setBusy('');}};
 useEffect(()=>{setRouteIndex("");setRouteValues({remoteUser:"",prefix:""});},[account?.id]);
 const routeOptions = [...connections.filter(c=>c.id===account?.id).flatMap(c => agents.filter(agent=>!assignments.some(a=>a.agent_id===agent.id&&a.connection_id!==c.id)).map(agent => ({
   connectionId:c.id, connectionName:c.name, agentId:agent.id, agentName:agent.name,
   ...c.live_config?.directAudioLines?.find(line => line.agentId===agent.id),
 }))), ...bpoRoutes.filter(route=>!account||route.connectionId===account.id)] as AgentRouteOption[];
 const routeKey = (route:AgentRouteOption) => JSON.stringify([route.connectionId,route.agentId]);
 const selectedRoute = routeOptions.find(route => routeKey(route)===routeIndex);
 const campaignAssignments=assignments.filter(a=>agents.some(agent=>agent.id===a.agent_id)&&(a.direction==='OUTBOUND'?Boolean(a.campaign_id):Boolean(a.inbound_did||a.in_group||a.routing_destination)));
 const assigned=new Set(campaignAssignments.map(a=>a.agent_id)).size;
 const connectionAssignments=(c:Connection)=>assignments.filter(a=>a.connection_id===c.id).sort((a,b)=>Number(c.live_config?.directAudioLines?.find(l=>l.agentId===a.agent_id)?.remoteUser||999999)-Number(c.live_config?.directAudioLines?.find(l=>l.agentId===b.agent_id)?.remoteUser||999999));
 return <div className="sv-voip"><header className="admin-page-head"><div><p>TELEPHONY CONNECTIONS</p><h1>VoIP</h1></div><div className="sv-voip-head-actions"><button className="admin-outline" disabled={!!busy} onClick={()=>{setLoading(true);setRefresh(v=>v+1);}}><FiRefreshCw/>Refresh</button><button className="admin-primary" disabled={loading} onClick={()=>edit()}><FiPlus/>New connection</button></div></header><p className="sv-voip-intro">Manage your dialer connections, audio setup and campaign teams in one place.</p>
 <div className="agent-kpis">{[{label:'Connections',value:connections.length,Icon:FiPhoneCall,color:'purple'},{label:'API verified',value:connections.filter(c=>c.enabled&&c.status==='CONNECTED').length,Icon:FiCheck,color:'green'},{label:'Assigned agents',value:assigned,Icon:FiUsers,color:'orange'},{label:'Unassigned agents',value:agents.filter(a=>!campaignAssignments.some(v=>v.agent_id===a.id)).length,Icon:FiActivity,color:'blue'}].map(({label,value,Icon,color})=><section className={`agent-kpi ${color}`} key={label}><span><Icon/></span><div><small>{label}</small><strong>{loading?'—':value}</strong></div></section>)}</div>

 {loading?<AdminSkeleton rows={4} label="Loading connections"/>:<section className="admin-card sv-voip-card"><header><h2>VICIdial connections</h2><small>{connections.length} total</small></header><div className="sv-voip-connections">{connections.map(c=><details className="sv-voip-connection" key={c.id} onToggle={event=>{if(event.currentTarget.open)setSelectedAccount(c.id);}}><summary><span className="sv-connection-icon"><FiServer/></span><span className="sv-connection-title"><strong>{c.name}</strong><small>VICIdial connection</small></span><span className={`sv-voip-status ${c.status.toLowerCase()}`}>{!c.enabled?'Disabled':c.status==='CONNECTED'?'API verified':c.status==='FAILED'?'Verification failed':'Not tested'}</span><FiChevronDown className="sv-connection-chevron"/></summary><div className="sv-connection-body"><div className="sv-connection-overview"><div><span>Dialer server</span><strong>{c.server_url}</strong></div><div><span>Integration user</span><strong>{c.username}</strong></div><div><span>API connection</span><strong><FiShield/>{c.status==='CONNECTED'?'Verified':'Needs verification'}</strong></div><div><span>Integration</span><strong>SIP</strong></div></div><div className="sv-connection-team-heading"><h3>Agent routes</h3><span>{assignments.filter(a=>a.connection_id===c.id).length} configured</span></div><div className="sv-voip-assignees">{connectionAssignments(c).map(a=><span key={a.agent_id}><FiUsers/>{agents.find(v=>v.id===a.agent_id)?.name||'Unavailable agent'}<small>{portal!=="admin"&&c.live_config?.directAudioLines?.find(l=>l.agentId===a.agent_id)&&<>{c.live_config.directAudioLines.find(l=>l.agentId===a.agent_id)?.remoteUser} → {c.live_config.directAudioLines.find(l=>l.agentId===a.agent_id)?.prefix} · </>}{a.direction==='OUTBOUND'?a.campaign_id?`Outbound · ${a.campaign_id}`:'Reserved · No campaign':portal==='admin'?(a.campaign_id?'Inbound · '+a.campaign_id:'Inbound'):`Inbound · ${a.inbound_did||a.in_group||a.routing_destination}`}</small></span>)}{!assignments.some(a=>a.connection_id===c.id)&&<small>No agents assigned</small>}</div><small className="sv-connection-tested">Last tested: {c.last_tested_at?new Date(c.last_tested_at).toLocaleString():'Never'}</small><footer><button className="admin-outline" disabled={!!busy||!c.enabled||c.status!=="CONNECTED"} onClick={()=>void mutate({action:"sync-campaigns",connectionId:c.id},`sync:${c.id}`)}>Sync campaigns</button><button className="admin-outline" disabled={!!busy} onClick={()=>edit(c)}>Edit connection</button><button className="admin-outline" disabled={!!busy} onClick={()=>void mutate({action:c.enabled?'disable':'enable',id:c.id},`toggle:${c.id}`)}>{c.enabled?'Disable':'Enable'}</button><button className="admin-outline" disabled={!!busy} onClick={()=>void mutate({action:'delete',id:c.id},`delete:${c.id}`)}>Delete</button><button className="admin-primary" disabled={!!busy||!c.enabled} onClick={()=>void mutate({action:'test',id:c.id},c.id)}>{busy===c.id?'Testing...':'Test connection'}</button></footer></div></details>)}</div>{!connections.length&&<div className="sv-voip-empty"><FiPhoneCall/><h3>Connect your dialer</h3><p>Save your VICIdial connection to get started.</p><button className="admin-primary" onClick={()=>edit()}><FiPlus/>New connection</button></div>}</section>}
 {portal==='admin'&&<section className="sv-call-capacity"><div className="sv-capacity-copy"><span className="sv-capacity-icon"><FiActivity/></span><div><small>CALL CAPACITY</small><h2>Concurrent calls</h2><p>Set the maximum number of calls that can run at once.</p></div></div><form onSubmit={saveCapacity}><label htmlFor="concurrent-call-limit">Call limit <span>1–300</span></label><div><input id="concurrent-call-limit" type="number" min={1} max={300} step={1} required disabled={capacityBusy||!capacity} value={capacityInput} onChange={e=>setCapacityInput(e.target.value)}/><button className="admin-primary" disabled={capacityBusy||!capacity||Number(capacityInput)===capacity.limit}>{capacityBusy?'Applying…':'Apply limit'}</button></div></form><div className="sv-capacity-status">{capacity&&<><strong>{capacity.limit}</strong><span>current limit</span>{!capacity.consistent&&<p role="status">Bridge limits differ. Apply a limit to synchronize them.</p>}</>}{capacityError&&<p role="alert">{capacityError}<button className="admin-outline" type="button" onClick={()=>void loadCapacity()}>Retry</button></p>}</div></section>}
 {account && <>
   <div className="sv-campaign-account">
     <label>
       VICIdial account for campaigns
       <span className="sv-account-picker">
         <FiServer aria-hidden="true"/>
         <select value={account.id} onChange={event=>setSelectedAccount(event.target.value)}>
           {connections.map(c=><option key={c.id} value={c.id}>
             {connections.some(other=>other.id!==c.id && other.name===c.name) ? c.name+" · "+c.server_url : c.name}
           </option>)}
         </select>
         <FiChevronDown aria-hidden="true"/>
       </span>
     </label>
     <small>{account.server_url}</small>
   </div>
   <CampaignManager key={account.id} portal={portal} connectionId={account.id}/>
 </>}

 {open&&<div className="sv-voip-overlay"><form ref={dialog} className="sv-voip-dialog" role="dialog" aria-modal="true" aria-labelledby="voip-dialog-title" onSubmit={e=>{e.preventDefault();void mutate({action:'save',method:'NON_AGENT_API',id:form.id||undefined,name:form.name,serverUrl:form.serverUrl,username:form.username,enabled:form.enabled,secret:form.secret||undefined},'save');}}><header><div><p>VICIDIAL SETUP</p><h2 id="voip-dialog-title">{form.id?'Edit connection':'New connection'}</h2><small>Connect VICIdial answered campaign calls to your ready AI agents.</small></div><button type="button" aria-label="Close connection form" disabled={!!busy} onClick={()=>setOpen(false)}><FiX/></button></header><div className="sv-voip-form-scroll" tabIndex={0} role="region" aria-label="Connection settings ? scroll for more fields"><fieldset disabled={!!busy} className="sv-voip-form-body"><div className="sv-voip-form-section"><FiPhoneCall/><h3>Connection details</h3></div>
 {([['name','Connection name'],['serverUrl','VICIdial server URL'],['username','Integration username'],['secret','API credential / secret']] as const).map(([key,label])=><label key={key}>{label}<input type={key==='secret'?'password':key==='serverUrl'?'url':'text'} required={key!=='secret'||!form.id} maxLength={key==='secret'?2000:key==='username'?20:key==='name'?80:500} autoComplete={key==='secret'?'new-password':'off'} placeholder={key==='secret'&&form.id?'Leave blank to keep saved secret':key==='serverUrl'?'https://dialer.example.com':undefined} value={form[key]} onChange={e=>setForm({...form,[key]:e.target.value})}/></label>)}
 <label className="sv-voip-check"><input type="checkbox" checked={form.enabled} onChange={e=>setForm({...form,enabled:e.target.checked})}/>Connection enabled</label>
 </fieldset></div><footer><button className="admin-outline" type="button" disabled={!!busy} onClick={()=>setOpen(false)}>Cancel</button><button className="admin-primary" disabled={!!busy}><FiSave/>{busy==='save'?'Saving...':'Save connection'}</button></footer></form></div>}
 </div>;
}
