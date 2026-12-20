"use client";

import { useEffect, useState } from "react";
import { outcomes } from "./outcomes";
import styles from "./page.module.css";

type Outcome = keyof typeof outcomes;
type CallCount = {
  agentId: string;
  agentName: string;
  connectionId: string | null;
  connectionName: string;
  campaignId: string | null;
  campaignName: string;
  outcome: Outcome;
  day: string;
  low: number | null;
  high: number | null;
  opening: number | null;
  closing: number | null;
  firstAt: string | null;
  lastAt: string | null;
  calls: number;
  requests: string;
  tokens: string | null;
};
type Dimension = "agent" | "connection" | "campaign";
const dimensions = { agent: "Agent", connection: "Connection", campaign: "Campaign" } as const;
const colors: Partial<Record<Outcome, string>> = {
  completed: "#208453", transfer_submitted: "#147c83", transfer_unconfirmed: "#5d59a6", hangup: "#d85447", silence: "#bd8519", voicemail: "#8251bd",
  no_answer: "#377ac7", busy: "#bb4c87", canceled: "#6c7e91", failed: "#9e365e",
  transfer_failed: "#c16b32", audio_failed: "#738a35", groq_rate_limit: "#865748",
};
const integer = new Intl.NumberFormat("en-US");
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });
const share = (part: number, total: number) => percent.format(total ? part / total : 0);

function groupKey(row: CallCount, dimension: Dimension) {
  if (dimension === "campaign") return JSON.stringify([row.connectionId, row.campaignId]);
  return dimension === "connection" ? row.connectionId ?? "unknown" : row.agentId;
}

function groupName(row: CallCount, dimension: Dimension) {
  if (dimension === "campaign") {
    const label = row.campaignId && row.campaignName !== row.campaignId
      ? `${row.campaignName} (${row.campaignId})`
      : row.campaignName;
    return `${label} · ${row.connectionName}`;
  }
  return dimension === "connection" ? row.connectionName : row.agentName;
}

function breakdown(rows: CallCount[], dimension: Dimension) {
  const groups = new Map<string, { id: string; name: string; calls: number; requests: number; tokens: number | null }>();
  for (const row of rows) {
    const id = groupKey(row, dimension);
    const group = groups.get(id) ?? { id, name: groupName(row, dimension), calls: 0, requests: 0, tokens: null };
    group.calls += row.calls;
    group.requests += Number(row.requests);
    if (row.tokens !== null) group.tokens = (group.tokens ?? 0) + Number(row.tokens);
    groups.set(id, group);
  }
  return Array.from(groups.values()).sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name));
}

function CallDurationChart({ rows }: { rows: CallCount[] }) {
  const [detail, setDetail] = useState("");
  const days = new Map<string, { low: number; high: number; opening: number; closing: number; firstAt: string; lastAt: string }>();
  for (const { day, low, high, opening, closing, firstAt, lastAt } of rows) {
    if (low === null || high === null || opening === null || closing === null || !firstAt || !lastAt) continue;
    const current = days.get(day);
    days.set(day, {
      low: Math.min(low, current?.low ?? low),
      high: Math.max(high, current?.high ?? high),
      opening: current && current.firstAt <= firstAt ? current.opening : opening,
      closing: current && current.lastAt >= lastAt ? current.closing : closing,
      firstAt: current && current.firstAt <= firstAt ? current.firstAt : firstAt,
      lastAt: current && current.lastAt >= lastAt ? current.lastAt : lastAt,
    });
  }
  const candles = [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(-14);
  const scale = Math.max(1, ...candles.map(([, day]) => day.high));
  return <section className={`admin-card dashboard-chart-card ${styles.analyticsChart}`}>
    <h3>Daily call duration</h3>
    <p className={styles.usageNote}>Last 14 days with calls · first, shortest, longest and last call duration (PKT)</p>
    {candles.length ? <div className={styles.candlePlot}>
      {candles.map(([date, day]) => {
        const detail = `${date} · First ${Math.round(day.opening)}s · Shortest ${Math.round(day.low)}s · Longest ${Math.round(day.high)}s · Last ${Math.round(day.closing)}s`;
        return <div className={styles.candleDay} key={date}>
          <div className={styles.candleTrack} tabIndex={0} aria-label={detail}
            onPointerEnter={() => setDetail(detail)} onPointerLeave={() => setDetail("")}
            onFocus={() => setDetail(detail)} onBlur={() => setDetail("")}>
            <span className={styles.candleWick} style={{ bottom: `${day.low / scale * 100}%`, height: `${(day.high - day.low) / scale * 100}%` }} />
            <span className={styles.candleBody} data-falling={day.closing < day.opening}
              style={{ bottom: `${Math.min(day.opening, day.closing) / scale * 100}%`, height: `${Math.abs(day.closing - day.opening) / scale * 100}%` }} />
          </div>
          <small>{date.slice(5)}</small>
        </div>;
      })}
    </div> : <p className={styles.usageNote}>No recorded call durations.</p>}
    {candles.length > 0 && <p className={styles.candleReadout} aria-live="polite">{detail || "Hover or focus a candle for its durations."}</p>}
  </section>;
}

export function CallAnalytics() {
  const [rows, setRows] = useState<CallCount[] | null>(null);
  const [error, setError] = useState("");
  const [connection, setConnection] = useState("");
  const [campaign, setCampaign] = useState("");
  const [agent, setAgent] = useState("");
  const [hovered, setHovered] = useState<Outcome | null>(null);
  const [dimension, setDimension] = useState<Dimension>("agent");

  useEffect(() => {
    const abort = new AbortController();
    void fetch("/api/admin/groq-console?view=analytics", {
      cache: "no-store",
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]),
    }).then(async response => {
      if (!response.ok) throw Error("Call analytics could not be loaded.");
      const data = await response.json() as { rows: CallCount[] };
      if (!abort.signal.aborted) setRows(data.rows);
    }).catch(() => { if (!abort.signal.aborted) setError("Call analytics could not be loaded."); });
    return () => abort.abort();
  }, []);

  const connectionRows = (rows ?? []).filter(row => !connection || groupKey(row, "connection") === connection);
  const campaignRows = connectionRows.filter(row => !campaign || groupKey(row, "campaign") === campaign);
  const filtered = campaignRows.filter(row => !agent || row.agentId === agent);
  const groups = breakdown(filtered, dimension);
  const totalCalls = groups.reduce((sum, group) => sum + group.calls, 0);
  const totalTokens = groups.reduce((sum, group) => sum + (group.tokens ?? 0), 0);
  const counts = new Map<Outcome, number>();
  for (const row of filtered) counts.set(row.outcome, (counts.get(row.outcome) ?? 0) + row.calls);
  let cumulativeCalls = 0;
  const slices: { outcome: Outcome; calls: number; color: string; start: number; end: number }[] = [];
  for (const [outcome,calls] of Array.from(counts).sort((a,b) => b[1]-a[1])) {
    const start = cumulativeCalls / totalCalls * 360;
    cumulativeCalls += calls;
    slices.push({ outcome, calls, color: colors[outcome] ?? "#687789",
      start, end: cumulativeCalls / totalCalls * 360 });
  }
  const pie = slices.map(slice => `${slice.color} ${slice.start}deg ${slice.end}deg`).join(", ");

  const activeSlice = slices.find(slice => slice.outcome === hovered);

  if (!error && !rows?.some(row => row.calls > 0)) return null;
  if (!error && (!rows || rows.length === 0)) return null;
  return <section className={styles.panel} aria-labelledby="groq-analytics-title">
    <div className={styles.sectionHeader}><h2 id="groq-analytics-title">Call analytics</h2></div>
    {error && <p role="alert">{error}</p>}
    {rows && <>
      <div className={styles.historyFilters}>
        <label>Connection
          <select value={connection} onChange={event => { setConnection(event.target.value); setCampaign(""); setAgent(""); }}>
            <option value="">All connections</option>
            {breakdown(rows, "connection").map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
          </select>
        </label>
        <label>Campaign
          <select value={campaign} onChange={event => { setCampaign(event.target.value); setAgent(""); }}>
            <option value="">All campaigns</option>
            {breakdown(connectionRows, "campaign").map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
          </select>
        </label>
        <label>Agent
          <select value={agent} onChange={event => setAgent(event.target.value)}>
            <option value="">All agents</option>
            {breakdown(campaignRows, "agent").map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
          </select>
        </label>
      </div>
      {totalCalls === 0 ? <p>No finished campaign calls for this selection.</p> : <>
        <label className={styles.analyticsGroup}>Break down by
          <select value={dimension} onChange={event => setDimension(event.target.value as Dimension)}>
            {Object.entries(dimensions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <div className={styles.analyticsCharts}>
        <section className={`admin-card dashboard-chart-card ${styles.analyticsChart}`}>
          <h3>Call outcomes</h3>
          <p className={styles.usageNote}>{integer.format(totalCalls)} finished campaign calls</p>
          <div className={styles.analyticsOverview}>
          <div className={styles.pieContainer} onPointerLeave={() => setHovered(null)}>
            <div key={pie} className={styles.outcomePie} aria-hidden="true" style={{ background: `conic-gradient(${pie})` }}
              onPointerMove={event => {
                const box = event.currentTarget.getBoundingClientRect();
                const x = (event.clientX - box.left) / box.width - .5;
                const y = (event.clientY - box.top) / box.height - .5;
                const angle = (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360;
                setHovered(Math.hypot(x, y) <= .5
                  ? slices.find(slice => angle >= slice.start && angle < slice.end)?.outcome ?? null : null);
              }} />
            {activeSlice && <span className={styles.pieTooltip} role="tooltip">
              {outcomes[activeSlice.outcome]} · {integer.format(activeSlice.calls)} calls · {share(activeSlice.calls, totalCalls)}
            </span>}
          </div>
            <ul className={styles.analyticsLegend}>
              {slices.map(slice => <li key={slice.outcome} tabIndex={0} onFocus={() => setHovered(slice.outcome)} onBlur={() => setHovered(null)}>
                <span className={styles.legendSwatch} style={{ backgroundColor: slice.color }} />
                <span>{outcomes[slice.outcome] ?? "Unknown"}</span>
                <strong>{integer.format(slice.calls)} · {share(slice.calls, totalCalls)}</strong>
              </li>)}
            </ul>
          </div>
        </section>
        <CallDurationChart rows={filtered} />
        <section className={`admin-card dashboard-chart-card ${styles.analyticsChart}`}>
          <h3>Call volume by {dimensions[dimension].toLowerCase()}</h3>
          <ul className={styles.volumeBars}>
            {groups.slice(0, 10).map(group => <li key={group.id}>
              <span>{group.name}</span>
              <strong>{integer.format(group.calls)} · {share(group.calls, totalCalls)}</strong>
              <span className={styles.barTrack} aria-hidden="true">
                <span style={{ width: `${group.calls / totalCalls * 100}%` }} />
              </span>
            </li>)}
          </ul>
          {groups.length > 10 && <p className={styles.usageNote}>Top 10 by calls. The table includes all groups.</p>}
        </section>
        </div>
        <div className={styles.tableWrap}>
          <table className={styles.historyTable}>
            <thead><tr>
              <th scope="col">{dimensions[dimension]}</th><th scope="col">Calls</th><th scope="col">Call share</th>
              <th scope="col">Model requests</th><th scope="col">Tracked tokens</th><th scope="col">Token share</th>
            </tr></thead>
            <tbody>{groups.map(group => <tr key={group.id}>
              <th scope="row">{group.name}</th><td>{integer.format(group.calls)}</td>
              <td>{share(group.calls, totalCalls)}</td><td>{integer.format(group.requests)}</td>
              <td>{group.tokens === null ? "Not tracked" : integer.format(group.tokens)}</td>
              <td>{group.tokens === null || !totalTokens ? "Not tracked" : share(group.tokens, totalTokens)}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <p className={styles.usageNote}>Percentages use the selected calls and tracked model tokens.</p>
      </>}
    </>}
  </section>;
}
