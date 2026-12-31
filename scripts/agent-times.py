"""Show saved Shahvex calls and outgoing audio timestamps in PKT."""
import argparse
import json
import time
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--agent', default='', help='Agent ID or prefix')
parser.add_argument('--follow', action='store_true')
args = parser.parse_args()
history = Path(__file__).resolve().parents[1] / '.data/office-sip-runtime/history'
zone = ZoneInfo('Asia/Karachi')


def stamp(ms):
    return datetime.fromtimestamp(ms / 1000, zone).strftime('%H:%M:%S.%f')[:-3]


def show(path):
    try:
        data = json.loads(path.read_text())
        agent = str(data.get('agentId'))
        if not agent.startswith(args.agent):
            return False
        start = datetime.fromisoformat(data['startedAt'].replace('Z', '+00:00')).astimezone(zone)
    except (OSError, ValueError, KeyError, TypeError):
        return False
    print(start.date(), stamp(round(start.timestamp()*1000)), 'PKT', 'agent', agent, 'call', path.stem)
    sent = False
    for turn in data.get('mediaTurns') or []:
        write = turn.get('firstWrite')
        if write and turn.get('hasSignal'):
            delay = ''
            if turn.get('speechEnd'):
                delay = f"caller end {stamp(turn['speechEnd'])}  gap {write-turn['speechEnd']} ms"
            print('  AI audio', stamp(write), turn.get('stage'), delay, flush=True)
            sent = True
    if not sent:
        print('  No confirmed audio timestamp', flush=True)
    return True


previous = {}
while True:
    current = {p: p.stat().st_mtime_ns for p in history.glob('*.json') if p.is_file()}
    changed = [p for p in current if current[p] != previous.get(p)]
    count = 0
    for path in sorted(changed, key=current.get, reverse=not previous):
        if show(path):
            count += 1
            if not previous and count == 5:
                break
    if not args.follow:
        break
    previous = current
    time.sleep(5)
