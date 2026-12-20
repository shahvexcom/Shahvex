#!/usr/bin/python3
"""Arm consenting Qaiser test leads for a bounded 9030 pilot window."""

import argparse
import fcntl
import json
import os
import re
import secrets
import tempfile
import time
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("--lead")
parser.add_argument("--list")
parser.add_argument("--remote")
parser.add_argument("--bulk", metavar="LEAD:LIST", nargs="+")
parser.add_argument("--recording-consent", required=True, action="store_true")
args = parser.parse_args()
if args.bulk and any((args.lead, args.list, args.remote)):
    parser.error("use either --bulk or the original single-agent options")
pairs = [tuple(value.split(":")) for value in args.bulk] if args.bulk else [(args.lead, args.list)]
if len(set(pairs)) != len(pairs) or not all(len(pair) == 2 and all(
    re.fullmatch(r"[1-9][0-9]{0,11}", value or "") for value in pair
) for pair in pairs):
    parser.error("use distinct positive VICIdial lead and list IDs")

workspace = Path(__file__).resolve().parent.parent
runtime = workspace / ".data" / "qaiser-sip-runtime"
pilot = workspace / ".data" / "qaiser-sip-expanded-staged"
config = json.loads((pilot / ("bulk-agents.json" if args.bulk else "pilot-agents.json")).read_text())
if args.bulk:
    if not config.get("controlledBatch") or len(pairs) > config["capacity"]:
        parser.error("the number of consenting calls exceeds the active batch limit")
elif not config.get("pilot") or config["capacity"] != 1 or not any(
    profile["enabled"] and profile["remoteAgent"] == args.remote for profile in config["agents"]
):
    parser.error("the requested Remote Agent is not enabled on the one-call pilot")


def write_private(destination, data):
    fd, name = tempfile.mkstemp(prefix=destination.name + ".", dir=destination.parent)
    try:
        with os.fdopen(fd, "w") as handle:
            json.dump(data, handle)
        os.replace(name, destination)
    finally:
        Path(name).unlink(missing_ok=True)


lock = os.open(pilot / "pilot-arming.lock", os.O_WRONLY | os.O_CREAT, 0o600)
with os.fdopen(lock, "w") as handle:
    fcntl.flock(handle, fcntl.LOCK_EX)
    now = int(time.time() * 1000)
    routes = runtime / "agi" / "qaiser-bulk-routes"
    permits = pilot / "qaiser-bulk-permits"
    existing_routes = [runtime / "agi" / "qaiser-pilot-route.json", *routes.glob("*.json")]
    if any(file.exists() and json.loads(file.read_text())["expiresAt"] > now for file in existing_routes):
        parser.error("a pilot window is already open")
    written = []
    try:
        for lead, list_id in pairs:
            route_path = routes / f"{lead}-{list_id}.json" if args.bulk else existing_routes[0]
            permit_path = permits / f"{lead}-{list_id}.json" if args.bulk else pilot / "qaiser-pilot-permit.json"
            route = {"leadId": lead, "listId": list_id, "expiresAt": now + 5 * 60_000}
            permit = {**route, "id": secrets.token_hex(16), "recordingConsent": args.recording_consent}
            if not args.bulk:
                permit["remote"] = args.remote
            write_private(route_path, route)
            written.append(route_path)
            write_private(permit_path, permit)
            written.append(permit_path)
    except OSError:
        for file in written:
            file.unlink(missing_ok=True)
        raise
print(f"{len(pairs)} controlled call(s) authorized for five minutes.")
