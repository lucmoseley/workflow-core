import io
import json
import math
from datetime import UTC, datetime

import measure_cut_verify as m
import pytest
from window_arg import window_between


def days(a, b):
    return window_between(
        datetime(2026, 12, a, tzinfo=UTC), datetime(2026, 12, b, tzinfo=UTC)
    )


WT_PROJ = m.HOME_SLUG + "workflow-core--claude-worktrees-implement-123-abcdef"


def bash_use(ts, tid, cmd):
    return {
        "type": "assistant",
        "timestamp": ts,
        "message": {
            "content": [
                {
                    "type": "tool_use",
                    "id": tid,
                    "name": "Bash",
                    "input": {"command": cmd},
                }
            ]
        },
    }


def bash_result(ts, tid, text, error=False):
    return {
        "type": "user",
        "timestamp": ts,
        "message": {
            "content": [
                {
                    "type": "tool_result",
                    "tool_use_id": tid,
                    "content": text,
                    "is_error": error,
                }
            ]
        },
    }


def transcript(tmp_path, records):
    d = tmp_path / "projects" / WT_PROJ
    d.mkdir(parents=True)
    p = d / "11111111-2222-3333-4444-555555555555.jsonl"
    p.write_text("".join(json.dumps(r) + "\n" for r in records))
    return str(p)


def test_a_range_run_refusal_is_its_own_land_outcome():
    txt = "STALE-PROSE scripts/x.js\nland: the range run refused; nothing was pushed, the merge commit stays"
    assert m.call_outcome("land", txt, False, True) == "refused:range"
    assert m.call_class("land", "refused:range", "?") == "land_ref_range"
    assert m.call_class("land", "refused:push", "?") == "land_other"
    assert m.call_class("land", "unknown", "?") == "land_other"


def test_a_refusal_naming_no_hook_goes_to_the_gate_whose_line_it_carries():
    refused = "commit-paths: git or a hook refused the commit (exit 1)"
    outcome = m.call_outcome("commit", f"STALE-PROSE x.js\n{refused}", False, True)
    assert outcome == "refused:pre-commit"
    assert m.call_outcome("commit", refused, False, True) == "refused:unattributed"


def test_calls_reads_commit_and_land_rows_from_a_worktree_transcript(tmp_path):
    path = transcript(
        tmp_path,
        [
            bash_use(
                "2026-12-20T10:00:00.000Z",
                "t1",
                "node scripts/commit-paths.js -m 'x' -- a.js",
            ),
            bash_result("2026-12-20T10:01:10.000Z", "t1", "committed abc1234 x"),
            bash_use(
                "2026-12-20T10:02:00.000Z",
                "t2",
                "node scripts/session-checkout.js land",
            ),
            bash_result(
                "2026-12-20T10:04:00.000Z",
                "t2",
                "session checkout: pushed queue/x, main merged in first",
            ),
        ],
    )
    rows = list(m.file_calls(path, set()))
    assert [(r["kind"], r["outcome"], r["wall_s"], r["merged"]) for r in rows] == [
        ("cp_commit", "committed", "70.0", "0"),
        ("land", "pushed", "120.0", "1"),
    ]
    assert {(r["repo"], r["ticket_kind"], r["ticket"], r["pure"]) for r in rows} == {
        ("workflow-core", "implement", "123", "pure")
    }


def test_rows_reshaped_gain_working_sessions_within_the_gap(tmp_path):
    conc = tmp_path / "concurrency.jsonl"
    conc.write_text(
        json.dumps({"at": "2026-12-10T09:59:00.000Z", "working": 4})
        + "\n"
        + json.dumps({"at": "2026-12-10T10:20:00.000Z", "working": None})
        + "\n"
    )
    rows = tmp_path / "in.tsv"
    base = [
        "wall",
        "cp_commit",
        "committed",
        "pure",
        "workflow-core",
        "implement",
        "1",
        "src",
        "fg",
        "0",
        "s",
        "t",
    ]
    rows.write_text(
        "\t".join(["2026-12-10T10:00:00.000Z"] + base)
        + "\n"
        + "\t".join(["2026-12-10T10:30:00.000Z"] + base[:-1] + ["u"])
        + "\n"
    )
    out = tmp_path / "out.tsv"
    m.main(
        [
            "calls",
            "--rows",
            str(rows),
            "--since",
            "2026-12-10",
            "--until",
            "2026-12-11",
            "--out",
            str(out),
            "--concurrency",
            str(conc),
        ]
    )
    lines = out.read_text().splitlines()
    assert lines[0].split("\t") == list(m.CALL_FIELDS)
    assert [ln.split("\t")[-1] for ln in lines[1:]] == ["4", ""]


def test_stale_prose_matches_the_old_and_the_new_wording():
    old = [
        {
            "lines": [
                "STALE-PROSE g.js — the guard or a library its digest hashes changed"
            ]
        }
    ]
    new = [{"lines": ["g.js — the guard's own file changed since the last review"]}]
    other = [{"lines": ["UNANCHORED g.js — nothing records that"]}]
    assert m.stale_reason("", old, True)
    assert m.stale_reason("", new, True)
    assert not m.stale_reason("", other, True)


def window_event(t, kind, outcome=None, stale_refused=False):
    return {
        "t": t,
        "e": t + 10,
        "k": kind,
        "o": outcome,
        "sp": stale_refused,
        "stale": 2 if stale_refused else 0,
    }


def test_a_range_run_stale_prose_refusal_opens_an_episode_a_landed_commit_closes():
    w = {"n": 9, "start": 1000.0, "end": 2000.0, "close_kind": "resolve"}
    events = [
        window_event(1100, "commit", "landed"),
        window_event(1200, "land", "refused", stale_refused=True),
        window_event(1300, "commit", "landed"),
        window_event(1400, "land", "other"),
    ]
    row, eps = m.window_rows("workflow-core", w, events)
    assert (row["sp_refusals"], row["sp_episodes"], row["landed_commits"]) == (1, 1, 2)
    assert [(e["tool_s"], e["wall_s"], e["landed"]) for e in eps] == [(10, 100, True)]


def test_margin_test_is_the_exact_conditional_binomial():
    assert math.isclose(m.margin_p(10, 10, 0, 10), (10 / 18) ** 10)
    assert m.margin_p(1296, 2607, 429, 776) > 0.99


def call(t0, kind, oc, ticket, *, wall, merged="0"):
    return {
        "t0": t0,
        "wall_s": str(wall),
        "kind": kind,
        "outcome": oc,
        "pure": "pure",
        "repo": "workflow-core",
        "ticket_kind": "implement",
        "ticket": str(ticket),
        "pin": "src",
        "fg_bg": "fg",
        "merged": merged,
        "session": "s",
        "tool_use_id": f"{ticket}{kind}{t0}",
        "working_sessions": "5",
    }


def ticket_rows(day, n, commit_wall):
    rows = []
    for i in range(n):
        d = f"2026-12-{day + i % 7:02d}T10:00:00.000Z"
        rows += [
            call(d, "cp_commit", "committed", i, wall=commit_wall + i % 5),
            call(d, "land", "pushed", i, wall=20 + i % 3),
        ]
    return rows


def test_compare_8099_passes_a_fall_past_the_pass_line_and_holds_a_short_window():
    base = ticket_rows(7, 60, 75)
    out = io.StringIO()
    m.compare_8099(
        base, ticket_rows(20, 60, 15), window=days(20, 27), resamples=200, out=out
    )
    assert "to 2026-12-14T00:00:00.000Z: 60 tickets" in out.getvalue()
    assert "fall 60 s" in out.getvalue()
    assert out.getvalue().rstrip().endswith("verdict: PASS")
    out = io.StringIO()
    m.compare_8099(
        base, ticket_rows(20, 60, 15), window=days(20, 26), resamples=200, out=out
    )
    assert "verdict: none yet" in out.getvalue()


def lands(rows, wall, merged):
    return [
        call(r["t0"], "land", "pushed", r["ticket"], wall=wall, merged=merged)
        for r in rows
    ]


# #8104
@pytest.mark.parametrize("after_unknown_lands", [0, 60])
def test_compare_8099_prices_a_land_of_unknown_merge_at_its_own_sides_land_mix(
    after_unknown_lands,
):
    base, after = ticket_rows(7, 60, 75), ticket_rows(20, 60, 15)
    base += lands(base[:120:6], 121, "1") + lands(base[:120:2], 500, "?")
    after += lands(after[:120:6], 61, "1")
    after += lands(after[: 2 * after_unknown_lands : 2], 900, "?")
    out = io.StringIO()
    m.compare_8099(base, after, window=days(20, 27), resamples=200, out=out)
    assert "land_pushed_unk (fixed) | 1.00 | 1.00 | 46.0 | 31.0" in out.getvalue()
    assert "fall 95 s" in out.getvalue()
    assert out.getvalue().rstrip().endswith("verdict: PASS")


def test_compare_8098_fails_a_rate_held_at_base():
    def win(week, i, eps):
        return {
            "repo": "workflow-core",
            "issue": i,
            "claim": 1797000000 + i * 3000,
            "week": week,
            "sp_episodes": eps,
        }

    base = [win("2026-W48", i, i % 2) for i in range(400)]
    out = io.StringIO()
    m.compare_8098(
        base,
        [win("2026-W52", i, i % 2) for i in range(300)],
        window=days(11, 22),
        out=out,
    )
    assert out.getvalue().rstrip().endswith("verdict: FAIL")
    out = io.StringIO()
    m.compare_8098(
        base,
        [win("2026-W52", i, int(i % 20 == 0)) for i in range(300)],
        window=days(11, 22),
        out=out,
    )
    assert out.getvalue().rstrip().endswith("verdict: PASS")


def test_an_unreadable_transcript_gives_no_rows(tmp_path):
    missing = tmp_path / "projects" / WT_PROJ / "gone.jsonl"
    assert list(m.file_calls(str(missing), set())) == []
