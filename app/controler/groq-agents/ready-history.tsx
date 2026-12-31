"use client";

import { FiChevronLeft, FiChevronRight, FiChevronsLeft, FiChevronsRight } from "react-icons/fi";
import Image from "next/image";
import { useEffect, useState, type ReactNode } from "react";
import { RecordingPlayer } from "@/app/components/recording-player";
import { CallFacts, CallIdentity, CallTurn } from "./call-modal-content";
import { ConsoleModal } from "./console";
import styles from "./page.module.css";

export type HistoryCall = {
  customerPhone?:string;
  id:string; agentId:string; name:string; avatar?:string; campaign?:string | null;
  start?:string | null; end?:string | null; duration?:number | null;
  outcome:{title?:string;label:string; tone:string}; recording?:{src:string; download:string};
  turns?:{role:string; text:string; at?:string}[]; transcript?:string;
};

export function ReadyHistory({integration,filters,refresh,load,details,extraFilters,resetExtra}: {
  integration:"SIP"|"AudioSocket"; filters:readonly (readonly [string,string])[]; refresh?:number;
  load:(params:URLSearchParams,signal:AbortSignal)=>Promise<{calls:HistoryCall[]; total:number}>;
  details?:(call:HistoryCall,signal:AbortSignal)=>Promise<HistoryCall>;
  extraFilters?:ReactNode; resetExtra?:()=>void;
}) {
  const [search,setSearch]=useState("");
  const [outcome,setOutcome]=useState("");
  const [page,setPage]=useState(1);
  const [size,setSize]=useState(10);
  const [result,setResult]=useState<{key:string;calls:HistoryCall[];total:number;error?:boolean}>();
  const [selected,setSelected]=useState<HistoryCall>();
  const [loadedDetail,setLoadedDetail]=useState<{id:string;call?:HistoryCall}>();
  const params = new URLSearchParams({search,outcome,page:String(page),pageSize:String(size)});
  const key = params.toString();
  useEffect(()=>{
    const abort=new AbortController();
    const timer=setTimeout(()=>{
      void load(new URLSearchParams(key),abort.signal)
        .then(data=>{if(!abort.signal.aborted) setResult({key,...data});})
        .catch(()=>{if(!abort.signal.aborted) setResult({key,calls:[],total:0,error:true});});
    },search ? 220 : 0);
    return ()=>{clearTimeout(timer);abort.abort();};
  },[key,load,refresh,search]);
  useEffect(()=>{
    if(!selected || !details) return;
    const abort=new AbortController();
    void details(selected,abort.signal)
      .then(call=>{if(!abort.signal.aborted) setLoadedDetail({id:selected.id,call});})
      .catch(()=>{if(!abort.signal.aborted) setLoadedDetail({id:selected.id});});
    return ()=>abort.abort();
  },[selected,details]);

  const current = result?.key===key ? result : undefined;
  const total = current?.total ?? 0;
  const pages = Math.max(1,Math.ceil(total/size));
  const detail = details && loadedDetail?.id===selected?.id ? loadedDetail?.call : details ? undefined : selected;
  return <section className={`admin-card admin-table-card ${styles.callHistory} ${styles.historyPanel}`} aria-label="Call history">
    <div className="card-heading"><h2>Call history</h2></div>
    <div className={`${styles.historyFilters} ${styles.historyToolbar}`} aria-label="Call history filters">
      <label>Agent name<input type="search" value={search} maxLength={100} onChange={event=>{setSearch(event.target.value);setPage(1);}} /></label>
      <label>Call outcome<select value={outcome} onChange={event=>{setOutcome(event.target.value);setPage(1);}}>
        <option value="">All Outcomes</option>
        {filters.map(([value,label])=><option key={value} value={value}>{label}</option>)}
      </select></label>
      {extraFilters}
      <button type="button" className="admin-outline" onClick={()=>{setSearch("");setOutcome("");setPage(1);resetExtra?.();}}>Clear Filters</button>
      {current && !current.error && <span role="status">{total.toLocaleString()} {total===1?"result":"results"}</span>}
    </div>
    {!current ? <p role="status">Loading calls…</p> : current.error ? <p role="alert">Call history could not be loaded.</p> :
      !current.calls.length ? <p>No calls match these filters.</p> :
      <div className={styles.tableWrap}><table className={styles.historyTable}>
        <thead><tr>{["Agent","Campaign","Duration","Call Outcome","Actions"].map(label=><th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{current.calls.map(call=><tr key={call.id}>
          <td><HistoryIdentity call={call} /></td>
          <td>{call.campaign || "Unassigned"}</td><td>{formatDuration(call.duration) ?? "Not recorded"}</td>
          <td><span title={call.outcome.title} className={styles.outcomeBadge} data-outcome={call.outcome.tone}>{call.outcome.label}</span></td>
          <td><button className="admin-outline" aria-haspopup="dialog" onClick={()=>{setLoadedDetail(undefined);setSelected(call);}}>View Details</button></td>
        </tr>)}</tbody>
      </table></div>}
    <footer className={styles.historyFooter} aria-label="Call history pagination">
      <label>Rows per page <select value={size} onChange={event=>{setSize(Number(event.target.value));setPage(1);}}>
        {[10,25,50].map(value=><option key={value}>{value}</option>)}
      </select></label>
      {current && !current.error && <span>{total ? `Showing ${(page-1)*size+1}–${Math.min(page*size,total)} of ${total} calls` : "Showing 0 calls"}</span>}
      <div>
        {pages>5 && <button className="admin-outline" aria-label="First page" disabled={page===1} onClick={()=>setPage(1)}><FiChevronsLeft /></button>}
        <button className="admin-outline" disabled={page===1} onClick={()=>setPage(page-1)}><FiChevronLeft /> Previous</button>
        {Array.from({length:Math.min(pages,5)},(_,index)=>Math.max(1,Math.min(page-2,pages-4))+index).map(number=>
          <button key={number} className={number===page?"admin-primary":"admin-outline"} aria-label={`Page ${number}`}
            aria-current={number===page?"page":undefined} onClick={()=>setPage(number)}>{number}</button>)}
        <button className="admin-outline" disabled={!current || page>=pages} onClick={()=>setPage(page+1)}>Next <FiChevronRight /></button>
        {pages>5 && <button className="admin-outline" aria-label="Last page" disabled={page>=pages} onClick={()=>setPage(pages)}><FiChevronsRight /></button>}
      </div>
    </footer>
    {selected && <ConsoleModal call title="Call Details" close={()=>setSelected(undefined)}
      summary={<CallIdentity name={selected.name} avatar={selected.avatar} integration={integration} outcome={selected.outcome} />}>
      <div className={styles.callColumns}>
        <aside className={styles.callSidebar} aria-label="Call information">
          <CallFacts phone={detail?.customerPhone} agentId={selected.agentId} campaign={selected.campaign} start={selected.start} end={selected.end}
            duration={formatDuration(selected.duration)} outcome={selected.outcome.label} />
          <section className={styles.recordingPanel} aria-label="Call recording">
            <h3>Call recording</h3>
            {!detail && <p role="status">{loadedDetail?"Call details could not be loaded.":"Loading call details…"}</p>}
            {detail && !detail.recording && <p>No recording was saved.</p>}
            {detail?.recording && <RecordingPlayer src={detail.recording.src} durationHint={detail.duration ?? 0}
              download={detail.recording.download} />}
          </section>
        </aside>
        <section className={styles.callChat} aria-label="Conversation transcript">
          <h3>Conversation transcript</h3>
          <div className={styles.callChatScroll} tabIndex={0}>
            {!!detail?.turns?.length ? detail.turns.map((turn,index)=><CallTurn key={index} turn={turn} name={selected.name} avatar={selected.avatar} />)
              : detail && <p className={styles.transcript}>{detail.transcript || "No transcript was saved."}</p>}
          </div>
        </section>
      </div>
    </ConsoleModal>}
  </section>;
}

function formatDuration(value?:number | null) {
  if (typeof value!=="number" || !Number.isFinite(value)) return;
  const seconds=Math.max(0,Math.round(value));
  return seconds<60 ? `${seconds}s` : `${Math.floor(seconds/60)}m ${seconds%60}s`;
}

function HistoryIdentity({call}:{call:HistoryCall}) {
  return <span className={styles.historyPerson}>{call.avatar && <Image unoptimized src={call.avatar} alt="" width={36} height={36} />}{call.name}</span>;
}
