import { sipBadge } from "./ready-outcomes";

const hour = 3_600_000;
export function readyStats(calls: { endedAt: string; cause?:string; reason?: string }[], now = Date.now()) {
  const first = Math.floor(now / hour) * hour - 23 * hour;
  const hours = Array.from({ length: 24 }, (_, i) => ({ start: first + i * hour, count: 0 }));
  const day = hour * 24, offset = 5 * hour;
  const firstDay = Math.floor((now + offset) / day) * day - offset - 6 * day;
  const daily = Array.from({length:7}, (_,i)=>({
    date:new Date(firstDay+i*day+offset).toISOString().slice(0,10),
    transfers:0, voicemail:0, silent:0
  }));
  const counts = new Map<string, number>();
  for (const call of calls) {
    const label = sipBadge(call.reason,call.cause).label;
    counts.set(label, (counts.get(label) ?? 0) + 1);
    const ended = Date.parse(call.endedAt);
    const bucket = daily[Math.floor((ended-firstDay)/day)];
    if(bucket && ended<=now){
      if(call.reason==="transferred")bucket.transfers++;
      else if(label==="Voicemail - DOG")bucket.voicemail++;
      else if(label==="Silent - DOG")bucket.silent++;
    }
    const slot = hours[Math.floor((ended - first) / hour)];
    if (slot) slot.count++;
  }
  const outcomes = Array.from(counts, ([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
  return { outcomes, hours, daily };
}

export type ReadyStats = ReturnType<typeof readyStats>;
