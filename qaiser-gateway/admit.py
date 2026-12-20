#!/usr/bin/python3
"""Register this channel before answering. AGI stdout is the control channel."""

import hashlib
import hmac
from http.client import HTTPConnection, HTTPException
import json
from pathlib import Path
import re
import sys
import time


def agi(command):
    print(command, flush=True)
    return sys.stdin.readline().rstrip("\r\n")


def variable(name):
    result = re.fullmatch(r"200 result=1 \((.*)\)", agi(f"GET VARIABLE {name}"))
    return result[1] if result else ""


def qaiser_pilot_route(data, directory):
    if data["campaign"] != "204" or not all(re.fullmatch(r"[1-9][0-9]{0,11}", data[field])
                                           for field in ("leadId", "listId")):
        return False
    now = int(time.time() * 1000)
    batch = directory / "qaiser-bulk-routes" / f'{data["leadId"]}-{data["listId"]}.json'
    for filename in (batch, directory / "qaiser-pilot-route.json"):
        try:
            route = json.loads(filename.read_bytes())
        except (OSError, ValueError):
            continue
        if (isinstance(route, dict) and type(route.get("expiresAt")) is int
                and now < route["expiresAt"] <= now + 15 * 60_000
                and route.get("leadId") == data["leadId"] and route.get("listId") == data["listId"]):
            return True
    return False


def admission(data, directory, office, pilot, release):
    data["timestamp"] = int(time.time())
    payload = json.dumps(data).encode()
    key = (directory / ("qaiser-pilot-admission.key" if pilot else "admission.key")).read_bytes()
    signature = hmac.new(key, payload, hashlib.sha256).hexdigest()
    path = "release" if release else "admit"
    connection = HTTPConnection("127.0.0.1", 19161 if office else 19361 if pilot else 19061, timeout=4)
    try:
        connection.request("POST", f"/{path}", body=payload, headers={
            "Content-Type": "application/json",
            "X-Shahvex-Signature": signature,
        })
        with connection.getresponse() as response:
            if release or response.status not in (200, 201):
                return {}
            return json.loads(response.read(1024))
    finally:
        connection.close()


def main():
    for line in sys.stdin:
        if not line.strip():
            break
    else:
        return
    mode = sys.argv[1:]
    if mode not in ([], ["release"], ["office"], ["office-release"]):
        return
    office = mode in (["office"], ["office-release"])
    release = mode in (["release"], ["office-release"])
    directory = Path(__file__).resolve().parent
    # Keep cleanup available while the Qaiser SIP backend drains for cutover.
    if not office and not release and (directory / "qaiser-admission.paused").exists():
        return
    pilot = False
    if release:
        data = {"session": variable("SIP_SESSION")}
        if not data["session"]:
            return
        pilot = not office and variable("SIP_PILOT") == "1"
    else:
        data = {
            "destination": variable("SIP_DESTINATION"),
            "dialog": variable("SIP_DIALOG"),
            "leadId": variable("SIP_LEAD"),
            "listId": variable("SIP_LIST"),
            "phoneNumber": variable("SIP_PHONE"),
            "campaign": variable("SIP_CAMPAIGN"),
            "remote": variable("SIP_REMOTE"),
            "nativeCallId": variable("SIP_NATIVE_CALL_ID"),
        }
        pilot = not office and qaiser_pilot_route(data, directory)
        if pilot:
            agi("SET VARIABLE SIP_PILOT 1")
    result = admission(data, directory, office, pilot, release)
    if pilot and not release and result.get("primaryRemote") == "2026":
        data["remote"] = result["primaryRemote"]
        agi("SET VARIABLE SIP_PILOT 0")
        result = admission(data, directory, False, False, False)
    session = result.get("session", "")
    if re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", session):
        agi(f"SET VARIABLE SIP_SESSION {session}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, HTTPException):
        sys.exit(1)
