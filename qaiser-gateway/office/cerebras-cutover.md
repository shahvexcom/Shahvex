> **Historical migration notes.** The host addresses, routes, models and activation steps below describe earlier deployments. For current Office checks use [Office relay and test state](office-live.md). Keep rollback material separate from live deployment.

# Office SIP Cerebras migration

The candidate uses **Cerebras `qwen-3.8-27b`**, the Office SIP destination **9040**, Parakeet and Lauren/CosyVoice at **1.10×** with **+3 dB** playback gain. The staged registry has 40 disabled reservations and a one-call Office worker. The registry, dashboard and admission credential are private to Office. Qaiser keeps destination **9030**, its own worker and its own reservations.

## Inventory and reservations

PostgreSQL readback found 40 undeleted Office assignments with matching saved AudioSocket routes. One deleted profile still had an assignment and had no direct route. No orphan direct routes were found. The existing Office SQLite registry contained ten overlapping SIP Groq registrations. It had 78601 enabled and 78602–78610 disabled. PostgreSQL returned no verified dynamic Office SIP routes at the time of the read. The enabled SQLite entry alone establishes configuration, and current native admission still requires readback.

The private inventory file at `.data/office-sip-cerebras-inventory.json` records all 40 internal IDs, names, Remote Agent IDs, campaigns and proposed reservations. The source snapshot in `.data/office-sip-cerebras-candidate/source-snapshot.json` holds the saved script, assignment, route and pool configuration used for staging. The candidate uses each existing agent ID and the active campaign assignment. Prior photos, call records, recordings and transcripts stay attached to those IDs.

| Remote Agent users | Saved AudioSocket transport | Proposed SIP reservations |
| --- | --- | --- |
| 78601–78610 | Ollama, extensions 3531–3540 | 9040–9049 |
| 78611–78620 | Ollama, extensions 3541–3550 | 9100–9109 |
| 78621–78640 | Groq, extensions 3551–3570 | 9110–9129 |

The current assignments are FECPL for 78601, 78613, 78615, 78617, 78619 and 78620. The other 34 are assigned to DIALER. Campaign changes require a corresponding verified native route for that agent and campaign. The runtime resolves the current assignment during admission and pins its exact script for the call.

## Native Office routing

1. Re-read the carrier and every relevant Remote Agent record on the native Office Admin Panel. The latest authenticated request timed out. Earlier readback placed 78601 on Asterisk server `88.99.61.238`, with one line, FECPL, 99370, group NONE and status INACTIVE. It placed the inactive SHAHVEXSIP carrier on `136.243.171.57`. Verify the actual generated dialplan context, `VARserver_ip`, `chan_sip` and public SIP and RTP source addresses before moving or enabling the carrier.
2. Use the [Office peer](vicidial-peer.conf), [Office route](vicidial-dialplan.conf) and [native identity resolver](resolve-remote-agent.agi) on the verified Office instance. Route 99370 to `178.104.91.190:15060/UDP` and SIP destination 9040. Preserve call logging and the native call identifier. Confirm that the resolver finds exactly one local assignment for the call, campaign and lead. Verify the actual `vicidial_live_agents` metadata with one authorized call before adopting the generalized resolver. The relay and backend reject missing or ambiguous identity. Use the [Office relay dialplan](relay-extensions.conf) and [gateway dialplan](gateway-extensions.conf). Keep the relay endpoint, signaling allowlist and RTP allowlist specific to verified Office egress.
3. Retain one native row per user for initial batches. Preserve each user's campaign, one-line count, existing approved on-hook settings and closer groups. Use 99370 and extension group NONE only after the replacement route is proven. Keep the test anchor 78601 on FECPL. For eventual consolidation, these are the maximum contiguous same-campaign ranges implied by the current assignments.

| Campaign | User ID Start | Maximum contiguous lines |
| --- | --- | ---: |
| FECPL | 78601 | 1 |
| DIALER | 78602 | 11 |
| FECPL | 78613 | 1 |
| DIALER | 78614 | 1 |
| FECPL | 78615 | 1 |
| DIALER | 78616 | 1 |
| FECPL | 78617 | 1 |
| DIALER | 78618 | 1 |
| FECPL | 78619 | 2 |
| DIALER | 78621 | 20 |

Use smaller ranges when native line limits, on-hook settings, closer groups or approved concurrency differ. Confirm numeric expansion, that each anchor's end user is correct, and that no range overlaps another row. Export the exact old Remote Agent records first. In the approved change window, retire only verified overlapping Remote Agent **rows** as needed. Keep all VICIdial user accounts.

## Single consenting pilot

1. Install a dedicated Office Cerebras key in `SHAHVEX_OFFICE_CEREBRAS_API_KEY` in a mode-0600 server-side worker environment. Use [the environment example](office-sip.env.example) and the candidate manifest, registry and keys under `.data/office-sip-cerebras-candidate`. The existing Office-authorized key used for synthetic tests is also assigned outside Office. The candidate environment therefore still needs a dedicated production key.
2. Export the native carrier and Remote Agent settings, exact legacy direct route, queue state, current definitions and SIP registry. Keep the existing Office runtime directory and historical media available. With the agent idle and exact legacy admissions closed, preserve the prior SIP history and recordings in the candidate runtime before switching the historical view. Use additive copies and preserve the original files.
3. Verify FECPL and the 78601 route on VICIdial. Use the existing consenting pilot list 1077 and verify the exact lead. After verification and operator approval, record the Office identity in `sip_verified_campaign_routes` using the existing agent and campaign IDs, Office connection ID, destination 9040, Remote Agent 78601 and reservation 9040. Use an evidence entry beginning with `office-sip-cerebras:cutover:` and reference the scoped verification record. Keep the native row inactive while writing the route and use an assignment lock for the pilot if appropriate. Ensure the existing FECPL assignment agrees with both application assignment tables.
4. Use [the Office binding utility](cerebras-binding-control.cjs) with the private candidate environment. Run `prepare <existing-agent-id> <operator-id>` to enable that reservation behind its drain. The utility checks both assignment tables, route evidence, database activity and the reservation lease before changing the record. Use [arm-pilot.cjs](arm-pilot.cjs) for the consenting lead. Once all service and routing changes are approved, open only that exact reservation with `open <existing-agent-id> <operator-id>`. Leave pilot mode enabled. The backend independently validates the one-use permit and exact native INCALL lead. The operator places the consenting test call.
5. Verify native PCMU media, Parakeet and Lauren, response timing, script independence, interruption on ending, the actual native transfer after its announcement, recording, consent-gated Live Listen, End Call, historical playback and exact lease cleanup. Configure the approved native handoff manifest with the FECPL in-group and `pilotTransferApproved: true` before testing transfer. For later campaigns the Office worker accepts a separate verified handoff entry for each campaign.
6. After pilot acceptance, stage small batches. Verify every route and drain and snapshot the corresponding legacy binding before opening its replacement. Use the VoIP campaign controls for assignment, script editing and intake state. Keep the Office capacity at one until audio and AI capacity are measured. Expand native concurrency only with matching runtime and quota validation. Confirm native DNC handling separately if required by the campaign.

## Activation and rollback

SIP admission and media use dedicated local ports TCP 19161 and 19160. Activation requires the website release, the additive schema migrations, the dedicated `shahvex-office-sip-backend.service`, the Office carrier and AGI on the verified dialer Asterisk server, the Office-only relay and allowlist changes on `shahvex-sip-relay.service` / `shahvex-sip-relay-firewall.service`, and the scoped Office gateway dialplan and AGI in `shahvex-pbx.service`. Use the website's existing SIP assignment and Office dashboard configuration with the candidate dashboard key. Obtain approval before touching production services. Prefer scoped configuration reloads, scheduled with the service owners. The Qaiser runtime and shared AI services require no restart.

For rollback, drain the exact Office candidate binding, mark the changed native row inactive and wait for exact-session completion, recording finalization and lease release. Revoke its verified SIP route to restore the AudioSocket dashboard listing. Restore the scoped native Remote Agent row or reduce a consolidated range before restoring former rows. Restore the prior application route, assignment and queue readiness from the snapshots. Verify the original route before resuming legacy intake. Keep history from both runtimes.

## Provider evidence and limits

The authorized synthetic comparison returned the script's support code, transfer announcement, hangup action and warm delivery for both providers over three turns. Cerebras structured completions took 949 / 540 / 560 ms. Groq took 486 / 416 / 478 ms on the same synthetic script. Cerebras text streaming delivered its first delta in 482 ms and completed in 488 ms. Strict JSON schema streaming independently completed at 1,419 ms with a valid hangup result and 242 input / 28 output tokens. No model proposal initiated a native action.

The final Office streaming adapter received the full 200,000-character synthetic script twice and followed the instruction placed at the end both times. The requests took 2,863 and 4,227 ms. Both used 34,461 input and 30 output tokens. Cerebras reported 33,792 cached tokens on the second request. Real calls use a stable session cache key and keep the complete mandatory instructions. Only an explicitly optional reference appendix is retrieved selectively. Cerebras enforces the actual context token limit. Scripts that exceed it must be revised while preserving their mandatory instructions.

Worker budgets use the reported 450 RPM, 648,000 RPD, 750,000 total TPM, 1.08 billion total TPD, 150,000 uncached TPM and 216 million uncached TPD. The single Office worker admits four simultaneous provider requests with a queue of twelve and a 12-second request deadline. It honors Retry-After and does not automatically replay a turn. The effective quota was not load-tested against the account and HTTP 429 handling was verified locally. Production remains at one active call. Reservation numbers allow 110 distinct Office identities and do not imply 110 concurrent calls. [Cerebras chat completions](https://inference-docs.cerebras.ai/api-reference/chat-completions) · [Structured outputs](https://inference-docs.cerebras.ai/capabilities/structured-outputs) · [Prompt caching](https://inference-docs.cerebras.ai/capabilities/prompt-caching) · [Rate limits](https://inference-docs.cerebras.ai/support/rate-limits)
