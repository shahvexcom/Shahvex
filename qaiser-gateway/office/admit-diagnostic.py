#!/usr/bin/python3 -S
"""Open an isolated Office SIP leg after preflight, then request final admission."""

import hashlib
import hmac
from http.client import HTTPConnection, HTTPException
import json
from pathlib import Path
import re
import sys
import signal
import syslog
import time


def agi(command):
    print(command, flush=True)
    return sys.stdin.readline().rstrip("\r\n")


def variable(name):
    result = re.fullmatch(r"200 result=1 \((.*)\)", agi(f"GET VARIABLE {name}"))
    return result[1] if result else ""


def main():
    for line in sys.stdin:
        if not line.strip():
            break
    else:
        return
    mode = sys.argv[1:]
    if mode not in (["office"], ["office-release"]):
        return
    release = mode == ["office-release"]
    if release:
        data = {"session": variable("SIP_SESSION")}
        if not data["session"]:
            return
    else:
        data = {
            "destination": variable("SIP_DESTINATION"),
            "dialog": variable("SIP_DIALOG"),
            "leadId": variable("SIP_LEAD"),
            "listId": variable("SIP_LIST"),
            "phoneNumber": variable("SIP_PHONE"),
            "nativeCallId": variable("SIP_NATIVE_CALL_ID"),
            "campaign": variable("SIP_CAMPAIGN"),
            "remote": variable("SIP_REMOTE"),
        }
        if not re.fullmatch(r"[0-9]{2,20}", data["destination"]) or data["remote"] or not all(
            data[k] for k in ("campaign", "nativeCallId", "leadId", "listId", "phoneNumber")
        ):
            return
    key = Path(__file__).resolve().with_name("office-admission.key").read_bytes()
    path = "release" if release else "admit"

    def request(pre_answer=False):
        data["timestamp"] = int(time.time())
        data["preAnswer"] = pre_answer
        payload = json.dumps(data).encode()
        signature = hmac.new(key, payload, hashlib.sha256).hexdigest()
        connection = HTTPConnection("127.0.0.1", 19161, timeout=4 if pre_answer or release else 16)
        try:
            connection.request("POST", f"/{path}", body=payload, headers={
                "Content-Type": "application/json",
                "X-Shahvex-Signature": signature,
            })
            with connection.getresponse() as response:
                return response.status, response.read(1024)
        finally:
            connection.close()

    if release:
        request()
        return
    # Log the exact handoff stage even if Asterisk hangs up during HTTP.
    started = time.monotonic()
    stage, status, pre_ms = "pre", 0, -1
    def hangup(*_):
        nonlocal stage
        stage += "_hangup"
        raise SystemExit(0)

    signal.signal(signal.SIGHUP, hangup)
    try:
        status, _ = request(pre_answer=True)
        pre_ms = round((time.monotonic() - started) * 1000)
        if status != 204:
            return
        stage = "answer"
        if agi("ANSWER") != "200 result=0":
            return
        stage, status = "post", 0
        status, body = request()
        if status != 201:
            return
        session = json.loads(body)["session"]
        if re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", session):
            stage = "session"
            if agi(f"SET VARIABLE SIP_SESSION {session}") == "200 result=1":
                stage = "assigned"
    finally:
        try:
            native = data["nativeCallId"]
            if re.fullmatch(r"V[0-9]{1,40}", native):
                elapsed = round((time.monotonic() - started) * 1000)
                syslog.openlog("shahvex-admit")
                syslog.syslog(syslog.LOG_INFO, f"id={native} stage={stage} http={status} pre_ms={pre_ms} total_ms={elapsed}")
        except OSError:
            pass


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, HTTPException):
        sys.exit(1)
