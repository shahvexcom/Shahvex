#!/usr/bin/python3
"""Open an isolated Office SIP leg after preflight, then request final admission."""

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
        connection = HTTPConnection("127.0.0.1", 19161, timeout=4 if pre_answer or release else 12)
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
    status, _ = request(pre_answer=True)
    if status != 204 or agi("ANSWER") != "200 result=0":
        return
    status, body = request()
    if status != 201:
        return
    session = json.loads(body)["session"]
    if re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", session):
        agi(f"SET VARIABLE SIP_SESSION {session}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, HTTPException):
        sys.exit(1)
