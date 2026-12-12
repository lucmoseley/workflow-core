#!/usr/bin/env bash
set -euo pipefail

[[ $# -eq 0 ]] || {
  echo "usage: bash $0" >&2
  exit 2
}
unit_dir="${XDG_CONFIG_HOME:-${HOME:?is not set, so there is no ~/.config for the units}/.config}/systemd/user"
TRIAL_DIR="${WFC_TRIAL_DIR:-/mnt/c/diag/7744}"
SYSTEMCTL="${WFC_SYSTEMCTL:-systemctl}"

"$SYSTEMCTL" --user disable --now trial-watch.timer 2>/dev/null || true
rm -f "$unit_dir/trial-watch.timer" "$unit_dir/trial-watch.service"
"$SYSTEMCTL" --user daemon-reload
rm -f "$TRIAL_DIR/trial-watch.log"
echo "Removed: the trial watch's timer, service and log."
