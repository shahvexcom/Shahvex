#!/usr/bin/env bash
# Snapshot only. No SIP tracing, payload capture, or transcript output.
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
runtime=${1:-"$root/.data/office-sip-runtime"}
case ${SIP_RELAY:-hostinger} in
  hostinger)
    public_ip=187.7.74.175
    private_ip=10.78.0.1
    interface=wg-hostinger
    use_tunnel=0
    unit=shahvex-hostinger-sip
    ;;
  hetzner)
    public_ip=178.104.91.190
    private_ip=10.77.0.1
    interface=wg-shahvex
    use_tunnel=1
    unit=shahvex-qaiser-sip
    ;;
  *) echo 'SIP_RELAY must be hetzner or hostinger' >&2; exit 2 ;;
esac
vps_host=$public_ip
if [[ ${SIP_MONITOR_VIA_WIREGUARD:-$use_tunnel} == 1 ]]; then
  vps_host=$private_ip
fi
systemctl is-active "wg-quick@$interface"
systemctl --user is-active "$unit"
gateway=$(systemctl --user show "$unit" -p WorkingDirectory --value)
printf 'Monitoring %s via %s\n' "$unit" "$vps_host"
printf '\n%s\n' 'VPS SIP and public firewall counters'
ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=5 \
  -o HostKeyAlias="$public_ip" -i "$HOME/.ssh/shahvex_vps" "root@$vps_host" '
    set -e
    cfg=/etc/shahvex-sip-relay/asterisk.conf
    systemctl is-active shahvex-sip-relay shahvex-sip-relay-firewall wg-quick@'"$interface"'
    contacts=$(asterisk -C "$cfg" -rx "pjsip show contacts")
    echo "$contacts"
    asterisk -C "$cfg" -rx "core show channels count"
    asterisk -C "$cfg" -rx "pjsip show channelstats"
    nft list table inet shahvex_sip_relay | grep -F "counter packets"
    echo "$contacts" | grep -Eq "shahvex-ai/sip:.*[[:space:]]Avail[[:space:]]" || { echo "Private SIP contact unavailable" >&2; exit 1; }
  '

printf '\n%s\n' 'Dedicated local SIP services and reservations'
/usr/sbin/asterisk -C "$gateway/asterisk.conf" -rx 'core show channels count'
failed=0
for pair in ${SIP_BACKENDS:-office:19161}; do
  name=${pair%:*}
  port=${pair#*:}
  printf '%s intake ' "$name"
  if systemctl --user is-active "shahvex-$name-sip-backend.service"; then
    curl -fsS --max-time 3 "http://127.0.0.1:$port/status" | jq 'to_entries | group_by(.value) | map({state:.[0].value,count:length})' || failed=1
  else
    echo 'Intake unavailable. Pending reservations unknown.'
    failed=1
  fi
done

printf '\n%s\n' 'Latest SIP call summary'
python3 - "$runtime/history" <<'PY'
import json
import sys
from pathlib import Path

directory = Path(sys.argv[1])
files = sorted(directory.glob("*.json"), key=lambda file: file.stat().st_mtime, reverse=True)
if not files:
    print("No SIP call history")
else:
    call = json.loads(files[0].read_text())
    summary = {field: call[field] for field in (
        "agentId", "startedAt", "endedAt", "durationSeconds", "endReason", "groqRequests"
    ) if field in call}
    summary["turns"] = len(call.get("transcript", []))
    summary["metadataFields"] = sorted(call.get("metadata", {}))
    summary["recordingSaved"] = bool(call.get("recordingId"))
    print(json.dumps(summary, indent=2))
PY
exit "$failed"
