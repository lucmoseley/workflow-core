#!/usr/bin/env bash
# workflow-core#5938
set -uo pipefail

root="$1"
bash "$(dirname "$0")/pack-loose-objects.sh" "$root"
exec git -C "$root" gc --auto
