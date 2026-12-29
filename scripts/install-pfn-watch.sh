#!/usr/bin/env bash
set -euo pipefail

TASK_NAME='PFN watch live dump'

[[ $# -eq 0 ]] || {
  echo "usage: bash $0" >&2
  exit 2
}
unit_dir="${XDG_CONFIG_HOME:-${HOME:?is not set, so there is no ~/.config for the units}/.config}/systemd/user"
SRC_DIR="${BASH_SOURCE[0]%/*}"
[[ "$SRC_DIR" == "${BASH_SOURCE[0]}" ]] && SRC_DIR=.
SRC_DIR="$(cd "$SRC_DIR" && pwd)"
PS="${WFC_POWERSHELL:-/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe}"
DIAG_WSL="${WFC_DIAG_DIR:-/mnt/c/diag/5743}"
DIAG_WIN="$("${WFC_WSLPATH:-wslpath}" -w "$DIAG_WSL")"
[[ -x "$PS" ]] || {
  echo "error: Windows PowerShell not reachable - is this WSL with interop enabled?" >&2
  exit 1
}

mkdir -p "$DIAG_WSL/dumps"
cp "$SRC_DIR/win-interop-watchdog/live-dump.ps1" "$DIAG_WSL/"
ps1="$DIAG_WIN\\live-dump.ps1"
check() { "$PS" -NoProfile -ExecutionPolicy Bypass -File "$ps1" -Check | tr -d '\r'; }
state="$(check)"
if [[ "$state" != ok ]]; then
  echo "Registering the elevated task ($state): accept the UAC prompt on the Windows desktop."
  rm -f "$DIAG_WSL/register.log"
  "$PS" -NoProfile -Command "Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','${ps1}','-Register'" || true
  state="$(check)"
  [[ "$state" == ok ]] || {
    if [[ -f "$DIAG_WSL/register.log" ]]; then
      echo "error: the elevated registration failed: $(tr -d '\r' <"$DIAG_WSL/register.log")" >&2
    else
      echo "error: $state - was the UAC prompt declined?" >&2
    fi
    exit 1
  }
fi

repo="$(cd "$SRC_DIR/.." && git rev-parse --path-format=absolute --git-common-dir)"
repo="${repo%/.git}"
node_bin="$(command -v node)"
unit_path=""
for bin in node gh curl; do
  found="$(command -v "$bin")" || {
    echo "error: $bin is not on PATH; the watch needs it." >&2
    exit 1
  }
  unit_path+="${found%/*}:"
done
unit_path+="/usr/local/bin:/usr/bin:/bin"
for p in "$node_bin" "$repo" "$unit_path"; do
  [[ "$p" =~ ^[A-Za-z0-9_./@+:-]+$ ]] || {
    echo "error: cannot write a unit naming '$p': only plain path characters are taken." >&2
    exit 1
  }
done
[[ -f "$repo/scripts/pfn-watch.mts" ]] || {
  echo "error: $repo/scripts/pfn-watch.mts is absent - land workflow-core#7712 on main first." >&2
  exit 1
}

SYSTEMCTL="${WFC_SYSTEMCTL:-systemctl}"
mkdir -p "$unit_dir"
# guess, workflow-core#7712
cat >"$unit_dir/pfn-watch.service" <<UNIT
[Unit]
Description=Live kernel dump, then its PFN scan (workflow-core#7712)

[Service]
Type=oneshot
Environment=PATH=$unit_path
WorkingDirectory=$repo
ExecStart=$node_bin $repo/scripts/pfn-watch.mts
TimeoutStartSec=1h
UNIT
# guess, workflow-core#7600
cat >"$unit_dir/pfn-watch.timer" <<UNIT
[Unit]
Description=Live kernel dump and PFN scan every 2 h (workflow-core#7712)

[Timer]
OnCalendar=*-*-* 00/2:00:00
Persistent=true
AccuracySec=1min

[Install]
WantedBy=timers.target
UNIT
"$SYSTEMCTL" --user daemon-reload
"$SYSTEMCTL" --user enable --now pfn-watch.timer
"$SYSTEMCTL" --user list-timers pfn-watch.timer --no-pager

cat <<EOF

Installed: a live kernel dump every 2 h through the elevated task '$TASK_NAME',
each scanned by pfn-scan; a dirty scan is posted on workflow-core#4264.

  Run now     : systemctl --user start pfn-watch.service
  Logs        : $DIAG_WIN\\dumps.log, $DIAG_WIN\\pfn-watch.log; journalctl --user -u pfn-watch.service
  Dumps       : $DIAG_WIN\\dumps\\watch-*.dmp (each with its .pfnscan.json)
  Remove with : bash $repo/scripts/remove-pfn-watch.sh
EOF
