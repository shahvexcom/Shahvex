> Hetzner rollback reference. For the separate Hostinger deployment see [Hostinger operations](hostinger/README.md).

# Hetzner relay operations

The dedicated Asterisk 20 relay is installed as `shahvex-sip-relay.service`. It binds UDP 15060 on public address `178.104.91.190` and WireGuard address `10.77.0.1`. The call leg to the local Asterisk 22 gateway uses `10.77.0.2:15060`. The VPS anchors media on both legs and forwards the three VICIdial headers on the outbound INVITE. Only destination 9030 is routed. The internal test endpoint is identified by the local WireGuard peer IP. The WireGuard configuration is unchanged.

The VPS firewall service installs a dedicated nftables table. The host firewall and public PJSIP endpoint allow the restricted pilot source `138.201.201.244/32`. The administrator reports matching Cloud Firewall rules. This address remains the candidate until confirmed by Qaiser-originated SIP and RTP. Check the dedicated nftables counters during the pilot. If observed sources differ, verify their ownership before changing the host and cloud allowlists or the PJSIP identify and endpoint ACL.

| Hetzner Cloud Firewall | Protocol and port | Inbound source |
| --- | --- | --- |
| Existing admin access | TCP 22 | Approved administrative addresses only |
| Existing WireGuard | UDP 51820 | Existing authorized WireGuard source policy |
| Add SIP | UDP 15060 | Each verified Qaiser signaling IPv4 as /32 |
| Add RTP | UDP 21000–22000 | Each verified Qaiser media IPv4 as /32 |

Persist the same addresses in `/etc/shahvex-sip-relay/firewall.nft` using `elements = { ... };` in their respective sets. Check the updated configuration with `nft -c -f /etc/shahvex-sip-relay/firewall.nft` and apply an atomic nft batch that replaces only the named table. Never flush the host ruleset. The local gateway identifies only `10.77.0.1/32`, binds to WireGuard, and keeps control and internal media on loopback. The VPS range has room for the future 60-call relay target. That capacity is unbenchmarked and local admission is capped at five.

Use the [carrier entry](../vicidial-account.conf), [single dialplan route](../vicidial-dialplan.conf), and [restricted inbound context](../vicidial-inbound.conf). Qaiser reported no overlapping Remote Agent entries for 2026–2030. Before activation, confirm 99360 is free in the effective dialplan, both AGIs work, and the campaign is approved for non-customer testing. Create one inactive Remote Agent row with start user 2026, five lines, extension 99360, server 138.201.201.244, group NONE, On-Hook N, and ring time 15. Enable only approved local SIP profiles with their actual campaign scripts for the controlled test.

For rollback, disable the new carrier and Remote Agent, remove only the new Cloud Firewall SIP and RTP rules, then stop and disable the dedicated VPS relay before its firewall service. On Shahvex, stop and disable the two dedicated SIP user units. Keep WireGuard and both AudioSocket integrations running.

## Verified internal test

Both WireGuard directions passed ICMP at about 148 ms. The relay qualified the local SIP contact and returned 200 to internal OPTIONS. A synthetic caller reached real Parakeet, Groq and Lauren synthesis through both SIP legs. The conversation produced three caller turns, four AI turns and three successful Groq requests, and history matched all three synthetic lead fields. Caller BYE finalized the first call. A repeat call produced an AI-initiated BYE and returned the reservation to READY. These calls used a temporary internal pilot profile with test-only speech thresholds.

Five signed admissions on the shared destination obtained distinct reservations. A duplicate received 409 and the sixth distinct call received 503. Signed release, reuse and abandoned-reservation expiry passed. The pool check started no concurrent media or inference. All profiles were restored to disabled after testing. Public WAN SIP and RTP and the VICIdial Remote Agent campaign test remain pending source verification and activation.

## Controlled human pilot after carrier creation

Carrier `SHAHVEXSIP` and Remote Agent record `20` were reported created inactive. Record 20 currently points to campaign 201. Keep it inactive until Qaiser has assigned the new record to an approved isolated test campaign with customer dialing disabled. A dedicated internal route that dials 99360 can test carrier and audio behavior before the Remote Agent lifecycle test. Use a consenting participant and synthetic lead fields.

1. Ask the VICIdial administrator to run the read-only commands below on the actual `ahleads` Asterisk instance. Substitute the test campaign's Remote Agent dialing context. Confirm that the carrier configuration can be applied without disturbing the existing integrations.

   ```sh
   asterisk -rx 'dialplan show 99360@ACTUAL_REMOTE_AGENT_CONTEXT'
   asterisk -rx 'dialplan show from-shahvex-sip'
   asterisk -rx 'core show application SIPAddHeader'
   asterisk -rx 'core show settings' | grep -i 'AGI'
   ss -ltn '( sport = :4577 )'
   ```

   Check that the installed `agi-set_variables.agi` in the configured AGI directory is executable by Asterisk. Confirm the local FastAGI listener on port 4577 serves `call_log`, and verify the three lead variables during a synthetic test. The effective inbound context must reject calls and include no outbound routes.

2. While record 20 is still inactive and all SIP profiles are disabled, activate only the new carrier and confirm that `sip show peer shahvex-ai-agent` reports a responding peer. Use the relay monitor to confirm a delta in the source-filtered SIP packet counter. OPTIONS does not require an enabled AI profile. If the counter remains zero, check carrier load state, cloud firewall, and the actual signaling source before proceeding.
3. After the public signaling probe, populate only the `qaiser-sip-2026` profile in `.data/qaiser-sip-runtime/agents.json` with the approved test campaign ID and voice configuration. Set only that profile to enabled. Leave `speech` unset for the normal thresholds. Restart only `shahvex-qaiser-sip-backend.service` and confirm slot `9030` is READY while slots `9031–9034` remain disabled.
4. With record 20 assigned to the approved test campaign, use an internal 99360 route or enable only the new Remote Agent row for the test window. Keep customer dialing disabled. Check Qaiser-side and VPS RTP packet counters during the call, the agent greeting and a novel Groq reply, interruption during playback, and hangup and cleanup. On the repeat call, check a fresh SIP dialog and AI-requested BYE. Verify the slot returns to READY without forced cleanup. Complete the one-person pilot before enabling the remaining four profiles.
5. Re-disable the new row and the local pilot profile at the end of the test window unless continued testing was approved.

Run the redacted monitor locally from the repository root:

```sh
watch -n 3 ./qaiser-gateway/pilot-monitor.sh
```

The monitor shows source-filtered public SIP and RTP counters, per-channel RTP statistics, the local reservation state and a summary of the latest SIP call. It omits metadata values, transcripts and recordings. Compare counters before and during the controlled test. Keep SIP protocol tracing off when real metadata is present.

### First human call checklist

Public qualification was verified in a 180-second capture. Qaiser sent three OPTIONS requests from `138.201.201.244:5060` and the VPS sent three SIP 200 replies. Leave the new carrier active for qualification.

The [draft pilot profile](../human-pilot-profile.draft.json) is for review and remains outside the live inventory. Approve or replace its script and FAQs, and use the approved test campaign or internal route ID. Confirm recording consent before enabling recording. Merge the approved profile into the existing 2026 entry only after Qaiser's route checks and participant confirmation. Leave the other entries disabled and keep the inventory's `speech` override absent. Enable SIP-scoped decision logging with `SHAHVEX_SIP_SPEECH_DIAGNOSTICS=1` in the dedicated runtime `worker.env` when preparing the profile. This flag logs recognition decisions without changing the detection thresholds.

Use two terminals from the repository root during the pilot:

```sh
watch -n 3 ./qaiser-gateway/pilot-monitor.sh
```

```sh
journalctl --user -f -n 0 -o cat -u shahvex-qaiser-sip-backend.service |
  grep --line-buffered -E '^(SIP speech decision|SIP voice worker|SIP voice session start failed)|^[[:space:]]+stage: .(stt-completed|llm-first-token|tts-request-started|first-audible-pcm).'
```

Use speech decisions and caller turns as STT evidence. Use a successful Groq request counter on a novel question as LLM evidence. Use synthesized PCM and audible RTP as TTS evidence. Fixed greetings or FAQs may play without a Groq request. Treat the monitor's most recent history entry as pilot evidence only after its start time matches the call window.

For the first call, confirm consent and recording before dialing. Hear the greeting, ask an approved FAQ and a novel question, and interrupt an audible reply. End that call from the caller side. On a second short call by the same participant, ask the AI to hang up and verify a peer BYE. After each call check zero channels, `9030` back to READY, finalized transcript and recording, and all other slots disabled. Use synthetic lead values. Inspect transcript and audio only in the dedicated private runtime and disable the pilot profile after the test window.

For campaign 204, keep Auto Dial Level at 0, list 20301 inactive, and record 20 inactive until explicit authorization. Have Qaiser identify the supported single-call originate and bridge path on that installation. A normal VICIdial manual dial originates a leg for the logged-in agent. Verify separately how the answered consenting participant will be bridged into 99360, and use only that confirmed path for the pilot. Keep the participant's number out of the hopper and use synthetic lead metadata.

If the administrative public IPv4 changes, the redacted monitor can use the existing WireGuard path without changing the firewall:

```sh
SIP_MONITOR_VIA_WIREGUARD=1 watch -n 3 ./qaiser-gateway/pilot-monitor.sh
```

### Signaling and latency evidence

Use this read-only signaling view during the agreed pilot window. It prints only timestamps, call methods and response codes.

```sh
ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o HostKeyAlias=178.104.91.190 \
  -i ~/.ssh/shahvex_vps root@10.77.0.1 \
  'timeout 120 tcpdump -nn -tttt -l -i eth0 -s 144 "udp port 15060 and host 138.201.201.244"' |
  awk '/SIP: INVITE/{print $1,$2,"SIP INVITE";fflush()}
       /SIP: BYE/{print $1,$2,"SIP BYE";fflush()}
       /SIP: SIP\/2.0/{if(match($0,/SIP\/2\.0 [1-6][0-9][0-9]/)){print $1,$2,substr($0,RSTART,RLENGTH);fflush()}}'
```

Compare the relay's per-channel receive and transmit packet counters while the caller and agent take turns. Check the speech decision, the increase in successful Groq requests on a novel question, and the first audible PCM stage. Compare journal timestamps from an accepted speech decision to first audible PCM as a server-side response estimate. Measure mouth-to-ear latency separately from the participant's audio. Finish by checking BYE, a finalized call summary, zero active channels, and 9030 READY. Recording remains off.

The standard VICIdial Remote Agent worker only makes active records available for campaign routing. Record 20 is required if the operator intends VICIdial to select 2026 as a Remote Agent. A hosting-admin-confirmed direct bridge to the loaded extension 99360 can run with record 20 inactive. The normal Manual Dial action alone does not establish either bridge. Obtain the actual operator transfer destination or the hosting administrator's single-call procedure before dialing.

### Consenting diagnostic follow-up

The dedicated recorder saves a single private stereo 8 kHz PCM16 WAV under
`.data/qaiser-sip-runtime/bridge/recordings/<recordingId>.wav`. Caller audio is
left and AI playback is right. After hangup, run
`python3 qaiser-gateway/export-recording.py <combined.wav>` to write
`<recordingId>.caller.wav` and `<recordingId>.ai.wav` alongside the original.
Get recording consent before dialing. The history JSON contains the recording ID.

During the agreed test, save successive per-channel RTP snapshots from the
existing monitor with timestamps. Take an initial snapshot before speech and
another while the call is still up. The relay's channel counters disappear at
hangup. Compare receive and transmit counters for both SIP legs. The firewall
counter alone measures cumulative inbound packets. In the dedicated backend
journal, correlate `SIP speech decision`, `SIP playback complete`, and
`SIP AudioSocket totals` with the turn timings. Playback completion confirms
the bridge drained its queue, and per-leg RTP plus participant feedback confirm
whether it reached the caller. After hangup, confirm 9030 returns to READY and
the other four slots remain disabled.
