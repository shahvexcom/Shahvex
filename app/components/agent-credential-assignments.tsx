"use client";
import { CustomSelect } from "@/app/components/custom-select";
/* eslint-disable react-hooks/set-state-in-effect, react-hooks/exhaustive-deps */
import { useEffect, useMemo, useState } from "react";
import { FiKey, FiSave } from "react-icons/fi";

type Agent = { id: string; name: string; username: string };
type Credential = { id: string; provider: "GROQ" | "TELNYX"; label: string };
type Assignment = { agent_id: string; provider: "GROQ" | "TELNYX"; credential_id: string };

async function responseData(response: Response) {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : { message: `Request failed (${response.status}).` };
  } catch {
    return { message: `Request failed (${response.status}). Please try again.` };
  }
}

export function AgentCredentialAssignments({ onAction, endpoint = "/api/admin/agent-credentials" }: { onAction: (message: string) => void; endpoint?: string }) {
  const [agents, setAgents] = useState<Agent[]>([]), [credentials, setCredentials] = useState<Credential[]>([]), [assignments, setAssignments] = useState<Assignment[]>([]), [agentId, setAgentId] = useState(""), [groqCredentialId, setGroqCredentialId] = useState(""), [telnyxCredentialId, setTelnyxCredentialId] = useState(""), [busy, setBusy] = useState(false);
  const sip=endpoint.includes("/sip?");
  const [newKey,setNewKey]=useState(false),[keyLabel,setKeyLabel]=useState(""),[keySecret,setKeySecret]=useState("");
  const load = async () => { const response = await fetch(endpoint); const data = await responseData(response); if (!response.ok) return onAction(data.message || "Unable to load agent credentials."); const selectable: Agent[] = data.agents; setAgents(selectable); setCredentials(data.credentials); setAssignments(data.assignments); if (!selectable.some(agent => agent.id === agentId)) setAgentId(selectable[0]?.id ?? ""); };
  useEffect(() => { load(); }, [endpoint]);
  const current = useMemo(() => assignments.filter(item => item.agent_id === agentId), [assignments, agentId]);
  useEffect(() => { setGroqCredentialId(current.find(item => item.provider === "GROQ")?.credential_id || ""); setTelnyxCredentialId(current.find(item => item.provider === "TELNYX")?.credential_id || ""); }, [agentId, current]);
  const save = async () => { if (!agentId) return onAction("Create an agent first."); setBusy(true); try { const response = await fetch(endpoint, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agentId, groqCredentialId: newKey ? null : groqCredentialId || null, newKey: newKey ? {label:keyLabel,secret:keySecret} : undefined, telnyxCredentialId: sip ? undefined : telnyxCredentialId || null }) }); const data = await responseData(response); if (!response.ok) throw Error(data.message); setNewKey(false);setKeySecret("");setKeyLabel("");onAction(data.message); await load(); } catch (error) { onAction(error instanceof Error ? error.message : "Unable to save credential assignment."); } finally { setBusy(false); } };
  const groq = credentials.filter(item => item.provider === "GROQ"), telnyx = credentials.filter(item => item.provider === "TELNYX");
  return <section className="admin-card agent-credential-assignment"><div className="card-heading"><div><h2>Assign credentials to agent</h2><p>{sip ? "Choose a vault key for the selected SIP profile." : "Choose Groq and Telnyx credentials for the selected agent."}</p></div><FiKey /></div><div className="agent-credential-fields"><label>Agent<CustomSelect value={agentId} onChange={event => setAgentId(event.target.value)}><option value="">Select agent</option>{agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name} (@{agent.username})</option>)}</CustomSelect></label>{!newKey && <label>Groq AI credential<CustomSelect value={groqCredentialId} onChange={event => setGroqCredentialId(event.target.value)}><option value="">No Groq access</option>{groq.map(credential => <option key={credential.id} value={credential.id}>{credential.label}</option>)}</CustomSelect></label>}{sip && <label><input type="checkbox" checked={newKey} onChange={event=>{setNewKey(event.target.checked);setKeySecret("");}}/> Add a new Groq key</label>}{newKey && <><label>Key label<input value={keyLabel} maxLength={80} onChange={event=>setKeyLabel(event.target.value)}/></label><label>Groq API key<input type="password" autoComplete="new-password" maxLength={2000} value={keySecret} onChange={event=>setKeySecret(event.target.value)}/></label></>}{!sip && <label>Telnyx credential<CustomSelect value={telnyxCredentialId} onChange={event => setTelnyxCredentialId(event.target.value)}><option value="">No Telnyx access</option>{telnyx.map(credential => <option key={credential.id} value={credential.id}>{credential.label}</option>)}</CustomSelect></label>}</div><button type="button" className="admin-primary" disabled={busy || !agentId || (newKey && (keyLabel.trim().length<2 || keySecret.trim().length<8))} onClick={save}><FiSave /> {busy ? "Saving..." : "Save assignment"}</button></section>;
}
