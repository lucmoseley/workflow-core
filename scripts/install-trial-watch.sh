#!/usr/bin/env bash
set -euo pipefail

[[ $# -eq 0 ]] || {
  echo "usage: bash $0" >&2
  exit 2
}
unit_dir="${XDG_CONFIG_HOME:-${HOME:?is not set, so there is no ~/.config for the units}/.config}/systemd/user"
SRC_DIR="${BASH_SOURCE[0]%/*}"
[[ "$SRC_DIR" == "${BASH_SOURCE[0]}" ]] && SRC_DIR=.
SRC_DIR="$(cd "$SRC_DIR" && pwd)"
TRIAL_DIR="${WFC_TRIAL_DIR:-/mnt/c/diag/7744}"
[[ -s "$TRIAL_DIR/trial-start.txt" ]] || {
  echo "error: $TRIAL_DIR/trial-start.txt is absent - the trial has not started (workflow-core#7838)." >&2
  exit 1
}

repo="$(cd "$SRC_DIR/.." && git rev-parse --path-format=absolute --git-common-dir)"
repo="${repo%/.git}"
node_bin="$(command -v node)"
unit_path=""
for bin in node gh; do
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
[[ -f "$repo/scripts/trial-watch.mts" ]] || {
  echo "error: $repo/scripts/trial-watch.mts is absent - land workflow-core#7839 on main first." >&2
  exit 1
}

SYSTEMCTL="${WFC_SYSTEMCTL:-systemctl}"
mkdir -p "$unit_dir"
# guess, #7839
cat >"$unit_dir/trial-watch.service" <<UNIT
[Unit]
Description=memoryPageSize trial early-stop check (workflow-core#7839)

[Service]
Type=oneshot
Environment=PATH=$unit_path
WorkingDirectory=$repo
ExecStart=$node_bin $repo/scripts/trial-watch.mts
TimeoutStartSec=10min
UNIT
# guess, #7839
cat >"$unit_dir/trial-watch.timer" <<UNIT
[Unit]
Description=memoryPageSize trial early-stop check daily (workflow-core#7839)

[Timer]
OnCalendar=*-*-* 12:00:00
Persistent=true
AccuracySec=1min

[Install]
WantedBy=timers.target
UNIT
"$SYSTEMCTL" --user daemon-reload
"$SYSTEMCTL" --user enable --now trial-watch.timer
"$SYSTEMCTL" --user list-timers trial-watch.timer --no-pager

cat <<EOF

Installed: a daily check of the memoryPageSize trial's fail and memory-stop
terms; a firing one is posted on the trial read (workflow-core#7840), and
the watch removes itself once that issue closes.

  Run now     : systemctl --user start trial-watch.service
  Log         : $TRIAL_DIR/trial-watch.log; journalctl --user -u trial-watch.service
  Remove with : bash $repo/scripts/remove-trial-watch.sh
EOF
