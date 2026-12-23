# CPU seconds of one hook dispatch on a 175 KB command. bash trial/measure.sh [bytes]
set -e
at=$(mktemp)
trap 'rm -f "$at"' EXIT
node trial/payload.mjs "${1:-175000}" > "$at"
python3 trial/cost.py --runs 2 --stdin "$at" -- node scripts/guard-dispatch.js
