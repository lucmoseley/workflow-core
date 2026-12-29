#!/usr/bin/env bash

_config_home_into() {
  if [[ -n "${HOME+set}" ]]; then
    printf -v "$1" '%s' "${HOME:+$HOME/}"
  else
    printf -v "$1" '%s/' ~
  fi
}

config_dir() {
  if [[ -n "${CLAUDE_CONFIG_DIR:-}" ]]; then
    printf -v "$1" '%s' "$CLAUDE_CONFIG_DIR"
  else
    _config_home_into "$1"
    printf -v "$1" '%s.claude' "${!1}"
  fi
}

# workflow-core#7387
config_json() {
  if [[ -n "${CLAUDE_CONFIG_DIR:-}" ]]; then
    printf -v "$1" '%s/.claude.json' "$CLAUDE_CONFIG_DIR"
  else
    _config_home_into "$1"
    printf -v "$1" '%s.claude.json' "${!1}"
  fi
}
