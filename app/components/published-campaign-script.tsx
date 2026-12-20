"use client";

import { SCRIPT_MAX_CHARACTERS, scriptCharacterCount } from "@/lib/script-length";
import { useEffect, useRef, useState } from "react";
import { FiMaximize2, FiMinimize2, FiSave } from "react-icons/fi";

const endpoint = "/api/admin/groq-console/sip";
type Revision = { id: string; at: string | null; actor: string };
type Script = { suggestedSource?:string; revision: string; draft: { source: string; execution?:string; at: string } | null;
  published: (Revision & { source: string; execution?:string }) | null; versions: Revision[] };

export function PublishedCampaignScript({campaign,readOnly=false,onDirtyChange,office=false}:{campaign:string;readOnly?:boolean;onDirtyChange?:(dirty:boolean)=>void;office?:boolean}) {
  const [loaded, setLoaded] = useState<Script | null>(null);
  const [source, setSource] = useState("");
  const [execution,setExecution] = useState("");
  const [reviewIssues,setReviewIssues] = useState<string[]>([]);
  const [approved,setApproved] = useState(false);
  const [access, setAccess] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [message, setMessage] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const baseline = loaded?.draft?.source ?? loaded?.published?.source ?? loaded?.suggestedSource ?? "";
  const changed = source !== baseline || execution !== ((loaded?.draft ?? loaded?.published)?.execution ?? "");
  const length = scriptCharacterCount(source);
  const executionTooLong = scriptCharacterCount(execution)>SCRIPT_MAX_CHARACTERS;
  useEffect(() => {
    const controller = new AbortController();
    fetch(`${endpoint}?view=canonical-script&campaignDefinitionId=${campaign}${office?"&pool=office":""}`, { signal: controller.signal })
      .then(async response => {
        if (response.status === 403) { setAccess(false); return; }
        const data = await response.json();
        setAccess(true);
        if (!response.ok) throw Error(data.error);
        setLoaded(data); setSource(data.draft?.source ?? data.published?.source ?? data.suggestedSource ?? "");
        setExecution((data.draft ?? data.published)?.execution ?? "");
        setReviewIssues([]);setApproved(false);
      }).catch(error => { if (!controller.signal.aborted) { setAccess(true); setMessage(error.message); } });
    return () => controller.abort();
  }, [campaign,office]);
  useEffect(() => {
    onDirtyChange?.(changed && !readOnly);
    if (!changed || readOnly) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [changed,readOnly,onDirtyChange]);
  useEffect(() => {
    if (expanded) dialog.current?.showModal();
    else dialog.current?.close();
  }, [expanded]);

  async function save(action: "script-draft" | "script-publish" | "script-restore" | "script-prepare", version?: string) {
    if (!loaded || busy || (action==="script-publish" && executionTooLong)) return;
    if ((action === "script-publish" || action === "script-restore") && !window.confirm("Publish this revision for future SIP calls? Active calls keep their current script.")) return;
    setMessage(""); setBusy(true);
    try {
      const response = await fetch(office ? endpoint+"?pool=office" : endpoint, { method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, campaignDefinitionId: campaign, revision: loaded.revision, source: version ? undefined : source, version,
          ...(office && !executionTooLong && execution.trim() && action!=="script-prepare" && !version && {execution,approveExecution:approved}) }) });
      const data = await response.json();
      if (!response.ok) throw Error(data.error);
      if (action==="script-prepare") {
        if (data.requiresApproval) {setExecution(data.execution);setReviewIssues(data.issues);setExpanded(false);}
        else {setExecution("");setReviewIssues([]);setMessage("The original script is ready for strict execution.");}
        setApproved(false);
        return;
      }
      setLoaded(data);
      const selected=action === "script-draft" ? data.draft : data.published;
      setSource(selected.source);setExecution(selected.execution ?? "");setReviewIssues([]);setApproved(false);
      setMessage(action === "script-draft" ? "Draft saved" : "Script published for future SIP calls");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Script save failed"); }
    finally { setBusy(false); }
  }

  if (access === false) return <p role="alert">Super-admin access is required.</p>;
  if (access === null) return <p role="status">Loading campaign script…</p>;
  const editor = (label: string) => preview
    ? <pre className="sv-sip-script-preview">{source || "The script is empty."}</pre>
    : <textarea aria-label={label} value={source} onChange={event => {
      setSource(event.target.value);setExecution("");setReviewIssues([]);setApproved(false);
    }} rows={14} spellCheck={false} />;
  const controls = <div className="sv-voip-head-actions">
    <button className="admin-outline" type="button" onClick={() => setPreview(value => !value)}>{preview ? "Edit" : "Preview"}</button>
    <button className="admin-outline" type="button" onClick={() => setExpanded(value => !value)}>{expanded ? <FiMinimize2 /> : <FiMaximize2 />}{expanded ? "Exit full screen" : "Full screen"}</button>
    <button className="admin-outline" type="button" disabled={!loaded || busy || !source.trim() || length > SCRIPT_MAX_CHARACTERS} onClick={() => void save("script-draft")}><FiSave /> {executionTooLong?"Save original draft":"Save draft"}</button>
    {office && loaded?.suggestedSource && loaded.suggestedSource!==source && <button className="admin-outline" type="button" disabled={busy}
      onClick={()=>{
        if (changed && !window.confirm("Replace the unsaved editor content with the current synchronized campaign source?")) return;
        setSource(loaded.suggestedSource!);setExecution("");setReviewIssues([]);setApproved(false);
      }}>Load synchronized source</button>}
    {office && <button className="admin-outline" type="button" disabled={!loaded || busy || !source.trim() || length > SCRIPT_MAX_CHARACTERS}
      onClick={()=>void save("script-prepare")}>Prepare structured draft</button>}
    <button className="admin-primary" type="button" disabled={!loaded || busy || !source.trim() || length > SCRIPT_MAX_CHARACTERS || executionTooLong || (!!execution.trim() && !approved)} onClick={() => void save("script-publish")}>Publish</button>
  </div>;
  if (readOnly) return <section>{loaded ? <pre className="sv-sip-script-preview">{loaded.published?.source || "No published script."}</pre> : <p role="status">{message || "Loading published script…"}</p>}</section>;
  return <section className="sv-sip-script">
    {loaded && <>
      <p>Published {loaded.published?.at ? new Date(loaded.published.at).toLocaleString() : loaded.published ? "from the existing pilot script" : "—"}
        {loaded.draft && ` · Draft updated ${new Date(loaded.draft.at).toLocaleString()}`}</p>
      {!expanded && editor("Campaign script")}
      <p role="status">{length.toLocaleString()} / {SCRIPT_MAX_CHARACTERS.toLocaleString()} characters · ~{Math.ceil(length / 4).toLocaleString()} estimated tokens{changed ? " · Unsaved changes" : ""}</p>
      <details><summary>Optional FAQ format</summary><p>Keep all policies, disclosures, eligibility and actions in the main script. For a long factual appendix, add the following heading and one Q: and A: line per entry.</p><code>## Reference FAQ (optional, non-binding)</code></details>
      {office && execution && <fieldset>
        <legend>Structured draft for approval</legend>
        {executionTooLong && <p role="alert">The structured draft exceeds 200,000 characters. You can save the original while you revise it.</p>}
        {!!reviewIssues.length && <ul>{reviewIssues.map(issue=><li key={issue}>{issue}</li>)}</ul>}
        <label>Approved execution instructions<textarea rows={14} value={execution} aria-label="Structured execution instructions"
          onChange={event=>{setExecution(event.target.value);setApproved(false);}} spellCheck={false}/></label>
        <label><input type="checkbox" checked={approved} onChange={event=>setApproved(event.target.checked)}/>
          I reviewed the draft against the original and approve its greeting, disclosures, eligibility, opt-out rules and allowed actions.</label>
      </fieldset>}
      {!expanded && controls}
      <dialog ref={dialog} className="sv-sip-script-dialog" aria-label="Full-screen campaign script" onClose={() => setExpanded(false)}>
        {expanded && <>{editor("Full-screen script")}{controls}<p role="status">{message || `${length.toLocaleString()} characters`}</p></>}
      </dialog>
      <details><summary>Published revisions ({loaded.versions.length})</summary>
        {loaded.versions.length === 0 && <p>No published revisions.</p>}
        {[...loaded.versions].reverse().map(version => <div className="sv-sip-script-version" key={version.id}>
          <span>{version.at ? new Date(version.at).toLocaleString() : "Existing pilot script"} · {version.id.slice(0,8)}</span>
          <button className="admin-outline" type="button" disabled={busy || version.id === loaded.published?.id} onClick={() => void save("script-restore", version.id)}>Restore</button>
        </div>)}
      </details>
    </>}
    {message && <p role="status">{message}</p>}
  </section>;
}
