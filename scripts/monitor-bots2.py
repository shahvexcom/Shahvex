"""Read-only BOTS2 admission and call history summary, without customer identifiers."""
import collections
import datetime
import json
import os
import pathlib
import re
import subprocess
import sys
from zoneinfo import ZoneInfo

zone = ZoneInfo('Asia/Karachi')
end = (datetime.datetime.fromisoformat(sys.argv[1]).replace(tzinfo=zone) if len(sys.argv)>1
       else datetime.datetime.now(zone).replace(second=0, microsecond=0))
start = end - datetime.timedelta(hours=1)
history = pathlib.Path(__file__).resolve().parents[1]/'.data/office-sip-runtime/history'
def journal(*args):
    return subprocess.check_output(['journalctl','--since',f'@{int(start.timestamp())-10}',
        '--until',f'@{int(end.timestamp())+10}','--no-pager',*args],text=True,errors='replace').splitlines()

pre = {}
for line in journal('-t','node','-o','cat','--grep','Office admission .* BOTS2 .* pre '):
    fields = line.split()
    if len(fields)>=8 and fields[3]=='BOTS2':
        pre.setdefault(fields[4],fields[6])
buckets = [[] for _ in range(4)]
for line in journal('-t','shahvex-admit','-o','short-unix'):
    match = re.search(r'^(\d+).*id=(V\d+) stage=(\w+) http=(\d+) pre_ms=(-?\d+) total_ms=(\d+)',line)
    if not match: continue
    stamp,key,stage,http,ms,total = match.groups()
    i = int((int(stamp)-start.timestamp())//900)
    if 0<=i<4:
        buckets[i].append((key,stage,int(ms),int(total),http))
print(start,'to',end)
def stats(rows):
    return dict(collections.Counter(r[1] for r in rows))
for i,b in enumerate(buckets):
    print((start+datetime.timedelta(minutes=i*15)).strftime('%H:%M'),len(b),stats(b))
all_rows = sum(buckets,[])
rows = [r for r in all_rows if r[0] in pre]
print('All office',len(all_rows),'BOTS2 matched',len(rows),stats(rows),'unmatched',len(all_rows)-len(rows))
print('pre_hangup checks',collections.Counter(pre[r[0]] for r in rows if r[1]=='pre_hangup'))
for stage,col in [('assigned',2),('assigned',3),('pre_hangup',3)]:
    vals=sorted(r[col] for r in rows if r[1]==stage)
    if vals: print(stage,'pre_ms' if col==2 else 'total_ms','p50/p95',*(vals[int(len(vals)*q)] for q in (.5,.95)))
outcomes=collections.Counter()
with os.scandir(history) as files:
    for f in files:
        if not f.name.endswith('.json') or f.stat().st_mtime<start.timestamp():continue
        try:
            with open(f.path) as fp: x=json.load(fp)
            if x.get('campaignId')=='BOTS2' and start<=datetime.datetime.fromisoformat(x['startedAt'].replace('Z','+00:00'))<end:
                outcomes[x.get('endReason') or 'open']+=1
        except (OSError,ValueError,KeyError):continue
print('BOTS2 history by start time',outcomes)
