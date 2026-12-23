set -euo pipefail
at=$(mktemp)
trap 'rm -f "$at"' EXIT
node trial/payload.mjs "${1:-175000}" > "$at"
python3 trial/cost.py --runs 2 --stdin "$at" -- node scripts/guard-dispatch.js
