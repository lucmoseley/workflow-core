#!/usr/bin/env bash
set -uo pipefail

arch=$("${WFC_UNAME:-uname}" -m 2>/dev/null) || arch=
cores=$("${WFC_NPROC:-nproc}" 2>/dev/null) || cores=
meminfo=${WFC_MEMINFO:-/proc/meminfo}

mib() {
  awk -v f="$1:" '$1 == f && $2 ~ /^[0-9]+$/ && $3 == "kB" { printf "%d", $2 / 1024; found = 1; exit } END { exit !found }' "$meminfo" 2>/dev/null
}
mem=$(mib MemTotal) || mem=
swap=$(mib SwapTotal) || swap=

[[ $cores =~ ^[0-9]+$ ]] || cores=

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
node_version=$("${WFC_NODE:-node}" --version 2>/dev/null) || node_version=
[[ $node_version =~ ^v([0-9]+)\.([0-9]+)\.([0-9]+)$ ]] || node_version=
node_at=("${BASH_REMATCH[@]:1}")
floor=
for manifest in "$root/package.json" "$root/engines.json"; do
  floor=$(sed -nE 's/^[[:space:]]*"node":[[:space:]]*">=([0-9]+\.[0-9]+\.[0-9]+)".*/\1/p' "$manifest" 2>/dev/null | head -n 1)
  [[ -n "$floor" ]] && break
done

below_floor() {
  local -a want
  IFS=. read -ra want <<<"$floor"
  local i
  for i in 0 1 2; do
    ((node_at[i] < want[i])) && return 0
    ((node_at[i] > want[i])) && return 1
  done
  return 1
}
unreadable=()
[[ -n "$arch" ]] || unreadable+=(architecture)
[[ -n "$cores" ]] || unreadable+=(cores)
[[ -n "$mem" ]] || unreadable+=(MemTotal)
[[ -n "$swap" ]] || unreadable+=(SwapTotal)
[[ -n "$node_version" ]] || unreadable+=(Node)

line="Machine (read live):"
[[ -n "$arch" ]] && line+=" $arch;"
[[ -n "$cores" ]] && line+=" $cores cores;"
[[ -n "$mem" ]] && line+=" MemTotal $mem MiB;"
[[ -n "$swap" ]] && line+=" SwapTotal $swap MiB;"
[[ -n "$node_version" ]] && line+=" Node $node_version;"
if [[ "${#unreadable[@]}" -gt 0 ]]; then
  joined=$(printf "%s, " "${unreadable[@]}")
  line+=" unreadable: ${joined%, }."
else
  line=${line%;}.
fi
printf '%s\n' "$line"
fs_root=${WFC_FS_ROOT:-}
powershell=${WFC_POWERSHELL:-$fs_root/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe}
if [[ -e "$fs_root/proc/sys/fs/binfmt_misc/WSLInterop" && -f "$powershell" ]]; then
  # shellcheck source=scripts/lib/script-path.sh
  . "$root/scripts/lib/script-path.sh" &&
    printf "Computer use here is the desktop helper, run through \`node %s desktop\`; a missing mcp__computer-use__* tool is not missing it.\n" "$(script_path claude-child.js)"
fi
if [[ -n "$node_version" && -n "$floor" ]] && below_floor; then
  printf 'NODE-BELOW-FLOOR — Node %s is below the plugin'"'"'s floor v%s: its .mts programs will not run. Install Node %s or later.\n' "$node_version" "$floor" "${floor%.*}"
fi
exit 0
