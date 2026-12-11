#!/usr/bin/env bash
set -euo pipefail

TASK_NAME='PFN watch live dump'

[[ $# -eq 0 ]] || {
  echo "usage: bash $0" >&2
  exit 2
}
unit_dir="${XDG_CONFIG_HOME:-${HOME:?is not set, so there is no ~/.config for the units}/.config}/systemd/user"
PS="${WFC_POWERSHELL:-/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe}"
SCHTASKS="${WFC_SCHTASKS:-/mnt/c/Windows/System32/schtasks.exe}"
DIAG_WSL="${WFC_DIAG_DIR:-/mnt/c/diag/5743}"
SYSTEMCTL="${WFC_SYSTEMCTL:-systemctl}"

"$SYSTEMCTL" --user disable --now pfn-watch.timer 2>/dev/null || true
"$SYSTEMCTL" --user stop pfn-watch.service 2>/dev/null || true
rm -f "$unit_dir/pfn-watch.timer" "$unit_dir/pfn-watch.service"
"$SYSTEMCTL" --user daemon-reload

if "$SCHTASKS" /Query /TN "$TASK_NAME" >/dev/null 2>&1; then
  if ! "$SCHTASKS" /Delete /TN "$TASK_NAME" /F >/dev/null 2>&1; then
    echo "Deleting the elevated task: accept the UAC prompt on the Windows desktop."
    "$PS" -NoProfile -Command "Start-Process schtasks.exe -Verb RunAs -Wait -ArgumentList '/Delete','/TN','\"$TASK_NAME\"','/F'" || true
  fi
  if "$SCHTASKS" /Query /TN "$TASK_NAME" >/dev/null 2>&1; then
    echo "error: the task '$TASK_NAME' is still registered - was the UAC prompt declined?" >&2
    exit 1
  fi
fi

shopt -s nullglob
removed=("$DIAG_WSL"/dumps/watch-*)
rm -rf "${removed[@]}" "$DIAG_WSL/live-dump.ps1" "$DIAG_WSL/pfn-watch.log" "$DIAG_WSL/register.log"
echo "Removed: the timer, the task '$TASK_NAME', and ${#removed[@]} dump file(s) and evidence folder(s)."
