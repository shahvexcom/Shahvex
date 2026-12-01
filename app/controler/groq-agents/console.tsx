"use client";
import {
  Fragment,
  FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { FiChevronLeft, FiChevronRight, FiKey, FiPhone } from "react-icons/fi";
import LiveConversationMonitor from "@/app/components/live-conversation-monitor";
import styles from "./page.module.css";
import { AdminSkeleton } from "@/app/components/admin-skeleton";
import { CallAnalytics } from "./call-analytics";
import { outcomes } from "./outcomes";
import { LaurenSpeed } from "./lauren-speed";

const endpoint = "/api/admin/groq-console";
type Profile = {
  id: string;
  name: string;
  avatar: string;
  voice: string;
  remote: string | null;
  extension: string | null;
  campaignId: string | null;
  campaignName: string | null;
  website: string;
  native: string;
  nativeAt: string | null;
  audio: string;
  audioAt: string | null;
  call: { id: string; number: string } | null;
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
  name: string;
  avatar: string;
  number: string;
  started_at: string;
  ended_at: string | null;
  outcome: string;
  kind: "test" | "campaign";
  turns: { role: string; content: string }[];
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

function UsageCards({ usage, error }: { usage: GroqUsage | null; error: string }) {
  if (!usage) return error ? <p role="status">{error}</p> : <AdminSkeleton rows={2} label="Loading Groq usage" compact />;
  const totals = usage.counts;
  const latest = totals?.assigned_keys === 1 ? usage?.latest : null;
  const tokens = remainingAllowance(latest?.remaining_tokens, latest?.reset_tokens, latest?.recorded_at, usage?.checkedAt ?? 0);
  const requests = remainingAllowance(latest?.remaining_requests, latest?.reset_requests, latest?.recorded_at, usage?.checkedAt ?? 0);
  const cards = [
    {label:"Estimated Groq cost", value:undefined, display:formatCost(totals?.month_cost), detail:`This month · ${formatCost(totals?.estimated_cost)} all tracked`},
    {label:"Tracked Groq tokens", value:totals?.today_tokens, detail:`Today · ${formatCount(totals?.total_tokens)} all time`},
    {label:"Groq API requests", value:totals?.today_requests, detail:`Today · ${formatCount(totals?.total_requests)} all time`},
    {label:"Calls using Groq", value:totals?.today_calls, detail:`Today · ${formatCount(totals?.total_calls)} live all time · ${formatCount(totals?.total_tests)} tests`},
    {label:"Assigned Groq keys", value:totals?.assigned_keys, detail:"Across these profiles"},
    {label:"Minute tokens remaining", value:tokens, detail:(totals?.assigned_keys ?? 0)>1 ? "See usage by key" : tokens === null ? "Awaiting next Groq reading" : "Last reported minute allowance"},
    {label:"Daily requests remaining", value:requests, detail:(totals?.assigned_keys ?? 0)>1 ? "See usage by key" : requests === null ? "Awaiting next Groq reading" : "Last reported daily allowance"},
  ];
  return <section className={styles.usage} aria-label="Groq usage">
    <div className={styles.usageGrid}>{cards.map(card=><article className={styles.usageCard} key={card.label}>
      <span>{card.label}</span><strong>{card.display ?? formatCount(card.value)}</strong><small>{card.detail}</small>
    </article>)}</div>
    <p>{totals?.first_recorded ? `Tracked since ${time(totals.first_recorded)} PKT.` : "No Groq requests recorded for these profiles yet."}
      {latest && ` Last limit reading ${time(latest.recorded_at)} PKT.`}
      {totals && ` Live · ${formatCount(totals.live_requests)} requests, ${formatCount(totals.live_tokens)} tokens. Tests · ${formatCount(totals.test_requests)} requests, ${formatCount(totals.test_tokens)} tokens.`}
      {!!totals?.unreported && ` ${formatCount(totals.unreported)} requests did not report tokens.`}</p>
  </section>;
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
      setFeedback(error instanceof Error ? error.message : "Groq quota check unavailable");
    } finally {
      setBusy("");
    }
  }
  if (!usage) return error ? <p role="status">{error}</p> : <AdminSkeleton rows={5} label="Loading key usage" compact />;
  if (!usage.keys.length) return <p>No assigned Groq keys.</p>;
  return <section aria-label="Groq key readings">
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
        const status = limited ? "Rate limited on last check" : rejected ? `Groq HTTP ${quota.http_status}` :
          near(tokens, quota.token_limit) || near(requests, quota.request_limit) ? "Near limit" :
          tokens !== null || requests !== null ? "Available" : at ? "Quota reading expired or unavailable" : "No quota reading";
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
    <p className={styles.usageNote}>Each quota check sends one small Groq request. Limits can be shared across keys in the same organization. <a href="https://console.groq.com/settings/billing" target="_blank" rel="noreferrer">Groq billing</a></p>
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
      setStatus(error instanceof Error ? error.message : "Could not import Groq keys.");
    } finally {
      setPending(false);
    }
  }
  async function manage(operation:"edit"|"remove", credentialId:string, fields?:FormData) {
    if (pending) return;
    if (operation==="remove"&&!window.confirm("Remove this saved Groq key?")) return;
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
    <section className={styles.panel} aria-label="Groq credentials">
      <div className={styles.sectionHeader}>
        <h2>Groq credential</h2>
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
              <option value="custom">Custom selection</option><option value="all">All Groq agents</option>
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
                Groq API key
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

function ConsoleModal({ title, close, children, compact = false }: { title: string; close: () => void; children: ReactNode; compact?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return <dialog ref={dialog} className={compact ? `${styles.dialog} ${styles.speedDialog}` : styles.dialog} aria-labelledby="groq-dialog-title" onClose={close}
    onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
    <div className={styles.dialogContent}>
      <div className={styles.sectionHeader}>
        <h2 id="groq-dialog-title">{title}</h2>
        <button type="button" onClick={() => dialog.current?.close()}>Close</button>
      </div>
      {children}
    </div>
  </dialog>;
}

function History({ agent }: { agent: string }) {
  const [calls, setCalls] = useState<Call[]>([]);
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [open, setOpen] = useState("");
  const [page, setPage] = useState(1);
  const [kind, setKind] = useState("all");
  const [outcome, setOutcome] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    const params = new URLSearchParams({
      view: "history",
      kind,
      outcome,
      page: String(page),
    });
    if (agent) params.set("agent", agent);
    void get<{ calls: Call[]; more: boolean }>(params, { signal: abort.signal })
      .then((result) => {
        if (abort.signal.aborted) return;
        setCalls(result.calls);
        setMore(result.more);
        setError("");
      })
      .catch((error) => {
        if (!abort.signal.aborted) {
          setCalls([]);
          setMore(false);
          setError((error as Error).message);
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setBusy(false);
      });
    return () => abort.abort();
  }, [agent, kind, outcome, page]);
  function navigate(page: number) {
    setOpen("");
    setBusy(true);
    setPage(page);
  }
  const previousUnavailable = busy || page === 1;
  const nextUnavailable = busy || !more;

  return (
    <>
      {!calls.length && !busy && !error && (
        <p>No calls or tests match these filters.</p>
      )}
      <div className={styles.historyFilters} aria-label="Call history filters">
        <label>
          <span>Call type</span>
          <select
            value={kind}
            onChange={(event) => {
              setKind(event.target.value);
              setOutcome("");
              navigate(1);
            }}
          >
            <option value="all">All calls and tests</option>
            <option value="campaign">Campaign</option>
            <option value="test">Internal tests</option>
          </select>
        </label>
        <label>
          <span>Outcome</span>
          <select
            value={outcome}
            onChange={(event) => {
              setOutcome(event.target.value);
              navigate(1);
            }}
          >
            <option value="">All outcomes</option>
            {Object.entries(outcomes).filter(([value]) => kind === "all" || (kind === "test") === value.startsWith("test_"))
              .map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </div>
      <p className={styles.usageNote}>A dash means usage or the key was not recorded for that call.</p>
      {busy ? <AdminSkeleton rows={5} label="Loading call history" compact /> : <div className={styles.tableWrap}>
        <table className={styles.historyTable}>
          <thead>
            <tr>
              <th>Agent</th>
              <th>Number</th>
              <th>Started (PKT)</th>
              <th>Duration</th>
              <th>Groq requests</th><th>Groq tokens</th><th>Groq key</th><th>Outcome</th>
            </tr>
          </thead>
          <tbody>
            {!busy && calls.map((call) => {
              const duration = call.ended_at
                ? Math.max(
                    0,
                    Math.round(
                      (Date.parse(call.ended_at) -
                        Date.parse(call.started_at)) /
                        1000,
                    ),
                  )
                : null;
              const recording = `${endpoint}?view=recording&id=${call.id}&kind=${call.kind}`;
              return (
                <Fragment key={call.id}>
                  <tr>
                    <td>
                      <button
                        className={styles.historyAgent}
                        aria-expanded={open === call.id}
                        onClick={() => setOpen(open === call.id ? "" : call.id)}
                      >
                        <img src={call.avatar} alt="" />
                        {call.name}
                      </button>
                    </td>
                    <td>{call.number || "—"}</td>
                    <td>{time(call.started_at)}</td>
                    <td>
                      {duration === null
                        ? "—"
                        : `${Math.floor(duration / 60)}m ${duration % 60}s`}
                    </td>
                    <td>{formatCount(call.groq_requests)}{call.kind==="test"&&<small className={styles.usageNote}> · Test</small>}</td>
                    <td>{formatCount(call.groq_tokens)}{call.groq_tokens!==null && call.groq_unreported>0&&<small className={styles.usageNote}> · partial</small>}</td>
                    <td>{call.groq_keys?.join(", ") || "—"}</td>
                    <td><span className={styles.outcomeBadge} data-outcome={call.outcome}>{outcomes[call.outcome as keyof typeof outcomes] ?? "Unknown"}</span></td>
                  </tr>
                  {open === call.id && (
                    <tr>
                      <td colSpan={8}>
                        <div className={styles.historyDetail}>
                          <p>Ended {time(call.ended_at)} PKT</p>
                          {!!call.turns?.length ? (
                            call.turns
                              .filter((turn) =>
                                ["assistant", "user"].includes(turn.role),
                              )
                              .map((turn, i) => (
                                <p key={i}>
                                  <strong>
                                    {turn.role === "assistant"
                                      ? call.name
                                      : "Customer"}
                                  </strong>{" "}
                                  {turn.content}
                                </p>
                              ))
                          ) : (
                            <p className={styles.transcript}>
                              {call.transcript || "Transcript unavailable"}
                            </p>
                          )}
                          {call.recording && (
                            <div className={styles.actions}>
                              <audio
                                controls
                                preload="none"
                                src={recording + "&inline=1"}
                              />
                              <a href={recording} download>
                                Download recording
                              </a>
                            </div>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>}
      {error && <p role="alert">{error}</p>}
      <div className={styles.actions}>
        <button
          aria-disabled={previousUnavailable}
          onClick={() => { if (!previousUnavailable) navigate(page - 1); }}
        >
          Previous
        </button>
        <span>Page {page}</span>
        <button aria-disabled={nextUnavailable} onClick={() => { if (!nextUnavailable) navigate(page + 1); }}>
          Next
        </button>
      </div>
    </>
  );
}

export function GroqConsole({ canManageKeys }: { canManageKeys: boolean }) {
  const [modal, setModal] = useState<"speed" | "usage" | null>(null);
  const [usage, setUsage] = useState<GroqUsage|null>(null);
  const [usageError, setUsageError] = useState("");
  const [groups, setGroups] = useState<ConnectionGroup[]>([]);
  const profiles = groups.flatMap(group => group.profiles);
  const [selected, setSelected] = useState("");
  const [credential, setCredential] = useState<string|null>(null);
  const carousels = useRef(new Map<string, HTMLDivElement>());
  const [error, setError] = useState("");
  const [updated, setUpdated] = useState("");
  const [agentFilter, setAgentFilter] = useState("");
  function scrollAgents(carouselId: string, direction: -1 | 1) {
    const track = carousels.current.get(carouselId);
    if (!track) return;
    track.scrollBy({ left: direction * track.clientWidth, behavior: "smooth" });
  }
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
        if (!abort.signal.aborted) setError("Status check unavailable");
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
      } catch { if (!abort.signal.aborted) setUsageError("Groq usage could not be refreshed."); }
      finally { if (!abort.signal.aborted) timer = setTimeout(refresh,12000); }
    };
    void refresh();
    return () => { abort.abort(); clearTimeout(timer); };
  },[]);
  return (
    <>
      <UsageCards usage={usage} error={usageError} />
      <div className={styles.actions}>
        <button type="button" onClick={() => setModal("speed")}>Lauren speaking speed</button>
        {canManageKeys && <button type="button" onClick={() => setModal("usage")}>Usage by Groq key</button>}
      </div>
      {modal === "speed" && <ConsoleModal title="Lauren speaking speed" compact close={() => setModal(null)}>
        <LaurenSpeed agents={profiles.filter(profile => profile.voice.toLowerCase() === "lauren")} />
      </ConsoleModal>}
      {modal === "usage" && canManageKeys && <ConsoleModal title="Usage by Groq key" close={() => setModal(null)}>
        <KeyUsageTable usage={usage} error={usageError} />
      </ConsoleModal>}
      {error && (
        <p className={styles.controls} role="status">
          {error} · last successful check {time(updated)}
        </p>
      )}
      <section aria-label="Groq agent cards">
      <div className={styles.carouselHeader}>
        <h2>Agents</h2>
        {canManageKeys&&<button onClick={()=>setCredential("")}><FiKey/> Assign Groq keys</button>}
      </div>
      {!updated && !error && <AdminSkeleton rows={3} label="Loading agent connections" compact />}
      {groups.map(group => (
        <details key={group.id} className={styles.connectionAccordion}>
          <summary>{group.name}<FiChevronRight aria-hidden="true" /></summary>
          <div className={styles.campaignList}>
            {Array.from(groupByCampaign(group.profiles), ([campaignId, agents]) => {
              const carouselId = JSON.stringify([group.id, campaignId]);
              const campaignName = agents[0].campaignName;
              const label = campaignName && campaignName !== campaignId
                ? `${campaignName} (${campaignId})`
                : campaignId ? `Campaign ${campaignId}` : "No campaign assigned";
              return (
                <details key={carouselId} className={styles.campaignAccordion}>
                  <summary>{label}<FiChevronRight aria-hidden="true" /></summary>
                  <div className={styles.carouselHeader}>
                    <div className={styles.actions} aria-label={`${label} carousel controls`}>
                      <button aria-label={`Previous agents for ${label}`} onClick={() => scrollAgents(carouselId, -1)}><FiChevronLeft/></button>
                      <button aria-label={`Next agents for ${label}`} onClick={() => scrollAgents(carouselId, 1)}><FiChevronRight/></button>
                    </div>
                  </div>
                  <div ref={track => {
                    if (track) carousels.current.set(carouselId, track);
                    else carousels.current.delete(carouselId);
                  }} className={styles.carousel}>
                    {agents.map(profile => {
                      const agentUsage=usage?.agents.find(item=>item.id===profile.id);
                      return (
                      <article className={styles.card} key={profile.id}>
                        <div className={styles.identity}>
                          <img src={profile.avatar} alt="" />
                          <div>
                            <h2>{profile.name}</h2>
                            <p>
                              {profile.voice} · {profile.remote && profile.extension ? `${profile.remote} / ${profile.extension}` : "Route pending"}
                            </p>
                          </div>
                        </div>
                        <dl className={styles.status}>
                          <div>
                            <dt>Website</dt>
                            <dd>{error ? "Unknown" : profile.website}</dd>
                          </div>
                          <div>
                            <dt>Native VICIdial</dt>
                            <dd>
                              {error ? "Unknown" : profile.native}
                              <small>Last checked {time(profile.nativeAt)}</small>
                            </dd>
                          </div>
                          <div>
                            <dt>Audio link</dt>
                            <dd>
                              {error ? "Unknown" : profile.audio}
                              <small>Last checked {time(profile.audioAt)}</small>
                            </dd>
                          </div>
                        </dl>
                        <div className={styles.cardUsage}>
                          <strong>{formatCount(agentUsage?.key_tokens)} tokens</strong>
                          {agentUsage && <small>{agentUsage.assigned_keys} API keys · {agentUsage.excel_keys} Excel keys</small>}
                          <small>{agentUsage?.label || "No assigned key"} · {formatCount(agentUsage?.all_tokens)} across keys</small>
                        </div>
                        <div className={styles.actions}>
                          {profile.call && (
                            <button
                              className={styles.primary}
                              onClick={() => setSelected(profile.call!.id)}
                            >
                              <FiPhone /> Open call
                            </button>
                          )}
                          {canManageKeys && (
                            <button onClick={() => setCredential(profile.id)}><FiKey/> Groq key</button>
                          )}
                        </div>
                      </article>
                    );})}
                  </div>
                </details>
              );
            })}
          </div>
        </details>
      ))}
      </section>
      {selected && (
        <section className={styles.panel} aria-label="Live conversation">
          <div className={styles.sectionHeader}>
            <h2>Live conversation</h2>
            <button onClick={() => setSelected("")}>Close call</button>
          </div>
          <LiveConversationMonitor
            key={selected}
            portal="admin"
            focusCallId={selected}
          />
        </section>
      )}
      {credential !== null && (
        <CredentialPanel
          key={credential}
          agentId={credential}
          close={() => setCredential(null)}
        />
      )}
      <section className={`${styles.panel} ${styles.historyPanel}`} aria-label="Call history">
        <div className={styles.sectionHeader}>
          <h2>Call history</h2>
          <label className={styles.historyAgent}>
            <span>Agent</span>
            <select
              value={agentFilter}
              onChange={(event) => setAgentFilter(event.target.value)}
            >
              <option value="">All agents</option>
              {profiles.map((profile) => (
                <option value={profile.id} key={profile.id}>
                  {profile.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <History key={agentFilter} agent={agentFilter} />
      </section>
      <CallAnalytics />
    </>
  );
}
