import type { ReadyStats } from "./ready-stats";
import css from "./ready-charts.module.css";

type Slice = { label: string; value: number; color: string };
const number = (n: number) => n.toLocaleString("en-US");
const time = (ms: number) => new Date(ms).toLocaleTimeString("en-GB", {hour:"2-digit",minute:"2-digit"});
const orange = "#f36b21", green = "#139878", gold = "#efa336", grey = "#9c9188";

function Ring({slices}: {slices: Slice[]}) {
  const total = slices.reduce((n,x)=>n+x.value,0);
  return <div className={css.ringWrap}>
    <div className={css.ring}>
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r="42" stroke="#f2eee9"/>
        {slices.map((x,i)=><circle key={x.label} cx="50" cy="50" r="42" pathLength="100" stroke={x.color}
          strokeDasharray={`${100*x.value/(total||1)} 100`}
          strokeDashoffset={-100*slices.slice(0,i).reduce((n,v)=>n+v.value,0)/(total||1)}/>)}
      </svg>
      <div><strong>{total}</strong><small>Agents</small></div>
    </div>
    <div className={css.legend}>{slices.map(x=><div key={x.label}><i style={{background:x.color}}/>{x.label}<b>{x.value}</b></div>)}</div>
  </div>;
}

export function ReadyCharts({members,stats,failed}: {
  members: {state:string;callId?:string;phase?:string}[]; stats?: ReadyStats; failed:boolean;
}) {
  const count=(state:string)=>members.filter(m=>m.state===state).length;
  const states=[
    {label:"Ready",value:count("READY"),color:orange},
    {label:"Busy",value:count("BUSY"),color:green},
    {label:"Disabled",value:count("DISABLED"),color:gold},
    {label:"Pending",value:count("PENDING"),color:"#7862bf"},
    {label:"Spare",value:count("SPARE"),color:"#5289ce"},
    {label:"Not ready",value:count("NOT_READY"),color:grey},
    {label:"Offline",value:count("ERROR")+count("OFFLINE"),color:"#c84c40"},
  ].filter(x=>x.value>0);
  const active=members.filter(m=>m.callId);
  const transfer=active.filter(m=>m.phase==="Transferring").length;
  const ending=active.filter(m=>m.phase==="Hanging up").length;
  const phases=[
    {label:"In call",value:active.length-transfer-ending,color:green},
    {label:"Transferring",value:transfer,color:orange},
    {label:"Hanging up",value:ending,color:gold},
  ];
  const outcomes=stats?.outcomes??[];
  const transferred=outcomes.find(x=>x.label==="Transferred")?.value??0;
  const hours=stats?.hours??[];
  const peak=Math.max(1,...hours.map(h=>h.count));
  const waiting=<div className={css.wait}>{failed?"History unavailable":"Loading history…"}</div>;
  return <section className={css.grid} aria-label="SIP analytics">
    <article><h2>Agent availability</h2><Ring slices={states}/></article>
    <article><h2>Live call status <span className={css.live}>Live</span></h2>
      <div className={css.metric}><strong>{active.length}</strong> active calls</div>
      <div className={css.columns}>{phases.map(x=><div key={x.label}>
        <b>{x.value}</b><i style={{background:x.color,height:Math.max(3,72*x.value/Math.max(1,...phases.map(p=>p.value)))}}/>
        <span>{x.label}</span></div>)}</div>
    </article>
    <article><h2>Call outcomes</h2>{!stats?waiting:<>
      <div className={css.metric}><strong>{number(transferred)}</strong> transferred</div>
      <div className={css.ranks} tabIndex={0} aria-label="Outcomes ranked by call count">
        {!outcomes.length&&"No completed calls"}
        {outcomes.map(x=><div key={x.label}><div>{x.label}<b>{number(x.value)}</b></div>
          <div className={css.track}><i style={{width:100*x.value/outcomes[0].value+"%",background:x.label==="Transferred"?green:orange}}/></div></div>)}
      </div></>}</article>
    <article><h2>Hourly activity</h2>{!stats?waiting:<>
      <div className={css.metric}><strong>{number(hours.reduce((sum,h)=>sum+h.count,0))}</strong> calls · 24 hours</div>
      <div className={css.heat}>{[0,6,12,18].map(start=><div key={start}>
        <span>{time(hours[start].start)}</span>{hours.slice(start,start+6).map(h=>{
          const label=time(h.start)+" · "+number(h.count)+" calls";
          return <i key={h.start} tabIndex={0} aria-label={label} data-tip={label}
            style={{background:h.count?`rgba(239, 92, 13, ${.17+.83*h.count/peak})`:"#f1ede9"}}/>;
        })}</div>)}</div>
      <div className={css.scale}>0 <i/> {number(peak)} calls/h</div></>}</article>
    <div className={css.daily}>
      {([["transfers","Daily transfers",green],["voicemail","Daily voicemail","#7862bf"],["silent","Daily silent calls",orange]] as const).map(([key,title,color])=>{
        const days=stats?.daily;
        const max=Math.max(1,...(days??[]).map(d=>d[key]));
        return <article key={key}><h2>{title}</h2>{!days?waiting:<>
          <div className={css.metric}><strong>{number(days[6][key])}</strong> today · {number(days.reduce((n,d)=>n+d[key],0))} in 7 days</div>
          <div className={css.days}>{days.map((d,i)=>{
            const date=new Date(d.date+"T00:00:00Z").toLocaleDateString("en-GB",{day:"numeric",month:"short",timeZone:"UTC"});
            return <div key={d.date} title={date+" · "+number(d[key])} aria-label={date+" · "+number(d[key])}>
              <b>{number(d[key])}</b>
              <i style={{height:d[key]?Math.max(3,85*d[key]/max):0,background:color}}/>
              <span>{i===6?"Today":date}</span>
            </div>;
          })}</div>
          <small>By call end date · Pakistan time</small>
        </>}</article>;
      })}
    </div>
  </section>;
}
