"use client";

import { CallingProfiles } from "@/app/components/calling-management";
import { useState } from "react";
import { FiHeadphones, FiPhone } from "react-icons/fi";
import { AudioAgentSettings, GroqConsole } from "./console";
import { SipAgents, SipConnectionDashboard } from "./sip-agents";
import styles from "./page.module.css";

export function ReadyAgents({ canManageKeys, canManageSip, query, initialIntegration, management = false }: {
  canManageKeys: boolean; canManageSip: boolean; query: string; initialIntegration?: string; management?: boolean;
}) {
  const [integration, setIntegration] = useState(initialIntegration === "audio" || initialIntegration === "audiosocket" ? "audio" : "sip");
  const showSip = canManageSip && integration === "sip";
  function choose(value: string) {
    setIntegration(value);
    const url = new URL(window.location.href);
    url.searchParams.set("integration",value);
    window.history.replaceState(null,"",url);
  }
  return <div className={styles.ready}>
    {!management && <header className="admin-page-head">
      <div><h1>Ready Agents</h1><p>Monitor agent availability and review calls.</p></div>
    </header>}
    {management && <AudioAgentSettings canManageKeys={canManageKeys} />}
    {!management && canManageSip && <div role="group" className={styles.integrationTabs} aria-label="Agent integration">
      <button type="button" className={showSip ? "admin-primary" : "admin-outline"} aria-pressed={showSip} onClick={() => choose("sip")}><FiPhone /> SIP</button>
      <button type="button" className={!showSip ? "admin-primary" : "admin-outline"} aria-pressed={!showSip} onClick={() => choose("audio")}><FiHeadphones /> AudioSocket</button>
    </div>}
    {management ? canManageSip && <SipAgents query={query} management /> : showSip ? <SipConnectionDashboard query={query}/> : <GroqConsole canManageKeys={canManageKeys} query={query} />}
    {!management && canManageSip && !showSip && <CallingProfiles readOnly transport={showSip ? "SIP" : "AudioSocket"} />}
  </div>;
}
