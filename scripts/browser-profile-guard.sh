#!/usr/bin/env bash
set -uo pipefail

if ! command -v jq >/dev/null; then
  echo "browser-profile-guard: jq is not installed, so nothing is judged" >&2
  exit 0
fi
if ! cmd=$(jq -r 'if type == "object" then .tool_input.command? // empty else error end' 2>/dev/null); then
  echo "browser-profile-guard: the hook payload is not a JSON object, so nothing is judged" >&2
  exit 0
fi
[[ -z "$cmd" ]] && exit 0

deny() {
  jq -n --arg r "$1" '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:$r}}'
  exit 0
}

grep -qiE 'chrome\.exe|xdg-open|wslview|explorer\.exe|cmd\.exe|start-process|url\.dll|auth +login|npm +login' <<<"$cmd" || exit 0

# shellcheck source=scripts/lib/config-dir.sh
if ! source "${BASH_SOURCE[0]%/*}/lib/config-dir.sh" 2>/dev/null; then
  echo "browser-profile-guard: no lib/config-dir.sh beside it, so nothing is judged" >&2
  exit 0
fi
claude_json=
config_json claude_json
email=$(jq -r '.oauthAccount.emailAddress // empty' "$claude_json" 2>/dev/null)
profile='' profile_email=''
if [[ -n "$email" ]]; then
  shopt -s nullglob
  stores=("${BROWSER_GUARD_WINDOWS_USERS:-/mnt/c/Users}"/*/AppData/Local/Google/Chrome/'User Data'/'Local State')
  shopt -u nullglob
  if [[ "${#stores[@]}" -eq 1 ]]; then
    matches=$(jq -r --arg e "$email" '.profile.info_cache // {} | to_entries | map(select((.value.user_name? | strings | ascii_downcase) == ($e | ascii_downcase))) | if length == 1 then .[0].key else empty end' "${stores[0]}" 2>/dev/null)
    [[ -n "$matches" ]] && profile=$matches profile_email=$email
  fi
fi
opener='<the workflow-core checkout>/scripts/open-in-chrome.mts'
sign_in='<the workflow-core checkout>/scripts/claude-sign-in.mts'
# shellcheck source=scripts/lib/script-path.sh
if source "${BASH_SOURCE[0]%/*}/lib/script-path.sh" 2>/dev/null; then
  opener=$(script_path open-in-chrome.mts)
  sign_in=$(script_path claude-sign-in.mts)
fi
opener="node $opener --profile"
if [[ -n "$profile" ]]; then
  open_right="Open it with: $opener ${profile@Q} '<url>' — the profile signed in to $profile_email."
else
  open_right="No single Chrome profile could be matched to this session's account, so open it with: $opener '<the profile directory signed in to that account>' '<url>'."
fi
picker='Name a profile to the founder by its account, never by its directory; its number in Chrome'"'"'s profile picker is in the machine note the `browser-ladder` skill names.'

run=$(
  printf '%s' "$cmd" | perl /dev/fd/3 3<<'PERL'
use strict;
use warnings;

my $SHELL_NAMES = 'bash|sh|zsh|dash|ksh|script|su';
my $INTERP_NAMES = 'node|python3?|perl|ruby';
my $SHELLS = qr/^(?:$SHELL_NAMES)$/;
my $INTERPS = qr/^(?:$INTERP_NAMES)$/;
my $PASSERS = qr/^(?:cmd|powershell|pwsh|rundll32)(?:\.exe)?$/i;
my $LEADERS = qr/^(?:sudo|doas|nohup|setsid|coproc|env|exec|command|builtin|nice|time|timeout|stdbuf|xargs|watch|export|local|declare|readonly|typeset|if|then|else|elif|do|while|until|!|\{)$/;

my @written;
my @commands;

# workflow-core#6129
sub mask_unlaunched_chrome {
  my ($text) = @_;
  my $launches = $text =~ m{
    \b[a-z][a-z0-9+.-]*://
    | \b(?:file|about|chrome|data|edge|mailto):
    | \$env:
    | \bStart-Process\b | \bstart\s | \bInvoke-Item\b | \bShellExecute | \bShell\.Application
    | \bsubprocess\b | \bPopen\b | \bos\.(?:system|exec\w*|spawn\w*|startfile|popen)\b
    | \bchild_process\b | \bspawn(?:Sync)?\s*\( | \bexec(?:File|Sync|FileSync)?\s*\( | \bsystem\s*\(
    | &\s*["'\$]
    | (?:^|[;&|\n\{])\s*["']?(?:[^\s"']*[\\/])?chrome\.exe
  }xi;
  $text =~ s/chrome\.exe/chrome_exe/gi unless $launches;
  return $text;
}

sub dq {
  my ($s, $to_end) = @_;
  my $plain = $to_end ? qr/\G(?:[^\\`\$]+|\\.?|\$(?!\())/s : qr/\G(?:[^\\"`\$]+|\\.?|\$(?!\())/s;
  my $start = pos($$s) // 0;
  my $subs = '';
  while (1) {
    if ($$s =~ /$plain/gc) { }
    elsif ($$s =~ /\G\$\(/gc) { $subs .= ' $(' . scan($s, ')') . ')' }
    elsif ($$s =~ /\G`/gc) { $subs .= ' `' . scan($s, '`') . '`' }
    else { last }
  }
  my $raw = substr($$s, $start, (pos($$s) // 0) - $start);
  $$s =~ /\G"/gc unless $to_end;
  return ($raw, $subs);
}

sub scan {
  my ($s, $end) = @_;
  my ($out, $word, $in_word, $depth, $line_at, @docs) = ('', '', 0, 0, 0);
  my $before_command = 1;
  my $after_leader = 0;
  my $leader_option = 0;
  my $names_shell = 0;
  my $names_interp = 0;
  my $names_passer = 0;
  my $names_eval = 0;
  my $strings_run = 0;
  my $here_string = 0;
  my $redirect_to = 0;

  my $end_word = sub {
    return unless $in_word;
    (my $base = $word) =~ s{.*/}{};
    if ($before_command && !$redirect_to) {
      my $was_option = $leader_option;
      $leader_option = 0;
      if ($word =~ /^[A-Za-z_]\w*=/) { }
      elsif ($base =~ $LEADERS) { $after_leader = 1 }
      elsif ($after_leader && $word =~ /^-/) { $leader_option = 1 }
      elsif ($after_leader && $word =~ /^[\d.]+[smhd]?$/) { }
      elsif ($was_option && $word !~ m{/}) { }
      else { $before_command = 0; push @commands, $word }
    }
    if ($base =~ $SHELLS) { $names_shell = 1 }
    elsif ($base =~ $INTERPS) { $names_interp = 1 }
    elsif ($base =~ $PASSERS) { $names_passer = $strings_run = 1 }
    elsif ($base eq 'eval') { $names_eval = $strings_run = 1 }
    elsif ($names_shell && $word =~ /^-[A-Za-z]*c[A-Za-z]*$/) { $strings_run = 1 }
    elsif ($names_interp && $word =~ /^-[A-Za-z]*[ce][A-Za-z]*$/) { $strings_run = 1 }
    ($word, $in_word, $here_string, $redirect_to) = ('', 0, 0, 0);
  };
  my $new_command = sub {
    $end_word->();
    ($before_command, $after_leader, $leader_option, $names_shell, $names_interp, $names_passer, $names_eval, $strings_run) = (1, 0, 0, 0, 0, 0, 0, 0);
  };
  my $quoted = sub {
    my ($q, $text, $subs) = @_;
    $in_word = 1;
    if ($before_command || $text =~ m{^(?:[A-Za-z]:)?[/\\].*\.exe$}i) { $out .= "$q$text$q" }
    elsif ($strings_run || ($here_string && ($names_shell || $names_interp))) {
      my $shell_text = !$names_passer && ($names_shell || $names_eval);
      if ($shell_text && $text !~ /\$\(|`/) {
        my $x = $text;
        $out .= ';' . scan(\$x, '') . ';';
      }
      elsif ($shell_text) { $out .= "$q$text$q" }
      else { $out .= $q . mask_unlaunched_chrome($text) . "$q$subs" }
    }
    else { $out .= '"' . $subs . ($text =~ /https?:/i ? 'https:' : '') . '"' }
    $word .= $text;
  };
  my $bodies = sub {
    my $how = 'drop';
    my $line = substr($out, $line_at);
    while ($line =~ /(?:^|[\s;&|(])(?:\S*\/)?($SHELL_NAMES|$INTERP_NAMES|powershell|pwsh|cmd)(?:\.exe)?((?:[ \t]+-\S*)*)([ \t]*(?:$|[;&|)<>]))?/mgi) {
      my ($prog, $flags, $tail) = ($1, $2, $3);
      my $shell = $prog =~ $SHELLS;
      next unless defined $tail || ($shell && $flags =~ /(?:^|\s)-\w*s/);
      $how = $shell ? 'shell' : 'raw';
      last;
    }
    my ($file) = $line =~ /(?:>>?|\btee(?:[ \t]+-\S+)*)[ \t]*([^\s;&|<>()]+)/;
    for my $d (@docs) {
      my ($dash, $literal, $delim) = @$d;
      my $body = '';
      while ($$s =~ /\G([^\n]*)(\n|\z)/gc) {
        my ($l, $nl) = ($1, $2);
        (my $cmp = $l) =~ s/^\t+// if $dash;
        last if ($dash ? $cmp : $l) eq $delim;
        $body .= "$l\n";
        last if $nl eq '';
      }
      if ($how eq 'shell') { $out .= ';' . scan(\$body, '') . ';' }
      elsif ($how eq 'raw') { $out .= mask_unlaunched_chrome($body) }
      else {
        push @written, [$file, $body] if defined $file;
        $out .= (dq(\$body, 1))[1] unless $literal;
      }
    }
    @docs = ();
  };

  while (1) {
    if ((pos($$s) // 0) >= length $$s) { last }
    elsif ($$s =~ /\G\\\n/gc) { }
    elsif ($$s =~ /\G(\\.)/gcs) { $out .= $1; $word .= substr($1, 1); $in_word = 1 }
    elsif ($$s =~ /\G\$'((?:[^'\\]|\\.)*)'?/gcs) { $quoted->("'", $1, '') }
    elsif ($$s =~ /\G'([^']*)'?/gc) { $quoted->("'", $1, '') }
    elsif ($$s =~ /\G"/gc) { $quoted->('"', dq($s, 0)) }
    elsif ($$s =~ /\G`/gc) {
      last if $end eq '`';
      $out .= '`' . scan($s, '`') . '`';
      ($word, $in_word) = ($word . 'x', 1);
    }
    elsif ($$s =~ /\G\$\(/gc) {
      $out .= '$(' . scan($s, ')') . ')';
      ($word, $in_word) = ($word . 'x', 1);
    }
    elsif ($$s =~ /\G\(/gc) { $new_command->(); $depth++; $out .= '(' }
    elsif ($$s =~ /\G\)/gc) {
      last if $end eq ')' && !$depth;
      $new_command->();
      $depth--;
      $out .= ')';
    }
    elsif (!$in_word && $$s =~ /\G#[^\n]*/gc) { }
    elsif ($$s =~ /\G([ \t]+)/gc) { $end_word->(); $out .= $1 }
    elsif ($$s =~ /\G\n/gc) {
      $new_command->();
      $out .= "\n";
      $bodies->() if @docs;
      $line_at = length $out;
    }
    elsif ($$s =~ /\G([;&|]+)/gc) { $new_command->(); $out .= $1 }
    elsif ($$s =~ /\G<<</gc) { $end_word->(); $out .= '<<<'; $here_string = 1 }
    elsif ($$s =~ /\G<<(-?)[ \t]*([^\s;&|<>()]+)/gc) {
      my ($dash, $delim) = ($1, $2);
      $end_word->();
      $out .= "<<$dash$delim";
      my $literal = $delim =~ /['"\\]/ ? 1 : 0;
      $delim =~ s/['"\\]//g;
      push @docs, [$dash, $literal, $delim];
    }
    elsif ($$s =~ /\G([<>]&?)/gc) { $end_word->(); $out .= $1; $redirect_to = 1 }
    elsif ($$s =~ /\G([^\s\\'"`\$()#;&|<>]+|.)/gcs) { $out .= $1; $word .= $1; $in_word = 1 }
    else { last }
  }
  $end_word->();
  return $out;
}

local $/;
my $cmd = <STDIN>;
my $run = scan(\$cmd, '');
for my $w (@written) {
  my ($file, $body) = @$w;
  (my $name = $file) =~ s{.*/}{};
  my $n = quotemeta $name;
  $run .= "\n$body" if $run =~ /(?:^|[\s;&|(])(?:\S*\/)?(?:$SHELL_NAMES|$INTERP_NAMES|source|\.)(?:[ \t]+-\S+)*[ \t]+\S*\/?$n\b/m
    || grep { m{(?:^|/)$n$} && m{/} } @commands;
}
print $run;
PERL
) || {
  echo "browser-profile-guard: the scan failed, so the raw command is matched" >&2
  run=$cmd
}

launched=$(sed -E 's/(^|[;&|(])[[:space:]]*(grep|rg|ls|stat)[[:space:]][^;&|()`]*/\1/g' <<<"$run")
if grep -qiE '(^|[^a-z0-9_.-])chrome\.exe' <<<"$launched"; then
  deny "A page chrome.exe opens directly is on no record, so nothing closes it, and from a background job it may not open at all. $open_right $picker"
fi

if grep -qiE '(^|[;&|(`][ ]*)([^ ]*/)?(xdg-open|wslview)([ ]|$)|explorer\.exe[^;&|]*https?:|cmd\.exe[^;&|]*start[^;&|]*https?:|start-process[^;&|]*https?:|url\.dll' <<<"$run"; then
  deny "This opens the URL in the Windows default browser, which opens whichever profile Chrome picks, not this session's. $open_right $picker"
fi

# claude-route-exempt: workflow-core#5540
claude_login='claude(\.exe)?"? +auth +login'
# gh-route-exempt: workflow-core#5540
gh_login='gh +auth +login[^;&|]*--web'
if grep -qiE "($claude_login|$gh_login|npm +login)" <<<"$run" && ! { grep -qF 'WSLENV=BROWSER/w' <<<"$cmd" && grep -qiF 'BROWSER='"'"'C:\Windows\System32\where.exe' <<<"$cmd"; }; then
  deny "This tool opens the Windows default browser itself, so its tab lands in whichever profile Chrome picks, not this session's. Never hand that to the founder. Prefix it with BROWSER='C:\\Windows\\System32\\where.exe' WSLENV=BROWSER/w to disable the opener, then open its link yourself. $open_right For a Claude login, run this one command instead: node $sign_in --config-dir <dir> --account <email>. $picker"
fi
exit 0
