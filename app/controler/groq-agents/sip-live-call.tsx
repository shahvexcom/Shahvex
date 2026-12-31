"use client";

import { useEffect, useRef, useState } from "react";
import { CallFacts, CallIdentity, CallTurn } from "./call-modal-content";
import { ConsoleModal } from "./console";
import { sipBadge } from "./ready-outcomes";
import { LiveCallListener } from "@/lib/live-call-listener";
import styles from "./page.module.css";

const endpoint = "/api/admin/groq-console/sip";
type Snapshot = { customerPhone?:string; id: string; active: boolean; recording: boolean; startedAt: string; endedAt?: string;
  cause?:string; reason?: string; phase?:string; customer?:string; lead?:string; transcript: {role:string; text:string; at?:string}[] };

export function callDuration(startedAt: string, now: number) {
  const seconds = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000));
  return [Math.floor(seconds/3600), Math.floor(seconds/60)%60, seconds%60].map(n=>String(n).padStart(2,"0")).join(":");
}

export function useCallClock(active: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(clock);
  }, [active]);
  return now;
}

export function SipLiveCall({ id, agentId, name, avatar, campaign, close }: {
  id:string; agentId:string; name:string; avatar?:string; campaign:string | null; close:()=>void;
}) {
  const [call, setCall] = useState<Snapshot | null>(null);
  const [feed, setFeed] = useState("Connecting…");
  const [audio, setAudio] = useState("");
  const [listening, setListening] = useState(false);
  const [volume,setVolume] = useState(1);
  const [consent,setConsent] = useState(false);
  const [ending,setEnding] = useState(false);
  const [actionError,setActionError] = useState("");
  const listener = useRef<LiveCallListener | null>(null);
  const timeline = useRef<HTMLDivElement>(null);
  const [follow,setFollow] = useState(true);
  const now = useCallClock(call?.active === true);

  useEffect(() => {
    const stream = new EventSource(`${endpoint}?view=live-events&id=${encodeURIComponent(id)}`);
    stream.onmessage = event => {
      const data = JSON.parse(event.data) as Snapshot;
      if (data.id !== id) return;
      setCall(data); setFeed(data.active ? "Live updates" : "Call ended");
      if (!data.active) { listener.current?.stop(); stream.close(); }
    };
    stream.onerror = () => setFeed("Reconnecting…");
    return () => { stream.close(); listener.current?.stop(false); };
  }, [id]);
  useEffect(() => {
    if (follow && timeline.current) timeline.current.scrollTop = timeline.current.scrollHeight;
  }, [call?.transcript.length, follow]);

  function toggleAudio() {
    if (listening) { listener.current?.stop(); return; }
    listener.current ||= new LiveCallListener();
    listener.current.setVolume(volume);
    void listener.current.start(`${endpoint}?view=listen&id=${encodeURIComponent(id)}&consent=1`, (state, message) => {
      setListening(state === "connecting" || state === "listening");
      setAudio(message || (state === "connecting" ? "Connecting audio…" : state === "listening" ? "Listening live · receive only" : ""));
    });
  }

  async function endCall() {
    if (!window.confirm(`End the selected call for ${name}?`)) return;
    setEnding(true); setActionError("");
    try {
      const response = await fetch(`${endpoint}?id=${encodeURIComponent(id)}`, { method:"POST" });
      if (!response.ok) throw Error((await response.json()).error);
      listener.current?.stop();
    } catch (error) { setActionError(error instanceof Error ? error.message : "Call could not be ended"); setEnding(false); }
  }

  const outcome=call?.active ? {label:call.phase??"On call",tone:"silence"} : call?.reason ? sipBadge(call.reason,call.cause) : undefined;
  return <ConsoleModal call title="Live Call" close={close}
    summary={<CallIdentity name={name} avatar={avatar} integration="SIP" outcome={outcome} />}>
    <div className={styles.callColumns}>
      <aside className={styles.callSidebar} aria-label="Call information">
        <CallFacts phone={call?.customerPhone} agentId={agentId} campaign={campaign} start={call?.startedAt} end={call?.endedAt}
          duration={call?.startedAt ? callDuration(call.startedAt,call.endedAt ? Date.parse(call.endedAt) : now) : undefined}
          outcome={outcome?.label} />
        {call?.active&&<p>{!call.customerPhone&&call.customer&&"Customer "+call.customer+" "}{call.lead&&"Lead "+call.lead}</p>}
        <p role="status" className={styles.callFeed}>{feed}
          {call?.active && call.recording && <span className={styles.recording}>● REC</span>}</p>
      </aside>
      <section className={styles.callChat} aria-label="Conversation transcript">
        <h3>Conversation transcript</h3>
        <div className={styles.callChatScroll} ref={timeline} role="log" tabIndex={0} onScroll={event=>{
          const el=event.currentTarget; setFollow(el.scrollHeight-el.clientHeight-el.scrollTop<30);
        }}>
          {!call?.transcript.length && <p>Waiting for the first conversation turn.</p>}
          {call?.transcript.map((turn,index)=><CallTurn key={index} turn={turn} name={name} avatar={avatar} />)}
        </div>
        {!follow && <button className="admin-outline" onClick={()=>setFollow(true)}>Jump to latest</button>}
      </section>
    </div>
    {call?.active && <footer className={styles.callToolbar}>
      {call.recording && <>
        <label><input type="checkbox" checked={consent} disabled={listening} onChange={event=>setConsent(event.target.checked)} /> Monitoring consent confirmed</label>
        {consent && <button className="admin-primary" disabled={ending} onClick={toggleAudio}>{listening ? "Stop listening" : "Live listen"}</button>}
        {listening && <label>Volume <input type="range" min="0" max="1" step=".05" value={volume} onChange={event=>{
          const value=Number(event.target.value); setVolume(value); listener.current?.setVolume(value);
        }} /></label>}
      </>}
      <button className={`admin-outline ${styles.endCall}`} disabled={ending} onClick={()=>void endCall()}>{ending ? "Ending…" : "End call"}</button>
      {audio && <p role="status">{audio}</p>}{actionError && <p role="alert">{actionError}</p>}
    </footer>}
  </ConsoleModal>;
}
