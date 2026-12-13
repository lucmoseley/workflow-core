#!/usr/bin/env bash
# workflow-core#5938, workflow-core#7267
set -uo pipefail

root="$1"
auto="$(git -C "$root" config --int gc.auto || echo 6700)"
[[ "$auto" =~ ^[1-9][0-9]*$ ]] || exit 0
[[ "$(git -C "$root" config --bool gc.cruftPacks)" != false ]] || exit 0
objects="$(git -C "$root" rev-parse --path-format=absolute --git-path objects)"
loose='[0-9a-f]{38}([0-9a-f]{24})?'
loose_in_17="$(find "$objects/17" -maxdepth 1 -type f -regextype posix-extended \
  -regex ".*/$loose" 2>/dev/null | wc -l)"
((loose_in_17 > (auto + 255) / 256)) || exit 0
find "$objects" -mindepth 2 -maxdepth 2 -type f -regextype posix-extended \
  -regex ".*/[0-9a-f]{2}/$loose" |
  sed -E 's#^.*/([0-9a-f]{2})/([0-9a-f]+)$#\1\2#' |
  git -C "$root" pack-objects --quiet "$objects/pack/loose" >/dev/null &&
  git -C "$root" prune-packed --quiet
