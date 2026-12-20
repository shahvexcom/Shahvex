"use client";

import { scriptCharacterCount } from "@/lib/script-length";
import { useEffect, useRef, useState } from "react";
import {
  CAMPAIGN_SCRIPT_MAX_LENGTH,
  ENABLED_CAMPAIGN_SCRIPT_MAX_LENGTH,
  campaignScriptSections,
  readCampaignSections,
  type CampaignSettings,
} from "@/lib/campaign-config";

type Preview = { settings: CampaignSettings; extractionToken?: string };
type Status = { script: string; preview?: Preview; error?: string };
const fileLimit = 4 * 1024 * 1024;

async function readResponse<T>(response: Response): Promise<T> {
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "The script could not be processed.");
  return data;
}

export function useCampaignScript(endpoint: string, script: string, active: boolean) {
  const revision = script.trim() ? script : "";
  const [status, setStatus] = useState<Status>({ script: "" });
  const [attempt, setAttempt] = useState(0);
  const [started, setStarted] = useState(0);
  const [now, setNow] = useState(0);
  const [upload, setUpload] = useState({ name: "", error: "" });
  const uploadRequest = useRef<AbortController | null>(null);
  const current = status.script === revision ? status : null;
  const processing = active && Boolean(revision) && !current?.preview && !current?.error && !upload.name;

  useEffect(() => {
    if (!active || !revision || upload.name) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const start = Date.now();
      setStarted(start);
      setNow(start);
      try {
        const result = await fetch(endpoint, {
          method: "POST",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(130_000)]),
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "prepare-script", script: revision }),
        }).then(readResponse<Preview>);
        if (!controller.signal.aborted) setStatus({ script: revision, preview: result });
      } catch (error) {
        if (!controller.signal.aborted) setStatus({
          script: revision,
          error: error instanceof Error && error.name === "TimeoutError"
            ? "Extraction timed out. Try again."
            : error instanceof Error ? error.message : "Script extraction failed.",
        });
      }
    }, 600);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [active, endpoint, revision, attempt, upload.name]);

  useEffect(() => {
    if (!active) return;
    return () => uploadRequest.current?.abort();
  }, [active]);

  useEffect(() => {
    if (!processing && !upload.name) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [processing, upload.name]);

  function reset() {
    setStatus({ script: "" });
    setUpload({ name: "", error: "" });
    setStarted(0);
  }

  async function loadFile(file: File, onText: (text: string) => void) {
    if (file.size > fileLimit) {
      setUpload({ name: "", error: "Choose a file up to 4 MB." });
      return;
    }
    uploadRequest.current?.abort();
    const controller = new AbortController();
    uploadRequest.current = controller;
    const start = Date.now();
    setStarted(start);
    setNow(start);
    setUpload({ name: file.name, error: "" });
    const body = new FormData();
    body.set("scriptFile", file);
    try {
      const result = await fetch(endpoint, {
        method: "POST",
        body,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]),
      }).then(readResponse<{ script: string }>);
      if (controller.signal.aborted) return;
      reset();
      onText(result.script);
    } catch (error) {
      if (!controller.signal.aborted) setUpload({
        name: "",
        error: error instanceof Error ? error.message : "The file could not be read.",
      });
    }
  }

  return {
    preview: upload.name ? undefined : current?.preview,
    error: upload.name ? undefined : current?.error,
    processing,
    upload,
    elapsed: started ? Math.max(0, Math.floor((now - started) / 1000)) : 0,
    retry: () => { reset(); setAttempt(value => value + 1); },
    reset,
    loadFile,
  };
}

export function CampaignScriptEditor({
  script, state, onText, saving, enabled,
}: {
  script: string;
  state: ReturnType<typeof useCampaignScript>;
  onText: (text: string) => void;
  saving: boolean;
  enabled: boolean;
}) {
  const sections = state.preview?.settings.scriptSections;
  const populated = campaignScriptSections.filter(([key]) => sections?.[key]);
  const missing = campaignScriptSections.filter(([key]) => key !== "other" && !sections?.[key] && (key !== "faqs" || !(sections?.faqInScript || sections?.faqOutOfScript)));
  const draftOnly = scriptCharacterCount(script) > ENABLED_CAMPAIGN_SCRIPT_MAX_LENGTH;
  const hasHeadings = Boolean((state.processing || (draftOnly && state.preview)) && readCampaignSections(script));
  const extractTime = draftOnly || hasHeadings
    ? "Usually a few seconds."
    : "Automatic extraction can take up to 2 minutes.";

  return <section className="sv-campaign-script" aria-label="Campaign script">
    <div className="sv-script-editor-tools">
      <strong>Campaign script</strong>
      <a href="/campaign-script-template.txt" download>Download example script</a>
    </div>
    <label>Paste or type your campaign script
      <textarea required rows={9} value={script}
        disabled={saving || Boolean(state.upload.name)} onChange={event => onText(event.target.value)} />
    </label>
    <div className="sv-campaign-script-upload">
      <label>Upload a script file
        <input type="file" accept=".txt,.md,.docx,.pdf" disabled={saving || Boolean(state.upload.name)}
          onChange={event => {
            const file = event.target.files?.[0];
            if (file) void state.loadFile(file, onText);
            event.target.value = "";
          }} />
      </label>
      <small>TXT, MD, DOCX or PDF · up to 4 MB · {scriptCharacterCount(script).toLocaleString()} / {CAMPAIGN_SCRIPT_MAX_LENGTH.toLocaleString()} characters</small>
    </div>
    {draftOnly && <p role="status">{enabled ? "Uncheck Campaign enabled to save this script as a draft." : "This long script will be saved as a draft."} The current call engine accepts up to {ENABLED_CAMPAIGN_SCRIPT_MAX_LENGTH.toLocaleString("en-US")} characters.</p>}
    {(state.upload.name || state.processing || saving) && <div className="sv-campaign-script-status" role="status">
      <strong>{saving ? "Saving campaign" : state.upload.name ? `Reading ${state.upload.name}` : "Extracting script sections"}</strong>
      <small>{saving ? "Writing the script and extracted sections to the campaign." : `${state.elapsed}s elapsed · ${state.upload.name ? "Reading text from your file." : extractTime}`}</small>
      <progress aria-label={saving ? "Saving campaign" : "Processing campaign script"} />
    </div>}
    {state.upload.error && <p role="alert">{state.upload.error}</p>}
    {state.error && <div role="alert"><p>{state.error}</p><button type="button" className="admin-outline" onClick={state.retry}>Retry extraction</button></div>}
    {state.preview && <section className="sv-campaign-script-results" aria-label="Extracted script sections">
      <header className="sv-script-results-header">
        <div><strong>Extraction complete</strong><small>{populated.length} sections ready to review</small></div>
        <button type="button" className="admin-outline" disabled={saving} onClick={state.retry}>Extract again</button>
      </header>
      {draftOnly && !hasHeadings && <p>Add section headings to organize this long script. The full text is kept under Other script content.</p>}
      {populated.map(([key, label]) => <details key={key} className="sv-script-accordion">
        <summary><span>{label}</span><span className="sv-script-chevron" aria-hidden="true" /></summary>
        <pre>{sections?.[key]}</pre>
      </details>)}
      {missing.length > 0 && <details className="sv-script-accordion sv-script-accordion-empty">
        <summary><span>Sections without content <small>({missing.length})</small></span><span className="sv-script-chevron" aria-hidden="true" /></summary>
        <ul>{missing.map(([key, label]) => <li key={key}>{label}</li>)}</ul>
      </details>}
    </section>}
  </section>;
}
