# Peak MB of one guard's dispatch on a 350 KB command. bash trial/measure.sh [bytes]
set -e
at=$(mktemp)
trap 'rm -f "$at"' EXIT
node trial/payload.mjs "${1:-350000}" > "$at"
python3 trial/cost.py --memory --runs 3 --stdin "$at" -- node scripts/guard-dispatch.js --only guard-issue-body
