import json
import os
import subprocess
import sys
from collections import Counter
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path

import pytest

import dense_minute as d

T0 = 1_789_948_800
REPO = Path(__file__).resolve().parent.parent


def _iso(t):
    return datetime.fromtimestamp(t, UTC).isoformat().replace("+00:00", "Z")


def call(i, name, span, result):
    sent, landed = span
    return [
        {
            "timestamp": _iso(sent),
            "message": {"content": [{"type": "tool_use", "id": f"t{i}", "name": name}]},
        },
        {
            "timestamp": _iso(landed),
            "message": {
                "content": [
                    {"type": "tool_result", "tool_use_id": f"t{i}", "content": result}
                ]
            },
        },
    ]


def test_counts_each_minute_by_the_minute_its_result_landed(corpus):
    f = corpus(
        "s1",
        call(1, "Bash", (T0 + 10, T0 + 13), "ok")
        + call(2, "Read", (T0 + 50, T0 + 70), "ok")
        + call(3, "Bash", (T0 + 61, T0 + 65), [{"type": "text", "text": "x"}]),
    )
    rows = d.minutes([str(f)], T0, T0 + 600, Counter())
    assert sorted(rows) == [T0, T0 + 60]
    assert rows[T0]["calls"] == 1 and rows[T0]["bash"] == [3.0]
    assert rows[T0 + 60]["calls"] == 2 and rows[T0 + 60]["bash"] == [4.0]
    assert rows[T0 + 60]["active"] == 1


def test_counts_hook_timeouts_on_any_tool_and_load_refusals_on_bash_only(corpus):
    hto = 'PreToolUse:Bash hook error: [x]: timed out; blocking because onFailure is "block"'
    refusal = "run-vitest: REFUSED — load1 still 31.2, at or above the 24 ceiling (#830), after 300s."
    f = corpus(
        "s1",
        call(1, "Edit", (T0, T0 + 1), hto)
        + call(
            2, "Bash", (T0 + 2, T0 + 302), [{"type": "text", "text": "out\n" + refusal}]
        )
        + call(3, "Read", (T0 + 2, T0 + 3), refusal),
    )
    rows = d.minutes([str(f)], T0, T0 + 600, Counter())
    assert rows[T0]["hto"] == 1
    assert rows[T0 + 300]["refused"] == 1
    assert sum(m["refused"] for m in rows.values()) == 1


REFUSING_HOLD = """
const { holdForLoad } = require(process.argv[1]);
holdForLoad({
  timeoutMs: 0,
  read: () => ({ overloaded: true, load1: 31.2, ceiling: 24 }),
  out: process.stdout,
  env: JSON.parse(process.argv[2]),
});
"""


@pytest.mark.parametrize(
    ("env", "marker"),
    [({}, "rule:load-wait"), ({"WFC_LOAD_NO_HOLD": "1"}, "WFC_LOAD_NO_HOLD=1")],
    ids=["held", "no-hold-6044"],
)
def test_counts_each_refusal_hold_for_load_prints(corpus, env, marker):
    printed = subprocess.run(
        [
            "node",
            "-e",
            REFUSING_HOLD,
            str(REPO / "scripts/lib/cpu-sample.js"),
            json.dumps(env),
        ],
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    assert marker in printed
    f = corpus("s1", call(1, "Bash", (T0, T0 + 1), printed))
    assert d.minutes([str(f)], T0, T0 + 600, Counter())[T0]["refused"] == 1


def test_reads_only_results_inside_the_window(corpus):
    f = corpus(
        "s1",
        call(1, "Bash", (T0 - 5, T0 - 1), "x")
        + call(2, "Bash", (T0 + 600, T0 + 601), "x"),
    )
    assert d.minutes([str(f)], T0, T0 + 600, Counter()) == {}


def test_counts_unreadable_files_and_torn_lines(corpus):
    f = corpus("s1", call(1, "Bash", (T0, T0 + 1), "x"))
    with open(f, "a") as fh:
        fh.write('{"type": "tool_use", torn\n')
    tally = Counter()
    rows = d.minutes([str(f), str(f) + ".gone"], T0, T0 + 600, tally)
    assert rows[T0]["calls"] == 1
    assert d.counts_line(tally) == "(unreadable files: 1, unparsed lines: 1)"


def test_transcripts_spans_every_seat_and_subagents_and_skips_old_files(corpus):
    new = corpus("s1", [])
    sub = corpus("a1", [], subagent_of="s1")
    other = corpus("s2", [], seat=1)
    old = corpus("s3", [])
    os.utime(old, (T0 - 100, T0 - 100))
    for f in (new, sub, other):
        os.utime(f, (T0 + 1, T0 + 1))
    assert sorted(d.transcripts(T0)) == sorted(str(f) for f in (new, sub, other))


def test_transcripts_reads_a_session_on_two_seats_once_from_its_largest_copy(corpus):
    small = corpus("s1", [{"x": 1}])
    large = corpus("s1", [{"x": 1}, {"x": 2}], seat=1)
    for f in (small, large):
        os.utime(f, (T0 + 1, T0 + 1))
    assert d.transcripts(T0) == [str(large)]


def test_a_transcript_gone_since_the_glob_is_skipped_silently(corpus, capsys):
    live = corpus("s1", [])
    os.utime(live, (T0 + 1, T0 + 1))
    gone = live.with_name("s2.jsonl")
    gone.symlink_to(live.with_name("absent.jsonl"))
    assert d.transcripts(T0) == [str(live)]
    assert capsys.readouterr().err == ""


def test_program_prints_one_line_a_minute_and_the_skip_counts(corpus):
    f = corpus(
        "s1",
        call(1, "Bash", (T0, T0 + 2), "x") + call(2, "Bash", (T0 + 3, T0 + 7), "x"),
    )
    os.utime(f, (T0 + 10, T0 + 10))
    out = subprocess.run(
        [
            sys.executable,
            str(REPO / "scripts/dense_minute.py"),
            "--since",
            _iso(T0 - 1),
            "--until",
            _iso(T0 + 8),
        ],
        capture_output=True,
        text=True,
        check=True,
        env=os.environ,
    )
    (row,) = [json.loads(line) for line in out.stdout.splitlines()]
    assert row["bash_n"] == 2 and row["bash_p50"] == 3.0
    assert row["bash_s"] == [2.0, 4.0]
    assert "unreadable files: 0, unparsed lines: 0" in out.stderr


def test_program_converts_an_offset_and_reads_its_window_half_open(corpus):
    f = corpus(
        "s1",
        call(1, "Bash", (T0, T0 + 2), "x") + call(2, "Bash", (T0 + 3, T0 + 7), "x"),
    )
    os.utime(f, (T0 + 10, T0 + 10))
    out = subprocess.run(
        [
            sys.executable,
            str(REPO / "scripts/dense_minute.py"),
            "--since",
            datetime.fromtimestamp(T0 + 2, timezone(timedelta(hours=8))).isoformat(),
            "--until",
            _iso(T0 + 7),
        ],
        capture_output=True,
        text=True,
        check=True,
        env=os.environ,
    )
    (row,) = [json.loads(line) for line in out.stdout.splitlines()]
    assert row["bash_s"] == [2.0]


@pytest.mark.parametrize("since", [str(T0), "2026-11-10T00:00"])
def test_program_refuses_an_epoch_or_zoneless_since(since):
    out = subprocess.run(
        [sys.executable, str(REPO / "scripts/dense_minute.py"), "--since", since],
        capture_output=True,
        text=True,
        env=os.environ,
    )
    assert out.returncode == 2
    assert "--since takes an RFC 3339 time with its offset" in out.stderr
