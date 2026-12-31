"""Watch today's Shahvex BOTS2 call history in Pakistan time."""
import argparse
import json
import os
import shutil
import sys
import time
from datetime import date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

history = Path(__file__).resolve().parents[1] / '.data/office-sip-runtime/history'
pkt = ZoneInfo('Asia/Karachi')
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('numbers', nargs='*', help='Phone numbers to show')
parser.add_argument('--once', action='store_true')
parser.add_argument('--two-way', action='store_true', help='Only transcripts with caller and AI speech')
parser.add_argument('--date', type=date.fromisoformat, help='PKT date YYYY-MM-DD')
args = parser.parse_args()
cache = {}


def read_call(path):
    data = json.loads(Path(path).read_bytes())
    if data.get('campaignId') != 'BOTS2':
        return
    if args.two_way:
        roles = {t.get('role') for t in data.get('transcript') or [] if (t.get('text') or '').strip()}
        if not {'assistant', 'user'} <= roles:
            return
    meta = data.get('metadata') or {}
    phone = str(meta.get('phoneNumber') or '-')
    if args.numbers and not any(phone.endswith(n) for n in args.numbers):
        return
    start = datetime.fromisoformat(data['startedAt'].replace('Z', '+00:00')).astimezone(pkt)
    result = str(data.get('endReason') or ('Ended' if data.get('endedAt') else 'Open'))
    if result == 'sip_leg_closed':
        result = 'SIP leg closed'
    duration = data.get('durationSeconds')
    return start, phone, str(meta.get('remote') or '-'), duration, result


def display():
    now = datetime.now(pkt)
    day = args.date or now.date()
    midnight = datetime.combine(day, datetime.min.time(), pkt).timestamp()
    rows = []
    with os.scandir(history) as files:
        for entry in files:
            if not entry.name.endswith('.json'):
                continue
            try:
                stat = entry.stat()
                if stat.st_mtime < midnight:
                    continue
                key = (stat.st_mtime_ns, stat.st_size)
                if entry.name not in cache or cache[entry.name][0] != key:
                    cache[entry.name] = key, read_call(entry.path)
                call = cache[entry.name][1]
                if call and call[0].date() == day:
                    rows.append(call)
            except (OSError, ValueError, KeyError, TypeError, AttributeError):
                continue  # Retry incomplete records on the next refresh.
    fmt = '{:<12} | {:<12} | {:<13} | {:>8} | {}'
    lines = [f'BOTS2   {day:%d %b %Y} PKT   |   Ctrl+C to exit',
             fmt.format('Number', 'Remote Agent', 'Pakistan Time', 'Duration', 'Result'), '-' * 75]
    rows.sort(key=lambda r: r[0], reverse=True)
    limit = len(rows) if args.once else max(1, shutil.get_terminal_size().lines - 5)
    for start, phone, agent, duration, result in rows[:limit]:
        if duration is None and result == 'Open':
            duration = max(0, int((now - start).total_seconds()))
        elapsed = '-' if duration is None else f'{duration} sec'
        lines.append(fmt.format(phone, agent, start.strftime('%I:%M:%S %p'), elapsed, result))
    if args.once and args.numbers:
        for number in dict.fromkeys(args.numbers):
            if not any(row[1].endswith(number) for row in rows):
                lines.append(fmt.format(number, '-', '-', '-', 'No match' if args.two_way else 'No backend record'))
    elif not rows:
        lines.append('No matching calls.')
    clear = '\033[2J\033[H' if sys.stdout.isatty() and not args.once else ''
    print(clear + '\n'.join(lines), flush=True)


try:
    while True:
        display()
        if args.once:
            break
        time.sleep(2)
except KeyboardInterrupt:
    pass
