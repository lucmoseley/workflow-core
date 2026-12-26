#!/usr/bin/env bash
set -euo pipefail

unit_dir="${WFC_SYSTEM_UNIT_DIR:-/etc/systemd/system}"
[[ -w "$unit_dir" ]] || {
  echo "error: cannot write $unit_dir - run as root: sudo bash $0" >&2
  exit 1
}
ethtool_bin="$(command -v ethtool)" || {
  echo "error: ethtool is not on PATH; the unit needs it: sudo apt install ethtool" >&2
  exit 1
}

cat >"$unit_dir/eth0-one-channel.service" <<UNIT
[Unit]
Description=Run eth0 on one channel, so a re-attach needs one memory block (workflow-core#8596)
Wants=sys-subsystem-net-devices-eth0.device
After=sys-subsystem-net-devices-eth0.device
# workflow-core#8596
RefuseManualStart=yes

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=$ethtool_bin -L eth0 combined 1

[Install]
WantedBy=multi-user.target
UNIT
SYSTEMCTL="${WFC_SYSTEMCTL:-systemctl}"
"$SYSTEMCTL" daemon-reload
"$SYSTEMCTL" enable eth0-one-channel.service

echo "Installed: eth0 goes to one channel at the next WSL start. Nothing changes until then."
