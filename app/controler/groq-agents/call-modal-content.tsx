"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { FiPhone, FiCopy, FiCheck, FiUser, FiHash, FiLayers, FiCalendar, FiClock, FiActivity } from "react-icons/fi";
import type { ReactNode } from "react";
import styles from "./page.module.css";

export function CallIdentity({name,avatar,integration,outcome}: {
  name:string; avatar?:string; integration:string; outcome?:{label:string;tone:string};
}) {
  return <div className={styles.callIdentity}>
    <CallAvatar avatar={avatar} />
    <div><strong>{name}</strong><div className={styles.callTags}>
      <span>AI Agent · {integration}</span>
      {outcome && <span className={styles.outcomeBadge} data-outcome={outcome.tone}>{outcome.label}</span>}
    </div></div>
  </div>;
}

function CallAvatar({avatar}:{avatar?:string}) {
  return <span className={styles.callAvatar}>{avatar ?
    <Image unoptimized src={avatar} width={48} height={48} alt="" /> : <FiUser aria-hidden="true" />}</span>;
}

function CustomerPhone({phone}:{phone:string}) {
  const [status,setStatus]=useState<"Copy"|"Copied"|"Select number to copy">("Copy");
  useEffect(()=>{
    if(status==="Copy")return;
    const timer=setTimeout(()=>setStatus("Copy"),2500);
    return ()=>clearTimeout(timer);
  },[status]);
  async function copy(){
    try {
      await navigator.clipboard.writeText(phone);
      setStatus("Copied");
    } catch { setStatus("Select number to copy"); }
  }
  return <div className={styles.customerPhone}>
    <dt><FiPhone aria-hidden="true"/>Customer phone</dt>
    <dd><span dir="ltr">{phone}</span>
      <button type="button" onClick={copy} aria-label="Copy customer phone number">
        {status==="Copied"?<FiCheck aria-hidden="true"/>:<FiCopy aria-hidden="true"/>}
        <span aria-live="polite">{status}</span>
      </button>
    </dd>
  </div>;
}

export function CallFacts({phone,agentId,campaign,start,end,duration,outcome}: {
  phone?:string;agentId?:string;campaign?:string|null;start?:string|null;end?:string|null;duration?:string;outcome?:string;
}) {
  function date(value?:string|null) {
    return value && Number.isFinite(Date.parse(value)) ? <time dateTime={value}>{new Date(value).toLocaleString()}</time> : null;
  }
  const facts: [string,ReactNode,typeof FiUser][] = [
    ["Agent ID",agentId,FiHash],["Campaign",campaign,FiLayers],["Call start",date(start),FiCalendar],
    ["Call end",date(end),FiCalendar],["Call duration",duration,FiClock],["Call outcome",outcome,FiActivity],
  ];
  return <dl className={styles.callFacts}>{phone&&<CustomerPhone key={phone} phone={phone}/>}{facts.map(([label,value,Icon])=>value &&
    <div key={label}><dt><Icon aria-hidden="true" />{label}</dt><dd>{value}</dd></div>)}</dl>;
}

export function CallTurn({turn,name,avatar}: {
  turn:{role:string;text:string;at?:string}; name:string; avatar?:string;
}) {
  const agent=turn.role==="assistant";
  return <div className={styles.callTurn} data-speaker={turn.role}>
    <CallAvatar avatar={agent ? avatar : undefined} />
    <div className={styles.callBubble}>
      <header><strong>{agent?name:"Caller"}</strong>
        {turn.at && Number.isFinite(Date.parse(turn.at)) && <time dateTime={turn.at}>{new Date(turn.at).toLocaleTimeString()}</time>}
      </header>
      <p>{turn.text}</p>
    </div>
  </div>;
}
