> **Historical migration notes.** The host addresses, routes, models and activation steps below describe earlier deployments. For current Office checks use [Office relay and test state](office-live.md). Keep rollback material separate from live deployment.

# Office FECPL SIP Groq migration

## Verified application records

Office VICIDIAL connection `20e610c4-2df2-411c-8405-bcf23baebf05` owns **OUTBOUND FE CPL**, external ID `FECPL`, synchronized campaign ID `ae2c59ce-a52e-44e5-b164-457aa9ab1e45`. The source campaign currently recorded for the ten target profiles is `DIALER`. The saved legacy provider is Ollama. The Office AudioSocket Groq roster beginning at 78621 is outside this migration. [Original agent identities and exact reservations](inventory.json).

| VICIdial user | Existing profile | Legacy extension | Office SIP reservation |
| --- | --- | --- | --- |
| 78601 | Zulekha mayi | 3531 | 9040 |
| 78602 | Lauren | 3532 | 9041 |
| 78603 | Ayesha | 3533 | 9042 |
| 78604 | Sarah | 3534 | 9043 |
| 78605 | Emily | 3535 | 9044 |
| 78606 | Sophia | 3536 | 9045 |
| 78607 | Amelia | 3537 | 9046 |
| 78608 | Hannah | 3538 | 9047 |
| 78609 | Grace | 3539 | 9048 |
| 78610 | Chloe | 3540 | 9049 |

Office’s shared destination is **9040**. Office dials **99370** locally. Qaiser retains destination **9030**, its five reservations, and its existing campaign 204 configuration.

## Identify the Office Asterisk host

Native Admin Panel readback confirms **SHAHVEXSIP → 136.243.171.57, SIP, Active N** and both addresses listed separately as active Asterisk servers. The target Remote Agent rows use **88.99.61.238**. Native Admin Panel readback shows 78601 on 88.99.61.238, already set to 99370/FECPL and inactive. The 78601 row has one line and extension group NONE. The list shows 78602–78610 inactive on their legacy extensions and 78621 active. Neither server field certifies the SIP or RTP egress address.

On both servers, the dialer administrator should verify the installed Asterisk channel driver, `VARserver_ip` from the local astguiclient configuration, the VICIdial server record, and the server's generated carrier include for SHAHVEXSIP. Inspect `dialplan show 99370@<verified-native-context>` and the peer status on the intended origination host. Compare the actual host running the Remote Agent process and the live allocation records' `server_ip`. Stage the carrier and Remote Agent record on the verified host serving the authorized 99370 path. Record the public SIP and RTP source separately with a supervised isolated test and relay-side evidence. Record any NAT translation or distinct media host. Preserve the existing carrier’s inactive status until the cutover is approved.

## VICIdial Admin Panel

1. In **Admin → Carriers → SHAHVEXSIP**, leave **Active** at **N**. After confirming the server and `chan_sip` support, use [Account Entry](vicidial-peer.conf) and [Dialplan Entry](vicidial-dialplan.conf). Confirm that 99370 is free in the real generated context. The account uses peer `shahvex-office-sip`, host `178.104.91.190`, UDP `15060`, PCMU, anchored RTP and RFC 2833 DTMF. Install the empty `from-shahvex-office-reject` inbound context in the approved custom include. If the server uses PJSIP, adapt the peer and header operations before applying.
2. Install [resolve-remote-agent.agi](resolve-remote-agent.agi) on the verified dialer and give the Asterisk account execute access. The resolver reads the local VICIdial configuration and requires a single matching native allocation on the current server, using the exact caller code, lead, campaign, extension and Remote Agent group. Confirm the installed VICIdial version populates these fields before it runs 99370. If its profile uses a different call path, supply the authoritative allocated user from that native routing hook and reverify. The relay checks the campaign and Remote Agent headers. The gateway signs those values in its private AGI request. Missing, duplicate, out-of-range or mismatched identity is rejected. A busy user’s call cannot fall through to another Office profile.
3. In **Remote Agents → Show Remote Agents**, export or record all fields of 78601–78610, including original row IDs, server, extension/group, status, campaign, closer campaigns, on-hook fields and line count. Cross-check every record’s entire numeric start-to-end range on both servers. Protect 78621 and all unrelated rows. Verify the installed version allows ten lines and numerically increments starting user 78601 through 78610. Upstream Remote Agent code uses exactly this expansion, and inactive ranges can also affect cleanup. [VICIdial Remote Agent source](https://github.com/inktel/Vicidial/blob/master/bin/AST_VDremote_agents.pl).
4. For the one-line pilot, select **Modify** on the existing 78601 Remote Agent row and verify the already staged values. Use **User ID Start** to `78601`, **Number of Lines** to `1`, **Server IP** to the verified dialer host, **External Extension** to `99370`, **Extension Group** to `NONE`, **Campaign** to `FECPL`, and **Status** to `INACTIVE`. Preserve approved on-hook and campaign settings. Save and read back the row only in the approved change window. Leave 78602–78610 inactive and keep all ten user accounts.
5. After single-call route and capacity verification and explicit approval, retire only the nine overlapping **Remote Agent records** 78602–78610 using the installed Admin Panel’s scoped delete/remove action and exported snapshots. Retaining overlapping inactive rows can still interfere with the active range. Keep the 78601 anchor inactive while saving **Number of Lines = 10**. Verify its computed end user is 78610, the row is FECPL/99370, and unrelated rows including 78621 are unchanged. Open only verified scope under the approved schedule.

## Relay and firewall

Stage [Office relay endpoint](relay-pjsip.conf.example), [relay contexts](relay-extensions.conf), and [local gateway contexts](gateway-extensions.conf). The Office relay endpoint accepts only the verified Office source, accepts destination 9040 and relays on WireGuard to 10.77.0.2:15060. If Office and Qaiser share SIP egress, require a distinct authenticated endpoint or bind before activation. Keep Office control/media private on TCP 19161/19160 and use a separate admission key.

Keep the Office sets empty until source verification. Add only verified Office signaling sources to UDP 15060 and verified media sources to UDP 21000–22000 on the VPS. Preserve the Qaiser sets. Check the scoped relay table with `nft -c -f`; apply only with approval. [Firewall template](../vps/firewall.nft).

## Single-call pilot and cutover

1. Install the additive calling management and canonical script schemas. The 3,228-character saved FECPL source failed strict SIP validation because the required sections and explicit opening were not recognized. Review the original source in **VoIP → OUTBOUND FE CPL → Edit script** and explicitly publish the SIP-compatible revision. Approve any required formatting adjustment or active individual override. Inherited calls pin the actual FECPL publication. Existing calls retain their accepted revision. Retain the original AudioSocket settings and historical data.
2. Configure the private Office SIP backend with [one-call manifest](agents.example.json), [verified route manifest](route.example.json), a private SQLite registry, a canonical PostgreSQL connection, separate admission/dashboard keys, and the verified Lauren/Parakeet worker settings. Set `SHAHVEX_SIP_AGENTS`, `SHAHVEX_SIP_KEY`, `SHAHVEX_SIP_RUNTIME_REGISTRY`, `SHAHVEX_SIP_VERIFIED_ROUTE`, `SHAHVEX_CANONICAL_SCRIPT_DATABASE_URL`, and the website’s `SHAHVEX_OFFICE_SIP_DASHBOARD_KEY_FILE`. Register the ten slots with admissions disabled. Test with 78601 only.
3. Pause the selected legacy queue and verify no active call in VICIdial, the database, or the bridge. For the verified agent, back up native settings, the exact direct-audio route, assignment, queue row and state. Supply a private route JSON with `id`, `connection`, `campaign`, `integration: "sip-groq"`, `extension: "9040"`, `remote`, `reservation`, independently verified `verified: true`, and approved `scriptMode`. Run `node qaiser-gateway/office/stage-binding.cjs <route.json> <new-private-backup.json> <actor>`. This stages one disabled binding.
4. With approval, run `node qaiser-gateway/office/binding-control.cjs assign-fecpl <route.json>` to move the existing application campaign assignment while keeping both admission paths closed. Verify the replacement route, set the approved native pilot row, then use `enable <route.json> <actor> <revision>` and `open <route.json>` on the same utility. Verify media, assigned greeting and FAQ, disclosure and opt-out actions, live monitoring, recording when consented, hangup and lease release. Verify native DNC synchronization independently if FECPL requires it.
5. After acceptance and approval, remove only the selected agent’s verified old `directAudioLines` entry and its unused dedicated AudioSocket runtime reservation from the Office configuration. Retain the snapshot. Guard the change by the exact Office connection, agent ID, Remote Agent ID, and previous extension, under the same connection lock. Review the resulting diff to ensure 78621 and all other entries are retained. Complete the same procedure per approved identity. Keep Office at one call until capacity is measured.

## Rollback and production services

Drain SIP, set the changed Remote Agent record inactive, and wait for the exact active call and lease to end. Disable the SIP binding. Restore the previous local campaign assignment, queue row and readiness, legacy line route and reservation, and native Remote Agent row from the snapshots. If consolidation occurred, reduce the shared range before restoring the nine former records. Validate the restored AudioSocket route before resuming intake. Retain all call records and SIP audit data.

Activation requires the website release, additive schemas, the new dedicated Office backend, the Office carrier/dialplan reload, relay and gateway SIP configuration reloads, and the restricted firewall change. Plan any actual SIP restart with its owner. The Qaiser SIP backend, Qaiser AudioSocket integration and shared AI services require no restart for this candidate.
