#!/bin/sh

if [ "$1 $2" = "daemon status" ]; then
  if [ -n "$WFC_FAKE_DAEMON_GARBLED" ]; then
    echo "daemon: confused" >&2
    exit 3
  fi
  if [ -n "$WFC_FAKE_DAEMON" ]; then
    printf 'pid:     %s\nversion: 2.1.330\n' "$WFC_FAKE_DAEMON"
    exit 0
  fi
  echo "not running"
  exit 1
fi

is_on() {
  case "$1" in
    "" | 0 | [Ff][Aa][Ll][Ss][Ee] | [Nn][Oo] | [Oo][Ff][Ff]) return 1 ;;
  esac
}

has_helper() {
  [ -f "$1" ] || return 1
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      *'"apiKeyHelper"'*) return 0 ;;
    esac
  done <"$1"
  return 1
}

finds_helper() {
  has_helper .claude/settings.json ||
    has_helper .claude/settings.local.json ||
    { [ -n "$CLAUDE_CONFIG_DIR" ] && has_helper "$CLAUDE_CONFIG_DIR/settings.json"; }
}

provider=firstParty
if is_on "$CLAUDE_CODE_USE_BEDROCK"; then
  provider=bedrock
elif is_on "$CLAUDE_CODE_USE_VERTEX"; then
  provider=vertex
elif is_on "$CLAUDE_CODE_USE_FOUNDRY"; then
  provider=foundry
fi

logged_in=true
if [ "$provider" != firstParty ]; then
  method=third_party
elif [ -n "$ANTHROPIC_AUTH_TOKEN" ]; then
  method=oauth_token
elif finds_helper; then
  method=api_key_helper
elif [ -n "$ANTHROPIC_API_KEY" ]; then
  method=api_key
elif [ -n "$CLAUDE_CODE_OAUTH_TOKEN" ]; then
  method=oauth_token
elif [ -z "$WFC_FAKE_AUTH_NO_LOGIN" ]; then
  method=claude.ai
else
  method=none
  logged_in=false
fi

printf '{"loggedIn":%s,"authMethod":"%s","apiProvider":"%s"}\n' "$logged_in" "$method" "$provider"
[ "$logged_in" = true ]
