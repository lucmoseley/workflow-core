#!/usr/bin/env bash

set -uo pipefail

[[ -n "${CLAUDE_ENV_FILE:-}" && -n "${NODE_COMPILE_CACHE:-}" ]] || exit 0
# Claude Code sources this file before each Bash call of the session:
# https://code.claude.com/docs/en/hooks#persist-environment-variables
printf 'export NODE_COMPILE_CACHE=%q\n' "$NODE_COMPILE_CACHE" >>"$CLAUDE_ENV_FILE"
