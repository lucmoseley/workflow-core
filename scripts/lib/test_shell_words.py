import os
import re
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from shell_words import (
    VALUED_FLAGS_OF_WRAPPER,
    VALUED_GIT_OPTIONS,
    commands,
    from_program,
    git_subcommand,
    heredocs,
    script_args,
)


# #7443
@pytest.mark.parametrize(
    ("cmd", "want"),
    [
        pytest.param(
            "a x; b && c || d | e & f",
            [["a", "x"], ["b"], ["c"], ["d"], ["e"], ["f"]],
            id="separators",
        ),
        pytest.param(
            "echo 'a; b' \"c && d\"", [["echo", "a; b", "c && d"]], id="quotes"
        ),
        pytest.param('echo "a\\"b" \\$x', [["echo", 'a"b', "$x"]], id="escapes"),
        pytest.param("a \\\n  b", [["a", "b"]], id="continued-line"),
        pytest.param("a # b; c\nd", [["a"], ["d"]], id="comment"),
        pytest.param("echo a#b", [["echo", "a#b"]], id="hash-inside-word"),
        pytest.param(
            "cat <<EOF > x\nb; c\nEOF\nd", [["cat", ">", "x"], ["d"]], id="heredoc"
        ),
        pytest.param(
            "cat <<'E' <<-\"F\"\nb\nE\n\tc\n\tF\nd", [["cat"], ["d"]], id="two-heredocs"
        ),
        pytest.param("cat <<\\EOF\nb\nEOF\nd", [["cat"], ["d"]], id="escaped-opener"),
        pytest.param(
            'grep x <<< "$v"\nd', [["grep", "x", "<<<", "$v"], ["d"]], id="here-string"
        ),
        pytest.param(
            "echo $((x << 2))\nd", [["echo", "$((x << 2))"], ["d"]], id="arith-shift"
        ),
        pytest.param("(( x << 2 ))\nd", [["d"]], id="arith-command"),
        pytest.param(
            'echo "${x:-a b}"; d', [["echo", "${x:-a b}"], ["d"]], id="parameter"
        ),
        pytest.param(
            "a 2>&1 x <&3 &>log; b &>>log",
            [["a", "2>&1", "x", "<&3", "&>log"], ["b", "&>>log"]],
            id="redirections",
        ),
        pytest.param("(cd w && b)", [["cd", "w"], ["b"]], id="subshell"),
        pytest.param(
            "n=$(gh x 2)", [["gh", "x", "2"], ["n=$(gh x 2)"]], id="substitution"
        ),
        pytest.param(
            'git commit -m "$(cat <<\'EOF\'\nsays "hi; b\nEOF\n)"\nd',
            [
                ["cat"],
                ["git", "commit", "-m", "$(cat <<'EOF'\n)"],
                ["d"],
            ],
            id="heredoc-in-quoted-substitution",
        ),
        pytest.param("echo 'open; b", [], id="unterminated-quote"),
        pytest.param("echo $(b", [], id="unterminated-substitution"),
        pytest.param(
            "timeout 9 bash -lc 'a; b x'", [["a"], ["b", "x"]], id="bash-c-payload"
        ),
        pytest.param("sh -c", [["sh", "-c"]], id="no-payload"),
        pytest.param(
            "/bin/bash -o pipefail -ec 'a x'", [["a", "x"]], id="payload-past-options"
        ),
        pytest.param(
            "bash --rcfile f -Eeuc 'a x'",
            [["a", "x"]],
            id="payload-past-valued-options",
        ),
        pytest.param(
            "bash x.sh -exec y; z",
            [["bash", "x.sh", "-exec", "y"], ["z"]],
            id="script-flag-not-payload",
        ),
        pytest.param(
            "a && echo $'b\\'c; d' e",
            [["a"], ["echo", "b'c; d", "e"]],
            id="ansi-c-quote",
        ),
    ],
)
def test_a_command_line_splits_into_the_simple_commands_bash_runs(cmd, want):
    assert commands(cmd) == want


# #7601
@pytest.mark.parametrize(
    ("cmd", "want"),
    [
        pytest.param(
            "n=`gh x 2`; d", [["gh", "x", "2"], ["n=`gh x 2`"], ["d"]], id="backtick"
        ),
        pytest.param(
            'echo "a `gh x` b"',
            [["gh", "x"], ["echo", "a `gh x` b"]],
            id="quoted-backtick",
        ),
        pytest.param(
            'gh pr create --body "`cat <<EOF\nb; c\nEOF\n`"',
            [["cat"], ["gh", "pr", "create", "--body", "`cat <<EOF\n`"]],
            id="heredoc-in-backtick",
        ),
        pytest.param(
            "echo ${x:-$(gh y)} d",
            [["gh", "y"], ["echo", "${x:-$(gh y)}", "d"]],
            id="substitution-in-parameter",
        ),
        pytest.param(
            "echo ${x:-`gh y`}",
            [["gh", "y"], ["echo", "${x:-`gh y`}"]],
            id="backtick-in-parameter",
        ),
        pytest.param(
            "echo ${x:-$(cat <<EOF\nb }\nEOF\n)}",
            [["cat"], ["echo", "${x:-$(cat <<EOF\n)}"]],
            id="heredoc-in-parameter",
        ),
        pytest.param(
            "echo ${x:-${y:-$(gh z)}}",
            [["gh", "z"], ["echo", "${x:-${y:-$(gh z)}}"]],
            id="nested-parameter",
        ),
        pytest.param('echo "\\`gh x\\`"', [["echo", "`gh x`"]], id="escaped-backtick"),
        pytest.param("echo `b", [], id="unterminated-backtick"),
        pytest.param(
            "echo `x # y`\ngh z",
            [["x"], ["echo", "`x # y`"], ["gh", "z"]],
            id="comment-in-backtick",
        ),
        pytest.param(
            "echo `echo \\`gh y\\``",
            [["gh", "y"], ["echo", "`gh y`"], ["echo", "`echo `gh y``"]],
            id="nested-backtick",
        ),
        pytest.param(
            'echo "`echo \\"q\\"`"',
            [["echo", "q"], ["echo", '`echo "q"`']],
            id="quote-escaped-in-backtick",
        ),
        pytest.param(
            "echo ${x:-'}'} ${y:-\"}\"}; d",
            [["echo", "${x:-'}'}", '${y:-"}"}'], ["d"]],
            id="quoted-brace-in-parameter",
        ),
        pytest.param(
            "echo ${x:-'$(gh y)'}",
            [["echo", "${x:-'$(gh y)'}"]],
            id="single-quoted-in-parameter",
        ),
        pytest.param(
            "echo \"${x:-'$(gh y)'}\"",
            [["gh", "y"], ["echo", "${x:-'$(gh y)'}"]],
            id="single-quote-literal-in-quoted-parameter",
        ),
        pytest.param("echo ${x; d", [], id="unterminated-parameter"),
        pytest.param(
            'echo "${x:-\'"\'}"; d',
            [["echo", "${x:-'\"'}"], ["d"]],
            id="double-quote-literal-in-single-quote-in-quoted-parameter",
        ),
        pytest.param(
            "echo \"${x:-'\\'}\"; d",
            [["echo", "${x:-'\\'}"], ["d"]],
            id="backslash-literal-in-single-quote-in-quoted-parameter",
        ),
        pytest.param(
            'echo "${x:-\'it"s\'}"; d',
            [["echo", "${x:-'it\"s'}"], ["d"]],
            id="lone-double-quote-in-single-quote-in-quoted-parameter",
        ),
        pytest.param(
            'echo "${x:-`echo \\"a;gh y\\"`}"',
            [["echo", '"a'], ["gh", 'y"'], ["echo", '${x:-`echo \\"a;gh y\\"`}']],
            id="backtick-in-quoted-parameter-keeps-escaped-quote",
        ),
    ],
)
def test_backticks_and_substitutions_inside_parameters_are_descended(cmd, want):
    assert commands(cmd) == want


# #7449
@pytest.mark.parametrize(
    ("cmd", "want"),
    [
        pytest.param("cat <<EOF > x\nb; c\n  d\nEOF\ne", ["b; c\n  d\n"], id="body"),
        pytest.param(
            "cat <<'E' <<-\"F\"\nb\nE\n\tc\n\tF\nd", ["b\n", "\tc\n"], id="two"
        ),
        pytest.param(
            "x \"$(cat <<'E'\nb\nE\n)\"; cat <<F\nc",
            ["b\n", "c"],
            id="nested-and-unclosed",
        ),
        pytest.param(
            "bash -c 'python3 - <<P\nb\nP'", ["b\n"], id="inside-bash-c-payload"
        ),
        pytest.param("echo b <<< c", [], id="here-string"),
        pytest.param("cat <<E\nb\nE\necho 'open", [], id="unterminated-quote"),
        pytest.param(
            'gh pr create --body "`cat <<EOF\nb\nEOF\n`"', ["b\n"], id="in-backtick"
        ),
        pytest.param("echo ${x:-$(cat <<EOF\nb\nEOF\n)}", ["b\n"], id="in-parameter"),
        pytest.param("x=`cat <<E\nb\nE`; d", ["b\n"], id="closed-by-backtick"),
    ],
)
def test_heredoc_bodies_are_handed_back_in_order(cmd, want):
    assert heredocs(cmd) == want


# #7443
@pytest.mark.parametrize(
    ("words", "want"),
    [
        pytest.param(["X=1", "env", "Y=2", "a", "b"], ["a", "b"], id="assignments"),
        pytest.param(["do", "then", "if", "!", "a"], ["a"], id="keywords"),
        pytest.param(["timeout", "-k", "5", "-v", "60", "a"], ["a"], id="timeout"),
        pytest.param(
            ["nice", "-n", "10", "ionice", "-c", "3", "a"], ["a"], id="nice-ionice"
        ),
        pytest.param(
            ["bash", "scripts/bg-run.sh", "run", "n", "a"], ["a"], id="bg-run"
        ),
        pytest.param(
            ["bash", "scripts/bg-run.sh", "wait", "n"],
            ["scripts/bg-run.sh", "wait", "n"],
            id="bg-run-wait",
        ),
        pytest.param(["sudo", "-u", "x", "-E", "a"], ["a"], id="sudo"),
        pytest.param(["sudo", "--user", "x", "-T", "9", "a"], ["a"], id="sudo-long"),
        pytest.param(["sudo", "-c", "cls", "a"], ["a"], id="sudo-login-class"),
        pytest.param(["sudo", "-h", "a", "b"], ["a", "b"], id="sudo-bare-host"),
        pytest.param(["sudo", "-hbox", "a"], ["a"], id="sudo-attached-host"),
        pytest.param(["setsid", "nohup"], [], id="wrappers-only"),
    ],
)
def test_the_program_starts_past_assignments_wrappers_and_keywords(words, want):
    assert from_program(words) == want


# #7443
@pytest.mark.parametrize(
    ("words", "want"),
    [
        pytest.param(["node", "/a/scripts/x.js", "1"], ["1"], id="node"),
        pytest.param(["bash", "x.js", "1"], ["1"], id="bash"),
        pytest.param(["/usr/bin/bash", "x.js", "1"], ["1"], id="interpreter-path"),
        pytest.param(
            ["node", "scripts/lib/resolve-core.js", "scripts/x.js", "1"],
            ["1"],
            id="launcher",
        ),
        pytest.param(["timeout", "60", "x.js"], [], id="wrapped"),
        pytest.param(["sh", "x.js", "1"], None, id="sh"),
        pytest.param(["source", "x.js"], None, id="sourced"),
        pytest.param(["cat", "x.js"], None, id="named-not-run"),
        pytest.param(["node", "notx.js"], None, id="other-script"),
    ],
)
def test_a_scripts_arguments_are_read_past_its_interpreter_and_launcher(words, want):
    assert script_args(words, "x.js") == want


# #7449, #7450
@pytest.mark.parametrize(
    ("words", "want"),
    [
        pytest.param(
            ["git", "-C", "w", "-c", "a=b", "commit", "-m", "x"],
            ["commit", "-m", "x"],
            id="valued",
        ),
        pytest.param(["git", "--git-dir", "/w/.git", "push"], ["push"], id="git-dir"),
        pytest.param(["git", "--attr-source", "t", "log"], ["log"], id="attr-source"),
        pytest.param(["git", "--no-pager", "diff"], ["diff"], id="flag"),
        pytest.param(["env", "X=1", "git", "push"], ["push"], id="wrapped"),
        pytest.param(["X=1", "/usr/bin/git", "show"], ["show"], id="by-path"),
        pytest.param(["git"], [], id="bare"),
        pytest.param(["echo", "git", "push"], [], id="not-git"),
    ],
)
def test_the_git_subcommand_starts_past_gits_own_options(words, want):
    assert git_subcommand(words) == want


def test_gits_valued_options_are_the_set_the_js_guards_step():
    with open(os.path.join(os.path.dirname(__file__), "git-options.js")) as f:
        js = re.findall(r'^\t"(-[^"]+)",$', f.read(), re.M)
    assert sorted(VALUED_GIT_OPTIONS) == sorted(js)


def test_sudos_valued_options_are_the_set_the_js_splitter_steps():
    with open(os.path.join(os.path.dirname(__file__), "shell-words.js")) as f:
        js = re.search(r'^\t\t\t"(-C [^"]+)",$', f.read(), re.M).group(1)
    want = sorted(flag for flag in js.split() if not flag.endswith("?"))
    assert sorted(VALUED_FLAGS_OF_WRAPPER["sudo"]) == want
