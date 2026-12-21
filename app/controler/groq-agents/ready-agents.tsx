"use client";
import { SipConnectionDashboard } from "./sip-agents";
import ui from "./ready-workspace.module.css";
import styles from "./page.module.css";

export function ReadyAgents({canManageSip,query,management}: {
  canManageKeys:boolean;canManageSip:boolean;query:string;initialIntegration?:string;management?:boolean;
}) {
  if(management)return null;
  return <div className={`${styles.ready} ${ui.workspace}`}>
    <header className="admin-page-head"><div><h1>Ready Agents</h1>
      <p>Manage campaign assignments and monitor live SIP calls.</p>
    </div></header>
    {canManageSip?<SipConnectionDashboard query={query}/>:<p>SIP administrator access required.</p>}
  </div>;
}
