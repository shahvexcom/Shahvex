# Qaiser SIP remote pilot handoff

## Verified deployment state

On 2 December 2026, the Shahvex host used `enp5s0`, `192.168.1.15/24`, and gateway `192.168.1.1`. Two independent direct IPv4 lookups returned `182.183.108.209` as egress. The WAN address and inbound path are pending. Read-only NAT-PMP and UPnP discovery returned no router response. Privileged firewall readback was unavailable.

The dedicated user units are enabled and running from `.data/qaiser-sip-runtime/`. Asterisk listens on UDP `127.0.0.1:15060`. Its backend listens on TCP loopback ports `19060` and `19061`. All seven profiles are disabled. The local smoke test received OPTIONS 200 and rejected an unknown extension, an unlisted source and disabled agents. External OPTIONS and RTP require a verified route and an authorized Qaiser test origin.

The authenticated HTTPS Non-Agent API reported version/build `2.14-210 / 260925-1400`. It confirmed that user `2030` exists and reported users `2031–2036` absent. It does not confirm Remote Agent, dialplan or carrier availability. Ask Qaiser to verify whether 2030 is already the dedicated SIP user. Leave that record untouched until its purpose is confirmed. If it belongs to another workflow, use a separately approved free user ID and retain extension 99360 and destination 9030 if those routes are free. The official API documents user creation and updates to existing Remote Agents. Use the Admin panel for new Remote Agent rows. The user group, API write permission and test campaign ID still need confirmation.

## Router and host operator

1. In the admin console for `192.168.1.1`, open **Status → Internet/WAN** (or the equivalent) and read the active WAN IPv4. Compare it with a fresh address from two egress services. If the active WAN IPv4 is identical and public, proceed with a source-restricted forward. If the WAN reports `100.64.0.0/10`, check for ISP CGNAT. If it reports an RFC1918 or other non-public IPv4, or a different public IPv4, identify the upstream NAT and who administers it. Direct inbound forwarding requires a matching upstream forward at each controlled NAT layer or an ISP-provided reachable address.
2. Reserve `192.168.1.15` for this host. Have Qaiser confirm the outbound public signaling IP and every RTP source address for this test leg. `138.201.201.244` is the VICIdial server address and is a candidate source pending administrator confirmation. Use a /32 per verified IPv4 unless the network operator specifies a narrower applicable authorized set.
3. Apply these rules to the router and host before binding the SIP transport to the LAN. Keep stateful return traffic enabled. Remove or bypass SIP ALG **for this flow only** if it rewrites signaling or SDP. Leave router-wide settings untouched when shared by existing services.

| Rule | WAN destination | Forward to | Authorized source |
| --- | --- | --- | --- |
| SIP signaling | UDP 15060 | 192.168.1.15 UDP 15060 | Qaiser signaling addresses only |
| RTP media | UDP 21000–22000 | 192.168.1.15 UDP 21000–22000 | Qaiser media addresses only |

Apply equivalent inbound allow rules on `enp5s0` before its default drop, then deny all other sources for the dedicated UDP ports. Inspect the authoritative firewall manager and existing rule order before making changes. Leave TCP 19060 and 19061 on loopback, and leave databases and engine endpoints off the public interface. If the router cannot source-filter a forward, enforce the rules on the host before adding it.

4. Edit only `.data/qaiser-sip-runtime/pjsip.conf`. Set `bind=192.168.1.15:15060`, `local_net=192.168.1.0/24`, `external_signaling_address=VERIFIED_WAN_IP`, `external_signaling_port=15060`, and `external_media_address=VERIFIED_WAN_IP` in the transport. Replace the endpoint `permit` and identify `match` loopback values with the verified signaling source CIDRs and retain `deny=0.0.0.0/0`. Keep direct media disabled and leave RTP ports as configured. Restart only the dedicated Asterisk user unit to apply the PJSIP transport change.
5. From Qaiser's authorized origin run a carrier qualify and confirm OPTIONS 200 from the intended host. On Shahvex, inspect packet headers during the test using `sudo tcpdump -nn -i enp5s0 'udp and (port 15060 or portrange 21000-22000)'` with protocol payload logging disabled. Confirm bidirectional RTP and compare the packet and SDP addresses. Verify denied sources separately from an approved test origin if one is available. An IP lookup or UDP probe without a SIP response is insufficient to verify ingress.

## VICIdial operator

Confirm user, Remote Agent and carrier availability in Admin. Search the Remote Agents screen for user IDs 2030–2036 and external extensions 99360–99366, including inactive entries. On the actual Asterisk instance, run the following read-only checks after replacing the context with the one used by the test Remote Agents.

```sh
asterisk -rx 'core show version'
asterisk -rx 'module show like chan_sip'
asterisk -rx 'sip show peer shahvex-ai-agent'
ss -lnt '( sport = :4577 )'
for extension in $(seq 99360 99366); do
  asterisk -rx "dialplan show ${extension}@ACTUAL_REMOTE_AGENT_CONTEXT"
done
```

Confirm that `agi-set_variables.agi` is installed and returns the expected fields just before the SIP dial. Inspect exact routes, wildcard matches and included contexts before saving. Use carrier ID `SHAHVEXSIP`, name `Shahvex SIP AI Agents`, protocol SIP, empty Registration and Globals strings, and Active N initially. Paste [the account entry](vicidial-account.conf) with the verified SIP IP, [all seven dialplan routes](vicidial-dialplan.conf) after clearing their collision checks, and [the restricted context](vicidial-inbound.conf) as a new include. The [setup runbook](README.md#vicidial-admin-fields) gives the common user and Remote Agent field values. Use the designated non-customer campaign with one line each and leave all seven Remote Agents inactive.

After ingress and user ownership are verified, configure only the approved 9030 profile in `.data/qaiser-sip-runtime/agents.json`, leave capacity at 1, remove any temporary speech overrides, and restart only the dedicated SIP backend. Enable only the new carrier and the confirmed pilot Remote Agent for the approved human test window. Confirm the greeting, a novel Groq reply, the configured FAQ, speech interruption during playback, caller BYE and AI-requested BYE on separate calls, automatic completion, READY, and a second fresh SIP dialog. Check private history and metadata only for the test lead. If the same dialog persists across customer calls, pause the pilot. Keep campaign 201 and the other agents inactive for this integration.

## If direct ingress is unavailable

Use an approved Linux VPS with static public IPv4, a stateful per-source firewall, a SIP relay or B2BUA, and an RTP relay with media anchoring, Contact/SDP rewriting and symmetric RTP. Allocate public UDP 15060 and UDP 21000–22000 to the verified Qaiser sources. Use an outbound-initiated encrypted WireGuard link from Shahvex to the VPS, with the private gateway transport bound to its tunnel address and authorized only for the relay's tunnel address. Permit the dedicated SIP and RTP ports on that tunnel route. Publish only the VPS SIP host in VICIdial. Restrict WireGuard and management access independently. Validate OPTIONS and two-way media for both legs before adding the first agent. This architecture requires no new Qaiser-side tunnel. No infrastructure purchase is implied.
