import datetime as dt
import json
import os
import sys
from collections import Counter

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from scan_machine import (  # noqa: E402 - imported after HERE, which the sys.path.insert above reads (#1272)
    SGT,
    billed_minutes,
    concurrency_timeline,
    free_available_mb,
    parse_earlyoom_kill,
    percentiles,
    threshold_shares,
)


def test_parse_earlyoom_kill_reads_victim_and_rss():
    line = (
        "2026-08-18T15:00:04.123456+08:00 Luctop earlyoom[853]: sending SIGTERM "
        'to process 3487996 uid 1000 "2.1.234": badness 700, VmRSS 5638 MiB'
    )
    hit = parse_earlyoom_kill(line, Counter())
    assert hit is not None
    assert hit.name == "2.1.234"
    assert hit.rss_mib == 5638
    assert hit.when.date() == dt.date(2026, 8, 18)


def test_parse_earlyoom_kill_ignores_the_startup_banner():
    line = (
        "2026-08-21T08:29:38.912679+08:00 Luctop earlyoom[1332]: sending SIGTERM "
        "when mem <=  8.00% and swap <= 100.00%,"
    )
    assert parse_earlyoom_kill(line, Counter()) is None


def test_parse_earlyoom_kill_reads_sigkill_too():
    line = (
        "2026-08-19T02:00:00.000000+08:00 Luctop earlyoom[1]: sending SIGKILL "
        'to process 42 uid 1000 "claude.exe": badness 900, VmRSS 7142 MiB'
    )
    hit = parse_earlyoom_kill(line, Counter())
    assert hit is not None
    assert hit.rss_mib == 7142


def test_parse_earlyoom_kill_ignores_unrelated_lines():
    assert (
        parse_earlyoom_kill("2026-08-19T02:00:00+08:00 Luctop kernel: hello", Counter())
        is None
    )


def test_a_bystander_kill_is_not_a_lost_session():
    small = parse_earlyoom_kill(
        "2026-08-19T02:00:00.0+08:00 L earlyoom[1]: sending SIGTERM to process 1 "
        'uid 1000 "memwatch.sh": badness 733, VmRSS 3 MiB',
        Counter(),
    )
    big = parse_earlyoom_kill(
        "2026-08-19T02:00:00.0+08:00 L earlyoom[1]: sending SIGTERM to process 2 "
        'uid 1000 "2.1.234": badness 700, VmRSS 613 MiB',
        Counter(),
    )
    assert small.is_session is False
    assert big.is_session is True


def test_free_available_mb_reads_the_available_column():
    text = (
        "               total        used        free      shared  buff/cache   available\n"
        "Mem:            9924        6655         388           2        3144        3268\n"
        "Swap:           2048         422        1625\n"
    )
    assert free_available_mb(text) == [3268]


def test_free_available_mb_ignores_a_different_machine_total():
    text = "Mem:            7924        6000         100           2        1800        1500\n"
    assert free_available_mb(text, total_mb=9924) == []


def test_free_available_mb_finds_every_reading_in_a_blob():
    text = "Mem: 9924 1 2 3 4 3268\nnoise\nMem: 9924 1 2 3 4 1016\n"
    assert free_available_mb(text) == [3268, 1016]


def _t(h, m=0):
    return dt.datetime(2026, 8, 20, h, m, tzinfo=SGT)


def test_concurrency_timeline_counts_overlapping_spans():
    spans = [(_t(1), _t(4)), (_t(2), _t(5)), (_t(6), _t(7))]
    tl = concurrency_timeline(spans)
    peak = max(c for _, _, c in tl)
    assert peak == 2


def test_concurrency_timeline_is_time_weighted_not_sample_counted():
    spans = [(_t(0), _t(10)), (_t(9), _t(9, 6))]
    tl = concurrency_timeline(spans)
    at_one = sum((b - a).total_seconds() for a, b, c in tl if c == 1)
    at_two = sum((b - a).total_seconds() for a, b, c in tl if c == 2)
    assert at_one > at_two * 50


def test_concurrency_timeline_handles_no_spans():
    assert concurrency_timeline([]) == []


def test_percentiles_are_nearest_rank_not_interpolated():
    assert percentiles([1, 2, 3, 4, 5], [0.5]) == {0.5: 3}


def test_threshold_shares_count_strictly_below():
    shares = threshold_shares([2999, 3000, 3001], {"gate": 3000})
    assert shares["gate"] == (1, pytest.approx(1 / 3))


def test_billed_minutes_rounds_each_job_up_separately():
    assert billed_minutes([30, 30]) == 2


def test_billed_minutes_charges_a_whole_minute_for_a_one_second_job():
    assert billed_minutes([1]) == 1


def test_billed_minutes_of_nothing_is_nothing():
    assert billed_minutes([]) == 0


def _free(avail):
    return (
        "               total        used        free      shared  buff/cache   available\n"
        f"Mem:            9924        6655         388           2        3144        {avail}\n"
        "Swap:           2048         422        1625\n"
    )


FREE_OUTPUT = _free(3268)


def _write_transcript(tmp_path, name, records):
    p = tmp_path / name
    p.write_text("\n".join(json.dumps(r) for r in records) + "\n")
    return p


def test_headroom_readings_finds_free_output_inside_a_tool_result(tmp_path):
    from scan_machine import headroom_readings

    _write_transcript(
        tmp_path,
        "a.jsonl",
        [
            {
                "timestamp": "2026-08-22T00:00:00.000Z",
                "message": {"content": FREE_OUTPUT},
            }
        ],
    )
    assert headroom_readings(str(tmp_path), Counter()) == [3268]


def test_headroom_readings_respects_the_since_cutoff(tmp_path):
    from scan_machine import headroom_readings

    _write_transcript(
        tmp_path,
        "a.jsonl",
        [
            {
                "timestamp": "2020-01-01T00:00:00.000Z",
                "message": {"content": _free(999)},
            },
            {
                "timestamp": "2026-08-22T00:00:00.000Z",
                "message": {"content": _free(3268)},
            },
        ],
    )
    window = _window(until=dt.datetime(2026, 9, 1, tzinfo=dt.timezone.utc))
    assert headroom_readings(str(tmp_path), Counter(), window) == [3268]


def test_headroom_readings_counts_one_reading_per_record_not_per_file(tmp_path):
    from scan_machine import headroom_readings

    _write_transcript(
        tmp_path,
        "a.jsonl",
        [
            {
                "timestamp": "2026-08-22T00:00:00.000Z",
                "message": {"content": _free(3268)},
            },
            {
                "timestamp": "2026-08-22T00:01:00.000Z",
                "message": {"content": _free(1016)},
            },
        ],
    )
    assert sorted(headroom_readings(str(tmp_path), Counter())) == [1016, 3268]


def test_scan_bash_commands_counts_tool_calls_by_local_day(tmp_path):
    from scan_machine import scan_bash_commands

    _write_transcript(
        tmp_path,
        "a.jsonl",
        [
            {
                "timestamp": "2026-08-22T02:00:00.000Z",
                "message": {
                    "content": [
                        {"name": "Bash", "input": {"command": "npm run test"}},
                        {"name": "Bash", "input": {"command": "npm run typecheck"}},
                    ]
                },
            }
        ],
    )
    out = scan_bash_commands(str(tmp_path), {"t": r"npm run test\b"}, Counter())
    assert out[dt.date(2026, 8, 22)]["t"] == 1


def test_scan_bash_commands_ignores_a_non_bash_block(tmp_path):
    from scan_machine import scan_bash_commands

    _write_transcript(
        tmp_path,
        "a.jsonl",
        [
            {
                "timestamp": "2026-08-22T02:00:00.000Z",
                "message": {
                    "content": [{"name": "Read", "input": {"command": "npm run test"}}]
                },
            }
        ],
    )
    assert scan_bash_commands(str(tmp_path), {"t": r"npm run test\b"}, Counter()) == {}


def test_cpu_totals_excludes_iowait(tmp_path):
    from sample_load import cpu_totals

    p = tmp_path / "stat"
    p.write_text("cpu  100 0 100 800 5000 0 0 0 0 0\nintr 1\n")
    busy, total = cpu_totals(str(p))
    assert (busy, total) == (200, 1000)


def test_available_mb_reads_memavailable_not_memfree(tmp_path):
    from sample_load import available_mb

    p = tmp_path / "meminfo"
    p.write_text(
        "MemTotal: 10162176 kB\nMemFree: 102400 kB\nMemAvailable: 3348480 kB\n"
    )
    assert available_mb(str(p)) == 3270


def test_available_mb_is_none_when_the_file_will_not_say(tmp_path):
    from sample_load import available_mb

    p = tmp_path / "meminfo"
    p.write_text("MemTotal: 10162176 kB\n")
    assert available_mb(str(p)) is None


def test_count_claude_matches_the_versioned_binary_a_resumed_session_runs():
    from sample_load import count_claude

    ps = "\n".join(
        [
            "10 1 claude bg-pty-host --x",
            "11 10 /home/l/.local/share/claude/versions/2.1.241 --bg",
            "12 1 /home/l/.local/bin/claude",
            "13 1 claude",
            "14 1 grep claude bg-pty-host",
            "15 1 sshd: lucmo",
        ]
    )
    sessions, procs = count_claude(ps)
    assert sessions == 1
    assert procs == 4


def test_count_claude_leaves_out_the_daemons_unclaimed_spare():
    from sample_load import count_claude

    spare = "/tmp/cc-daemon-1000/d/spare"
    ps = "\n".join(
        [
            f"10 1 claude bg-pty-host --bg-pty-host {spare}/a.pty.sock",
            f"11 10 claude bg-spare --bg-spare {spare}/a.claim.sock",
        ]
    )
    assert count_claude(ps, {11: spare}.get) == (0, 2)


def test_the_snapshot_runs_the_ps_wfc_ps_names(stub_bin, monkeypatch):
    from sample_load import ps_snapshot

    path, calls = stub_bin("ps", "10 1 claude bg-pty-host --x\n")
    monkeypatch.setenv("WFC_PS", path)
    assert ps_snapshot() == "10 1 claude bg-pty-host --x\n"
    assert calls() == ["-eo pid=,ppid=,args="]


def test_the_default_corpus_spans_every_seat_root(seat_roots):
    import scan_machine

    roots = seat_roots(2)
    for i, r in enumerate(roots):
        (r / f"s{i}.jsonl").write_text(
            json.dumps(
                {"timestamp": f"2026-09-0{i + 1}T10:00:00Z"}, separators=(",", ":")
            )
            + "\n"
        )
    (roots[1] / "s1" / "subagents").mkdir(parents=True)
    (roots[1] / "s1" / "subagents" / "agent-x.jsonl").write_text("")
    assert len(scan_machine.transcript_spans(None, Counter(), subagents=False)) == 2
    assert scan_machine._transcript_files(None) == [
        str(roots[0] / "s0.jsonl"),
        str(roots[1] / "s1.jsonl"),
        str(roots[1] / "s1" / "subagents" / "agent-x.jsonl"),
    ]


def test_a_kill_with_an_undatable_stamp_is_counted(capsys):
    line = (
        "Aug-18-15:00 Luctop earlyoom[853]: sending SIGTERM "
        'to process 3487996 uid 1000 "2.1.234": badness 700, VmRSS 5638 MiB'
    )
    tally = Counter()
    assert parse_earlyoom_kill(line, tally) is None
    assert tally == {"undated kills": 1}
    assert capsys.readouterr().err == ""


def test_a_truncated_gzip_syslog_is_skipped_and_counted(tmp_path, capsys):
    from scan_machine import read_syslogs

    (tmp_path / "syslog.1.gz").write_bytes(b"\x1f\x8b\x08\x00broken")
    tally = Counter()
    assert list(read_syslogs(tally, str(tmp_path / "syslog*"))) == []
    assert tally["unreadable syslogs"] == 1
    assert capsys.readouterr().err == ""


def test_a_transcript_that_will_not_open_is_skipped_and_counted(tmp_path, capsys):
    import scan_machine

    gone = str(tmp_path / "gone.jsonl")
    os.symlink(tmp_path / "missing", gone)
    tally = Counter()
    assert scan_machine.transcript_spans(str(tmp_path), tally) == []
    assert tally[scan_machine.tc.UNREADABLE] == 1
    assert capsys.readouterr().err == ""


def test_a_transcript_with_unparsable_stamps_is_skipped_and_counted(tmp_path, capsys):
    from scan_machine import transcript_spans

    p = tmp_path / "a.jsonl"
    p.write_text('{"timestamp":"2026-13-45T99:00:00.000Z"}\n')
    tally = Counter()
    assert transcript_spans(str(tmp_path), tally) == []
    assert tally["undated files"] == 1
    assert capsys.readouterr().err == ""


@pytest.mark.parametrize("scan", ["headroom", "bash"])
def test_an_undated_record_is_skipped_and_counted(tmp_path, capsys, scan):
    from scan_machine import headroom_readings, scan_bash_commands

    _write_transcript(
        tmp_path,
        "a.jsonl",
        [
            {
                "timestamp": "not a date",
                "message": {"content": [{"name": "Bash", "input": {}}]},
                "text": FREE_OUTPUT,
            }
        ],
    )
    tally = Counter()
    if scan == "headroom":
        assert headroom_readings(str(tmp_path), tally) == []
    else:
        assert scan_bash_commands(str(tmp_path), {"t": "x"}, tally) == {}
    assert tally["undated records"] == 1
    assert capsys.readouterr().err == ""


def test_available_mb_is_none_and_reported_when_the_file_will_not_open(
    tmp_path, capsys
):
    from sample_load import available_mb

    gone = str(tmp_path / "meminfo")
    assert available_mb(gone) is None
    err = capsys.readouterr().err
    assert f"fail-open: {gone} MemAvailable read as None: FileNotFoundError" in err


def test_a_failed_ps_snapshot_reads_empty_and_is_reported(
    tmp_path, monkeypatch, capsys
):
    from sample_load import ps_snapshot

    monkeypatch.setenv("WFC_PS", str(tmp_path / "no-such-ps"))
    assert ps_snapshot() == ""
    assert "fail-open: ps snapshot read as empty" in capsys.readouterr().err


def test_headroom_readings_leaves_out_a_reading_at_until(tmp_path):
    from scan_machine import headroom_readings

    _write_transcript(
        tmp_path,
        "a.jsonl",
        [
            {
                "timestamp": "2026-08-22T00:00:00.000Z",
                "message": {"content": _free(3268)},
            }
        ],
    )
    assert headroom_readings(str(tmp_path), Counter(), _window()) == []


# #7671
def test_a_span_is_clipped_to_the_window_and_one_after_it_is_left_out(tmp_path):
    from scan_machine import transcript_spans

    for name, stamps in (
        ("across.jsonl", ("2025-12-31T00:00:00.000Z", "2026-08-23T00:00:00.000Z")),
        ("after.jsonl", ("2026-08-22T00:00:00.000Z", "2026-08-23T00:00:00.000Z")),
    ):
        (tmp_path / name).write_text(
            "".join(f'{{"timestamp":"{t}"}}\n' for t in stamps)
        )
    w = _window()
    assert transcript_spans(str(tmp_path), Counter(), w) == [(w.since, w.until)]


# #7671
def test_an_offset_stamped_span_is_read_and_clipped_in_utc(tmp_path):
    from scan_machine import transcript_spans

    stamps = ("2026-08-21T08:00:00.000+08:00", "2026-08-22T09:00:00.000+08:00")
    (tmp_path / "a.jsonl").write_text(
        "".join(f'{{"timestamp":"{t}"}}\n' for t in stamps)
    )
    tally = Counter()
    w = _window()
    spans = transcript_spans(str(tmp_path), tally, w)
    assert spans == [(dt.datetime(2026, 8, 21, tzinfo=dt.timezone.utc), w.until)]
    assert all(t.tzinfo == dt.timezone.utc for t in spans[0])
    assert tally == {}


# #7671
def test_scan_bash_commands_leaves_out_a_call_at_until(tmp_path):
    from scan_machine import scan_bash_commands

    _write_transcript(
        tmp_path,
        "a.jsonl",
        [
            _bash_call(t)
            for t in ("2026-08-21T00:00:00.000Z", "2026-08-22T00:00:00.000Z")
        ],
    )
    pats = {"t": r"npm run test\b"}
    out = scan_bash_commands(str(tmp_path), pats, Counter(), _window())
    assert out == {dt.date(2026, 8, 21): {"t": 1}}


def _bash_call(timestamp):
    return {
        "timestamp": timestamp,
        "message": {
            "content": [{"name": "Bash", "input": {"command": "npm run test"}}]
        },
    }


# #7671
def test_a_zoneless_stamp_is_counted_undated_not_compared(tmp_path):
    from scan_machine import scan_bash_commands, transcript_spans

    for name, stamp in (("a", "2026-08-21T00:00:00"), ("b", "2026-08-21T00:00:00Z")):
        (tmp_path / f"{name}.jsonl").write_text(
            json.dumps(_bash_call(stamp), separators=(",", ":")) + "\n"
        )
    zoned = dt.datetime(2026, 8, 21, tzinfo=dt.timezone.utc)
    tally = Counter()
    out = scan_bash_commands(str(tmp_path), {"t": "npm"}, tally, _window())
    assert out == {dt.date(2026, 8, 21): {"t": 1}}
    assert transcript_spans(str(tmp_path), tally, _window()) == [(zoned, zoned)]
    assert tally == {"undated records": 1, "undated files": 1}


# #7671
def test_a_pinned_run_counts_no_session_or_command_after_until(tmp_path, capsys):
    for name, stamp in (
        ("in", "2026-11-30T00:00:00.000Z"),
        ("out", "2026-12-01T00:00:00.000Z"),
    ):
        (tmp_path / f"{name}.jsonl").write_text(
            json.dumps(_bash_call(stamp), separators=(",", ":")) + "\n"
        )
    run_scan(tmp_path, "--until", "2026-12-01")
    out = capsys.readouterr().out
    assert "### sessions only — 1 transcripts" in out
    assert "total npm run test: 1 over 7d" in out


def _window(until=dt.datetime(2026, 8, 22, tzinfo=dt.timezone.utc)):
    from window_arg import window_between

    return window_between(dt.datetime(2026, 1, 1, tzinfo=dt.timezone.utc), until)


# #7671
def test_a_kill_after_until_is_left_out(tmp_path, capsys):
    (tmp_path / "syslog").write_text(
        "".join(
            f"{ts} L earlyoom[1]: sending SIGTERM to process 2 "
            f'uid 1000 "2.1.234": badness 700, VmRSS 613 MiB\n'
            for ts in ("2026-11-30T00:00:00.0+00:00", "2026-12-01T00:00:00.0+00:00")
        )
    )
    run_scan(tmp_path, "--syslogs", str(tmp_path / "syslog"), "--until", "2026-12-01")
    assert "kill signals: 1 " in capsys.readouterr().out


def run_scan(tmp_path, *argv):
    from scan_machine import main

    main(["--corpus", str(tmp_path), "--syslogs", str(tmp_path / "none*"), *argv])


def test_an_offset_until_is_converted_not_overwritten(tmp_path, capsys):
    run_scan(tmp_path, "--until", "2026-12-01T08:00:00+08:00")
    assert (
        "# Machine binding scan — 2026-12-01 08:00 SGT (2026-12-01T00:00:00.000Z)"
        in capsys.readouterr().out
    )


def test_the_headroom_window_prints_both_bounds_as_utc_instants(tmp_path, capsys):
    run_scan(tmp_path, "--until", "2026-12-01T08:00:00+08:00", "--days", "7")
    assert (
        "window: last 7 days, from 2026-11-24T00:00:00.000Z to "
        "2026-12-01T00:00:00.000Z, half-open · n=0"
    ) in capsys.readouterr().out


def test_a_zoneless_until_is_refused_with_the_shared_text(tmp_path, capsys):
    with pytest.raises(SystemExit) as e:
        run_scan(tmp_path, "--until", "2026-12-01T08:00:00")
    assert e.value.code == 2
    assert "--until takes an RFC 3339 time" in capsys.readouterr().err
