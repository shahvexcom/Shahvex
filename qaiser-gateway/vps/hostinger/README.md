# Hostinger relay operations

The Hostinger relay at 187.7.74.175 serves UDP 15060 and RTP 21000–22000. Its private peer is 10.78.0.2 on wg-hostinger. The relay uses 10.78.0.1 and listens for WireGuard on UDP 51821. Both private gateways share the existing local AGIs and backend services. The Hostinger service runs from the protected .data/hostinger-prep-1217/gateway directory. Keep this directory in place. Never run prepare.py in that directory because it would replace the shared AGI paths.

These files mirror the deployed dedicated relay. Use the .conf files and firewall.nft under /etc/shahvex-sip-relay and the two service files under /etc/systemd/system. WireGuard private keys stay on their own hosts. Keep stock Asterisk masked. Validate nft batches with nft -c before applying. Keep app_exec.so required for conditional header forwarding.

Use these read-only checks from the project root.

```bash
SIP_RELAY=hostinger ./qaiser-gateway/pilot-monitor.sh
SIP_RELAY=hetzner ./qaiser-gateway/pilot-monitor.sh
systemctl --user show shahvex-qaiser-sip-backend -p Result -p NRestarts
```

The monitor defaults to Hostinger. Set SIP_RELAY=hetzner to check rollback infrastructure. Hostinger management uses public SSH and Hetzner management uses its existing tunnel. A nonzero exit is expected while Office intake is unavailable. Qualification alone does not prove agent readiness. The Qaiser service drop-in 80-native-connection.conf uses qaiser-start-condition.cjs to skip startup while the native connection is deleted. Do not bypass this guard.

Office public ingress is blocked. Public endpoint definitions have been removed. The only identified peer is private. On December 17 the Office admin page placed SHAHVEXSIP and 78601 on 88.99.105.91 with intake inactive. Obtain actual signaling and media egress evidence from an authorized test before changing either firewall or PJSIP identification. The current Office route uses 99370 and 9040. Preserve the live carrier dialplan. See the private migration directory for the original carrier export, reversible host edit and test evidence.
