#!/usr/bin/env bash
# workflow-core#5938
set -uo pipefail

root="$1"
auto="$(git -C "$root" config --int gc.auto || echo 6700)"
if [[ "$auto" =~ ^[1-9][0-9]*$ ]] &&
  [[ "$(git -C "$root" config --bool gc.cruftPacks)" != false ]]; then
  objects="$(git -C "$root" rev-parse --path-format=absolute --git-path objects)"
  loose_in_17="$(find "$objects/17" -maxdepth 1 -type f -regextype posix-extended \
    -regex '.*/[0-9a-f]{38}([0-9a-f]{24})?' 2>/dev/null | wc -l)"
  if ((loose_in_17 > (auto + 255) / 256)); then
    git -C "$root" maintenance run --quiet --task=loose-objects >/dev/null
    git -C "$root" prune-packed --quiet
  fi
fi
exec git -C "$root" gc --auto
