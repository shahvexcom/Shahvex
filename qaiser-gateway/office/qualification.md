> **Historical migration notes.** The host addresses, routes, models and activation steps below describe earlier deployments. For current Office checks use [Office relay and test state](office-live.md). Keep rollback material separate from live deployment.

# Office carrier qualification

Use **88.99.61.238 as the proposed carrier server**. It owns the inactive 78601 Remote Agent row with one line, extension 99370, group NONE and campaign FECPL. The inactive carrier is attached to 136.243.171.57, a separate server. VICIdial’s worker selects remote rows for its own server IP. Confirm extension 99370 placement on 88.99.61.238 before moving the carrier. The Office Admin Panel reports both hosts active on Asterisk 18.26.4-vici, with generated configuration enabled. The inactive carrier form currently has peer shahvex-ai-agent, relay 178.104.91.190:15060 and extension 99370 without a 9040 destination. These records do not establish public SIP or RTP egress. [VICIdial Remote Agent selection](https://github.com/inktel/Vicidial/blob/master/bin/AST_VDremote_agents.pl#L2877).

In **Admin → Carriers → SHAHVEXSIP**, preserve the carrier ID and protocol SIP. Leave Registration String and Globals String blank. Keep Active set to N until the agreed qualification window. Use the [Carrier Account Entry](vicidial-peer.conf) and [Carrier Dialplan Entry](vicidial-dialplan.conf). Install the [native identity resolver](resolve-remote-agent.agi) before testing SIP admission. The [migration runbook](README.md) covers the one-line record and later consolidation.

## Administrator evidence

On each host, run these read-only commands and provide only relevant entries. Verify the PHP server record, generated carrier context and active Asterisk dialplan all refer to the intended server. Confirm the native leg populates exactly one matching remote user for each authorized call. An empty or ambiguous match fails admission.

```sh
hostname
ip -4 route get 178.104.91.190
asterisk -rx 'core show version'
asterisk -rx 'module show like chan_sip.so'
asterisk -rx 'dialplan show 99370'
asterisk -rx 'sip show peer shahvex-office-sip'
grep -nE '^\[shahvex-office-sip\]|^exten[[:space:]]*=>[[:space:]]*99370([, /]|$)' \
  /etc/asterisk/extensions*.conf /etc/asterisk/sip*.conf
```

If the dialer uses PJSIP, inspect its endpoint and adapt the peer and header operations first. Keep remote agent 78601 inactive during OPTIONS qualification.

## VPS observation

During an agreed short window, the relay’s public interface can observe the Office carrier’s OPTIONS before firewall filtering. Leave the Office allowlists empty until verified. Ask the dialer administrator to enable only the peer for this observation and report the test timestamp. Correlate the actual packet source with the dialer trace.

```sh
timeout 60 tcpdump -nni eth0 -tt -l -s 96 \
  'udp dst host 178.104.91.190 and dst port 15060 and not src host 138.201.201.244'
```

Only the verified signaling source goes into the PJSIP identify match, endpoint ACL and `office_signaling` set. Verify RTP independently against the offered SDP and observed source during an authorized synthetic media test. The passive capture below does not place a call or alter the firewall.

```sh
timeout 60 tcpdump -nni eth0 -tt -l -s 48 \
  'udp dst host 178.104.91.190 and dst portrange 21000-22000 and not src host 138.201.201.244'
```

Only the actual confirmed RTP source goes into `office_media`. If Office and Qaiser share signaling egress, use a distinct authenticated peer or listener. Validate the [scoped firewall template](../vps/firewall.nft) with `nft -c -f` before an approved atomic rule change. Preserve existing Qaiser restrictions.

## Backend and database activation

1. Review with `node qaiser-gateway/office/install-schema.cjs --print`. After database approval, set the protected `SHAHVEX_CANONICAL_SCRIPT_DATABASE_URL` and run `node qaiser-gateway/office/install-schema.cjs --apply`. The migration adds nullable `execution_source` to immutable canonical versions. Earlier strict versions continue to use their original source.
2. Deploy the compatibility website release and use **VoIP → OUTBOUND FE CPL → Edit script → Prepare structured draft**. FECPL’s saved source has the eight qualification questions. Confirm the missing greeting, explicit disclosure, eligibility outcomes, opt-out rules and allowed handoff. Publishing preserves the exact source beside the approved execution. SIP leases pin the execution and revision. Use **Load synchronized source** to review updates made to the existing campaign source and prepare a new approved execution. AudioSocket keeps using the ordinary campaign source.
3. Install the [dedicated backend unit](shahvex-office-sip-backend.service.example) under your systemd user units and the [private environment file](office-sip.env.example) under the unit’s configured path. Use the one-call manifest, verified route JSON, private SQLite registry and separate 32-byte keys. When approved, run `systemctl --user daemon-reload` and `systemctl --user start shahvex-office-sip-backend.service`. The staged private directory is `.data/office-sip-runtime`, with ten disabled unverified declarations in `pending-bindings.json`. Keep those declarations pending until replaced with independently verified evidence. Configure the scoped relay, gateway and website dashboard paths using the runbook.
4. Use the runbook’s exact inventory, snapshot and `stage-binding.cjs` steps for each idle target. Once authorized, `binding-control.cjs assign-fecpl <route.json>` moves the application assignment. The website’s AudioSocket start path rejects scoped SIP assignments, and SIP checks that the legacy queue is idle before admission. Enable and open only 78601 after script and route approval. Keep nine disabled and leave the one-call cap and pilot mode in place. The backend admits only 78601 while pilot mode is active. Set `pilot: false` only after scope expansion and capacity verification.
5. If rollback is required, drain Office SIP, mark the manual pilot line inactive, and restore the captured application assignment, queue and legacy route. Verify AudioSocket in isolation before resuming intake. Stop only the Office SIP backend if required. Retain all script revisions and call history.

## Qaiser website rollback

The Qaiser correction with native intake display uses `.next-qaiser-campaign-204-native-intake`. For an approved website rollback, first verify both AudioSocket bridges and Qaiser SIP have no active or starting calls. Move only the website drop-in ending in `-website-qaiser-204-native-intake.conf` to the release backup directory, run `systemctl --user daemon-reload`, then `systemctl --user restart shahvex-website.service`. The preceding website drop-in selects `.next-qaiser-campaign-204-correction`, which retains the campaign-card correction and shows the website intake flag. The earlier release is `.next-unified-campaign-release`. The systemd unit allows up to 90 seconds for the previous website process to stop. Verify the site and Qaiser runtime after the restart.
