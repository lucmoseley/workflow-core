#!/usr/bin/env bash
set -euo pipefail

TASK_NAME='WSL Interop Watchdog'
SRC_DIR="${BASH_SOURCE[0]%/*}"
[[ "$SRC_DIR" == "${BASH_SOURCE[0]}" ]] && SRC_DIR=.
SRC_DIR="$(cd "$SRC_DIR/win-interop-watchdog" && pwd)"
PS='/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'
SCHTASKS='/mnt/c/Windows/System32/schtasks.exe'
: "${USER:?is not set, so there is no WSL user for the compaction task}"
unit_dir="${XDG_CONFIG_HOME:-${HOME:?is not set, so there is no ~/.config for the units}/.config}/systemd/user"

[[ -x "$PS" ]] || {
  echo "error: Windows PowerShell not reachable - is this WSL with interop enabled?" >&2
  exit 1
}
[[ -x "$SCHTASKS" ]] || {
  echo "error: schtasks.exe not reachable." >&2
  exit 1
}

win_user="$(/mnt/c/Windows/System32/whoami.exe | tr -d '\r')"
win_sid="$("$PS" -NoProfile -Command \
  '[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value' | tr -d '\r')"
win_profile="$("$PS" -NoProfile -Command '$env:USERPROFILE' | tr -d '\r')"
win_localdata="$("$PS" -NoProfile -Command '$env:LOCALAPPDATA' | tr -d '\r')"
[[ -n "$win_localdata" ]] || {
  echo "error: Windows reports no LOCALAPPDATA, so there is nowhere for the keep-alive's logs." >&2
  exit 1
}

install_win="${win_profile}\\wsl-interop-watchdog"
install_wsl="$(wslpath -u "$win_profile")/wsl-interop-watchdog"

echo "Windows user : $win_user"
echo "Install dir  : $install_win"

mkdir -p "$install_wsl"
cp "$SRC_DIR/watchdog.ps1" "$SRC_DIR/launcher.vbs" "$SRC_DIR/keepalive.vbs" "$SRC_DIR/compact-disk.ps1" "$install_wsl/"

tmp_xml="$(mktemp)"
trap 'rm -f "$tmp_xml"' EXIT
# GNU sed reads \l in a replacement as an escape that lowercases the next character: https://www.gnu.org/software/sed/manual/html_node/The-_0022s_0022-Command.html
sed -e "s|@@USERDOMAINUSER@@|${win_user//\\/\\\\}|" \
  -e "s|@@USERSID@@|${win_sid}|" \
  -e "s|@@INSTALLDIR@@|${install_win//\\/\\\\}|" \
  "$SRC_DIR/task.xml.template" >"$tmp_xml"

{
  printf '\xff\xfe'
  iconv -f UTF-8 -t UTF-16LE "$tmp_xml"
} >"$install_wsl/task.xml"

"$SCHTASKS" /Create /TN "$TASK_NAME" /XML "${install_win}\\task.xml" /F

echo
"$PS" -NoProfile -Command "
	\$i = Get-ScheduledTaskInfo -TaskName '$TASK_NAME'
	'State       : ' + (Get-ScheduledTask -TaskName '$TASK_NAME').State
	'Interval    : ' + (Get-ScheduledTask -TaskName '$TASK_NAME').Triggers[1].Repetition.Interval
	'NextRunTime : ' + \$i.NextRunTime
" | tr -d '\r'

COMPACT_TASK='WSL Disk Compaction'
repo="$(cd "$SRC_DIR/../.." && git rev-parse --path-format=absolute --git-common-dir)"
repo="${repo%/.git}"
registered_args() {
  "$PS" -NoProfile -Command "\$t = Get-ScheduledTask -TaskName '$COMPACT_TASK' -ErrorAction SilentlyContinue; if (\$t) { \$t.Actions[0].Arguments }; exit 0" | tr -d '\r'
}
ensure_elevated() {
  local label="$1" probe="$2" want="$3" cmd="$4" b64
  [[ "$("$probe")" == "$want" ]] && return
  echo "$label elevated: accept the UAC prompt on the Windows desktop."
  b64="$(printf '%s' "$cmd" | iconv -f UTF-8 -t UTF-16LE | base64 -w0)"
  "$PS" -NoProfile -Command "Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','$b64'" || true
  [[ "$("$probe")" == "$want" ]] || {
    echo "error: $label: read '$("$probe")', not '$want' - was the UAC prompt declined?" >&2
    exit 1
  }
}

compact_ps1="${install_win}\\compact-disk.ps1"
compact_want="$("$PS" -NoProfile -ExecutionPolicy Bypass -File "$compact_ps1" -PrintArgs -WslUser "$USER" -Repo "$repo" | tr -d '\r')"
ensure_elevated "Registering '$COMPACT_TASK'" registered_args "$compact_want" \
  "& '$compact_ps1' -Register -WslUser '$USER' -Repo '$repo'"

# ruled, workflow-core#7482 Q1
ACTIVE_START=14
ACTIVE_END=8
# SmartActiveHoursState 0 turns automatic adjustment off:
# https://wisechecker.com/schedule-active-hours-beyond-18-hours-windows/
UX_KEY='HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'
active_hours() {
  "$PS" -NoProfile -Command "\$s = Get-ItemProperty '$UX_KEY' -ErrorAction SilentlyContinue; '' + \$s.ActiveHoursStart + '-' + \$s.ActiveHoursEnd + '-' + \$s.SmartActiveHoursState" | tr -d '\r'
}
ensure_elevated "Setting Windows Update active hours to $ACTIVE_START:00-$ACTIVE_END:00" active_hours "$ACTIVE_START-$ACTIVE_END-0" \
  "foreach (\$p in @(@('ActiveHoursStart',$ACTIVE_START),@('ActiveHoursEnd',$ACTIVE_END),@('SmartActiveHoursState',0))) { Set-ItemProperty -Path '$UX_KEY' -Name \$p[0] -Value \$p[1] -Type DWord }"

BOOT_TASK='WSL Boot Start'
WSL_EXE='C:\Program Files\WSL\wsl.exe'
wslconfig="${install_wsl%/*}/.wslconfig"
grep -qE '^[[:space:]]*guiApplications[[:space:]]*=[[:space:]]*false' "$wslconfig" || {
  echo "error: $wslconfig lacks guiApplications=false; WSLg crash-loops under '$BOOT_TASK' (docs/environment.md section 1)." >&2
  exit 1
}
task_signature() {
  "$PS" -NoProfile -Command "\$t = Get-ScheduledTask -TaskName '$1' -ErrorAction SilentlyContinue; if (\$t) { \$t.Principal.LogonType.ToString() + '|' + \$t.Principal.RunLevel + '|' + \$t.Actions[0].Execute + ' ' + \$t.Actions[0].Arguments + '|' + \$t.Triggers[0].CimClass.CimClassName + '|' + \$t.Triggers[0].Repetition.Interval }; exit 0" | tr -d '\r'
}
boot_task() { task_signature "$BOOT_TASK"; }
ensure_elevated "Registering '$BOOT_TASK'" boot_task "S4U|Limited|$WSL_EXE --exec /bin/true|MSFT_TaskBootTrigger|" \
  "\$a = New-ScheduledTaskAction -Execute '$WSL_EXE' -Argument '--exec /bin/true'; \$p = New-ScheduledTaskPrincipal -UserId '$win_sid' -LogonType S4U -RunLevel Limited; \$s = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -Hidden; Register-ScheduledTask -TaskName '$BOOT_TASK' -Description 'Starts WSL at Windows boot, before any sign-in, with no stored password (workflow-core#7487).' -Action \$a -Trigger (New-ScheduledTaskTrigger -AtStartup) -Principal \$p -Settings \$s -Force"

KEEPALIVE_TASK='WSL Keep-Alive'
keepalive_args="\"${install_win}\\keepalive.vbs\" \"${win_localdata}\""
# guess, workflow-core#8033: reused from the logon task's interval
TICK_MIN=2
keepalive_task() {
  printf '%s|%s' "$(task_signature "$KEEPALIVE_TASK")" \
    "$("$PS" -NoProfile -Command '(Get-WinEvent -ListLog Microsoft-Windows-TaskScheduler/Operational).IsEnabled' | tr -d '\r')"
}
status_file="$(wslpath -u "$win_localdata")/wsl-keepalive-task.txt"
status_mtime() { stat -c %Y "$status_file" 2>/dev/null || echo 0; }
mtime_before="$(status_mtime)"
ensure_elevated "Registering '$KEEPALIVE_TASK' and turning on the Task Scheduler history log" keepalive_task "S4U|Limited|wscript.exe $keepalive_args|MSFT_TaskTimeTrigger|PT${TICK_MIN}M|True" \
  "\$a = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument '$keepalive_args'; \$p = New-ScheduledTaskPrincipal -UserId '$win_sid' -LogonType S4U -RunLevel Limited; \$r = New-ScheduledTaskTrigger -Once -At '2026-01-01' -RepetitionInterval (New-TimeSpan -Minutes $TICK_MIN); \$s = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes $TICK_MIN) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -Hidden; Register-ScheduledTask -TaskName '$KEEPALIVE_TASK' -Description 'Boots WSL when it is down and takes a pending update restart inside the daytime window, every $TICK_MIN minutes, before any sign-in, with no stored password (workflow-core#8033).' -Action \$a -Trigger \$r -Principal \$p -Settings \$s -Force; wevtutil.exe sl Microsoft-Windows-TaskScheduler/Operational /e:true; Start-ScheduledTask -TaskName '$KEEPALIVE_TASK'"

# guess, workflow-core#8033: one tick, and 30 s for wscript and WMI to finish it
status_wait_s=$((TICK_MIN * 60 + 30))
waited_s=0
until (($(status_mtime) > mtime_before || waited_s > status_wait_s)); do
  sleep 2
  waited_s=$((waited_s + 2))
done
status=""
(($(status_mtime) > mtime_before)) && status="$(tr -d '\r' <"$status_file")"
[[ "$status" =~ SeShutdownPrivilege\ present\ vmmemWSL\ [1-9] ]] || {
  echo "error: '$KEEPALIVE_TASK' wrote '${status:-nothing in $status_wait_s s}' to $status_file; it needs SeShutdownPrivilege present and vmmemWSL 1 or more to keep WSL up and take the restart window (workflow-core#8033)." >&2
  echo "The task stays registered; to stop it, run elevated: schtasks.exe /Change /TN \"$KEEPALIVE_TASK\" /Disable" >&2
  exit 1
}
echo "Keep-alive   : $status"

node_bin="$(command -v node)"
unit_path=""
for bin in node claude gh; do
  found="$(command -v "$bin")" || {
    echo "error: $bin is not on PATH; the compaction run needs it." >&2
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
SYSTEMCTL="${WFC_SYSTEMCTL:-systemctl}"
mkdir -p "$unit_dir"
cat >"$unit_dir/wsl-disk-compaction.service" <<UNIT
[Unit]
Description=Start the monthly WSL disk compaction once due and no session is live (workflow-core#5044)

[Service]
Type=oneshot
Environment=PATH=$unit_path
WorkingDirectory=$repo
ExecStart=$node_bin $repo/scripts/wsl-disk-compaction.js run
# It may wait up to 6 h for live sessions to end.
TimeoutStartSec=7h
UNIT
cat >"$unit_dir/wsl-disk-compaction.timer" <<UNIT
[Unit]
Description=Daily check whether the WSL disk compaction is due (workflow-core#5044)

[Timer]
# Untraced: 02:00 is when sessions are likeliest to have drained.
OnCalendar=*-*-* 02:00
Persistent=true
# Untraced: a run waits up to 6 h anyway, so minutes of slip cost nothing.
AccuracySec=5min

[Install]
WantedBy=timers.target
UNIT
"$SYSTEMCTL" --user daemon-reload
"$SYSTEMCTL" --user enable --now wsl-disk-compaction.timer
"$SYSTEMCTL" --user is-active wsl-disk-compaction.timer

cat <<EOF

Installed. It checks every 2 minutes and stays silent unless a wedge is found.

  Activity log : %LOCALAPPDATA%\\wsl-interop-watchdog.log  (only written on a detection)
  Compaction   : %LOCALAPPDATA%\\wsl-compact.log; check with: node $repo/scripts/check-wsl-disk.js
  Restarts     : %LOCALAPPDATA%\\wsl-restart-window.log  (a pending update restart, taken 11:00-14:00)
  Keep-alive   : %LOCALAPPDATA%\\wsl-keepalive.log  (a WSL start); wsl-keepalive-task.txt (the last tick)
  Remove with  : schtasks.exe /Delete /TN "$TASK_NAME" /F
                 schtasks.exe /Delete /TN "$COMPACT_TASK" /F
                 schtasks.exe /Delete /TN "$BOOT_TASK" /F  (elevated)
                 schtasks.exe /Delete /TN "$KEEPALIVE_TASK" /F  (elevated)
                 systemctl --user disable --now wsl-disk-compaction.timer
EOF
