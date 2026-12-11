import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from shell_words import commands, git_subcommand, heredocs, script_args


# #7805
@pytest.mark.parametrize(
    ("cmd", "want"),
    [
        pytest.param("a x; b && c | d", [["a", "x"], ["b"], ["c"], ["d"]], id="split"),
        pytest.param(
            "env X=1 timeout 9 bash -lc 'a; b x'", [["a"], ["b", "x"]], id="-c"
        ),
        pytest.param("n=$(gh x 2)", [["gh", "x", "2"]], id="substitution"),
        pytest.param("eval 'gh y'", [["gh", "y"]], id="eval"),
    ],
)
def test_python_sees_the_js_readers_commands(cmd, want):
    assert commands(cmd) == want


# #7805
def test_a_commands_git_subcommand_and_file_redirects_come_with_it():
    [words] = commands("git -C w -c a=b commit -m x > out 2>&1")
    assert git_subcommand(words) == ["commit", "-m", "x"]
    assert words.redirects == ["out"]


# #7805
def test_a_command_the_reader_throws_on_runs_none_and_says_so(capsys):
    assert commands(1) == []
    assert "fail-open: reading the command as running none" in capsys.readouterr().err


# #7805
def test_heredoc_bodies_are_handed_back():
    assert heredocs("cat <<E > x\nb; c\nE\nd") == ["b; c"]


# #7443
@pytest.mark.parametrize(
    ("cmd", "want"),
    [
        pytest.param("node /a/scripts/x.js 1", ["1"], id="node"),
        pytest.param("/usr/bin/bash x.js 1", ["1"], id="interpreter-path"),
        pytest.param(
            "node scripts/lib/resolve-core.js scripts/x.js 1", ["1"], id="launcher"
        ),
        pytest.param("sh x.js 1", None, id="sh"),
        pytest.param("cat x.js", None, id="named-not-run"),
    ],
)
def test_a_scripts_arguments_are_read_past_its_interpreter_and_launcher(cmd, want):
    [words] = commands(cmd)
    assert script_args(words, "x.js") == want
