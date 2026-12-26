#!/usr/bin/env bash

set -uo pipefail

[[ -n "${CLAUDE_ENV_FILE:-}" ]] || exit 0
# workflow-core#7836
git_dir=$(git -C "${CLAUDE_PROJECT_DIR:-$PWD}" rev-parse --absolute-git-dir 2>/dev/null) || exit 0
# Claude Code sources this file before each Bash call of the session:
# https://code.claude.com/docs/en/hooks#persist-environment-variables
printf 'export NODE_COMPILE_CACHE=%q\n' "$git_dir/node-compile-cache" >>"$CLAUDE_ENV_FILE"
