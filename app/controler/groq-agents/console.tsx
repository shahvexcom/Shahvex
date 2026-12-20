"use client";
import {
  FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { FiChevronRight, FiKey, FiPhone, FiX } from "react-icons/fi";
import Image from "next/image";
import LiveConversationMonitor from "@/app/components/live-conversation-monitor";
import styles from "./page.module.css";
import { AdminSkeleton } from "@/app/components/admin-skeleton";
import { DashboardKpis } from "@/app/components/dashboard-analytics";
import { FiActivity } from "react-icons/fi";
import { callDuration, useCallClock } from "./sip-live-call";
import { CallAnalytics } from "./call-analytics";
import { ReadyHistory } from "./ready-history";
import { CallIdentity } from "./call-modal-content";
import { AgentStatus, agentStatusPriority, ReadyCarousel } from "./ready-carousel";
import { sipOutcome, sipOutcomeFilters } from "./ready-outcomes";
import { outcomes } from "./outcomes";
import { LaurenSpeed } from "./lauren-speed";

const endpoint = "/api/admin/groq-console";
type Profile = {
  id: string;
  name: string;
  avatar: string;
  voice: string;
  provider?: "ollama" | "groq";
  remote: string | null;
  extension: string | null;
  campaignId: string | null;
  campaignName: string | null;
  website: string;
  native: string;
  nativeAt: string | null;
  audio: string;
  audioAt: string | null;
  call: { id: string; number: string; startedAt?: string | null; status?: string; recording?: boolean } | null;
};
type ConnectionGroup = { id: string; name: string; profiles: Profile[] };
function groupByCampaign(profiles: Profile[]) {
  const campaigns = new Map<string | null, Profile[]>();
  for (const profile of profiles) {
    const agents = campaigns.get(profile.campaignId) ?? [];
    agents.push(profile);
    campaigns.set(profile.campaignId, agents);
  }
  return campaigns;
}

type Call = {
  id: string;
  cursor: string;
  agent_id:string;
  end_reason?:string;
  name: string;
  avatar: string;
  number: string;
  campaign_id?: string | null;
  started_at: string;
  ended_at: string | null;
  outcome: string;
  kind: "test" | "campaign";
  turns: { role: string; content: string; at?:string; createdAt?:string }[];
  transcript: string;
  recording: boolean;
  groq_requests:number|null;
  groq_tokens:string|null;
  groq_unreported:number;
  groq_keys:string[]|null;
};
type Credentials = {
  campaigns: { id:string; name:string; external_campaign_id:string }[];
  keys: { id: string; label: string; manageable:boolean; assignments:number }[];
  agents: { id: string; name: string; credential_id: string | null }[];
};

type KeyUsage = {
  id:string; label:string; in_use:boolean; imported:boolean; primary_key:boolean; tokens:string|null; requests:number; unreported:number; cost:string|null;
  remaining_tokens:string|null; remaining_requests:string|null; token_limit:string|null; request_limit:string|null;
  reset_tokens:string|null; reset_requests:string|null; recorded_at:string|null; http_status:number|null;
};
type GroqUsage = {
  agents:{id:string;label:string|null;all_tokens:string|null;key_tokens:string|null;assigned_keys:number;excel_keys:number}[];
  keys:KeyUsage[];
  checkedAt?: number;
  counts: { today_requests:number; total_requests:number; today_calls:number; total_calls:number; total_tests:number; live_requests:number; test_requests:number; live_tokens:string|null; test_tokens:string|null;
    today_tokens:string|null; total_tokens:string|null; unreported:number; unattributed_requests:number; unattributed_tokens:string|null; assigned_keys:number; estimated_cost:string|null; month_cost:string|null; first_recorded:string|null };
  latest: { remaining_tokens:string|null; remaining_requests:string|null; reset_tokens:string|null;
    reset_requests:string|null; recorded_at:string }|null;
};

function formatCount(value?: string|number|null) {
  if (value === undefined || value === null) return "—";
  return BigInt(value).toLocaleString("en-US");
}

function formatCost(value?: string|null) {
  return value == null ? "—" : new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",maximumFractionDigits:6}).format(Number(value));
}

function remainingAllowance(value: string|null|undefined, reset: string|null|undefined, recordedAt: string|undefined, checkedAt: number) {
  if (value == null || !reset || !recordedAt || !/^(?:\d+(?:\.\d+)?(?:ms|h|m|s))+$/.test(reset)) return null;
  return checkedAt < Date.parse(resetDate(recordedAt,reset)) ? value : null;
}

function resetDate(recordedAt:string,reset:string) {
  const unitMs = { h:3_600_000, m:60_000, s:1000, ms:1 };
  const duration = [...reset.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)]
    .reduce((total, [,amount,unit]) => total + Number(amount) * unitMs[unit as keyof typeof unitMs], 0);
  return new Date(Date.parse(recordedAt)+duration).toISOString();
}

function AudioOverview({ profiles, usage, statusKnown }: { profiles: Profile[]; usage: GroqUsage | null; statusKnown: boolean }) {
  const metrics: [string, string | number][] = [];
  if (statusKnown) {
    const ready = profiles.filter(profile => !profile.call && profile.website.toUpperCase() === "READY").length;
    const busy = profiles.filter(profile => profile.call).length;
    metrics.push(["Ready agents", ready], ["Concurrent calls", busy]);
  }
  if (usage?.counts.first_recorded) {
    metrics.push(["Model requests", usage.counts.total_requests], ["Calls using the model", usage.counts.total_calls]);
    if (usage.counts.total_tokens != null) metrics.push(["Tracked tokens", formatCount(usage.counts.total_tokens)]);
  }
  return metrics.length ? <ReadyCarousel label="KPI cards" kpis><DashboardKpis items={metrics.map(([label,value])=>[<FiActivity key={label}/>,label,value])} /></ReadyCarousel> : null;
}

type QuotaReading = Pick<KeyUsage,
  "remaining_tokens" | "remaining_requests" | "token_limit" | "request_limit" | "reset_tokens" | "reset_requests" | "recorded_at" | "http_status">;

function KeyUsageTable({ usage, error }: { usage: GroqUsage | null; error: string }) {
  const [readings, setReadings] = useState<Record<string, QuotaReading>>({});
  const [busy, setBusy] = useState("");
  const [feedback, setFeedback] = useState("");
  async function checkQuota(key: KeyUsage) {
    setBusy(key.id);
    setFeedback("");
    try {
      const response = await fetch(endpoint + "?view=key-quota", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: key.id }),
      });
      const data = await response.json();
      if (!response.ok) throw Error(data.error);
      const sample = data.reading;
      setReadings(previous => ({ ...previous, [key.id]: {
        remaining_tokens: sample.remainingTokens, remaining_requests: sample.remainingRequests,
        token_limit: sample.tokenLimit, request_limit: sample.requestLimit,
        reset_tokens: sample.resetTokens, reset_requests: sample.resetRequests,
        recorded_at: data.recorded_at, http_status: sample.status,
      } }));
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Model quota check failed");
    } finally {
      setBusy("");
    }
  }
  if (!usage) return error ? <p role="status">{error}</p> : <AdminSkeleton rows={5} label="Loading key usage" compact />;
  if (!usage.keys.length) return <p>No assigned API keys.</p>;
  return <section aria-label="API key readings">
    {error && <p role="status">{error}</p>}
    {feedback && <p role="alert">{feedback}</p>}
    <div className={styles.keyTable}><table>
      <thead><tr>{["Key","Tracked tokens","Tracked requests","Minute tokens left","Daily requests left","Quota status","Est. cost"].map(label=><th key={label} scope="col">{label}</th>)}</tr></thead>
      <tbody>{usage.keys.map(key=>{
        const manual = readings[key.id];
        const quota = manual && (manual.recorded_at ?? "") >= (key.recorded_at ?? "") ? manual : key;
        const at = quota.recorded_at ?? undefined;
        const now = Math.max(usage.checkedAt ?? 0, Date.parse(manual?.recorded_at ?? "") || 0);
        const tokens = remainingAllowance(quota.remaining_tokens, quota.reset_tokens, at, now);
        const requests = remainingAllowance(quota.remaining_requests, quota.reset_requests, at, now);
        const near = (left: string | null, limit: string | null) => left !== null &&
          (Number(left) === 0 || Boolean(limit && Number(left) / Number(limit) <= 0.1));
        const limited = quota.http_status === 429;
        const cooling = (limited || Number(tokens ?? -1) === 0 || Number(requests ?? -1) === 0) &&
          (tokens !== null || requests !== null || Boolean(at && now - Date.parse(at) < 60_000));
        const role = cooling ? "Rate limited" : key.in_use ? "In use" : key.primary_key ? "Primary" : key.imported ? "Standby" : "History";
        const rejected = quota.http_status && quota.http_status >= 400 && !limited;
        const status = limited ? "Rate limited on last check" : rejected ? `Provider HTTP ${quota.http_status}` :
          near(tokens, quota.token_limit) || near(requests, quota.request_limit) ? "Near limit" :
          tokens !== null || requests !== null ? "Available" : at ? "No current quota reading" : "No quota reading";
        return <tr key={key.id}><th scope="row">{key.label}{key.imported && <small>Excel import</small>}</th><td>{formatCount(key.tokens)}{key.unreported > 0 && <small>{formatCount(key.unreported)} requests without token counts</small>}</td><td>{formatCount(key.requests)}</td>
          <td>{formatCount(tokens)}{tokens!==null&&quota.reset_tokens&&<small>Resets {time(resetDate(at!,quota.reset_tokens))} PKT</small>}</td>
          <td>{formatCount(requests)}{requests!==null&&quota.reset_requests&&<small>Resets {time(resetDate(at!,quota.reset_requests))} PKT</small>}</td>
          <td><span className={styles.keyState} data-state={role}>{role}</span><small>{status}</small>
            {at && <small>Read {time(at)} PKT</small>}
            <button type="button" disabled={!!busy} onClick={() => void checkQuota(key)} aria-label={`Check quota for ${key.label}`}>
              {busy === key.id ? <span className={styles.inlineSkeleton} aria-label="Checking quota" /> : "Check quota"}
            </button>
          </td><td>{formatCost(key.cost)}</td></tr>;
      })}</tbody>
    </table></div>
    {!!usage.counts.unattributed_requests && <p className={styles.usageNote}>
      No key recorded for {formatCount(usage.counts.unattributed_requests)} tracked requests ({formatCount(usage.counts.unattributed_tokens)} tokens).
    </p>}
    <p className={styles.usageNote}>Each quota check sends one small provider request. Limits can be shared across keys in the same organization. <a href="https://console.groq.com/settings/billing" target="_blank" rel="noreferrer">Provider billing</a></p>
  </section>;
}

function time(value?: string | null) {
  return value
    ? new Date(value).toLocaleString("en-GB", { timeZone: "Asia/Karachi" })
    : "—";
}

async function get<T>(params: URLSearchParams, init?: RequestInit): Promise<T> {
  const response = await fetch(`${endpoint}?${params}`, {
    cache: "no-store",
    ...init,
  });
  const data = await response.json();
  if (!response.ok)
    throw Error(typeof data.error === "string" ? data.error : "Request failed");
  return data;
}

function CredentialPanel({ agentId:initialAgent, close }: { agentId:string; close(): void }) {
  const [data, setData] = useState<Credentials>();
  const [scope,setScope]=useState<"custom"|"all"|"campaign">("custom");
  const [agentIds,setAgentIds]=useState(initialAgent?[initialAgent]:[]);
  const [campaignId,setCampaignId]=useState("");
  const [keyId, setKeyId] = useState("");
  const [creating, setCreating] = useState(false);
  const [editingKey,setEditingKey]=useState<Credentials["keys"][number]|null>(null);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    void get<Credentials>(new URLSearchParams({ view: "credentials" }), {
      signal: abort.signal,
    })
      .then((value) => {
        setData(value);
        setKeyId(
          value.agents.find((item) => item.id === initialAgent)?.credential_id ||
            "",
        );
      })
      .catch((error) => {
        if (!abort.signal.aborted) setStatus(error.message);
      });
    return () => abort.abort();
  }, [initialAgent]);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    setPending(true);
    setStatus("");
    try {
      const target={scope,...(scope==="custom"?{agentIds}:scope==="campaign"?{campaignId}:{})};
      const value = creating
        ? { ...target, label: fields.get("label"), apiKey: fields.get("key") }
        : { ...target, credentialId: keyId };
      const result = await get<{ label: string; count:number }>(
        new URLSearchParams({ view: "credentials" }),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(value),
        },
      );
      if (creating) {
        form.reset();
        setCreating(false);
        const fresh=await get<Credentials>(new URLSearchParams({view:"credentials"}));
        setData(fresh);
        setKeyId(fresh.agents.find(item=>item.id===agentIds[0])?.credential_id || "");
      }
      setStatus(`${result.label} assigned to ${result.count} agent(s) for their next session.`);
    } catch (error) {
      setStatus((error as Error).message);
    } finally {
      setPending(false);
    }
  }
  async function importKeys(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const body = new FormData(form);
    setPending(true);
    setStatus("");
    try {
      const result = await get<{ count: number }>(new URLSearchParams({ view: "import-keys" }), { method: "POST", body });
      form.reset();
      setStatus(`${result.count} backup keys assigned.`);
      setData(await get<Credentials>(new URLSearchParams({ view: "credentials" })));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not import API keys.");
    } finally {
      setPending(false);
    }
  }
  async function manage(operation:"edit"|"remove", credentialId:string, fields?:FormData) {
    if (pending) return;
    if (operation==="remove"&&!window.confirm("Remove this saved API key?")) return;
    setPending(true);
    setStatus("");
    try {
      const replacement=String(fields?.get("replacement")||"").trim();
      const value=operation==="edit"?{operation,credentialId,label:fields?.get("label"),...(replacement?{apiKey:replacement}:{})}:{operation,credentialId};
      await get(new URLSearchParams({view:"credentials"}),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(value)});
      setStatus(operation==="edit"?"Saved key updated.":"Saved key removed.");
      setEditingKey(null);
      if(operation==="remove")setKeyId(current=>current===credentialId?"":current);
      setData(await get<Credentials>(new URLSearchParams({view:"credentials"})));
    } catch(error) {setStatus(error instanceof Error?error.message:"Credential action failed.");}
    finally {setPending(false);}
  }
  return (
    <section className={styles.panel} aria-label="API credentials">
      <div className={styles.sectionHeader}>
        <h2>API credential</h2>
        <button onClick={close}>Close</button>
      </div>
      {data && <details>
        <summary>Import backup keys from Excel</summary>
        <form onSubmit={importKeys} className={styles.credentialForm}>
          <label>Agent
            <select name="agentId" defaultValue={initialAgent} required disabled={pending}>
              <option value="">Choose an agent</option>
              {data.agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
            </select>
          </label>
          <label>Excel file
            <input name="file" type="file" accept=".xlsx" required disabled={pending} />
          </label>
          <button type="submit" disabled={pending}>Import and assign</button>
        </form>
        <p className={styles.usageNote}>First sheet columns: Label and API Key. Up to 1,000 backup keys per agent.</p>
      </details>}
      {data && (
        <form onSubmit={save} className={styles.credentialForm}>
          <label>Assignment
            <select value={scope} onChange={event=>{setScope(event.target.value as typeof scope);setStatus("");}}>
              <option value="custom">Custom selection</option><option value="all">All Ready Agents</option>
              <option value="campaign">By campaign</option>
            </select>
          </label>
          {scope==="custom" && <fieldset className={styles.agentChoices}>
            <legend>Select agents</legend>
            {data.agents.map(item=><label key={item.id}>
              <input type="checkbox" checked={agentIds.includes(item.id)} onChange={event=>{
                const checked=event.target.checked;
                setAgentIds(current=>checked?[...current,item.id]:current.filter(id=>id!==item.id));
                if(checked&&agentIds.length===0) setKeyId(item.credential_id||"");
              }}/>{item.name}
            </label>)}
          </fieldset>}
          {scope==="campaign" && <label>Campaign
            <select value={campaignId} onChange={event=>setCampaignId(event.target.value)} required>
              <option value="">Select a campaign</option>
              {data.campaigns.map(item=><option key={item.id} value={item.id}>{item.name} · {item.external_campaign_id}</option>)}
            </select>
          </label>}
          {scope!=="custom"&&<p className={styles.usageNote}>This key replaces the current assignment for matching agents.</p>}
          {creating ? (
            <>
              <label>
                Label
                <input name="label" minLength={2} maxLength={80} required />
              </label>
              <label>
                Model API key
                <input
                  type="password"
                  name="key"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  maxLength={2000}
                />
              </label>
            </>
          ) : (
            <label>
              Saved key
              <select
                value={keyId}
                onChange={(event) => setKeyId(event.target.value)}
                required
              >
                <option value="">Select a saved key</option>
                {data.keys.map((key) => (
                  <option key={key.id} value={key.id}>
                    {key.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className={styles.actions}>
            <button type="button" onClick={() => setCreating(!creating)}>
              {creating ? "Use saved key" : "Add a key"}
            </button>
            <button
              disabled={pending || (!creating && !keyId) || (scope==="custom" && !agentIds.length) || (scope==="campaign" && !campaignId)}
              className={styles.primary}
            >
              {pending ? "Saving…" : "Assign key"}
            </button>
          </div>
        </form>
      )}
      {data?.keys.length ? <div className={styles.savedKeys}>
        <h3>Saved keys</h3>
        {data.keys.map(key=><div className={styles.savedKey} key={key.id}>
          <div><strong>{key.label}</strong><small>{key.assignments} assigned</small></div>
          {key.manageable&&<div className={styles.actions}>
            <button type="button" disabled={pending} onClick={()=>setEditingKey(key)}>Edit</button>
            <button type="button" disabled={pending||key.assignments>0} title={key.assignments>0?"Assign a replacement key first":undefined} onClick={()=>void manage("remove",key.id)}>Remove</button>
          </div>}
        </div>)}
        {editingKey&&<form key={editingKey.id} className={styles.credentialForm} onSubmit={event=>{
          event.preventDefault();void manage("edit",editingKey.id,new FormData(event.currentTarget));
        }}>
          <label>Key label<input name="label" defaultValue={editingKey.label} minLength={2} maxLength={80} required/></label>
          <label>Replacement key (optional)<input name="replacement" type="password" minLength={8} maxLength={2000} autoComplete="new-password"/></label>
          <div className={styles.actions}><button type="button" onClick={()=>setEditingKey(null)}>Cancel</button><button className={styles.primary} disabled={pending}>Save changes</button></div>
        </form>}
      </div>:null}
      {status && <p role="status">{status}</p>}
    </section>
  );
}

export function ConsoleModal({ title, close, children, compact = false, call = false, summary }: { title: string; close: () => void; children: ReactNode; compact?: boolean; call?:boolean; summary?:ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    const element=dialog.current;
    const previous=document.activeElement;
    element?.showModal();
    return ()=>{clearTimeout(closeTimer.current); if(previous instanceof HTMLElement) previous.focus({preventScroll:true});};
  }, []);
  function dismiss() {
    const element=dialog.current;
    if (!element?.open || closeTimer.current) return;
    if (!call || matchMedia("(prefers-reduced-motion: reduce)").matches) {element.close();return;}
    element.dataset.closing="true";
    closeTimer.current=setTimeout(()=>element.close(),160);
  }
  return <dialog ref={dialog} className={call ? `${styles.dialog} ${styles.callDialog}` : compact ? `${styles.dialog} ${styles.speedDialog}` : styles.dialog} aria-labelledby="groq-dialog-title" onClose={close}
    onCancel={event=>{event.preventDefault();dismiss();}}
    onClick={event => { if (event.target === event.currentTarget) dismiss(); }}>
    <div className={styles.dialogContent}>
      <div className={call ? styles.callDialogHeader : styles.sectionHeader}>
        <div><h2 id="groq-dialog-title">{title}</h2>{summary}</div>
        <button type="button" aria-label="Close" onClick={dismiss}>{call ? <FiX aria-hidden="true" /> : "Close"}</button>
      </div>
      {children}
    </div>
  </dialog>;
}

const audioFilters = [...sipOutcomeFilters.filter(([value])=>value!=="sip_leg_closed"),
  ...Object.entries(outcomes).filter(([value])=>!["completed","failed"].includes(value))] as const;

function AudioHistory({refresh}:{refresh:number}) {
  const [kind,setKind]=useState("all");
  const load=useCallback(async(params:URLSearchParams,signal:AbortSignal) => {
    params.set("view","history"); params.set("kind",kind);
    const result=await get<{calls:Call[];total:number}>(params,{signal});
    return {total:result.total,calls:result.calls.map(call=>{
      const recording=`${endpoint}?view=recording&id=${encodeURIComponent(call.id)}&kind=${call.kind}`;
      const exact=sipOutcome(call.end_reason);
      return {id:call.id,agentId:call.agent_id,name:call.name,avatar:call.avatar,
        campaign:call.campaign_id || (call.kind==="test"?"Internal test":null),
        start:call.started_at,end:call.ended_at,
        duration:call.ended_at ? Math.max(0,(Date.parse(call.ended_at)-Date.parse(call.started_at))/1000) : null,
        outcome:exact.filter && exact.filter!=="failed" ? exact : {label:outcomes[call.outcome as keyof typeof outcomes] ?? "Outcome not recorded",tone:call.outcome},
        recording:call.recording ? {src:recording+"&inline=1",download:recording} : undefined,
        turns:Array.isArray(call.turns) ? call.turns.filter(turn=>["assistant","user"].includes(turn.role))
          .map(turn=>({role:turn.role,text:turn.content,at:turn.at ?? turn.createdAt})) : undefined,
        transcript:call.transcript};
    })};
  },[kind]);
  return <ReadyHistory key={kind} integration="AudioSocket" filters={audioFilters} refresh={refresh} load={load}
    resetExtra={()=>setKind("all")} extraFilters={<label>Call type<select value={kind} onChange={event=>setKind(event.target.value)}>
      <option value="all">All calls and tests</option><option value="campaign">Campaign</option><option value="test">Internal tests</option>
    </select></label>} />;
}

export function AudioAgentSettings({ canManageKeys }: { canManageKeys: boolean }) {
  const [action,setAction] = useState<"speed" | "keys" | null>(null);
  return <section className={styles.panel} aria-label="AudioSocket voice settings">
    <h2>AudioSocket voice settings</h2>
    <div className={styles.actions}>
      <button className="admin-outline" type="button" onClick={()=>setAction("speed")}>Lauren speaking speed</button>
      {canManageKeys && <button className="admin-outline" type="button" onClick={()=>setAction("keys")}><FiKey /> Assign API keys</button>}
    </div>
    {action === "speed" && <ConsoleModal title="Lauren speaking speed" compact close={()=>setAction(null)}><LaurenSpeed agents={[]} /></ConsoleModal>}
    {action === "keys" && <CredentialPanel agentId="" close={()=>setAction(null)} />}
  </section>;
}

export function GroqConsole({ canManageKeys, query = "" }: { canManageKeys: boolean; query?: string }) {
  const [modal, setModal] = useState<"usage" | null>(null);
  const [usage, setUsage] = useState<GroqUsage|null>(null);
  const [usageError, setUsageError] = useState("");
  const [groups, setGroups] = useState<ConnectionGroup[]>([]);
  const profiles = groups.flatMap(group => group.profiles);
  const now = useCallClock(profiles.some(profile => !!profile.call));
  const [selected, setSelected] = useState<{id:string;name:string;avatar:string} | null>(null);
  const [error, setError] = useState("");
  const [updated, setUpdated] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const result = await get<{ groups: ConnectionGroup[] }>(
          new URLSearchParams(),
          {
            signal: AbortSignal.any([abort.signal, AbortSignal.timeout(9500)]),
          },
        );
        if (!abort.signal.aborted) {
          setGroups(result.groups);
          setError("");
          setUpdated(new Date().toISOString());
        }
      } catch {
        if (!abort.signal.aborted) setError("Status check failed");
      } finally {
        if (!abort.signal.aborted) timer = setTimeout(refresh, 2400);
      }
    };
    void refresh();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const data = await get<GroqUsage>(new URLSearchParams({view:"usage"}), {
          signal: AbortSignal.any([abort.signal,AbortSignal.timeout(9000)]),
        });
        if (!abort.signal.aborted) { setUsage({...data, checkedAt:Date.now()}); setUsageError(""); }
      } catch { if (!abort.signal.aborted) setUsageError("model usage could not be refreshed."); }
      finally { if (!abort.signal.aborted) timer = setTimeout(refresh,12000); }
    };
    void refresh();
    return () => { abort.abort(); clearTimeout(timer); };
  },[]);
  return (
    <>
      <AudioOverview profiles={profiles} usage={usageError ? null : usage} statusKnown={!!updated && !error} />
      <div className={styles.actions}>
        {canManageKeys && <button type="button" className="admin-outline" onClick={() => setModal("usage")}>Usage by API key</button>}
      </div>
      {modal === "usage" && canManageKeys && <ConsoleModal title="Usage by API key" close={() => setModal(null)}>
        <KeyUsageTable usage={usage} error={usageError} />
      </ConsoleModal>}
      {error && (
        <p className={styles.controls} role="status">
          {error} · last successful check {time(updated)}
        </p>
      )}
      <section aria-label="Ready agent cards">
      <div className={styles.carouselHeader}>
        <h2>Agents</h2>
      </div>
      {!updated && !error && <AdminSkeleton rows={3} label="Loading agent connections" compact />}
      {groups.map(group => (
        <details key={group.id} className={styles.connectionAccordion}>
          <summary>{group.name} <span>{group.profiles.length} agents</span><FiChevronRight aria-hidden="true" /></summary>
          <div className={styles.campaignList}>
            {Array.from(groupByCampaign(group.profiles.filter(profile => !query.trim() || [profile.name,profile.id,profile.remote,profile.extension,profile.campaignName].some(value => value?.toLowerCase().includes(query.trim().toLowerCase())))), ([campaignId, agents]) => {
              const carouselId = JSON.stringify([group.id, campaignId]);
              const campaignName = agents[0].campaignName;
              const label = campaignName && campaignName !== campaignId
                ? `${campaignName} (${campaignId})`
                : campaignId ? `Campaign ${campaignId}` : "No campaign assigned";
              return (
                <details key={carouselId} className={styles.campaignAccordion}>
                  <summary>{label} <span>{agents.length} agents</span><FiChevronRight aria-hidden="true" /></summary>
                  <ReadyCarousel label={`${label} agents`}>
                    {agents.map(profile => ({profile, state: error ? "OFFLINE" : profile.call ? "BUSY" : profile.website}))
                      .sort((a,b) => agentStatusPriority(a.state) - agentStatusPriority(b.state))
                      .map(({profile,state}) => {
                      return (
                      <article className={`admin-card ${styles.card} ${styles.liveCard}`} data-live-state={state.toUpperCase()} key={profile.id}>
                        <div className={styles.cardHeader}><div className={styles.identity}>
                          <Image unoptimized src={profile.avatar} alt="" width={52} height={52} />
                          <div>
                            <h2>{profile.name}</h2>
                            <p>
                              AudioSocket{profile.provider === "groq" ? " Groq" : profile.provider === "ollama" ? " Ollama" : ""} · AI agent · {profile.remote && profile.extension ? `${profile.remote} / ${profile.extension}` : "Route pending"}
                            </p>
                          </div>
                        </div>
                          <AgentStatus state={state} />
                        </div>
                        <dl className={styles.status}>
                          <div><dt>Agent ID</dt><dd title={profile.id}>{profile.remote || profile.id}</dd></div>
                          <div><dt>Campaign</dt><dd>{profile.campaignName || profile.campaignId || "Unassigned"}</dd></div>
                          {profile.call?.startedAt && <div><dt>Duration</dt><dd>{callDuration(profile.call.startedAt,now)}</dd></div>}
                          {profile.call?.recording && <div><dt>Recording</dt><dd className={styles.recording}>● REC</dd></div>}
                          <div><dt>Script</dt><dd>{profile.campaignId ? "Campaign script" : "Unassigned"}</dd></div>
                        </dl>
                        <div className={styles.actions}>
                          <button className={profile.call ? "admin-primary" : "admin-outline"} type="button" disabled={!profile.call}
                            onClick={()=>{ if(profile.call) setSelected({id:profile.call.id,name:profile.name,avatar:profile.avatar}); }}><FiPhone /> View Live Call</button>
                        </div>
                      </article>
                    );})}
                  </ReadyCarousel>
                </details>
              );
            })}
          </div>
        </details>
      ))}
      </section>
      {selected && <ConsoleModal call title="Live Call" close={()=>setSelected(null)}
        summary={<CallIdentity name={selected.name} avatar={selected.avatar} integration="AudioSocket" />}>
        <LiveConversationMonitor key={selected.id} portal="admin" focusCallId={selected.id} confirmHangup />
      </ConsoleModal>}
      <CallAnalytics />
      <AudioHistory refresh={usage?.counts.total_calls ?? 0} />
    </>
  );
}
