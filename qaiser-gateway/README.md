# Qaiser VICIdial SIP pilot

The [Hetzner deployment handoff](vps/README.md) supersedes the seven-agent and local public ingress instructions below. The deployed route is now one shared destination with five isolated reservations.
This package stages the preserved PJSIP pilot as an independent Asterisk instance with its own runtime and control socket. The gateway forwards internal media to its dedicated backend at TCP `127.0.0.1:19060`. Signed admission and release use HTTP at `127.0.0.1:19061`. The backend starts isolated instances of the existing production campaign bridge and voice worker. It uses the same Parakeet, Groq and TTS adapters with separate session reservations. Reservations clear on disconnect, signed release or expiry. Call history persists in the dedicated runtime. The design assumes one SIP dialog per customer call.

## Dedicated assignments

All identifiers are proposed pending availability checks on `ahleads`. The application inventory ships with all seven entries disabled.

| VICIdial user | External extension | PJSIP destination | Backend assignment |
| --- | --- | --- | --- |
| 2030 | 99360 | 9030 | qaiser-sip-2030 |
| 2031 | 99361 | 9031 | qaiser-sip-2031 |
| 2032 | 99362 | 9032 | qaiser-sip-2032 |
| 2033 | 99363 | 9033 | qaiser-sip-2033 |
| 2034 | 99364 | 9034 | qaiser-sip-2034 |
| 2035 | 99365 | 9035 | qaiser-sip-2035 |
| 2036 | 99366 | 9036 | qaiser-sip-2036 |

## VICIdial admin fields

| Carrier field | Value |
| --- | --- |
| Carrier ID | `SHAHVEXSIP` |
| Carrier Name | `Shahvex SIP AI Agents` |
| Protocol | `SIP` |
| Registration String | Empty for fixed-source IP authorization |
| Globals String | Empty |
| Account Entry | Paste [vicidial-account.conf](vicidial-account.conf) after replacing the ingress placeholder and confirming topology |
| Dialplan Entry | Paste [vicidial-dialplan.conf](vicidial-dialplan.conf) after collision and AGI checks |
| Active | N during preparation. Enable only for the authorized test window |
| Server IP, if required | `138.201.201.244`, corresponding to `ahleads` |
| Inbound context | Install [vicidial-inbound.conf](vicidial-inbound.conf) in a new, dedicated include loaded by the administrator |

For each new **VICIdial user**, use the user ID above, full name `Shahvex SIP AI Agent <user ID>`, the dedicated test-agent user group chosen by Qaiser's administrator, user level 1, and a unique privately provisioned password. Set Active to Y when the user is required by VICIdial to support a Remote Agent record. Keep the associated Remote Agent inactive. Grant no administrative privileges.

For each **Remote Agent**, set User Start to the corresponding user ID, Number of Lines to `1`, Server to `ahleads (138.201.201.244)`, External Extension to the matching `9936x`, Extension Group to `NONE`, Status to `INACTIVE`, Campaign to the designated non-customer test campaign, and Inbound Groups to none. Start with On-Hook Agent N and On-Hook Ring Time 15, and confirm these fields on the installed version. Activate only 2030 for the pilot. Change the campaign to 201 only after successful validation and administrative approval. Keep live calling inactive until expressly approved.

Before saving, check all seven users in both user tables/Remote Agent screens, exact and wildcard dialplan matches in the campaign's originating context, and the carrier ID and SIP peer name. Check for any old pilot route on 99361, including an inactive carrier entry, and resolve any collision with the administrator before proceeding. The repository's current VICIdial client uses `update_remote_agent` for existing rows. Creation permissions, account access, and the live Qaiser API's supported operations were not verified.

Confirm the installed driver and version, the listener at `127.0.0.1:4577`, the installed `agi-set_variables.agi`, and values of `lead_id`, `list_id`, and `phone_number` immediately before outbound SIP using a synthetic lead. The prepared route answers only when the dedicated gateway accepts a call. It neither pre-answers at VICIdial nor depends on `sip-silence`. Verify that behavior in the actual Remote Agent lifecycle. If the logger is unavailable, omit its line only after the admin confirms the supported logging path and renumber the first retained line to priority 1. If the variable AGI is unavailable, use verified inherited variables or leave absent metadata blank in the pilot. Add a Qaiser-specific lookup only after checking how the installed dialer identifies the customer call. Never derive missing values from a previous dialog.

## Prepare the isolated services

From the repository root, run these commands as the existing service user. Use an empty dedicated runtime directory on the first run. The script generates a private HMAC key and preserves its key, endpoint settings and assignments on rerun. The local files contain no production credentials.

```sh
runtime="$HOME/shahvex/qaiser-sip-runtime"
python3 qaiser-gateway/prepare.py "$runtime"
```

The SIP worker reads the existing worker's Groq fallback credential through its usual lookup. Set `SHAHVEX_GROQ_KEY_FILE` in the optional private `$runtime/worker.env` only if the deployment already uses a dedicated compatible key file. The worker calls the existing local Parakeet and TTS endpoints. Its session and bridge state, cache and capacity are separate, while inference services and provider rate limits may be shared. Confirm that production has capacity for the pilot before raising the concurrency cap.

In `$runtime/agents.json`, leave capacity at 1 and enable only `9030` for the first test. Set `campaignId` and supply the agent's approved production-format `session` with `name`, `voice`, `first`, `goal`, `task`, `instructions`, `script`, `knowledge`, `style` and `replyProvider: "groq"`. FAQ and objection handling come from that script and its knowledge fields. Optional per-agent fields include `recording`, `silenceSeconds`, `maxCallDurationSeconds` and `groqKeyFile`. The last field may reference an existing private env file containing that agent’s assigned `GROQ_API_KEY`. Keep credentials outside the normal profile JSON. Recording is disabled unless explicitly enabled. The existing strict-campaign worker selects Lauren for strict scripts, as it does for the AudioSocket agents.

Each agent may reserve one call at a time. The profile inventory ships disabled. The local service can report readiness and calls generate private JSON histories and optional WAV recordings. Production dashboard integration, native disposition and live transfer need a separate approved interface and remain unverified.

```sh
systemctl --user link "$runtime/shahvex-qaiser-sip.service" "$runtime/shahvex-qaiser-sip-backend.service"
systemctl --user start shahvex-qaiser-sip.service
systemctl --user status shahvex-qaiser-sip.service shahvex-qaiser-sip-backend.service
curl --fail http://127.0.0.1:19061/status
```

Metadata is read with `PJSIP_HEADER`, sent over loopback in a timestamped HMAC-signed request and validated before session creation. Lead and list IDs are decimal strings up to 12 digits. The phone field accepts 3–20 digits with an optional leading plus. Empty fields are omitted. The metadata is scoped to the session and stored in its private history. It is excluded from model prompts and operational logs. Keep SIP protocol tracing and AGI debug logging off when carrying real metadata.

## Ingress and remote verification

The route to `138.201.201.244` on this host selected `192.168.1.15` via `192.168.1.1`. Verify this remains the host's static address or DHCP reservation. The previous egress observation `182.183.122.206` is not a verified inbound endpoint. Confirm the router WAN address and compare it with measured egress. A private WAN address, an address in `100.64.0.0/10`, or an upstream mapping without an inbound rule requires the upstream operator or an alternate ingress path.

- **Local edge with reachable WAN IPv4.** Forward UDP 15060 and UDP 21000–22000 to the dedicated gateway. Apply source restrictions at the edge and host using the independently verified Qaiser signaling and media sources. Bind the PJSIP transport to the dedicated interface. On that transport set `local_net` to the actual LAN CIDR and `external_signaling_address` and `external_media_address` to the verified ingress address. Keep symmetric RTP, contact rewriting, and rport handling for the NAT test. Replace both PJSIP `permit` and `match` with the verified signaling source CIDR. The chan_sip template uses `nat=force_rport,comedia` for this topology. Verify the sender and SDP on Qaiser's actual runtime before retaining these settings.
- **No controllable public ingress.** Use a private routed link between Qaiser and Shahvex or an approved Linux SIP relay with a static public IPv4, UDP 15060 and UDP 21000–22000, per-source firewall controls, and an encrypted private route to the Shahvex gateway. The relay must handle signaling and RTP, including Contact/SDP rewriting, return routing and symmetric RTP. Scope relay-to-gateway ACLs to the relay's tunnel address and Qaiser-to-relay ACLs to confirmed sources. For a directly routed private peer with correct SIP/SDP addresses, confirm that chan_sip `nat=no` and the corresponding PJSIP transport without external address rewriting work. A relay must keep databases, engines, control and AudioSocket off its public interface. Procurement requires approval.

Test OPTIONS from the actual Qaiser signaling source, then check negotiated RTP in both directions. If the path shares a signaling source among unrelated tenants, use a dedicated private path or configure SIP digest on both ends before enabling the carrier. The shipped endpoint has only loopback authorization. Its caller metadata is independent of source authorization.

For the internal test campaign, verify the greeting, natural two-way speech, caller BYE, AI-requested end, zero sessions after each call, both systems returning to READY, and a second synthetic customer call on a fresh SIP dialog. If VICIdial keeps the same SIP leg across customers, stop activation until a trusted per-customer boundary is implemented. After the first agent passes, repeat with the other six and confirm concurrent media, reservations and metadata isolation. Do not force completion during cleanup tests.

## Rollback

Disable only the seven new Remote Agent rows and carrier `SHAHVEXSIP` first. Stop and disable the two new user services.

```sh
systemctl --user stop shahvex-qaiser-sip.service shahvex-qaiser-sip-backend.service
systemctl --user disable shahvex-qaiser-sip.service shahvex-qaiser-sip-backend.service
```

Remove only the SIP pilot's inbound context/include, public forwarding/firewall entries and any pilot relay route. Retain the isolated configuration and deployment inventory for audit. Both existing AudioSocket integrations and their routes are outside this rollback.

## Verification record

- A temporary loopback Asterisk 22.5.2 instance returned 200 to OPTIONS and to the authorized INVITE for 9030, 404 for an unmapped destination, and rejected an INVITE from a non-allowlisted source and calls to a disabled agent. It rejected each malformed metadata header when supplied individually and accepted a call with all three valid synthetic values.
- The SIP smoke test sent and received PCMU RTP, completed ACK and caller BYE, and observed 9030 return to READY and zero active Asterisk calls. The temporary listener then closed.
- The production-worker follow-up on 9030 used an isolated strict test campaign with synthetic caller audio. Parakeet recognized three caller turns, Groq returned three successful requests, and the production Lauren synthesizer sent spoken replies over PCMU RTP. The conversation answered a novel solar question and the scripted assessment-fee FAQ. Caller BYE finalized the transcript, duration, recording and matching synthetic lead metadata. The agent returned to READY.
- The successful synthetic conversation used temporary SIP-only thresholds for confidence, energy and minimum short-speech duration. The normal bridge confidence gate rejected the synthetic clips. The shipped inventory retains production defaults and needs an authorized human call at those thresholds.
- A separate spoken hangup test used an explicit strict-script hangup rule. The gateway sent SIP BYE, recorded the caller-request termination and returned the agent to READY. A repeat call to the same destination had established a fresh session.
- No customer calls or VICIdial writes were made. The live VICIdial lifecycle, source IP verification from Qaiser and remote signaling and media remain pending.

### Optional SIP speech and playback settings

The dedicated backend accepts a `media` object on an individual agent in its runtime `agents.json`. For an isolated pilot, use it only on `qaiser-sip-2026`.

```json
"media": {
  "adaptiveSpeech": true,
  "minimumConfidence": 0.15,
  "playbackGainDb": 3,
  "initialSpeechSeconds": 22
}
```

Adaptive speech requires `SHAHVEX_SIP_SILERO_MODEL` in the dedicated worker environment, pointing to a verified dual-rate Silero ONNX model. If the ONNX Runtime Node module is installed separately, set `SHAHVEX_SIP_ONNX_RUNTIME` to its absolute module path. If the model fails to load, low-confidence turns continue through the existing speech gates and the backend logs the failure.

The fallback runs after an ordinary confidence rejection while the agent is listening. It requires sufficient voiced audio at −24 dBFS or higher, independent Silero speech evidence and agreement from a second local Parakeet decode. The floor applies to both multiword decodes. When the first confirmation agrees on the words but falls below the floor, one more decode uses 150 ms of quiet padding instead of 250 ms. A conflicting decode is rejected without another attempt. Hello, yes, no and okay use the same evidence and repeat checks with a 180 ms minimum voiced duration. Multiword turns require 450 ms. Low-confidence multiword negations and call-ending requests stay on the original path. Playback overlap continues to use the original interruption rules.

The optional `initialSpeechSeconds` setting accepts 20–25 seconds and starts at opening playback completion. Pending speech and recognition defer the silence decision. Omit the setting to restore the original initial timer.

Playback gain is independent of speech acceptance and ranges from 0 to 6 dB. The backend limits the gain on high-peak PCM chunks before recording and AudioSocket delivery. Use `adaptiveSpeech: false` and `playbackGainDb: 0`, or remove `media`, to restore the default behavior. The dedicated backend reads these settings at startup.

### Groq Agents dashboard

The existing Groq Agents page has an AudioSocket view and a SIP view. SIP access is limited to approved super administrators because the five runtime profiles are not assigned to individual dashboard accounts. The website uses `/api/admin/groq-console/sip` for status, completed-call details, WAV playback and downloads, script selection, validated updates, and rollback.

The website and dedicated SIP backend must share a host (or an equivalent private deployment). Keep `dashboard.key` readable only by the service account. The website signs requests to the dedicated loopback listener with this separate key. Do not publish the listener or place its key in browser configuration. For installations with a different runtime directory, set the website's server-only `SHAHVEX_SIP_DASHBOARD_KEY_FILE`.

The dashboard links the five runtime IDs and does not create SQL agents, campaigns, or extra reservations. Saving a script from the campaign library copies that script into the SIP profile and retains its source ID. Reassign it explicitly to pick up later edits. SIP scripts need the existing strict headings and an explicit `Pitch: On connection, say only “…”` opening. Voice, STT and model choices are restricted to the verified Lauren, Parakeet and Groq model. Only profile 2026 can be enabled during this pilot.

Updates are blocked during a reservation and require the current configuration revision. Audit records and the previous profile are saved privately under `dashboard-revisions`. The runtime atomically replaces its configuration and uses the new profile on the next admission. Restoring a recording-enabled profile requires consent confirmation. For every manual test, confirm the participant's consent before dialing whenever recording is enabled. Historical calls without captured response timings show latency as unavailable.

The dashboard ships with the website build. Deploy it through the normal website release procedure. Loading the dashboard endpoint on an existing SIP backend requires only the dedicated SIP backend restart after creating the private dashboard key. No database migration is required.

### Ready Agents display identities

The controller's Ready Agents tab provides the existing voice operations and a separate display profile for each dedicated SIP ID. Display names and uploaded portraits are stored privately under `display-profiles`. They are never passed to the conversation worker. The existing SQL agent names are checked before saving. Replacement images require a super-admin, same-origin POST, permission confirmation, bounded decoding and WebP re-encoding.

The original 400 × 400 illustrations identify AI profiles and do not identify employees. The photographs are available under the [Unsplash License](https://unsplash.com/license).

- 2026 [Brooke Balentine](https://unsplash.com/photos/cdZcNIca4w0)
- 2027 [Troy Spoelma](https://unsplash.com/photos/3paKXHWzsDw)
- 2028 [Joecalih](https://unsplash.com/photos/1l6UeCc9P9o)
- 2029 [Philip White](https://unsplash.com/photos/QeF6ifnTpww)
- 2030 [Peyman Shojaei](https://unsplash.com/photos/kt1vsNHMTWc)

### Live call monitoring

Ready Agents opens on SIP for administrators with SIP access. Agent configuration lives under Agents. The SIP modal subscribes to an authenticated, call-scoped SSE snapshot. Reconnection replaces the snapshot with the latest ordered finalized transcript. The timer uses the runtime call start time. Current SIP recognition partials and worker phases are not exposed.

Live audio uses the existing bounded stereo PCM tap. The browser receives audio only. The super-admin must confirm monitoring consent, and the call must have active recording under the existing recording policy. Set recording for an approved participant in Agents. Never enable recording on a route that has not established consent or applicable notification. Existing AudioSocket recording and native termination continue through their existing interfaces.

SIP administrative hangup is bound to the authenticated call UUID, audited, and returns an accepted request while the dedicated media session closes. The dedicated dialplan hangs up after AudioSocket exits. Wait for the session to finalize and the slot to become READY. No change to either production AudioSocket deployment is required.

For a website rollback, first verify both AudioSocket bridges and the dedicated SIP runtime have no active or starting calls. Read the saved directory from `.data/qaiser-sip-runtime/ready-live-rollback-path`, restore its `website.conf` to the file named in `drop-in-path`, run `systemctl --user daemon-reload`, and restart only `shahvex-website.service`. Verify the controller and runtime status. The previous website build can use the updated SIP runtime, so a website rollback does not require restarting the voice backend. The saved `agents.json` is a reference snapshot and is not part of the website rollback.
