"use client";

import { SipCerebrasAssignments } from "@/app/components/sip-cerebras-assignments";
import { scriptCharacterCount, SCRIPT_MAX_CHARACTERS } from "@/lib/script-length";
import Image from "next/image";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { FiLayers, FiPlay, FiPause, FiSquare, FiRefreshCw, FiActivity, FiCheckCircle, FiChevronRight, FiHeadphones, FiKey, FiPhone, FiUsers } from "react-icons/fi";
import { DashboardKpis, Donut, BarChart } from "@/app/components/dashboard-analytics";
import { SipLiveCall, callDuration, useCallClock } from "./sip-live-call";
import { ConsoleModal } from "./console";
import { SipDisplayForm, displayEndpoint, type SipDisplay } from "./sip-profile-display";
import { ReadyCharts } from "./ready-charts";
import type { ReadyStats } from "./ready-stats";
import { ReadyHistory, type HistoryCall } from "./ready-history";
import { sipBadge, sipOutcome, sipOutcomeFilters } from "./ready-outcomes";
import { AgentStatus, agentStatusPriority, ReadyCarousel } from "./ready-carousel";
import ui from "./ready-workspace.module.css";
import styles from "./page.module.css";

const endpoint = "/api/admin/groq-console/sip";
type State = "READY" | "BUSY" | "DISABLED" | "OFFLINE" | "ERROR";
type Profile = {
  id: string; provider?:string; remoteAgent?:string; campaignId: string | null; routeEligible: boolean; scriptMode: "inherited" | "override"; name: string; enabled: boolean; script: string; greeting: string; voice: string; speed: number;
  playbackGainDb: number; adaptiveSpeech: boolean; minimumConfidence: number; initialSpeechSeconds?: number;
  silenceSeconds: number | null; interruptionMs: number; interruptionWords: number;
  recording: boolean; state: State; startedAt: string | null; activeCall?: { id: string; recording: boolean } | null; rollback: boolean;
  scriptId: string | null; normalConfidence: number; endpointMs: number; leadInMs: number; stt: string; model: string;
};
type Latency = { firstAudioSocketWriteMs?: number };
type Call = { cause?:string; customerPhone?:string; id: string; agentId: string; endedAt?:string; startedAt: string; campaignId?: string | null; duration: number; reason: string; requests: number;
  recording: boolean; latency: Latency[]; transcript?: { role: string; text: string; at?:string }[] };
type Metric = { label: string; value: number };
type Analytics = { failed: number; averageDuration: number | null; averageLatency: number | null;
  tokens: { input: number; output: number; calls: number } | null; campaigns: Metric[]; latencyTrend: Metric[] };
type Snapshot = { syncNative?:boolean; admissible?:number; dialerState?:string; pilotScript?:boolean; controlledBatch?:boolean; analytics?: Analytics; profiles: Profile[]; revision: string; calls: Call[]; historyPages?: number; historyPage?: number;
  capacity: Record<"total"|"enabled"|"ready"|"busy"|"disabled"|"concurrent"|"available"|"completed", number> };
const capacityLabels = { total: "Configured reservations", enabled: "Enabled", ready: "Runtime ready", busy: "Busy",
  disabled: "Disabled", concurrent: "Concurrent calls", available: "Free runtime slots", completed: "Completed calls" };

function SipOverview({ analytics, capacity, admissible }: { analytics?: Analytics; capacity: Snapshot["capacity"]; admissible?:number }) {
  const metrics: [string, number | string][] = Object.entries(capacityLabels).map(([key,label]) =>
    [label, capacity[key as keyof Snapshot["capacity"]]]);
  if (admissible!==undefined) metrics.push(["Admissible now",admissible]);
  if (capacity.concurrent) metrics.push(["Total calls", capacity.completed + capacity.concurrent]);
  if (analytics) {
    metrics.push(["Failed calls", analytics.failed]);
    if (analytics.averageDuration !== null) metrics.push(["Average call duration", `${Math.round(analytics.averageDuration)} s`]);
    if (analytics.averageLatency !== null) metrics.push(["Average response", `${Math.round(analytics.averageLatency)} ms`]);
    if (analytics.tokens) metrics.push(["Input tokens", analytics.tokens.input.toLocaleString()], ["Output tokens", analytics.tokens.output.toLocaleString()]);
  }
  return <ReadyCarousel label="KPI cards" kpis><DashboardKpis items={metrics.map(([label,value],index) => {
    const Icon = [FiUsers,FiHeadphones,FiCheckCircle,FiActivity,FiPhone][index%5];
    return [<Icon key={label} />,label,value];
  })} /></ReadyCarousel>;
}

function SipAnalytics({ analytics, capacity }: { analytics?: Analytics; capacity: Snapshot["capacity"] & {pending?:number;spare?:number;waiting?:number} }) {
  const campaigns = analytics?.campaigns ?? [];
  const states = [
    {label:"Ready",value:capacity.ready},{label:"Busy",value:capacity.busy},{label:"Disabled",value:capacity.disabled},
    {label:"Pending native user",value:capacity.pending??0},{label:"Spare",value:capacity.spare??0},{label:"Not ready",value:capacity.waiting??0},
  ].filter(state => state.value > 0);
  if (!campaigns.length && !states.length) return null;
  return <section className={`dashboard-analytics-grid ${styles.readyAnalytics}`} aria-label="SIP analytics">
    {!!campaigns.length && <section className="admin-card dashboard-chart-card">
      <div className="card-heading"><h2>Calls by campaign</h2></div><BarChart values={campaigns} />
    </section>}
    {!!states.length && <section className="admin-card dashboard-chart-card">
      <div className="card-heading"><h2>Agent availability</h2></div>
      <Donut unit="Agents" label="Agent availability" values={states} />
    </section>}
  </section>;
}

function ProfileForm({ profile, revision, busy, refresh, scripts }: {
  profile: Profile; revision: string; busy: boolean; refresh: () => void; scripts: { id: string; name: string }[];
}) {
  const [baseRevision] = useState(revision);
  const [message, setMessage] = useState("");
  const [scriptLength,setScriptLength]=useState(()=>scriptCharacterCount(profile.script));
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [assignment, setAssignment] = useState("");
  const [scriptMode, setScriptMode] = useState(profile.scriptMode);
  const [consent, setConsent] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement;
    const form = new FormData(event.currentTarget);
    const number = (field: string) => Number(form.get(field));
    const text = (field: string) => String(form.get(field) ?? "");
    const action = submitter?.value === "rollback" ? "rollback" : "update";
    const changedGreeting = text("greeting") !== profile.greeting;
    const changedScript = text("script") !== profile.script;
    const recording = form.has("recording");
    const patch = {
      campaignId: text("campaignId"), scriptMode, name: form.get("name"), enabled: form.has("enabled"), voice: form.get("voice"),
      speed: number("speed"), playbackGainDb: number("gain"), adaptiveSpeech: form.has("adaptive"),
      minimumConfidence: number("confidence"), ...(text("initial") && { initialSpeechSeconds: number("initial") }),
      silenceSeconds: text("silence") ? number("silence") : null,
      interruptionMs: number("interrupt"), interruptionWords: number("words"),
      ...(recording !== profile.recording && { recording, recordingConsent: consent }),
      ...(scriptMode === "override" && (assignment ? { scriptId: assignment } : changedScript ? { script: text("script") } : {})),
      ...(scriptMode === "override" && changedGreeting && !assignment && { greeting: text("greeting") }),
    };
    setSaving(true); setMessage("");
    try {
      const response = await fetch(endpoint, { method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: profile.id, revision: baseRevision, action, ...(action === "update" ? { patch } : { recordingConsent: consent }) }) });
      const result = await response.json();
      if (!response.ok) {
        if (response.status === 409 && result.error?.includes("changed")) setConflict(true);
        throw Error(result.error || "Could not save SIP profile");
      }
      setAssignment(""); setConsent(false); setMessage(action === "rollback" ? "Previous profile restored" : "SIP profile saved");
      refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not save SIP profile"); }
    finally { setSaving(false); }
  }
  return <form onSubmit={submit}>
    <fieldset className={styles.sipFields} disabled={busy || saving}>
      <legend>Profile settings</legend>
      <label>Conversation name<input name="name" defaultValue={profile.name} required maxLength={80} /></label>
      <label>Integration<input value="SIP" readOnly /></label>
      <label>Campaign ID<input name="campaignId" defaultValue={profile.campaignId ?? "204"} pattern="[1-9][0-9]{0,9}" inputMode="numeric" required /></label>
      <label>Script source<select value={scriptMode} onChange={event => setScriptMode(event.target.value as Profile["scriptMode"])}>
        <option value="inherited">Campaign inherited</option><option value="override">Individual override</option>
      </select></label>
      {scriptMode === "inherited" && <p className={styles.sipWide}>Scripts and greetings come from the published campaign revision. <a href="/controler?tab=voip">Edit in VoIP</a></p>}
      <label><span>Enabled</span><input type="checkbox" name="enabled" defaultChecked={profile.enabled} disabled={profile.id !== "qaiser-sip-2026"} /></label>
      <label>Voice<select name="voice" defaultValue={profile.voice}><option value="lauren">Lauren Voice V2</option></select></label>
      <label>Speaking speed<input name="speed" type="number" min=".5" max="2" step=".01" defaultValue={profile.speed.toFixed(2)} required /></label>
      <label>Playback gain (dB)<input name="gain" type="number" min="0" max="6" step=".1" defaultValue={profile.playbackGainDb} required /></label>
      <label>STT<input readOnly value={profile.stt} /></label>
      <label>Model<input readOnly value={profile.model} /></label>
      <label>Endpointing (ms)<input readOnly value={profile.endpointMs} /></label>
      <label>Normal confidence<input readOnly value={profile.normalConfidence} /></label>
      <label>Quiet lead-in (ms)<input readOnly value={profile.leadInMs} /></label>
      <label><span>Adaptive speech</span><input type="checkbox" name="adaptive" defaultChecked={profile.adaptiveSpeech} /></label>
      <label>Adaptive confidence<input name="confidence" type="number" min=".15" max=".55" step=".01" defaultValue={profile.minimumConfidence} required /></label>
      <label>Initial listening (s)<input name="initial" type="number" min="20" max="25" defaultValue={profile.initialSpeechSeconds} /></label>
      <label>Subsequent silence (s)<input name="silence" type="number" min="5" max="600" defaultValue={profile.silenceSeconds ?? ""} placeholder="Runtime default" /></label>
      <label>Interruption speech (ms)<input name="interrupt" type="number" min="400" max="3000" defaultValue={profile.interruptionMs} required /></label>
      <label>Interruption words<input name="words" type="number" min="2" max="8" defaultValue={profile.interruptionWords} required /></label>
      <label><span>Record consenting calls</span><input type="checkbox" name="recording" defaultChecked={profile.recording} /></label>
      <label><span>Participant consent confirmed</span><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} /></label>
      {scriptMode === "override" && <><label className={styles.sipWide}>Import dashboard script
        <select value={assignment} onChange={event => setAssignment(event.target.value)}>
          <option value="">{profile.scriptId ? "Keep assigned script" : "Keep profile script"}</option>
          {scripts.map(script => <option key={script.id} value={script.id}>{script.name}</option>)}
        </select>
      </label>
      <label className={styles.sipWide}>Greeting<input name="greeting" defaultValue={profile.greeting} maxLength={500} disabled={!!assignment} /></label>
      <label className={styles.sipWide}>Script<textarea name="script" defaultValue={profile.script} rows={7} onChange={event=>setScriptLength(scriptCharacterCount(event.target.value))} disabled={!!assignment} /><small>{scriptLength.toLocaleString()} / {SCRIPT_MAX_CHARACTERS.toLocaleString()} characters</small></label></>}
      <div className={`${styles.sipWide} ${styles.actions}`}>
        <button className={styles.primary} type="submit" value="update">Save profile</button>
        {profile.rollback && <button type="submit" value="rollback" formNoValidate>Restore previous profile</button>}
      </div>
    </fieldset>
    {message && <p role="status">{message}</p>}
    {conflict && <button type="button" onClick={refresh}>Reload saved profile</button>}
  </form>;
}

type DisabledSipReservation={id:string;name:string;avatar?:string;remote:string;campaign:string;reservation:string;keyStaged:boolean};

type SipFeed = {snapshot:Snapshot|null; display:SipDisplay[]; online:boolean};

async function loadSipDetails(call:HistoryCall,signal:AbortSignal) {
  const response=await fetch(`${endpoint}?view=call&id=${encodeURIComponent(call.id)}`,{signal});
  if(!response.ok) throw Error("Details request failed");
  const detail=await response.json() as Call;
  const src=`${endpoint}?view=recording&id=${encodeURIComponent(call.id)}`;
  return {...call,customerPhone:detail.customerPhone,turns:detail.transcript?.filter(turn=>["assistant","user"].includes(turn.role)),
    recording:detail.recording ? {src,download:src+"&download=1"} : undefined};
}

export function SipConnectionDashboard({query}:{query:string}) {
  const [showCerebras,setShowCerebras]=useState(false);
  type Member={reason:string;mapping:string;configured:boolean;id:string;name:string;avatar?:string;remote:string;campaign:string|null;connection:string;dialer:string;
    state:State|"NOT_READY"|"PENDING"|"SPARE";destination:string;keyed:boolean;callId?:string;startedAt?:string;phase?:string;previous?:string;customer?:string;lead?:string};
  const [connections,setConnections]=useState<{id:string;name:string}[]>([]);
  const [account,choose]=useState("");
  const [limit,setLimit]=useState(0);
  const [remote,setRemote]=useState("");
  const connection=account||connections[0]?.id;
  function chooseConnection(id:string){
    choose(id);filterCampaign("");filterStatus("");select([]);setCampaign("");setRemote("");notify("");
  }
  const [selected,select]=useState<string[]>([]);
  const [campaigns,setCampaigns]=useState<{id:string;name:string;connection_id:string;definition_id:string;intake_state:string;sip_managed:boolean}[]>([]);
  const [campaign,setCampaign]=useState("");
  const [saving,save]=useState(false);
  const [notice,notify]=useState("");
  const [campaignFilter,filterCampaign]=useState("");
  const [statusFilter,filterStatus]=useState("");
  const [revision,reload]=useState(0);
  async function intake(campaignId:string,action:string){
    save(true);
    try{
      const response=await fetch("/api/admin/campaigns",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({campaignId,action:action.toLowerCase()+"-intake"})});
      const result=await response.json();
      if(!response.ok)throw Error(result.error);
      notify(result.message);
    }catch(error){notify(error instanceof Error?error.message:"Unable to change intake")}
    finally{reload(n=>n+1);save(false)}
  }
  async function manage(action:string,ids=selected){
    save(true);
    try{
      const result=await fetch(endpoint+"?view=manage",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,ids,campaign,connection,remote})});
      const data=await result.json();
      if(!result.ok)throw Error(data.error);
      reload(n=>n+1);
      if(action==="enable"||action==="disable"){
        const reasons=[...new Set<string>(data.skipped.map((item:{reason:string})=>item.reason))];
        notify(data.changed+" "+(action==="enable"?"enabled":"disabled")+". "+(data.skipped.length?data.skipped.length+" skipped. "+reasons.join(". "):""));
      }else notify(action==="assign"?"Assignment saved disabled. Check native campaign status before enabling.":"Saved. Refreshing native status…");
      select([]);
    }catch(e){notify(e instanceof Error?e.message:"Unable to update agents")}
    finally{save(false)}
  }
  const [members,setMembers]=useState<Member[]>([]);
  const [failed,setFailed]=useState(false);
  const [live,setLive]=useState<Member>();
  const now=useCallClock(members.some(m=>!!m.callId));
  useEffect(()=>{
    const abort=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function refresh(){
      try {
        const response=await fetch(endpoint+"?view=inventory",{cache:"no-store",signal:AbortSignal.any([abort.signal,AbortSignal.timeout(6500)])});
        if(!response.ok)throw Error();
        const data=await response.json();
        if(!abort.signal.aborted){setMembers(data.profiles);setCampaigns(data.campaigns);setLimit(data.limit);setConnections(data.connections);setFailed(false);}
      }catch{if(!abort.signal.aborted)setFailed(true);}
      if(!abort.signal.aborted)timer=setTimeout(refresh,document.hidden?5000:1000);
    }
    void refresh();
    return ()=>{abort.abort();clearTimeout(timer);};
  },[revision]);
  const groups=new Map<string,Member[]>();
  for(const member of members){
    if((account||campaignFilter)&&member.connection!==connection)continue;
    if(campaignFilter&&member.campaign!==campaignFilter)continue;
    if(statusFilter==="ENABLED"?!member.configured:statusFilter&&member.state!==statusFilter)continue;
    if(query.trim()&&![member.name,member.remote,member.campaign,member.dialer,member.id].some(x=>x?.toLowerCase().includes(query.trim().toLowerCase())))continue;
    const group=groups.get(member.connection)??[];
    group.push(member);
    groups.set(member.connection,group);
  }
  const scoped=members.filter(m=>m.connection===connection);
  const visible=groups.get(connection)??[];
  const concurrent=scoped.filter(m=>m.callId).length;
  const ready=scoped.filter(m=>m.state==="READY").length;
  const busy=scoped.filter(m=>m.state==="BUSY").length;
  const roster=useRef(members);
  useEffect(()=>{roster.current=members;},[members]);
  const [summary,setSummary]=useState<{connection:string;stats?:ReadyStats;total:number;failed:boolean}>();
  const currentSummary=summary?.connection===connection?summary:undefined;
  const totalCalls=currentSummary?.total??0;
  const [historyTick,tick]=useState(0);
  useEffect(()=>{
    const timer=setInterval(()=>{if(!document.hidden)tick(n=>n+1);},30000);
    return ()=>clearInterval(timer);
  },[]);
  const capacity={pending:scoped.filter(m=>m.state==="PENDING").length,spare:scoped.filter(m=>m.state==="SPARE").length,waiting:scoped.filter(m=>m.state==="NOT_READY").length,total:scoped.length,enabled:scoped.filter(m=>m.configured).length,ready,busy,disabled:scoped.filter(m=>m.state==="DISABLED").length,concurrent,available:Math.min(ready,Math.max(0,limit-concurrent)),completed:totalCalls};
  const history=useCallback(async(params:URLSearchParams,signal:AbortSignal)=>{
    if(!connection)return {total:0,calls:[]};
    params.set("connection",connection);
    params.set("view","history");params.set("pool","all");
    const {calls,total,stats}=await (async()=>{
      try{
        const result=await fetch(`${endpoint}?${params}`,{signal,cache:"no-store"});
        if(!result.ok)throw Error("SIP history unavailable");
        return await result.json() as {calls:Call[];total:number;stats:ReadyStats};
      }catch(error){
        if(!signal.aborted)setSummary({connection,total:0,failed:true});
        throw error;
      }
    })();
    if(!signal.aborted)setSummary({connection,total,stats,failed:false});
    return {total,calls:calls.map(call=>{
      const officeCall=/^(?:904|91)/.test(call.id);
      const profile=roster.current.find(item=>item.id===call.agentId);
      return {id:call.id,agentId:call.agentId,name:profile?.name??call.agentId,avatar:profile?.avatar,
        campaign:`${profile?.dialer??(officeCall?"Office":"Qaiser")} · ${call.campaignId??"Unassigned"}`,
        start:call.startedAt,end:call.endedAt,duration:call.duration,outcome:sipBadge(call.reason,call.cause)};
    })};
  },[connection]);
  return <section className={styles.sipSurface} aria-label="SIP connections">
    {failed && <p role="alert">SIP status unavailable. Showing the last known inventory.</p>}
    {connections.length>1&&<div className={ui.bulk} role="group" aria-label="Dialer views">
      <button type="button" disabled={saving} className={!account&&!campaignFilter?"admin-primary":"admin-outline"} onClick={()=>chooseConnection("")}>All dialers</button>
      {connections.map(c=>{
        const rows=members.filter(m=>m.connection===c.id);
        return <button key={c.id} type="button" disabled={saving} className={(account||campaignFilter)&&connection===c.id?"admin-primary":"admin-outline"} onClick={()=>chooseConnection(c.id)}>
          {c.name} · {failed?"Unavailable":rows.filter(m=>m.state==="READY").length+" ready of "+rows.length}
        </button>
      })}
    </div>}
    {connections.length>1&&<p>Assignments, statistics and history apply to {connections.find(c=>c.id===connection)?.name??"the selected dialer"}.</p>}
    {!failed&&members.length>0&&<SipOverview capacity={capacity}/>}
    <fieldset disabled={saving||failed} className={ui.panel}>
      <legend className={ui.sr}>Campaign assignments</legend>
      <div className={ui.heading}><h2><FiLayers aria-hidden="true"/> Campaign assignments</h2>
        <span className={ui.count}>{selected.length} selected</span>
        {members.length>0 && <button className="admin-outline" type="button" aria-haspopup="dialog" onClick={()=>setShowCerebras(true)}>
          <FiKey aria-hidden="true"/> Assign Cerebras keys
        </button>}
        <button className="admin-outline" onClick={()=>manage("sync")}><FiRefreshCw aria-hidden="true"/> Sync native users</button>
      </div>
      <div className={ui.filters}>
        <label>Connection<select aria-label="VICIdial connection" value={connection??""} onChange={e=>chooseConnection(e.target.value)}>
          {connections.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
        </select></label>
        <label>Campaign<select aria-label="Filter by campaign" value={campaignFilter} onChange={e=>{filterCampaign(e.target.value);select([])}}>
          <option value="">All campaigns</option>
          {campaigns.filter(c=>c.connection_id===connection).map(c=><option key={c.id} value={c.id}>{c.name} · {c.id}</option>)}
        </select></label>
        <label>Agent status<select aria-label="Filter by status" value={statusFilter} onChange={e=>{filterStatus(e.target.value);select([])}}>
          <option value="">All statuses</option>
          {Object.entries({ENABLED:"Enabled",DISABLED:"Disabled",PENDING:"Pending native user",SPARE:"Unallocated spare",READY:"Ready",BUSY:"In call",NOT_READY:"Not ready"}).map(([id,label])=><option key={id} value={id}>{label}</option>)}
        </select></label>
      </div>
      <div className={ui.bulk}>
        <button className="admin-outline" onClick={()=>select(visible.map(m=>m.id))}>Select all {visible.length}</button>
        <button className="admin-outline" disabled={!visible.length} onClick={()=>manage("enable",visible.map(m=>m.id))}>Enable all eligible</button>
        <button className="admin-outline" disabled={!visible.length} onClick={()=>manage("disable",visible.map(m=>m.id))}>Disable all {visible.length}</button>
        <button className="admin-outline" disabled={!selected.length} onClick={()=>select([])}>Clear selection</button>
      </div>
      <div className={ui.assign}>
        <select aria-label="Campaign" value={campaign} onChange={e=>setCampaign(e.target.value)}>
          <option value="">Choose campaign</option>
          {campaigns.filter(c=>c.connection_id===connection).map(c=><option value={c.id} key={c.id}>{c.name} · {c.id}</option>)}
        </select>
        <button className="admin-primary" disabled={!selected.length||!campaign} onClick={()=>manage("assign")}>Assign</button>
        <button className="admin-outline" disabled={!selected.length||!!campaign} onClick={()=>manage("assign")}>Remove from campaign</button>
        {["enable","disable"].map((a,i)=><button className="admin-outline" key={a} disabled={!selected.length} onClick={()=>manage(a)}>{["Enable","Disable"][i]}</button>)}
      </div>
      {selected.length===1&&<div className={ui.mapping}><input aria-label="Native agent ID" placeholder="Native agent ID" value={remote} onChange={e=>setRemote(e.target.value)}/><button className="admin-outline" disabled={!remote} onClick={()=>manage("map")}>Map user</button></div>}
      <p role="status">{saving?"Checking assignments…":notice}</p>
    </fieldset>
    <div className={ui.intakes}>
      {campaigns.filter(c=>c.sip_managed&&c.connection_id===connection&&(!campaignFilter||campaignFilter===c.id)&&members.some(m=>m.connection===connection&&m.campaign===c.id)).map(c=>
        <div className={ui.intake} key={c.definition_id}>
          <div><strong>{c.id}</strong><span data-intake={c.intake_state}>{String(c.intake_state).toLowerCase()}</span></div>
          <div role="group" aria-label={c.id+" intake"}>
          {["Start","Pause","Stop"].map(action=><button type="button" className="admin-outline" disabled={saving||failed} key={action}
            aria-label={action+" Intake for "+c.id} onClick={()=>intake(c.definition_id,action)}>
            {action==="Start"?<FiPlay/>:action==="Pause"?<FiPause/>:<FiSquare/>}{action}</button>)}</div>
        </div>)}
    </div>
    {!failed&&!groups.size&&members.length>0&&scoped.length>0&&<p>No agents match these filters.</p>}
    {!failed&&connections.filter(c=>(!account||c.id===account)&&!members.some(m=>m.connection===c.id)).map(c=>
      <p key={c.id}>{c.name} has no mapped SIP agents. Select this connection to sync native users.</p>)}
    {[...groups].sort(([a],[b])=>Number(b===connection)-Number(a===connection)).map(([id,group])=><details open key={id} className={`${styles.connectionAccordion} ${styles.agentAccordion}`}>
      <summary><FiHeadphones aria-hidden="true"/>{group[0].dialer} <span>{group.length} agents</span><FiChevronRight aria-hidden="true"/></summary>
      <ReadyCarousel label={group[0].dialer}>{group.sort((a,b)=>agentStatusPriority(a.state)-agentStatusPriority(b.state)).map(m=>
        <article key={m.id} data-selected={selected.includes(m.id)} data-live-state={failed?"OFFLINE":m.state} className={`admin-card ${styles.card} ${styles.liveCard}`}>
          <div className={styles.cardHeader}><div className={styles.identity}>
            <Image unoptimized src={m.avatar||"/logo.png"} alt="" width={56} height={56}/>
            <input type="checkbox" disabled={id!==connection||saving||failed} aria-label={"Select "+m.name} checked={selected.includes(m.id)} onChange={e=>select(e.target.checked?[...selected,m.id]:selected.filter(id=>id!==m.id))}/>
            <div><h3>{m.name}</h3><p>Remote agent {m.remote||"—"}</p></div>
          </div><AgentStatus state={failed?"OFFLINE":m.state} label={failed?undefined:m.phase??(m.state==="PENDING"?"Pending native user":m.state==="SPARE"?"Spare":m.state==="DISABLED"?"Disabled":m.state==="NOT_READY"?"Not ready":undefined)}/></div>
          <dl className={styles.status}>
            <div><dt>Mapping</dt><dd>{m.mapping}</dd></div>
            {m.reason&&<div className={ui.reason}><dt>Status</dt><dd>{m.reason}</dd></div>}
            <div><dt>Enabled</dt><dd>{m.configured?"Yes":"No"}</dd></div>
            <div><dt>Campaign</dt><dd>{m.campaign||"Unassigned"}</dd></div>
            <div><dt>SIP destination</dt><dd>{m.destination}</dd></div>
            <div><dt>Cerebras key</dt><dd>{m.keyed?"Assigned":"Unassigned"}</dd></div>
            {!failed&&m.state==="READY"&&<div><dt>Availability</dt><dd>Free</dd></div>}
            {!failed&&m.callId&&<div><dt>Customer</dt><dd>{m.customer||"Private"} {m.lead&&" · Lead "+m.lead}</dd></div>}
            {m.previous&&<div><dt>Previous call</dt><dd>{sipOutcome(m.previous).label}</dd></div>}
            {!failed&&m.startedAt&&<div><dt>Duration</dt><dd>{callDuration(m.startedAt,now)}</dd></div>}
          </dl>
          <div className={styles.actions}>{id!==connection?<button className="admin-outline" disabled={saving||failed} onClick={()=>chooseConnection(id)}>Manage {m.dialer}</button>:<button className="admin-outline" disabled={saving||failed} onClick={()=>manage(m.configured?"disable":"enable",[m.id])}>{m.configured?"Disable":"Enable"}</button>}<button className="admin-outline" disabled={!m.callId||failed} onClick={()=>setLive(m)}>View Live Call</button></div>
        </article>)}</ReadyCarousel>
    </details>)}
    {live?.callId&&<SipLiveCall key={live.callId} close={()=>setLive(undefined)} id={live.callId} agentId={live.id} name={live.name} avatar={live.avatar} campaign={live.campaign}/>}
    {showCerebras && <ConsoleModal title="Assign SIP Cerebras keys" close={()=>setShowCerebras(false)}
      summary={<p data-key-vault="">Select agents, then choose keys in priority order.</p>}>
      <SipCerebrasAssignments/>
    </ConsoleModal>}
    {!failed&&members.length>0&&<ReadyCharts members={scoped} stats={currentSummary?.stats} failed={!!currentSummary?.failed}/>}
    <ReadyHistory integration="SIP" filters={sipOutcomeFilters} refresh={historyTick} load={history} details={loadSipDetails} />
  </section>;
}

export function SipAgents({ query = "", management = false, office = false, report }: { query?: string; management?: boolean; office?:boolean; report?:(feed:SipFeed)=>void }) {
  const groupName = office ? "Office SIP Agents" : "Qaiser SIP Agents";
  const [reserved,setReserved]=useState<DisabledSipReservation[]>([]);
  const [reservationsUnavailable,setReservationsUnavailable]=useState(false);
  useEffect(()=>{
    if(office||management)return;
    const controller=new AbortController();
    const load=async()=>{
      try{
        const response=await fetch(endpoint+"?view=qaiser-reservations",{signal:controller.signal,cache:"no-store"});
        if(!response.ok)throw Error("SIP reservations unavailable");
        const result=await response.json();
        if(!controller.signal.aborted){setReserved(result.agents);setReservationsUnavailable(false);}
      }catch{if(!controller.signal.aborted)setReservationsUnavailable(true);}
    };
    void load();
    const timer=setInterval(()=>void load(),15000);
    return()=>{controller.abort();clearInterval(timer);};
  },[office,management]);
  const [display, setDisplay] = useState<SipDisplay[]>([]);
  const [manage, setManage] = useState("");
  const [displayError, setDisplayError] = useState("");
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [failure, setFailure] = useState<{ state: State; error: string } | null>(null);
  const [scripts, setScripts] = useState<{ id: string; name: string }[]>([]);
  const [formRevision, setFormRevision] = useState(0);
  const [live, setLive] = useState<{ id:string; profile:Profile; identity?:SipDisplay } | null>(null);
  useEffect(()=>{report?.({snapshot,display,online:!!snapshot&&!failure});},[report,snapshot,display,failure]);
  const now = useCallClock(!!snapshot?.profiles.some(profile=>profile.startedAt && profile.state==="BUSY"));

  useEffect(() => {
    const abort = new AbortController();
    fetch(office ? endpoint+"?view=office-identities" : displayEndpoint,{cache:"no-store",signal:abort.signal}).then(async response => {
      if (!response.ok) throw Error("Display profiles could not be loaded");
      setDisplay((await response.json()).profiles);
    }).catch(error=>{ if (!abort.signal.aborted) setDisplayError(error.message); });
    return () => abort.abort();
  },[office]);
  const managedProfile = snapshot?.profiles.find(profile=>profile.id===manage);
  const managedDisplay = display.find(profile=>profile.id===manage);
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const response = await fetch(management ? endpoint : endpoint+`?historyPage=1&admission=1${office ? "&pool=office" : ""}`, { signal: abort.signal, cache: "no-store" });
        const data = await response.json();
        if (!response.ok) { setFailure({ state: data.state ?? "ERROR", error: data.error }); }
        else { setSnapshot(data); setFailure(null); }
      } catch { if (!abort.signal.aborted) setFailure({ state: "OFFLINE", error: "SIP status check failed" }); }
      finally { if (!abort.signal.aborted) timer = setTimeout(poll, 3000); }
    }
    void poll();
    if (management) fetch(endpoint + "?view=scripts", { signal: abort.signal }).then(response => response.ok ? response.json() : null)
      .then(data => { if (data) setScripts(data.scripts); }).catch(() => {});
    return () => { abort.abort(); clearTimeout(timer); };
  }, [formRevision, management, office]);

  const loadHistory = useCallback(async (params:URLSearchParams,signal:AbortSignal) => {
    params.set("view","history");
    if (office) params.set("pool","office");
    const response=await fetch(`${endpoint}?${params}`,{signal,cache:"no-store"});
    if(!response.ok) throw Error("History request failed");
    const data = await response.json() as {calls:Call[]; total:number};
    return {total:data.total,calls:data.calls.map(call=>{
      const identity=display.find(profile=>profile.id===call.agentId) ?? reserved.find(profile=>profile.id===call.agentId);
      return {id:call.id,agentId:call.agentId,name:identity?.name ?? call.agentId,avatar:identity?.avatar,campaign:call.campaignId,
        start:call.startedAt,end:call.endedAt,duration:call.duration,outcome:sipBadge(call.reason,call.cause)};
    })};
  },[display,office,reserved]);
  const profiles=(snapshot?.profiles ?? []).filter(profile=>{
    const identity=display.find(item=>item.id===profile.id) ?? reserved.find(item=>item.id===profile.id);
    return !query.trim() || [identity?.name,profile.name,profile.remoteAgent,profile.id,profile.campaignId].some(value=>value?.toLowerCase().includes(query.trim().toLowerCase()));
  });
  const sortedProfiles = management ? profiles : [...profiles].sort((a,b) =>
    agentStatusPriority(failure?.state || a.state) - agentStatusPriority(failure?.state || b.state));
  const cards=sortedProfiles.map(profile => {
          const held = reserved.find(item=>item.id===profile.id);
          const identity = display.find(item=>item.id===profile.id) ?? (held ? {id:held.id,name:held.name,avatar:held.avatar || "/logo.png"} : undefined);
          const state = failure?.state || profile.state;
          const onCall = state === "BUSY" && !!profile.startedAt;
          return <article key={profile.id} data-live-state={state} className={`admin-card ${styles.card} ${styles.liveCard}`}>
            <div className={styles.cardHeader}><div className={styles.identity}>
              <Image unoptimized src={identity?.avatar || (office ? "/logo.png" : `/avatars/agents/sip/${profile.id.slice(-4)}.webp`)} alt="" width={56} height={56} />
              <div><h3>{identity?.name ?? (office || profile.remoteAgent ? profile.name : profile.id)}</h3><p>AI agent · SIP{profile.provider ? ` · ${profile.provider}` : ""}</p></div>
            </div>
              <AgentStatus state={state} />
            </div>
            <dl className={styles.status}>
              <div><dt>Agent ID</dt><dd title={profile.id}>{profile.remoteAgent ?? profile.id.slice(-4)}</dd></div>
              <div><dt>Campaign</dt><dd>{profile.campaignId || "Unassigned"}</dd></div>
              <div><dt>Assigned script</dt><dd>{office && snapshot?.pilotScript && profile.remoteAgent==="78601" ? "Internal FECPL pilot" : profile.scriptMode === "inherited" ? "Campaign inherited" : "Individual override"}</dd></div>
              {onCall && profile.startedAt && <>
                <div><dt>Started</dt><dd>{new Date(profile.startedAt).toLocaleTimeString()}</dd></div>
                <div><dt>Duration</dt><dd>{callDuration(profile.startedAt,now)}</dd></div>
                {profile.activeCall?.recording && <div><dt>Recording</dt><dd className={styles.recording}>● REC</dd></div>}
              </>}
            </dl>
            <div className={styles.actions}>
              {management && !snapshot?.syncNative ? (!snapshot?.controlledBatch || profile.id==="qaiser-sip-2026") &&
                <button className="admin-outline" type="button" onClick={()=>setManage(profile.id)}>Manage agent</button>
                : <button className={onCall ? "admin-primary" : "admin-outline"} type="button" disabled={!onCall || !profile.activeCall}
                    onClick={()=>{ if(profile.activeCall) setLive({id:profile.activeCall.id,profile,identity}); }}>View Live Call</button>}
            </div>
          </article>;
  });

  const disabledReservations=reserved.filter(agent=>!snapshot?.profiles.some(profile=>profile.id===agent.id||profile.remoteAgent===agent.remote))
    .filter(agent=>!query.trim()||[agent.remote,agent.name,agent.campaign].some(value=>value.toLowerCase().includes(query.trim().toLowerCase())));
  const reservationCards=disabledReservations.map(agent=><article key={agent.id} data-reserved-sip={agent.remote} className={`admin-card ${styles.card} ${styles.liveCard}`}>
    <div className={styles.cardHeader}><div className={styles.identity}>
      <Image unoptimized src={agent.avatar||"/logo.png"} alt="" width={56} height={56}/>
      <div><h3>{agent.name}</h3><p>AI agent · SIP reservation</p></div>
    </div><AgentStatus state="DISABLED"/></div>
    <dl className={styles.status}>
      <div><dt>Agent ID</dt><dd>{agent.remote}</dd></div>
      <div><dt>Target campaign</dt><dd>{agent.campaign}</dd></div>
      <div><dt>SIP destination</dt><dd title={`Internal reservation ${agent.reservation}`}>9030</dd></div>
      <div><dt>Cerebras key</dt><dd>{agent.keyStaged?"Assigned":"Unassigned"}</dd></div>
    </dl>
    <div className={styles.actions}><button className="admin-outline" type="button" disabled>SIP activation pending</button></div>
  </article>);
  return <section className={styles.sipSurface} aria-label={groupName}>
    {failure && <p role="status">{groupName} · {failure.state} · SIP status check failed.</p>}
    {!snapshot && !failure && <p role="status">Checking SIP runtime…</p>}
    {snapshot && <>
      {!management && !report && !failure && <SipOverview analytics={snapshot.analytics} capacity={snapshot.capacity} />}
      {displayError && <p role="alert">{displayError}</p>}
      {management ? <div className={styles.readyCards}>{cards}</div> : <details open className={`${styles.connectionAccordion} ${styles.agentAccordion}`}>
        <summary>{groupName} <span>{profiles.length+disabledReservations.length} agents · {office?"9040":"9030"}</span><FiChevronRight aria-hidden="true" /></summary>
        {!management && snapshot.dialerState && <p className={styles.sipDialerState}>Dialer: {failure?"Unverified":snapshot.dialerState}</p>}
        {reservationsUnavailable && <p role="status">SIP reservations unavailable.</p>}
        {cards.length || reservationCards.length ? <ReadyCarousel label={groupName}>{[...cards,...reservationCards]}</ReadyCarousel> : <p>No matching agents.</p>}
      </details>}
      {managedProfile && <ConsoleModal title={managedDisplay?.name ?? managedProfile.id} close={()=>setManage("")}>
        <p>AI agent · SIP · {managedProfile.id}</p>
        {managedDisplay && <SipDisplayForm profile={managedDisplay} onSave={value => setDisplay(old=>old.map(item=>item.id===value.id ? value : item))} />}
        <ProfileForm key={managedProfile.id + formRevision} profile={managedProfile} revision={snapshot.revision}
          busy={!!failure || managedProfile.state==="BUSY"} refresh={()=>setFormRevision(value=>value+1)} scripts={scripts} />
      </ConsoleModal>}
      {live && <SipLiveCall close={()=>setLive(null)} key={live.id} id={live.id} agentId={live.profile.id} name={live.identity?.name ?? (office ? live.profile.name : live.profile.id)}
          avatar={live.identity?.avatar} campaign={live.profile.campaignId} />}
      {!management && !report && <>
      {!failure && <SipAnalytics analytics={snapshot.analytics} capacity={snapshot.capacity} />}
      <ReadyHistory integration="SIP" filters={sipOutcomeFilters} refresh={snapshot.capacity.completed} load={loadHistory} details={loadSipDetails} />
      </>}
    </>}
  </section>;
}
