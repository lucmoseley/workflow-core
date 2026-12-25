import json
import os
import subprocess
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
SID = "0123abcd-0000-4000-8000-00000000000a"
TORN = '{"at": "2026-11-30T'


def write(path, rows, torn=False):
    path.write_text(
        "".join(json.dumps(r) + "\n" for r in rows) + (TORN + "\n" if torn else "")
    )
    return path


def run(script, *args, check=True):
    return subprocess.run(
        [sys.executable, "-I", os.path.join(HERE, script), *map(str, args)],
        capture_output=True,
        text=True,
        check=check,
    )


RUN = {
    "startedAt": "2026-11-30T10:06:00Z",
    "at": "2026-11-30T12:00:00Z",
    "_k": "named",
    "_v": "green",
    "sessionId": SID,
}


def inputs(tmp_path, *, torn=False, runs=(RUN,)):
    runs = write(tmp_path / "runs.jsonl", list(runs))
    exit_ = {"at": "2026-11-30T10:06:00Z", "waitS": 360, "session": SID}
    return runs, write(tmp_path / "ql.jsonl", [exit_], torn=torn)


def base_call():
    return {
        "repo": "workflow-core",
        "sub": False,
        "at": "2026-11-30T10:00:00Z",
        "cls": "fg",
        "kind": "named",
        "s": 1800.0,
        "file": f"x/{SID}.jsonl",
        "cmd": "npm run test -- a.test.ts",
    }


def fg_sums(tmp_path, *, torn=False, runs=(RUN,), extra=(), args=(), **over):
    call = {**base_call(), **over}
    out = run(
        "fg_split.py",
        write(tmp_path / "blocked.jsonl", [call, *extra]),
        *inputs(tmp_path, torn=torn, runs=runs),
        *args,
    )
    sums = {
        line.split(" n ")[0].strip(): line.split(" sum ")[1].split()[0]
        for line in out.stdout.splitlines()
        if " sum " in line
    }
    return sums, out


# #6447
def test_a_call_holds_only_the_part_of_its_run_inside_it(tmp_path):
    sums, _ = fg_sums(tmp_path)
    assert (sums["queue wait"], sums["vitest"], sums["rest"]) == (
        "0.10",
        "0.40",
        "0.00",
    )


# #6836
def test_a_call_moved_while_the_gate_held_its_run_is_counted_apart(tmp_path):
    sums, out = fg_sums(tmp_path, at="2026-11-30T09:59:00Z", s=96.0, autobg=True)
    assert sums["call"] == "0.00"
    assert sums["moved before its run"] == "0.03"
    assert "queue wait 0.01 h" in out.stdout


# #6836
def test_a_moved_call_no_gate_held_past_its_end_is_not_counted_apart(tmp_path):
    sums, _ = fg_sums(tmp_path, at="2026-11-30T10:07:00Z", s=36.0, autobg=True)
    assert (sums["moved before its run"], sums["unjoined"], sums["foreground"]) == (
        "0.00",
        "0.01",
        "0.01",
    )


# #6836
@pytest.mark.parametrize(
    ("kind", "cmd"),
    [
        ("tsc", "npm run typecheck && npm run test"),
        ("pytest", "npm run test:py"),
        ("other", "node --test"),
    ],
)
def test_a_moved_call_that_writes_no_vitest_run_is_not_counted_apart(
    tmp_path, kind, cmd
):
    sums, _ = fg_sums(
        tmp_path, at="2026-11-30T09:59:00Z", s=96.0, autobg=True, kind=kind, cmd=cmd
    )
    assert (sums["moved before its run"], sums["unjoined"], sums["foreground"]) == (
        "0.00",
        "0.03",
        "0.03",
    )


# #6836
def test_a_moved_call_whose_run_started_inside_it_still_joins(tmp_path):
    sums, _ = fg_sums(tmp_path, autobg=True)
    assert (sums["vitest"], sums["moved before its run"]) == ("0.40", "0.00")


# #6836
def test_a_direct_vitest_call_is_counted_apart_from_a_run_inside_it(tmp_path):
    sums, _ = fg_sums(tmp_path, direct=True, cmd="npx vitest run a.test.ts")
    assert sums["call"] == "0.00"
    assert sums["direct vitest"] == "0.50"


# #7918
def test_a_call_with_no_run_inside_it_is_counted_unjoined(tmp_path):
    sums, out = fg_sums(tmp_path, at="2026-11-30T10:07:00Z", s=36.0)
    assert (sums["call"], sums["unjoined"], sums["foreground"]) == (
        "0.00",
        "0.01",
        "0.01",
    )
    assert "no run 1 0.01 h  2+ runs 0 0.00 h" in out.stdout


# #7918
def test_a_call_with_two_runs_inside_it_is_counted_unjoined(tmp_path):
    second = {**RUN, "startedAt": "2026-11-30T10:20:00Z"}
    sums, out = fg_sums(tmp_path, runs=(RUN, second))
    assert (sums["call"], sums["unjoined"]) == ("0.00", "0.50")
    assert "no run 0 0.00 h  2+ runs 1 0.50 h" in out.stdout


# #7918
def test_the_classes_sum_to_the_foreground_total(tmp_path):
    other = f"x/{SID[:-1]}b.jsonl"
    sums, _ = fg_sums(
        tmp_path,
        extra=[
            {**base_call(), "at": "2026-11-30T10:40:00Z", "s": 360.0},
            {**base_call(), "file": other, "direct": True, "cmd": "npx vitest run"},
        ],
    )
    parts = (
        "call",
        "moved before its run",
        "direct vitest",
        "unjoined",
        "before ledger",
    )
    assert sum(float(sums[k]) for k in parts) == pytest.approx(
        float(sums["foreground"]), abs=0.005 * len(parts)
    )
    assert sums["foreground"] == "1.10"


# #7918
def test_fg_split_reports_only_the_repo_asked_for(tmp_path):
    _, out = fg_sums(
        tmp_path,
        extra=[{**base_call(), "repo": "mantahostels", "at": "2026-11-30T10:40:00Z"}],
        args=("--repo", "mantahostels"),
    )
    assert "===== mantahostels" in out.stdout
    assert "===== workflow-core" not in out.stdout


# #7918
def test_a_call_before_the_ledger_began_is_counted_apart(tmp_path):
    sums, _ = fg_sums(tmp_path, at="2026-10-16T10:00:00Z", s=360.0)
    assert (sums["call"], sums["before ledger"], sums["foreground"]) == (
        "0.00",
        "0.10",
        "0.10",
    )


# #7918
def test_fg_split_refuses_a_repo_no_row_carries(tmp_path):
    out = run(
        "fg_split.py",
        write(tmp_path / "blocked.jsonl", [base_call()]),
        *inputs(tmp_path),
        "--repo",
        "workflow-cor",
        check=False,
    )
    assert out.returncode == 2
    assert "no row carries repo workflow-cor; seen: workflow-core" in out.stderr


# #7918
@pytest.mark.parametrize("script", ["fg_split.py", "bg_split.py"])
def test_help_names_the_repo_flag(script):
    assert "--repo" in run(script, "--help").stdout


# #6447
def test_fg_split_skips_a_torn_queue_line(tmp_path):
    sums, out = fg_sums(tmp_path, torn=True)
    assert sums["queue wait"] == "0.10"
    assert "unparsed lines: 1" in out.stderr


def idle_row(**over):
    return {
        "repo": "workflow-core",
        "sub": False,
        "at": "2026-11-30T10:00:00Z",
        "file": f"x/{SID}.jsonl",
        "how": "bg",
        "run_s": 7200.0,
        "idle_s": 7200.0,
        **over,
    }


# #6447
def test_bg_split_skips_a_torn_queue_line(tmp_path):
    rows = write(tmp_path / "bg_idle.jsonl", [idle_row()])
    out = run("bg_split.py", rows, *inputs(tmp_path, torn=True))
    assert "idle 2.00 h = queue 0.10 h + vitest 1.90 h + rest 0.00 h" in out.stdout
    assert "unparsed lines: 1" in out.stderr


# #7918
def test_bg_split_reports_only_the_repo_asked_for(tmp_path):
    rows = write(
        tmp_path / "bg_idle.jsonl", [idle_row(), idle_row(repo="mantahostels")]
    )
    out = run("bg_split.py", rows, *inputs(tmp_path), "--repo", "workflow-core")
    assert out.stdout.startswith("workflow-core main-session bg idle rows 1:")
    assert "mantahostels" not in out.stdout


# #7918
def test_bg_split_counts_a_row_it_cannot_split(tmp_path):
    rows = write(tmp_path / "bg_idle.jsonl", [idle_row(file="x/no-session.jsonl")])
    out = run("bg_split.py", rows, *inputs(tmp_path))
    assert (
        "idle 2.00 h = queue 0.00 h + vitest 0.00 h + rest 0.00 h + unsplit 2.00 h"
        in out.stdout
    )


# #7918
def test_bg_split_reads_since_as_an_instant(tmp_path):
    rows = write(tmp_path / "bg_idle.jsonl", [idle_row()])
    kept = run(
        "bg_split.py", rows, *inputs(tmp_path), "--since", "2026-11-30T11:00:00+01:00"
    )
    assert "bg idle rows 1:" in kept.stdout
    dropped = run(
        "bg_split.py", rows, *inputs(tmp_path), "--since", "2026-11-30T10:00:01Z"
    )
    assert "bg idle rows" not in dropped.stdout


# #7918
def test_bg_split_refuses_a_malformed_since(tmp_path):
    rows = write(tmp_path / "bg_idle.jsonl", [idle_row()])
    out = run("bg_split.py", rows, *inputs(tmp_path), "--since", "30", check=False)
    assert out.returncode == 2
    assert "did you mean 30d?" in out.stderr


# #7918
def test_bg_split_counts_a_row_before_the_ledger_as_unsplit(tmp_path):
    rows = write(tmp_path / "bg_idle.jsonl", [idle_row(at="2026-10-16T10:00:00Z")])
    out = run("bg_split.py", rows, *inputs(tmp_path), "--since", "2026-10-01")
    assert "rest 0.00 h + unsplit 2.00 h" in out.stdout


# #7918
def test_bg_split_skips_a_row_whose_stamp_it_cannot_read(tmp_path):
    rows = write(tmp_path / "bg_idle.jsonl", [idle_row(at="yesterday"), idle_row()])
    out = run("bg_split.py", rows, *inputs(tmp_path))
    assert "bg idle rows 1:" in out.stdout
    assert "unparsed lines: 1" in out.stderr
