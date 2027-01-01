import json
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import blocked

SPELLINGS = os.path.join(
    os.path.dirname(__file__), "..", "lib", "fixtures", "launch-spellings.json"
)
with open(SPELLINGS, encoding="utf-8") as f:
    LAUNCH_SPELLINGS = [(row["command"], row["form"]) for row in json.load(f)]


# #8533
@pytest.mark.parametrize(("cmd", "form"), LAUNCH_SPELLINGS)
def test_each_launch_spelling_and_no_lookalike_reads_as_a_test(cmd, form):
    assert (blocked.test_kind(cmd) is not None) is (form is not None)


def test_a_queued_large_job_is_no_test_call():
    cmd = "node scripts/queue-run.js --large 6000 -- python3 scripts/cut-out.py a"
    assert blocked.test_kind(cmd) is None


def test_a_queued_browser_check_is_no_test_call():
    cmd = "node scripts/queue-run.js --browser -- python3 scripts/check-layout.py a"
    assert blocked.test_kind(cmd) is None


# #6447
@pytest.mark.parametrize(
    "cmd",
    [
        "cat <<EOF > notes.md\nnpm run test passes\nEOF",
        "git add x && git -c core.editor=true commit -F- <<'EOF'\nnpm run test passes\nEOF",
        'grep -n "x\npytest -q" log.txt',
        'echo \'{"command":"a\n npm test"}\' | node scripts/guard-dispatch.js',
        "cat scripts/vitest.config.ts",
        "true; vitest.config.ts",
        'gh issue comment 1 --body "$(cat <<\'EOF\'\nsays "hi\nnpm run test passes\nEOF\n)"',
        "# a comment that isn't a test\necho done",
    ],
)
def test_text_inside_a_heredoc_a_quote_a_comment_or_a_file_name_runs_no_test(cmd):
    assert blocked.test_kind(cmd) is None


# #6447
@pytest.mark.parametrize(
    "cmd",
    [
        "cat <<EOF > x\nhi\nEOF\nnpm run test -- a.test.ts",
        'python3 -c "x = 1 << shift"\nnpm run test -- a.test.ts',
        "echo $((x << shift))\nnpm run test -- a.test.ts",
        "bash -c 'npm run test -- a.test.ts'",
    ],
)
def test_a_test_after_a_heredoc_or_a_shift_counts_unlike_test_text_inside_a_heredoc_a_quote_a_comment_or_a_file_name_runs_no_test(
    cmd,
):
    assert blocked.test_kind(cmd) == "named"


# #6447
@pytest.mark.parametrize(
    "cmd",
    [
        "npm run typecheck && npm run test -- a.test.ts",
        "node scripts/queue-run.js --tsc -- tsc --noEmit && npm run test -- a.test.ts",
    ],
)
def test_a_call_that_type_checks_by_either_spelling_and_tests_is_the_tsc_class(cmd):
    assert blocked.test_kind(cmd) == "tsc"


# #6837
@pytest.mark.parametrize(
    "cmd",
    [
        "npm run typecheck",
        "node scripts/queue-run.js --tsc -- tsc --noEmit",
        "npm run typecheck && node scripts/queue-run.js --tsc -- tsc -p x.json",
    ],
)
def test_a_type_check_alone_by_either_spelling_is_no_test_call_unlike_test_a_call_that_type_checks_by_either_spelling_and_tests_is_the_tsc_class(
    cmd,
):
    assert blocked.test_kind(cmd) is None


# #6447
@pytest.mark.parametrize(
    "cmd",
    [
        "ruff check x.py && python3 -m pytest x_test.py && node scripts/commit-paths.js -m m x.py",
        "npm run test -- a.test.ts && git commit -m done",
        "npm run test -- a.test.ts && git -c core.editor=true commit -m x",
        "npm run test -- a.test.ts && git -C ../wt commit -m x",
        "git commit -m x > log; npm run test -- a.test.ts",
        "git commit -m 'drop head -n 5' && npm run test -- a.test.ts",
    ],
)
def test_a_call_that_commits_is_the_commit_class(cmd):
    assert blocked.test_kind(cmd) == "commit"


# #6447
def test_a_wait_on_a_run_is_named_by_either_waiter():
    assert blocked.is_wait("node scripts/in-flight-runs.js wait")
    assert blocked.is_wait("bash scripts/bg-run.sh wait suite")
    assert not blocked.is_wait("echo 'in-flight-runs.js wait'")


# #6447
@pytest.mark.parametrize(
    "cmd",
    [
        "git init t && git -C t -c user.email=a@b commit -m x && npm run test -- a.test.ts",
        "git commit --no-verify -m x && npm run test -- a.test.ts",
        "git commit -qn -m x && npm run test -- a.test.ts",
        "git -c core.hooksPath=/dev/null commit -m x && npm run test -- a.test.ts",
        "git -C /tmp/t init && git commit -m x && npm run test -- a.test.ts",
        "node scripts/commit-paths.js --no-verify -m x a.py && npm run test -- a.test.ts",
    ],
)
def test_a_commit_that_runs_no_gate_leaves_a_test_unlike_test_a_call_that_commits_is_the_commit_class(
    cmd,
):
    assert blocked.test_kind(cmd) == "named"


# #6836
@pytest.mark.parametrize(
    ("cmd", "direct"),
    [
        ("npx vitest run a.test.ts", True),
        ("cd x && node_modules/.bin/vitest run a.test.ts", True),
        ("node_modules/.bin/vitest run a.test.ts && npm run test", False),
        ("node scripts/run-vitest.js a.test.ts", False),
        ("echo done", False),
        ("npm run typecheck && npx vitest run a.test.ts", True),
        (
            "node scripts/queue-run.js --tsc -- tsc --noEmit && npx vitest run a.test.ts",
            True,
        ),
    ],
)
def test_a_direct_vitest_call_runs_no_wrapper_anywhere_in_the_command(cmd, direct):
    assert blocked.is_direct_vitest(cmd) is direct


# #6837
def test_a_tsc_flag_past_the_command_separator_is_the_wrapped_commands_own():
    assert (
        blocked.test_kind("node scripts/queue-run.js -- npx vitest run --tsc a.test.ts")
        == "named"
    )


@pytest.mark.parametrize(
    ("cmd", "kind"),
    [
        (".venv/bin/pytest x_test.py", "pytest"),
        ("python3 -X dev -m pytest", "pytest"),
        ("py.test tests/", "pytest"),
        ("npm run test:e2e", "bare"),
        ("python3 -m unittest", "other"),
        ("node --test", "other"),
        ("node scripts/lib/resolve-core.js scripts/run-vitest.js", "bare"),
        ("node scripts/my-run-vitest.js", None),
        ("npm run test:changed", "changed"),
        ("npm run t", None),
    ],
)
def test_a_test_runs_by_its_program_word_not_a_substring_of_it(cmd, kind):
    assert blocked.test_kind(cmd) == kind


# #7965
def test_a_call_of_the_adopters_own_test_command_is_a_test_call():
    own = ["bash", "test/all.sh"]
    assert blocked.test_kind("bash test/all.sh 2>&1 | tail -5", own) == "bare"
    assert blocked.test_kind("bash test/all.sh", None) is None
    assert blocked.test_kind("bash test/other.sh", own) is None
