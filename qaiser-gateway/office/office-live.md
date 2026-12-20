# Office relay and test state

Last audited 18 December 2026 PKT. Re-read live settings before deployment. This file records Office-specific deployment values. The other dialers have independent configuration.

## Safe baseline

BOTS is MANUAL at level 0. The automatic prefix is 9, the manual prefix is 23, the limit is 4, and both DNC checks are on. Both test lists 55001 and 55002 are inactive. Remote Agent 78601 is inactive with one line. Keep intake stopped and all slots disabled. Do not clear counters, reset leads or install a permit during diagnostics.

## Participant and agent routes

The Office server ns1 at 88.99.105.91 handles initial outbound origination in default. SRWS uses 45.132.15.162 port 5060. Prefix 9 selects 000 and prefix 23 selects 111 with an external caller-ID lookup. Neither branch explicitly calls Shahvex. The saved campaign routing extension is 8369. Obtain the loaded dialplan from hosting to verify actual execution.

Office SHAHVEXSIP is assigned to ns1. The [peer](vicidial-peer.conf) and [dialplan](vicidial-dialplan.conf) match the audited Admin forms. The Remote Agent handoff uses 99370, resolve-remote-agent.agi and destination 9040. The public Hostinger address is 187.7.74.175 UDP 15060. Restrict SIP and UDP 21000–22000 to verified sources. The Linux allowlist is 88.99.105.91/32. Verify the separate cloud rules in hPanel. No live Office RTP has been observed during the audit.

## Local runtime

Run qaiser-gateway/pilot-monitor.sh from the project root. The default relay is Hostinger. SIP_RELAY=hetzner selects the rollback relay. WireGuard wg-hostinger joins 10.78.0.1 and 10.78.0.2. The user unit shahvex-hostinger-sip wants and starts after shahvex-office-sip-backend. The Office AGI and Silero file live in .data/office-sip-runtime. The worker binds loopback ports 19161 for control and 19160 for media. Use GET /status on 19161. The shared Parakeet and Pocket TTS services expose /health on 8766 and 8782. The configured text provider is Cerebras gpt-oss-120b. The qaiser-gateway code path and shared Lauren service name are retained for compatibility.

A healthy private SIP contact or OPTIONS response does not verify a participant call, authorized caller ID presentation, native INCALL resolution or two-way audio. Preserve the historical logs and require separate authorization for a live test.
