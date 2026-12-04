import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import blocked


@pytest.mark.parametrize(
    "cmd",
    [
        "cat <<EOF > notes.md\nnpm run test passes\nEOF",
        "git add x && git -c core.editor=true commit -F- <<'EOF'\nRun npm run test\nEOF",
        'grep -n "x\npytest -q" log.txt',
        'echo \'{"command":"a\n npm test"}\' | node scripts/guard-dispatch.js',
        "cat scripts/vitest.config.ts",
        "# a comment that isn't a test\necho done",
    ],
)
def test_text_inside_a_heredoc_a_quote_a_comment_or_a_file_name_runs_no_test(cmd):
    assert blocked.test_kind(cmd) is None


def test_a_test_after_a_heredoc_still_counts():
    assert (
        blocked.test_kind("cat <<EOF > x\nhi\nEOF\nnpm run test -- a.test.ts")
        == "named"
    )


@pytest.mark.parametrize(
    "cmd",
    [
        "node scripts/queue-run.js --tsc",
        "npm run typecheck && npm run test -- a.test.ts",
    ],
)
def test_a_call_that_type_checks_by_either_spelling_is_the_tsc_class(cmd):
    assert blocked.test_kind(cmd) == "tsc"


def test_a_type_check_alone_by_npm_is_no_test_call():
    assert blocked.test_kind("npm run typecheck") is None


@pytest.mark.parametrize(
    "cmd",
    [
        "ruff check x.py && python3 -m pytest x_test.py && node scripts/commit-paths.js -m m x.py",
        "npm run test -- a.test.ts && git commit -m done",
    ],
)
def test_a_call_that_commits_is_the_commit_class(cmd):
    assert blocked.test_kind(cmd) == "commit"


def test_a_wait_on_a_run_is_named_by_either_waiter():
    assert blocked.is_wait("node scripts/in-flight-runs.js wait")
    assert blocked.is_wait("bash scripts/bg-run.sh wait suite")
    assert not blocked.is_wait("echo 'in-flight-runs.js wait'")
