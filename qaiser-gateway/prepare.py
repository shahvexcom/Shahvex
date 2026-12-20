#!/usr/bin/python3
"""Stage or update only the dedicated SIP instance in an explicit runtime directory."""

import argparse
import os
from pathlib import Path
import re
import secrets
import shutil

source = Path(__file__).resolve().parent
parser = argparse.ArgumentParser()
parser.add_argument("runtime", type=Path)
target = parser.parse_args().runtime.resolve()
if not re.fullmatch(r"/[a-zA-Z0-9_./-]+", str(target)) or target == source or target == Path("/"):
    parser.error("use a dedicated absolute runtime directory without spaces")
os.umask(0o077)
target.mkdir(parents=True, exist_ok=True)
for name in ("run", "state", "log", "agi"):
    (target / name).mkdir(exist_ok=True)
for name in ("extensions.conf", "modules.conf", "rtp.conf", "logger.conf", "cdr.conf", "cel.conf"):
    shutil.copyfile(source / name, target / name)
for name in ("pjsip.conf", "agents.json", "admission.key", "dashboard.key"):
    path = target / name
    if not path.exists():
        with path.open("xb") as out:
            if name in ("admission.key", "dashboard.key"):
                out.write(secrets.token_bytes(32))
            else:
                template = "agents.example.json" if name == "agents.json" else name
                out.write((source / template).read_bytes())
worker_settings = target / "worker.env"
if not worker_settings.exists():
    with worker_settings.open("x") as settings:
        settings.write("SHAHVEX_FAST_VOICE=1\nSHAHVEX_PHRASE_STREAM=1\nSHAHVEX_TTS_PCM_CACHE=1\n")
shutil.copyfile(source / "admit.py", target / "agi/admit.py")
(target / "agi/admit.py").chmod(0o700)
key_link = target / "agi/admission.key"
if not key_link.is_symlink():
    key_link.symlink_to("../admission.key")

(target / "asterisk.conf").write_text(f"""[directories]
astetcdir => {target}
astmoddir => /usr/lib/x86_64-linux-gnu/asterisk/modules
astcachedir => {target}/state
astvarlibdir => {target}/state
astdbdir => {target}/state
astkeydir => {target}/state
astdatadir => /usr/share/asterisk
astagidir => {target}/agi
astspooldir => {target}/state
astrundir => {target}/run
astlogdir => {target}/log
[options]
verbose=0
[files]
astctlpermissions=0600
astctl=asterisk.ctl
""")
wireguard = "bind=10.77.0.2:15060" in (target / "pjsip.conf").read_text().splitlines()
retry_wireguard = "StartLimitIntervalSec=0\n" if wireguard else ""
require_wireguard = (
    "ExecStartPre=/bin/sh -c '/usr/sbin/ip -4 -o address show dev wg-shahvex "
    "to 10.77.0.2/32 | /usr/bin/grep -q 10[.]77[.]0[.]2/'\n"
    if wireguard else ""
)
units = {
    "shahvex-qaiser-sip.service": f"""[Unit]
Description=Shahvex isolated Qaiser SIP gateway
Wants=shahvex-qaiser-sip-backend.service
After=shahvex-qaiser-sip-backend.service
{retry_wireguard}
[Service]
WorkingDirectory={target}
{require_wireguard}ExecStart=/usr/sbin/asterisk -f -C {target}/asterisk.conf
""",
    "shahvex-qaiser-sip-backend.service": f"""[Unit]
Description=Shahvex isolated Qaiser SIP AI backend

[Service]
WorkingDirectory={source.parent}
EnvironmentFile=-{target}/worker.env
UnsetEnvironment=SHAHVEX_PC_AI_URL
Environment=SHAHVEX_SIP_AGENTS={target}/agents.json
Environment=SHAHVEX_SIP_KEY={target}/admission.key
ExecStart={shutil.which("node")} "{source}/backend.cjs"
""",
}
for name, unit in units.items():
    (target / name).write_text(unit + """Restart=on-failure
RestartSec=5
UMask=0077
NoNewPrivileges=yes

[Install]
WantedBy=default.target
""")
