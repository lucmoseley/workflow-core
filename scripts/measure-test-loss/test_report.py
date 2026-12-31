import json
import math
import os
import sys
from collections import Counter
from datetime import UTC, datetime

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from blocked import scan_session  # noqa: E402 - imported after HERE, which the sys.path.insert above reads (#1272)
import report  # noqa: E402 - imported after HERE, which the sys.path.insert above reads (#1272)

START, END = "2026-10-10T00:00:00Z", "2026-10-12T00:00:00Z"
CHECKOUTS = {
    n: f"/home/x/{n}" for n in ("workflow-core", "mantahostels", "design-vault")
}


def daily(roots, repos=("workflow-core",)):
    days = report.pooled(
        report.daily_by_repo(
            roots,
            START,
            END,
            set(repos),
            checkouts=CHECKOUTS,
            tally=Counter(),
            left_out=Counter(),
        )
    )
    blocked = {d: sum(b for b, _ in s.values()) for d, s in days.items()}
    active = {d: sum(a for _, a in s.values()) for d, s in days.items()}
    return (
        {d: s for d, s in blocked.items() if s},
        {d: s for d, s in active.items() if s},
    )


def bash(t, tid, command, background=False):
    inp = {"command": command, "run_in_background": background}
    return {
        "type": "assistant",
        "timestamp": t,
        "message": {
            "role": "assistant",
            "content": [{"type": "tool_use", "id": tid, "name": "Bash", "input": inp}],
        },
    }


def result(t, tid, moved=False):
    r = {
        "type": "user",
        "timestamp": t,
        "message": {"content": [{"type": "tool_result", "tool_use_id": tid}]},
    }
    if moved:
        r["toolUseResult"] = {"backgroundTaskId": "b1"}
    return r


def assistant(t):
    return {
        "type": "assistant",
        "timestamp": t,
        "message": {"role": "assistant", "content": [{"type": "text"}]},
    }


def notice(t, tid):
    text = f"<task-notification><tool-use-id>{tid}</tool-use-id></task-notification>"
    return {"type": "user", "timestamp": t, "message": {"content": text}}


def prompt(t):
    return {"type": "user", "timestamp": t, "message": {"content": "carry on"}}


def tree(tmp_path, records, project="-home-x-workflow-core", name="s1.jsonl"):
    d = tmp_path / project
    d.mkdir(parents=True, exist_ok=True)
    (d / name).write_text(
        "".join(json.dumps(r, separators=(",", ":")) + "\n" for r in records)
    )
    return [str(tmp_path)]


def test_foreground_test_call_is_blocked_for_its_duration(tmp_path):
    roots = tree(
        tmp_path,
        [
            assistant("2026-10-10T10:00:00Z"),
            bash("2026-10-10T10:01:00Z", "t1", "npm run test -- a.test.ts"),
            result("2026-10-10T10:02:00Z", "t1"),
        ],
    )
    blocked, active = daily(roots)
    assert blocked == {"2026-10-10": 60.0}
    assert active == {"2026-10-10": 120.0}


def test_non_test_command_and_the_other_repo_are_not_counted(tmp_path):
    tree(
        tmp_path,
        [
            bash("2026-10-10T10:01:00Z", "t1", "git status"),
            result("2026-10-10T10:02:00Z", "t1"),
        ],
    )
    roots = tree(
        tmp_path,
        [
            bash("2026-10-10T10:01:00Z", "t2", "npm test"),
            result("2026-10-10T10:03:00Z", "t2"),
        ],
        project="-home-x-mantahostels",
    )
    blocked, _ = daily(roots)
    assert sum(blocked.values()) == 0


def test_named_repos_are_pooled_and_an_unnamed_one_is_not(tmp_path):
    for i, project in enumerate(
        ("-home-x-workflow-core", "-home-x-design-vault", "-home-x-mantahostels")
    ):
        roots = tree(
            tmp_path,
            [
                bash("2026-10-10T10:01:00Z", f"t{i}", "npm test"),
                result("2026-10-10T10:02:00Z", f"t{i}"),
            ],
            project=project,
        )
    blocked, _ = daily(roots, repos=("workflow-core", "design-vault"))
    assert blocked == {"2026-10-10": 120.0}


def test_foreground_call_over_the_cap_is_left_out(tmp_path):
    roots = tree(
        tmp_path,
        [
            bash("2026-10-10T10:00:00Z", "t1", "npm run test"),
            result("2026-10-10T10:40:00Z", "t1"),
        ],
    )
    blocked, active = daily(roots)
    assert sum(blocked.values()) == 0
    assert active == {"2026-10-10": 1800.0}


def test_background_run_counts_the_idle_after_the_last_assistant_line(tmp_path):
    roots = tree(
        tmp_path,
        [
            bash("2026-10-10T10:00:00Z", "t1", "npm run test", background=True),
            assistant("2026-10-10T10:00:30Z"),
            notice("2026-10-10T10:05:30Z", "t1"),
        ],
    )
    blocked, _ = daily(roots)
    assert blocked == {"2026-10-10": 300.0}


def test_gap_ending_in_a_typed_prompt_is_not_active(tmp_path):
    roots = tree(
        tmp_path,
        [
            assistant("2026-10-10T10:00:00Z"),
            prompt("2026-10-10T10:20:00Z"),
            assistant("2026-10-10T10:21:00Z"),
        ],
    )
    _, active = daily(roots)
    assert active == {"2026-10-10": 60.0}


def test_subagent_transcripts_are_not_read(tmp_path):
    roots = tree(
        tmp_path,
        [
            bash("2026-10-10T10:01:00Z", "t1", "npm run test"),
            result("2026-10-10T10:02:00Z", "t1"),
        ],
        project="-home-x-workflow-core/s1/subagents",
        name="agent-a.jsonl",
    )
    blocked, active = daily(roots)
    assert blocked == {} and active == {}


def test_rows_land_on_the_utc_day_of_launch_and_outside_the_window_drop(tmp_path):
    roots = tree(
        tmp_path,
        [
            bash("2026-10-10T23:59:30Z", "t1", "npm run test"),
            result("2026-10-11T00:00:30Z", "t1"),
            bash("2026-10-12T10:00:00Z", "t2", "npm run test"),
            result("2026-10-12T10:01:00Z", "t2"),
        ],
    )
    blocked, active = daily(roots)
    assert blocked == {"2026-10-10": 60.0}
    assert active == {"2026-10-11": 60.0}


def test_foreground_run_moved_to_background_counts_its_idle_from_the_move(tmp_path):
    roots = tree(
        tmp_path,
        [
            bash("2026-10-10T10:00:00Z", "t1", "npm run test"),
            result("2026-10-10T10:10:00Z", "t1", moved=True),
            assistant("2026-10-10T10:10:10Z"),
            notice("2026-10-10T10:12:10Z", "t1"),
        ],
    )
    blocked, _ = daily(roots)
    assert blocked == {"2026-10-10": 600.0 + 120.0}


def test_each_named_repo_keeps_its_own_days(tmp_path):
    for i, (project, end) in enumerate(
        (("-home-x-workflow-core", "10:02"), ("-home-x-design-vault", "10:04"))
    ):
        roots = tree(
            tmp_path,
            [
                bash("2026-10-10T10:01:00Z", f"t{i}", "npm test"),
                result(f"2026-10-10T{end}:00Z", f"t{i}"),
            ],
            project=project,
        )
    cells = report.daily_by_repo(
        roots,
        START,
        END,
        {"workflow-core", "design-vault"},
        checkouts=CHECKOUTS,
        tally=Counter(),
        left_out=Counter(),
    )
    assert set(cells["workflow-core"]) == set(cells["design-vault"]) == {"2026-10-10"}
    assert [b for b, _ in cells["workflow-core"]["2026-10-10"].values()] == [60.0]
    assert [b for b, _ in cells["design-vault"]["2026-10-10"].values()] == [180.0]


def test_a_day_with_blocked_time_and_no_active_time_has_no_share():
    assert report.day_rows({"2026-10-10": {"s1": [3600.0, 0.0]}}) == [
        ("2026-10-10", 1.0, 0.0, None, 1, None)
    ]


def test_a_day_counts_each_session_file_with_blocked_or_active_time(tmp_path):
    for name in ("s1.jsonl", "s2.jsonl"):
        roots = tree(
            tmp_path,
            [
                assistant("2026-10-10T10:00:00Z"),
                bash("2026-10-10T10:01:00Z", "t1", "npm test"),
                result("2026-10-10T10:02:00Z", "t1"),
            ],
            name=name,
        )
    days = report.pooled(
        report.daily_by_repo(
            roots,
            START,
            END,
            {"workflow-core"},
            checkouts=CHECKOUTS,
            tally=Counter(),
            left_out=Counter(),
        )
    )
    days["2026-10-10"][("workflow-core", "idle")] = [0.0, 0.0]
    assert [r.sessions for r in report.day_rows(days)] == [2]


def test_day_se_is_the_delta_method_over_sessions():
    se = report.day_se([[10.0, 40.0], [20.0, 60.0]])
    assert se == pytest.approx(math.sqrt(2 / 1 * 8) / 100)


def test_a_one_session_day_has_no_se():
    assert report.day_se([[10.0, 40.0]]) is None


def test_the_floor_admits_a_day_at_fifty_sessions_and_not_at_forty_nine():
    assert (report.floor(49), report.floor(50)) == ("fail", "pass")


def test_the_header_names_the_scan_date():
    assert report.header(
        ["workflow-core", "mantahostels"], START, END, "2026-12-04T11:00:00Z"
    ) == (
        "workflow-core + mantahostels main sessions, "
        "2026-10-10T00:00:00Z to 2026-10-12T00:00:00Z, scanned 2026-12-04T11:00:00Z"
    )


def test_a_checkout_queue_log_sits_in_its_markers_dir():
    assert report.queue_log_of("/home/x/design-vault") == (
        "/home/x/design-vault/.claude/tmp/markers/.suite-queue-exits.jsonl"
    )


def refusal(t, tid):
    r = result(t, tid)
    r["message"]["content"][0].update(
        is_error=True,
        content="PreToolUse:Bash hook error: Run the command with this launch in place of its own",
    )
    return r


# #6447
def test_a_call_a_hook_refused_is_not_a_test_wait_unlike_test_foreground_test_call_is_blocked_for_its_duration(
    tmp_path,
):
    roots = tree(
        tmp_path,
        [
            bash("2026-10-10T10:00:00Z", "t1", "npm run test -- a.test.ts"),
            refusal("2026-10-10T10:00:02Z", "t1"),
        ],
    )
    blocked, _ = daily(roots)
    assert blocked == {}


# #6447
def test_a_commit_gate_wait_is_not_a_test_wait_unlike_test_foreground_test_call_is_blocked_for_its_duration(
    tmp_path,
):
    roots = tree(
        tmp_path,
        [
            bash(
                "2026-10-10T10:00:00Z",
                "t1",
                "python3 -m pytest a_test.py && node scripts/commit-paths.js -m m a.py",
            ),
            result("2026-10-10T10:10:00Z", "t1"),
        ],
    )
    blocked, _ = daily(roots)
    assert blocked == {}


# #6447
def test_every_wait_inside_a_background_run_is_idle(tmp_path):
    roots = tree(
        tmp_path,
        [
            bash("2026-10-10T10:00:00Z", "t1", "npm run test", background=True),
            bash("2026-10-10T10:00:10Z", "w1", "node scripts/in-flight-runs.js wait"),
            result("2026-10-10T10:09:10Z", "w1"),
            bash("2026-10-10T10:09:20Z", "w2", "bash scripts/bg-run.sh wait t"),
            notice("2026-10-10T10:12:20Z", "t1"),
            result("2026-10-10T10:12:21Z", "w2"),
        ],
    )
    blocked, _ = daily(roots)
    assert blocked == {"2026-10-10": 540.0 + 180.0}


# #6447
def test_a_wait_one_run_counted_is_not_counted_again_unlike_test_every_wait_inside_a_background_run_is_idle(
    tmp_path,
):
    roots = tree(
        tmp_path,
        [
            bash("2026-10-10T10:00:00Z", "t1", "npm run test", background=True),
            bash("2026-10-10T10:00:01Z", "t2", "npm run test", background=True),
            bash("2026-10-10T10:00:10Z", "w1", "node scripts/in-flight-runs.js wait"),
            notice("2026-10-10T10:05:10Z", "t1"),
            result("2026-10-10T10:05:11Z", "w1"),
            assistant("2026-10-10T10:05:20Z"),
            notice("2026-10-10T10:06:00Z", "t2"),
        ],
    )
    blocked, _ = daily(roots)
    assert blocked == {"2026-10-10": 300.0 + 1.0 + 40.0}


# #6447
def test_two_runs_ending_in_one_idle_stretch_count_it_once_unlike_test_background_run_counts_the_idle_after_the_last_assistant_line(
    tmp_path,
):
    roots = tree(
        tmp_path,
        [
            bash("2026-10-10T10:00:00Z", "t1", "npm run test", background=True),
            bash("2026-10-10T10:00:01Z", "t2", "npm run test", background=True),
            assistant("2026-10-10T10:00:02Z"),
            notice("2026-10-10T10:05:00Z", "t1"),
            notice("2026-10-10T10:05:30Z", "t2"),
        ],
    )
    blocked, _ = daily(roots)
    assert blocked == {"2026-10-10": 298.0 + 30.0}


def with_uuids(records):
    for i, r in enumerate(records):
        r["uuid"] = f"u{i}"
    return records


def seats(tmp_path, a, b):
    return tree(tmp_path / "seat-a", a) + tree(tmp_path / "seat-b", b)


# #7415
def test_a_session_held_in_two_seats_counts_its_shared_history_once_unlike_test_a_day_counts_each_session_file_with_blocked_or_active_time(
    tmp_path,
):
    resumed = with_uuids(
        [
            assistant("2026-10-10T10:00:00Z"),
            bash("2026-10-10T10:01:00Z", "t1", "npm run test -- a.test.ts"),
            result("2026-10-10T10:02:00Z", "t1"),
            bash("2026-10-10T10:03:00Z", "t2", "npm run test", background=True),
            assistant("2026-10-10T10:03:30Z"),
            notice("2026-10-10T10:08:30Z", "t2"),
            assistant("2026-10-10T10:10:00Z"),
        ]
    )
    days = report.pooled(
        report.daily_by_repo(
            seats(tmp_path, resumed[:-1], resumed),
            START,
            END,
            {"workflow-core"},
            checkouts=CHECKOUTS,
            tally=Counter(),
            left_out=Counter(),
        )
    )
    assert days == {
        "2026-10-10": {
            ("workflow-core", "-home-x-workflow-core/s1.jsonl"): [360.0, 600.0]
        }
    }


# #7415
def test_a_two_seat_session_yields_its_foreground_run_once_unlike_test_foreground_test_call_is_blocked_for_its_duration(
    tmp_path,
):
    shared = with_uuids(
        [
            bash("2026-10-10T10:01:00Z", "t1", "npm run test -- a.test.ts"),
            result("2026-10-10T10:02:00Z", "t1"),
        ]
    )
    paths = [
        os.path.join(root, "-home-x-workflow-core", "s1.jsonl")
        for root in seats(tmp_path, shared, shared)
    ]
    rows = scan_session(paths, "workflow-core", START, END, tally=Counter())
    assert [r["s"] for r in rows] == [60.0]


# #7415
def test_copies_that_diverged_after_the_move_are_read_in_time_order_unlike_test_gap_ending_in_a_typed_prompt_is_not_active(
    tmp_path,
):
    start = {**assistant("2026-10-10T10:00:00Z"), "uuid": "u0"}
    a = [start, {**prompt("2026-10-10T10:20:00Z"), "uuid": "a1"}]
    b = [
        start,
        {**assistant("2026-10-10T10:10:00Z"), "uuid": "b1"},
        {**assistant("2026-10-10T10:21:00Z"), "uuid": "b2"},
    ]
    _, active = daily(seats(tmp_path, a, b))
    assert active == {"2026-10-10": 660.0}


# #6836
def test_a_wrapper_past_the_cut_command_still_marks_the_call_wrapped(tmp_path):
    cmd = f"npx vitest run {'a' * 160}.test.ts && npm run test"
    roots = tree(
        tmp_path,
        [
            bash("2026-10-10T10:01:00Z", "t1", cmd),
            result("2026-10-10T10:02:00Z", "t1"),
        ],
    )
    path = os.path.join(roots[0], "-home-x-workflow-core", "s1.jsonl")
    rows = scan_session([path], "workflow-core", START, END, tally=Counter())
    assert [(r["direct"], len(r["cmd"])) for r in rows] == [(False, 160)]


def sessions_on(day, n, blocked_s, active_s, *, session_prefix="s"):
    return {day: {f"{session_prefix}{i}": [blocked_s, active_s] for i in range(n)}}


def window(start, end):
    return report.parse_window(start, end, datetime.now(UTC))


WEEKS = window("2026-11-30T00:00:00Z", "2026-12-14T00:00:00Z")


def test_a_repo_with_fifty_session_days_is_read_by_their_median_alone():
    days = {
        **sessions_on("2026-11-30", 50, 1.0, 100.0),
        **sessions_on("2026-12-01", 50, 3.0, 100.0),
        **sessions_on("2026-12-02", 50, 5.0, 100.0),
        **sessions_on("2026-12-03", 49, 90.0, 100.0),
    }
    v = report.verdict("workflow-core", days, WEEKS)
    assert (v.period, v.periods) == ("day", 3)
    assert v.share == pytest.approx(0.03)


def test_a_day_the_window_cuts_is_not_read_unlike_test_a_repo_with_fifty_session_days_is_read_by_their_median_alone():
    days = {
        **sessions_on("2026-11-30", 50, 90.0, 100.0),
        **sessions_on("2026-12-01", 50, 1.0, 100.0),
    }
    v = report.verdict(
        "workflow-core", days, window("2026-11-30T04:10:00Z", "2026-12-14T00:00:00Z")
    )
    assert (v.period, v.periods) == ("day", 1)
    assert v.share == pytest.approx(0.01)


def test_a_repo_with_no_fifty_session_day_is_read_over_its_full_weeks_unlike_test_a_repo_with_fifty_session_days_is_read_by_their_median_alone():
    days = {
        **sessions_on("2026-11-30", 30, 1.0, 100.0),
        **sessions_on("2026-12-06", 20, 1.0, 100.0, session_prefix="t"),
        **sessions_on("2026-12-07", 49, 50.0, 100.0),
    }
    v = report.verdict("design-vault", days, WEEKS)
    assert (v.period, v.periods) == ("week", 1)
    assert v.share == pytest.approx(0.01)


def test_a_session_on_two_days_of_a_week_counts_once_toward_its_floor():
    days = {
        **sessions_on("2026-11-30", 30, 1.0, 100.0),
        **sessions_on("2026-12-01", 30, 1.0, 100.0),
    }
    v = report.verdict("design-vault", days, WEEKS)
    assert (v.period, v.share) == (None, None)


def test_a_week_the_window_cuts_is_not_read():
    days = sessions_on("2026-12-01", 49, 1.0, 100.0)
    v = report.verdict(
        "mantahostels", days, window("2026-12-01T00:00:00Z", "2026-12-14T00:00:00Z")
    )
    assert v.period is None


def test_the_overall_line_passes_at_the_bar_and_skips_a_repo_with_no_verdict():
    vs = [
        report.Verdict("workflow-core", "day", 0.055, 7),
        report.Verdict("fantasy-books", None, None, 0),
    ]
    assert report.overall(vs).startswith("overall: pass")


def test_the_overall_line_names_each_repo_above_the_bar_unlike_test_the_overall_line_passes_at_the_bar_and_skips_a_repo_with_no_verdict():
    vs = [
        report.Verdict("workflow-core", "day", 0.177, 12),
        report.Verdict("health-and-fitness", "week", 0.054, 2),
        report.Verdict("design-vault", "week", 0.056, 2),
    ]
    line = report.overall(vs)
    assert line.startswith("overall: fail")
    assert "workflow-core, design-vault" in line
    assert "health-and-fitness" not in line


def test_the_overall_line_gives_no_verdict_when_no_repo_has_one():
    assert report.overall([report.Verdict("x", None, None, 0)]).startswith(
        "overall: no verdict"
    )


def launched(tmp_path, name, entrypoint):
    records = [
        assistant("2026-10-10T10:00:00Z"),
        assistant("2026-10-10T10:01:00Z"),
    ]
    if entrypoint:
        records = [{**r, "entrypoint": entrypoint} for r in records]
    return tree(tmp_path, records, name=name)


# #8687
def test_script_launched_sessions_do_not_lift_a_day_over_the_floor_unlike_test_a_repo_with_fifty_session_days_is_read_by_their_median_alone(
    tmp_path,
):
    for i in range(49):
        launched(tmp_path, f"typed{i}.jsonl", "cli")
    launched(tmp_path, "unmarked.jsonl", None)
    launched(tmp_path, "child0.jsonl", "sdk-cli")
    roots = launched(tmp_path, "child1.jsonl", "sdk-cli")
    left_out = Counter()

    def read():
        return report.daily_by_repo(
            roots,
            START,
            END,
            {"workflow-core"},
            checkouts=CHECKOUTS,
            tally=Counter(),
            left_out=left_out,
        )["workflow-core"]

    (row,) = report.day_rows(read())
    assert (row.sessions, row.active_h) == (50, 50 * 60 / 3600)
    assert left_out == {"workflow-core": 2}

    os.remove(tmp_path / "-home-x-workflow-core" / "unmarked.jsonl")
    left_out.clear()
    found = report.verdict(
        "workflow-core",
        read(),
        window("2026-10-10T00:00:00Z", "2026-10-11T00:00:00Z"),
    )
    assert (found.period, found.share) == (None, None)
