"""Read-only BOTS2 timing report. Optional end time in Pakistan local time."""
import collections, datetime, json, pathlib, re, subprocess, sys
from zoneinfo import ZoneInfo

zone = ZoneInfo('Asia/Karachi')
end = (datetime.datetime.fromisoformat(sys.argv[1]).replace(tzinfo=zone)
       if len(sys.argv)>1 else datetime.datetime.now(zone))
start = end - datetime.timedelta(hours=1)
history = pathlib.Path(__file__).resolve().parents[1]/'.data/office-sip-runtime/history'
lines = subprocess.check_output(['journalctl','-t','shahvex-admit','-o','short-unix',
    '--since',f'@{int(start.timestamp())-5}','--until',f'@{int(end.timestamp())+20}',
    '--no-pager'],text=True)
agi = collections.defaultdict(list)
for stamp,key,total in re.findall(r'(?m)^(\d+\.\d+).*?id=(V\d+) stage=assigned .*?total_ms=(\d+)',lines):
    agi[key].append(round(float(stamp)*1000)-int(total))
samples = collections.defaultdict(list)
counts = collections.Counter()
reasons = collections.Counter()
for file in history.glob('*.json'):
    if file.stat().st_mtime < start.timestamp():
        continue
    try:
        x=json.loads(file.read_bytes())
        t=datetime.datetime.fromisoformat(x['startedAt'])
    except (OSError,ValueError,KeyError):
        counts['unreadable']+=1
        continue
    if x.get('campaignId')!='BOTS2' or not start<=t<end:
        continue
    counts['history']+=1
    origin=round(t.timestamp()*1000)
    turns=sorted((m for m in x.get('mediaTurns',[]) if m.get('firstWrite') and m.get('hasSignal')),key=lambda m:m['firstWrite'])
    if not turns:
        counts['no signal write recorded']+=1
        continue
    first=turns[0]['firstWrite']
    samples['session to first write'].append(first-origin)
    matches=agi.get(x.get('metadata',{}).get('nativeCallId'),[])
    if len(matches)==1:
        samples['AGI start to first write'].append(first-matches[0])
    if turns[0].get('stage')!='hello':
        continue
    counts['hello first']+=1
    empty=any(a.get('stage')=='hello' and a.get('verifiedSpeech') and a.get('expectedSpeech') is False
              for a in x.get('actions',[]) if a.get('type')=='office-state')
    if empty:
        counts['verified voice without planned hello-stage speech']+=1
    if len(turns)>1:
        second=turns[1]['firstWrite']
        samples['session to second write turn'].append(second-origin)
        if second-origin>=16000:
            if empty:
                counts['late second and empty response']+=1
            reasons.update(set(d['reason'] for d in x.get('speechDecisions',[]) if origin<= (d.get('speechEndAt') or 0)<second))
    user=next((r for r in x.get('transcript',[]) if r['role']=='user'),None)
    if user:
        at=round(datetime.datetime.fromisoformat(user['at']).timestamp()*1000)
        reply=next((m for m in turns if m['started']>=at-50 and m['firstWrite']>=at),None)
        if reply:
            samples['user logged to next write (approx)'].append(reply['firstWrite']-at)
print(start,end,counts)
for name,values in samples.items():
    values.sort()
    print(name,len(values),'ms min/p50/p95/max',values[0],values[len(values)//2],values[int(len(values)*.95)],values[-1],'>=16s',sum(v>=16000 for v in values))
print('Late second turns, calls by observed flag',reasons.most_common(8))
