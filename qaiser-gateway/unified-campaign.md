# Unified SIP campaign configuration

The backend opt-in is `SHAHVEX_SIP_UNIFIED_CAMPAIGNS=1`. It reads the approved website campaign by verified connection UUID and external campaign ID. Both the connection and campaign must be enabled, and campaign intake must be RUNNING. The runtime pins the effective instructions and controls at admission. Later edits apply to subsequent admissions.

The isolated Office pilot continues to use its explicitly authorized revision and one-call gate. Outside pilot mode, an authorized registry override takes precedence over the campaign text. Website campaign controls still apply to an override. Otherwise, the runtime uses the saved campaign and its reviewed sections. Unspecified timeouts use the existing profile defaults. The SIP worker uses the campaign duration in seconds. The gateway does not impose a separate duration limit.

The source limit is 200,000 Unicode characters. The SIP prompt has a separate mandatory-content budget. Use explicit optional reference sections for supported lookup. Missing openings, missing disclosures, and oversized mandatory instructions block execution and require review. The SIP transport must authorize external actions before the worker can execute them.

## Dynamic SIP assignment cutover

The opt-in assignment path uses `SHAHVEX_SIP_DYNAMIC_ASSIGNMENTS=1` on the website and the participating SIP backend, alongside the unified publication flag on the backend. Run migration 035 after backing up the database. The migration creates route verification and call lease tables and does not alter campaign assignments or profile enablement.

Use the existing Agents page to create an approved identity. Verify the exact connection, destination, Remote Agent identity, reservation, and campaign end to end before registering a route. With the corresponding backend's runtime environment loaded, run `node qaiser-gateway/provision-campaign-route.cjs <qaiser-sip|office-sip> <private-verification.json>`. The JSON includes `agentId`, the internal `campaignId`, `remote`, `reservation`, and an `evidence` reference. For an unused reservation provide the approved `session` and `budget` as well. New reservations start disabled. Provisioning retains each existing agent's transport, status, and historical identity. Record pilot routes as assignment-locked and defer the Office runtime cutover until pilot completion.

Backfill verified routes for the current assignments before enabling the flags. Validate trusted campaign and Remote Agent headers through the carrier, relay, and local gateway for each approved route. The Qaiser repository templates forward these headers, but the live path still requires separately coordinated deployment and external dialer verification. The current Office carrier and relay restrict FECPL and require separate verification for any additional campaign.

A website assignment updates both campaign records in one PostgreSQL transaction. A row lock and a persistent call lease serialize assignment with admission. A failed or ambiguous lease cleanup blocks new assignment until an operator confirms the matching SQLite call and telephony channel are closed. A SQLite reservation continues to own the transport identity. The effective campaign is read from the verified database binding on each admission and profile refresh. No service restart is needed for later assignment edits once the cutover is active.

## Plain scripts and per-profile Groq keys

The dedicated unified SIP path accepts ordinary text. It sends the assigned publication to the existing Groq structured-response worker and leaves exact wording to the script. The ordinary path bypasses legacy demo prompts, fixed FAQ shortcuts, and campaign-specific progression. Platform safeguards and transport action checks remain in effect. SIP transfer requires a separately authorized transport implementation.

The optional extraction can reduce a large prompt by indexing complete FAQ pairs. The approved execution context retains the other sections and unclassified text. The stored source is unchanged. The request cap defaults to 16,000 bytes and can be set with `SHAHVEX_SIP_MANDATORY_BYTES` between 16,000 and 48,000 bytes after verifying actual provider throughput. The Qaiser 204 source currently prepares to about 35 KB with 382 indexed examples. Its existing credential's 8,000 tokens/minute could not sustain two consecutive turns.

Migration 036 adds independent SIP credential assignments using existing encrypted `ai_credentials` vault records. Ready Agents → SIP → Assign SIP Groq keys accepts a saved or new vault key per runtime identity. `SHAHVEX_SIP_AGENT_GROQ_KEYS=1` enables the dedicated backend lookup at call admission. Supply the existing vault encryption key through the backend's private service environment. The key is pinned to the call. Missing assignments fail closed on that backend; there is no shared key fallback in vault mode.

Activate only the idle participating dedicated backend after verifying assignment, provider quota, script publication, and native intake. Keep the Office pilot's explicit permit and publication until its controlled prerequisites are met.

## Qaiser native SIP handoff

The dedicated SIP candidate can submit the existing VICIdial in-group transfer after the approved announcement finishes playing. It requires current customer consent and a native status row matching the campaign, Remote Agent user, lead ID, and exact native call ID from the authenticated SIP leg. An accepted submission detaches AI media. An ambiguous response is never retried automatically or reported as a connected human.

The live Qaiser carrier needs to emit the verified native VICIdial caller ID as `X-VICIdial-Native-Call-Id`, alongside the actual campaign. Production dynamic assignments also require the actual Remote Agent identity header. The legacy single-slot pilot may use its assigned profile only as a lookup candidate; the live caller ID, lead, campaign and agent still have to match before sending a transfer. The SIP dialog Call-ID is a different identifier. Verify the carrier variable against `agent_status` during a single approved consenting test. The repository relay and local gateway templates forward these headers. Their live sections require separate rollout. Before enabling, verify the campaign’s configured in-group accepts transfers. Queue submission does not wait for an individual agent to become ready. Keep the Office pilot outside this route.

Set `SHAHVEX_SIP_NATIVE_HANDOFF_ROUTE` in the dedicated Qaiser worker to a private JSON file with verified `connection`, `campaign`, `host`, `inGroup`, `evidence`, and `verified: true`. This requires the unified script runtime and the existing vault encryption secret. Restart only the idle dedicated Qaiser SIP backend after the carrier and relay are verified. The legacy AudioSocket handoff code does not change.

## Qaiser 204 expanded roster

The [roster](qaiser-204-roster.json) contains 2001–2010 and 2026–2030. Use the five existing Qaiser reservations 9030–9034 and the ten new internal reservations 9050–9059. The external SIP destination remains 9030. The Office pool keeps 9040–9049. A configured reservation is not a concurrency authorization.

The Qaiser expansion requires `expandedReservations: true` in the dedicated worker config, `SHAHVEX_SIP_QAISER_EXPANDED=1` when provisioning, and an explicit 15-entry Qaiser limit in `SHAHVEX_SIP_POOLS`. Keep the current proven concurrency setting until capacity is verified. The exact Remote Agent header is mandatory for the expanded route. The legacy one-slot lookup fallback does not apply to this roster.

For 2001–2010, reuse the existing Shahvex agent IDs and key assignments by reference. Verify the SIP pilot and native handoff before draining campaign 201. At cutover pause only those Remote Agents, verify idle calls and legacy readiness off, and commit each verified SIP assignment before enabling admission. Preserve the former AudioSocket routes for rollback. Agents 2021–2025 are outside this cutover. Retain the existing assignments and profiles for 2026–2030 until the expanded route is approved.

## Cerebras key vault

The website’s SIP Cerebras panel can assign one encrypted key to multiple profiles or up to ten ordered keys per profile. Append retains existing priorities. Replace writes the selected order. A verified Qaiser SIP worker with `SHAHVEX_SIP_TEXT_PROVIDER=cerebras` and `SHAHVEX_SIP_CEREBRAS_VAULT=1` reads the first usable key at admission, then pins it to that call. The vault does not rotate requests across keys on provider rate limits. Setting up the vault and adding a credential do not activate a worker or change existing Groq assignments.

## Office 9040 native handoff

The Office pilot carrier template is [vicidial-pilot-dialplan.conf](office/vicidial-pilot-dialplan.conf). It adds the native call-ID header while retaining the one-line FECPL / 78601 / list 1077 guards. The multi-line template requires verified dynamic Remote Agent identity and is not the pilot template.

The Office human destination is the campaign's saved `FEVER` in-group. The dedicated Office backend now accepts a verified native handoff route through its existing `SHAHVEX_SIP_NATIVE_HANDOFF_ROUTE` setting. The verified file must match the Office connection, FECPL, its configured in-group, and the Office dialer host. With the office pilot enabled, an authorized pilot permit and explicit `pilotTransferApproved: true` are also required. The call still needs its exact native ID, current INCALL identity, and valid customer consent. An in-group submission does not wait for an individual human's READY status.
