"use client";

import Image from "next/image";
import { FiUser, FiHash, FiLayers, FiCalendar, FiClock, FiActivity } from "react-icons/fi";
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

export function CallFacts({agentId,campaign,start,end,duration,outcome}: {
  agentId?:string;campaign?:string|null;start?:string|null;end?:string|null;duration?:string;outcome?:string;
}) {
  function date(value?:string|null) {
    return value && Number.isFinite(Date.parse(value)) ? <time dateTime={value}>{new Date(value).toLocaleString()}</time> : null;
  }
  const facts: [string,ReactNode,typeof FiUser][] = [
    ["Agent ID",agentId,FiHash],["Campaign",campaign,FiLayers],["Call start",date(start),FiCalendar],
    ["Call end",date(end),FiCalendar],["Call duration",duration,FiClock],["Call outcome",outcome,FiActivity],
  ];
  return <dl className={styles.callFacts}>{facts.map(([label,value,Icon])=>value &&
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
