#!/usr/bin/python3
"""SIP signaling smoke test for an isolated, loopback-only instance."""
import argparse
import re
import select
import socket
import struct
import uuid
import subprocess
import threading
import time
from pathlib import Path
import json

parser = argparse.ArgumentParser()
parser.add_argument("--host", default="127.0.0.1")
parser.add_argument("--bind", default="127.0.0.1")
parser.add_argument("--port", type=int, default=15060)
parser.add_argument("--office", action="store_true", help="test isolated Office SIP ingress")
parser.add_argument("--expect-greeting", action="store_true", help="wait for non-silence PCMU before hanging up")
parser.add_argument("--rtp-min", type=int, default=21000)
parser.add_argument("--rtp-max", type=int, default=22000)
parser.add_argument("--admitted", action="store_true",
                    help="expect the destination to be ready on the isolated synthetic backend")
parser.add_argument("--history", type=Path, help="run real voice pilot and check private history")
parser.add_argument("--input-wav", type=Path, nargs="+")
parser.add_argument("--turn-gap", type=float, help="seconds of caller silence after each test utterance")
parser.add_argument("--expect-ai-hangup", action="store_true")
parser.add_argument("--qaiser-remote", help="target a single Qaiser Remote Agent over shared SIP")
parser.add_argument("--native-test-lead", type=int, help="use a synthetic lead on a loopback native readback fixture")
parser.add_argument("--script-revision", help="require this published revision in the completed call")
args = parser.parse_args()
if args.turn_gap is not None and args.turn_gap <= 0:
    parser.error("--turn-gap must be positive")
qaiser_profile = None
if args.qaiser_remote:
    roster = json.loads(Path(__file__).with_name("qaiser-204-roster.json").read_text())
    qaiser_profile = next((profile for profile in roster["agents"] if profile["remote"] == args.qaiser_remote), None)
    if args.office or not qaiser_profile:
        parser.error("--qaiser-remote requires a known Qaiser Remote Agent")
if args.expect_ai_hangup and not args.history:
    parser.error("--expect-ai-hangup requires --history")
if args.native_test_lead is not None and (
    not args.qaiser_remote or not args.history or not args.admitted or not args.expect_greeting
    or args.host != "127.0.0.1" or args.bind != "127.0.0.1" or args.port == 15060
    or not 1 <= args.native_test_lead <= 999999
):
    parser.error("native fixtures require an isolated loopback port, remote, synthetic lead, history, and admitted greeting mode")
history_before = set(args.history.glob("*.json")) if args.history else set()
gateway = (args.host, args.port)


def request(method, extension, metadata=None, bind=None):
    with (socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as client,
          socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as rtp):
        bind = bind or args.bind
        client.bind((bind, 0))
        client.settimeout(5)
        rtp.bind((bind, 0))
        rtp.settimeout(2)
        port = client.getsockname()[1]
        call_id = uuid.uuid4().hex
        uri = f"sip:{extension}@{args.host}:{args.port}"
        source = f"{bind}:{port}"
        branch = f"z9hG4bK{call_id}"
        origin = f"From: <sip:synthetic@{source}>;tag={call_id}"
        target = f"To: <{uri}>"

        def send(verb, destination, to, cseq, branch_id, headers=(), body=""):
            message = [
                f"{verb} {destination} SIP/2.0",
                f"Via: SIP/2.0/UDP {source};branch={branch_id};rport",
                origin, to, f"Call-ID: {call_id}", f"CSeq: {cseq} {verb}",
                "Max-Forwards: 10", f"Contact: <sip:synthetic@{source}>",
                *headers, f"Content-Length: {len(body)}", "", body,
            ]
            client.sendto("\r\n".join(message).encode("ascii"), gateway)

        def final():
            for _ in range(20):
                response = client.recv(8192).decode("ascii", errors="replace")
                if response.startswith("SIP/2.0") and int(response.split()[1]) >= 200:
                    return int(response.split()[1]), response
            raise AssertionError("missing final SIP response")

        headers = list(metadata or ())
        body = ""
        if method == "INVITE":
            headers.append("Content-Type: application/sdp")
            body = (f"v=0\r\no=smoke 1 1 IN IP4 {bind}\r\ns=Local smoke\r\n"
                    f"c=IN IP4 {bind}\r\nt=0 0\r\nm=audio {rtp.getsockname()[1]} RTP/AVP 0\r\n"
                    "a=rtpmap:0 PCMU/8000\r\n")
        send(method, uri, target, 1, branch, headers, body)
        status, response = final()
        print(f"{method} {extension} returned {status}")
        if method == "INVITE":
            target = re.search(r"^To: [^\r\n]+", response, re.M | re.I).group()
            if status == 200:
                contact = re.search(r"^Contact: <([^>]+)>", response, re.M | re.I)[1]
                send("ACK", contact, target, 1, branch + "ack")
                media_port = int(re.search(r"^m=audio (\d+)", response, re.M)[1])
                assert args.rtp_min <= media_port <= args.rtp_max
                greeting_frames = 1400 if args.native_test_lead is not None else 250
                for index in range(greeting_frames if args.expect_greeting else 100):
                    frame_start = time.monotonic()
                    packet = struct.pack("!BBHII", 0x80, 0, index, 160 * index, 12345) + bytes([255]) * 160
                    rtp.sendto(packet, (args.host, media_port))
                    if select.select([rtp], [], [], .02)[0]:
                        pcmu, media_source = rtp.recvfrom(2048)
                        if not args.expect_greeting or sum((sample & 0x7f) < 100 for sample in pcmu[12:]) >= 20:
                            break
                    if args.native_test_lead is not None:
                        time.sleep(max(0, .02 - (time.monotonic() - frame_start)))
                    elif args.expect_greeting:
                        time.sleep(.02)
                else:
                    send("BYE", contact, target, 2, branch + "bye")
                    raise TimeoutError(f"No audible RTP from {args.host}:{media_port}")
                assert media_source == (args.host, media_port) and pcmu[1] & 0x7F == 0
                print("Received PCMU RTP on the negotiated media path")
                try:
                    if args.native_test_lead is not None:
                        run_native_voice(rtp, media_port, client, index + 1)
                        peer_hangup = False
                    else:
                        if args.expect_greeting:
                            for sequence in range(index + 1, index + 55):
                                frame = struct.pack("!BBHII", 0x80, 0, sequence, 160 * sequence, 12345) + bytes([255]) * 160
                                rtp.sendto(frame, (args.host, media_port))
                                time.sleep(.02)
                        peer_hangup = args.history and run_voice(rtp, media_port, client, index + 1)
                except Exception:
                    send("BYE", contact, target, 2, branch + "bye")
                    raise
                if args.expect_ai_hangup:
                    assert peer_hangup, "Asterisk did not send BYE"
                if not peer_hangup:
                    send("BYE", contact, target, 2, branch + "bye")
                    assert final()[0] == 200
            else:
                send("ACK", uri, target, 1, branch)
        return status


def acknowledge_bye(client, request):
    fields = ("Via", "From", "To", "Call-ID", "CSeq")
    headers = [re.search(rf"^{field}: [^\r\n]+", request, re.M | re.I)[0] for field in fields]
    response = ["SIP/2.0 200 OK", *headers, "Content-Length: 0", "", ""]
    client.sendto("\r\n".join(response).encode("ascii"), gateway)


def run_native_voice(rtp, media_port, client, sequence):
    silence = bytes([255]) * 160
    gateway_media = (args.host, media_port)

    def exchange(body):
        nonlocal sequence
        packet = struct.pack("!BBHII", 0x80, 0, sequence, 160 * sequence, 12345) + body
        sequence += 1
        rtp.sendto(packet, gateway_media)
        frame_end = time.monotonic() + .02
        audible = 0
        while (remaining := frame_end - time.monotonic()) > 0:
            readable, _, _ = select.select([rtp, client], [], [], remaining)
            if client in readable:
                message = client.recv(8192).decode("ascii", errors="replace")
                if message.startswith("BYE "):
                    acknowledge_bye(client, message)
                    raise AssertionError("peer ended call before all test turns")
            if rtp in readable:
                frame, source = rtp.recvfrom(2048)
                if source == gateway_media and len(frame) == 172 and frame[1] & 0x7F == 0:
                    audible += sum((sample & 0x7f) < 100 for sample in frame[12:])
        return audible

    history_file = None

    def playback_finished(expected):
        nonlocal history_file
        if history_file is None:
            files = set(args.history.glob(f"{qaiser_profile['reservation']}*.json")) - history_before
            for file in files:
                record = json.loads(file.read_text())
                if record.get("metadata", {}).get("nativeCallId") == f"isolated-{args.native_test_lead}":
                    history_file = file
                    break
        if history_file is None:
            return False
        record = json.loads(history_file.read_text())
        return record.get("completedPlaybacks", 0) >= expected

    def reply(timeout, expected, opening=False):
        start = time.monotonic()
        first = None
        last = start if opening else None
        samples = 0
        while time.monotonic() - start < timeout:
            heard = exchange(silence)
            now = time.monotonic()
            if heard >= 20:
                samples += heard
                first = first or now
                last = now
            if last and now - last >= .35 and (opening or samples >= 2000) and playback_finished(expected):
                return round((first - start) * 1000) if first else None
        raise AssertionError(f"playback {expected} did not finish with audible RTP; received {samples} voiced samples")

    utterances = args.input_wav or [
        "I am doing well thanks for asking",
        "What company are you calling from",
        "Can you explain what this call is about",
    ]
    reply(45, 1, opening=True)
    for index, words in enumerate(utterances, 1):
        clip = subprocess.check_output([
            "ffmpeg", "-hide_banner", "-loglevel", "error",
            *(["-i", str(words)] if isinstance(words, Path) else
              ["-f", "lavfi", "-i", f"flite=voice=slt:text={words}"]),
            "-ar", "8000", "-ac", "1", "-f", "mulaw", "-",
        ], timeout=8)
        for at in range(0, len(clip), 160):
            exchange(clip[at:at + 160].ljust(160, b"\xff"))
        first_ms = reply(args.turn_gap or 45, index + 1)
        print(f"Native RTP turn {index}: first audible PCM after {first_ms} ms", flush=True)


def run_voice(rtp, media_port, client, index):
    stopped = threading.Event()
    clips = [
        "I am doing well thanks for asking",
        "Before we go on could you explain how a solar panel makes electricity",
        "Can you tell me whether there is a fee for the assessment",
    ]

    turn_gap = args.turn_gap if args.turn_gap is not None else (11 if qaiser_profile else 4.6)

    def transmit():
        nonlocal index
        frames = [bytes([255]) * 160] * 220
        for words in (args.input_wav or clips):
            clip = subprocess.check_output([
                "ffmpeg", "-hide_banner", "-loglevel", "error",
                *(["-i", str(words)] if isinstance(words, Path) else
                   ["-f", "lavfi", "-i", f"flite=voice=slt:text={words}"]),
                "-ar", "8000",
                "-ac", "1", "-f", "mulaw", "-",
            ], timeout=8)
            frames.extend(clip[at:at + 160].ljust(160, b"\xff") for at in range(0, len(clip), 160))
            frames.extend([bytes([255]) * 160] * round(turn_gap * 50))
        for body in frames:
            if stopped.is_set():
                return
            packet = struct.pack("!BBHII", 0x80, 0, index, 160 * index, 12345) + body
            rtp.sendto(packet, (args.host, media_port))
            index += 1
            time.sleep(.02)

    thread = threading.Thread(target=transmit, daemon=True)
    thread.start()
    audible = 0
    voice_window = 42 if qaiser_profile else 24
    if args.turn_gap is not None:
        voice_window += len(args.input_wav or clips) * turn_gap
    end = time.monotonic() + voice_window
    peer_hangup = False
    try:
        while time.monotonic() < end and thread.is_alive():
            readable, _, _ = select.select([rtp, client], [], [], .2)
            if client in readable:
                request = client.recv(8192).decode("ascii", errors="replace")
                if request.startswith("BYE "):
                    acknowledge_bye(client, request)
                    peer_hangup = True
                    break
            if rtp in readable:
                frame, _ = rtp.recvfrom(2048)
                if len(frame) >= 172 and frame[1] & 0x7F == 0:
                    audible += sum(sample not in (127, 255) for sample in frame[12:])
    finally:
        stopped.set()
        thread.join(timeout=2)
    assert audible > 2000 or (args.expect_greeting and args.expect_ai_hangup and peer_hangup), f"insufficient audible RTP samples ({audible})"
    print(f"Voice pilot received {audible} non-silence PCMU samples; peer BYE: {peer_hangup}")
    return peer_hangup


destination = "9040" if args.office else "9030"
assert request("OPTIONS", destination) == 200
assert request("INVITE", "9999") == 404
if args.bind == "127.0.0.1":
    assert request("INVITE", destination, bind="127.0.0.2") >= 400
assert request("INVITE", "9030" if args.office else "9031") >= 400
campaign = ["X-VICIdial-Campaign-Id: DIALER", "X-VICIdial-Remote-Agent: 78601"] if args.office else []
if qaiser_profile:
    campaign = ["X-VICIdial-Campaign-Id: 204", f"X-VICIdial-Remote-Agent: {args.qaiser_remote}"]
    assert request("INVITE", destination, [campaign[0]]) >= 400
    assert request("INVITE", destination, [campaign[0], "X-VICIdial-Remote-Agent: 2031"]) >= 400
if args.office:
    assert request("INVITE", destination) >= 400
    assert request("INVITE", destination, ["X-VICIdial-Campaign-Id: 204", "X-VICIdial-Remote-Agent: 78601"]) >= 400
    assert request("INVITE", destination, ["X-VICIdial-Campaign-Id: DIALER"]) >= 400
    assert request("INVITE", destination, campaign) >= 400
    assert request("INVITE", destination, ["X-VICIdial-Campaign-Id: DIALER", "X-VICIdial-Remote-Agent: 78602", "X-VICIdial-Lead-Id: 42"]) >= 400
    assert request("INVITE", destination, ["X-VICIdial-Campaign-Id: DIALER", "X-VICIdial-Remote-Agent: 78621", "X-VICIdial-Lead-Id: 42"]) >= 400
if args.native_test_lead is not None:
    campaign = [
        "X-VICIdial-Campaign-Id: 204",
        f"X-VICIdial-Lead-Id: {args.native_test_lead}", "X-VICIdial-List-Id: 301",
        f"X-VICIdial-Native-Call-Id: isolated-{args.native_test_lead}",
    ]
    assert request("INVITE", destination, campaign) == 200
elif args.admitted:
    for field in ("Lead-Id", "List-Id", "Phone-Number"):
        assert request("INVITE", destination, campaign + [f"X-VICIdial-{field}: invalid"]) >= 400
    assert request("INVITE", destination, campaign + [
        "X-VICIdial-Lead-Id: 42", "X-VICIdial-List-Id: 301",
        "X-VICIdial-Phone-Number: +15550100202",
    ]) == 200
else:
    assert request("INVITE", destination, campaign) >= 400

if args.history:
    def target_call(record):
        if not record.get("endedAt"):
            return False
        if qaiser_profile:
            return (record.get("agentId") == qaiser_profile["id"] and record.get("campaignId") == "204"
                    and record["callId"].startswith(qaiser_profile["reservation"]))
        if args.office:
            return record.get("campaignId") == "DIALER"
        return record.get("agentId") in ("qaiser-sip-2026", "qaiser-sip-2030")

    for _ in range(50):
        records = [json.loads(file.read_text()) for file in set(args.history.glob("*.json")) - history_before]
        calls = [record for record in records if target_call(record)]
        if calls:
            break
        time.sleep(.1)
    assert calls, "call history did not finalize"
    call = max(calls, key=lambda record: record["startedAt"])
    users = sum(turn["role"] == "user" for turn in call["transcript"])
    assistants = sum(turn["role"] == "assistant" for turn in call["transcript"])
    requests = call.get("providerRequests", call.get("groqRequests", 0))
    print(f"History finalized with {users} caller turns, {assistants} AI turns and {requests} successful {call.get('provider', 'Groq')} requests")
    if args.script_revision:
        assert call["scriptRevision"] == args.script_revision, "wrong campaign revision"
    if qaiser_profile:
        assert call.get("provider") == "Cerebras" and requests > 0
        assert users >= 1 and any(sample.get("parakeetMs") is not None and sample.get("firstAudioSocketWriteMs") is not None
                                 for sample in call.get("latency", [])), "no caller speech followed by audible playback"
        recording = args.history.parent / "bridge" / "recordings" / (call["recordingId"] + ".wav")
        assert recording.stat().st_size > 44, "recording did not finalize"
    if args.native_test_lead is not None:
        turns = len(args.input_wav) if args.input_wav else 3
        assert users >= turns and requests >= turns and assistants >= turns
        assert call["metadata"] == {"leadId": str(args.native_test_lead), "listId": "301",
                                    "nativeCallId": f"isolated-{args.native_test_lead}", "remote": args.qaiser_remote}
    else:
        assert call["metadata"] == {"leadId": "42", "listId": "301", "phoneNumber": "+15550100202"}
    if args.expect_ai_hangup:
        assert call["endReason"] not in ("sip_leg_closed", "bridge_recovery", "max_duration")
    elif not qaiser_profile:
        assert requests > 0 and users >= 2 and assistants >= 2
