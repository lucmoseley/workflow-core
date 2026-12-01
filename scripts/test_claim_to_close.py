import contextlib
import io
import json
import os
import subprocess

import pytest

import claim_to_close as c


def stamp(second):
    return f"2026-11-20T10:{second // 60:02d}:{second % 60:02d}Z"


def assistant(second, mid, *calls, stop="tool_use"):
    content = [
        {"type": "tool_use", "id": cid, "name": name, "input": inp}
        for cid, name, inp in calls
    ]
    return {
        "type": "assistant",
        "timestamp": stamp(second),
        "cwd": "CWD",
        "sessionId": "s1",
        "message": {
            "id": mid,
            "model": "claude-opus-5-5",
            "stop_reason": stop,
            "usage": {"output_tokens": 10},
            "content": content,
        },
    }


def result(second, cid, text="ok", *, error=False):
    return {
        "type": "user",
        "timestamp": stamp(second),
        "message": {
            "content": [
                {
                    "type": "tool_result",
                    "tool_use_id": cid,
                    "content": text,
                    "is_error": error,
                }
            ]
        },
    }


def human(second):
    return {
        "type": "user",
        "timestamp": stamp(second),
        "origin": {"kind": "human"},
        "message": {"content": "go on"},
    }


def bash(cmd):
    return "Bash", {"command": cmd}


def ticket_session():
    return [
        assistant(0, "m1", ("c1", *bash("node scripts/claim-issue.js 42"))),
        result(2, "c1"),
        assistant(
            10, "m2", ("c2", *bash("npm run test")), ("c3", "Read", {"file_path": "x"})
        ),
        result(20, "c3"),
        result(70, "c2"),
        assistant(80, "m3", stop="end_turn"),
        human(200),
        assistant(210, "m4", ("c4", "Skill", {"skill": "code-review"})),
        result(212, "c4"),
        assistant(
            220,
            "m5",
            (
                "c5",
                "Agent",
                {"subagent_type": "code-reviewer", "description": "Standards"},
            ),
        ),
        result(400, "c5", "review done"),
        assistant(410, "m6", ("c6", *bash("echo hi > $CLAUDE_JOB_DIR/tmp/a.txt"))),
        result(
            411,
            "c6",
            "PreToolUse:Bash hook error: Refused: this writes a file straight into the job directory's own tmp folder",
            error=True,
        ),
        assistant(
            420,
            "m7",
            ("c7", *bash("node scripts/resolve-ticket.js 42 --comment-file f")),
        ),
        result(600, "c7"),
    ]


def write_seat(tmp_path, records, cwd, *, name="s1.jsonl"):
    proj = tmp_path / "seat" / "projects" / "-demo"
    proj.mkdir(parents=True, exist_ok=True)
    text = "\n".join(json.dumps(r).replace('"CWD"', json.dumps(cwd)) for r in records)
    (proj / name).write_text(text + "\n")
    return str(tmp_path / "seat")


DEMO_CONFIG = json.dumps({"tracker": "o/demo-tracker"})


def run_extract(
    tmp_path,
    records,
    *,
    until="2026-11-21T00:00:00Z",
    labels=None,
    config=DEMO_CONFIG,
    remote=None,
):
    repo = tmp_path / "demo"
    (repo / ".claude").mkdir(parents=True)
    if config is not None:
        (repo / ".claude" / "workflow-core.json").write_text(config)
    if remote:
        subprocess.run(["git", "init", "-q", str(repo)], check=True)
        subprocess.run(
            ["git", "-C", str(repo), "remote", "add", "origin", remote], check=True
        )
    cache = {"o/demo-tracker#42": {"labels": ["takes:implement"]}}
    labels_file = tmp_path / "labels.json"
    labels_file.write_text(json.dumps(cache if labels is None else labels))
    seat = write_seat(tmp_path, records, str(repo / ".claude" / "worktrees" / "w"))
    out = tmp_path / "rows.jsonl"
    c.main(
        [
            "--since",
            "2026-11-17T00:00:00Z",
            "--until",
            until,
            "--seat",
            seat,
            "--labels",
            str(labels_file),
            "--out",
            str(out),
        ]
    )
    return [json.loads(line) for line in out.read_text().splitlines()]


def extract(tmp_path, monkeypatch, records, **kw):
    monkeypatch.setenv("HOME", str(tmp_path))
    return run_extract(tmp_path, records, **kw)


@pytest.fixture(scope="module")
def ticket(tmp_path_factory):
    tmp_path = tmp_path_factory.mktemp("ticket")
    stdout = io.StringIO()
    with pytest.MonkeyPatch.context() as mp, contextlib.redirect_stdout(stdout):
        mp.setenv("HOME", str(tmp_path))
        (row,) = run_extract(tmp_path, ticket_session())
    return row, stdout.getvalue()


def test_one_row_per_closed_window_with_its_fields(ticket):
    row, _ = ticket
    assert set(row) == set(c.FIELDS)
    assert (row["repo"], row["tracker"], row["issue"], row["kind"]) == (
        "demo",
        "o/demo-tracker",
        42,
        "implement",
    )
    assert (row["claim"], row["close"], row["close_kind"]) == (
        stamp(0),
        stamp(600),
        "resolve",
    )


def test_founder_wait_is_apart_from_processing(ticket):
    row, _ = ticket
    assert row["founder_wait_min"] == 2.0
    assert row["processing_min"] == 8.0
    assert row["classes"]["tests"] == 1.0
    assert round(sum(row["classes"].values()), 1) == row["processing_min"]


def test_counts_responses_and_tool_calls(ticket):
    row, _ = ticket
    assert (row["tool_calls"], row["tool_responses"], row["multi_call_responses"]) == (
        7,
        6,
        1,
    )


def test_review_round_runs_from_the_skill_call_to_the_last_reviewer(ticket):
    row, _ = ticket
    assert (row["review_rounds"], row["review_wait_min"]) == (1, 3.17)


def test_counts_job_dir_scratch_denies(ticket):
    row, _ = ticket
    assert row["job_dir_scratch_denies"] == 1


def test_the_summary_line_names_the_count_and_the_mean(ticket):
    _, out = ticket
    assert out.startswith("1 closed windows, mean processing 8.0 min")


def test_records_after_until_are_not_read(tmp_path, monkeypatch):
    assert extract(tmp_path, monkeypatch, ticket_session(), until=stamp(500)) == []


def test_a_claim_open_at_until_is_written_beside_the_rows(tmp_path, monkeypatch):
    extract(tmp_path, monkeypatch, ticket_session(), until=stamp(500))
    doc = json.loads((tmp_path / "rows.open.json").read_text())
    assert doc == {
        "until": stamp(500),
        "open": [{"repo": "demo", "issue": 42, "claim": stamp(0)}],
    }


def test_a_claim_another_session_closed_is_not_open():
    opened = [
        {"repo": "r", "issue": 1, "claim": "2026-11-17T00:00:00Z"},
        {"repo": "r", "issue": 1, "claim": "2026-11-17T02:00:00Z"},
        {"repo": "r", "issue": 2, "claim": "2026-11-17T00:00:00Z"},
        {"repo": "r", "issue": 2, "claim": "2026-11-17T03:00:00Z"},
        {"repo": "r", "issue": 1, "claim": "2026-11-17T04:00:00Z"},
    ]
    closed = [row(issue=1, claim="2026-11-17T01:00:00Z", close="2026-11-17T01:30:00Z")]
    closed += [row(issue=2, claim="2026-11-17T01:00:00Z", close="2026-11-17T01:30:00Z")]
    assert c.unclosed(opened, closed) == [opened[1], opened[3]]


def test_a_closed_claim_is_not_written_open(tmp_path, monkeypatch):
    extract(tmp_path, monkeypatch, ticket_session())
    doc = json.loads((tmp_path / "rows.open.json").read_text())
    assert doc["open"] == []


def test_no_close_falls_back_to_the_last_landing_call(tmp_path, monkeypatch):
    records = ticket_session()[:-2] + [
        assistant(420, "m7", ("c7", *bash("git push origin HEAD"))),
        result(500, "c7"),
    ]
    (row,) = extract(tmp_path, monkeypatch, records)
    assert (row["close"], row["close_kind"]) == (stamp(500), "landing")


def test_a_bash_call_past_its_cap_is_stall_not_processing(tmp_path, monkeypatch):
    records = ticket_session()[:2] + [
        assistant(10, "m2", ("c2", *bash("npm run test"))),
        result(1010, "c2"),
        assistant(1020, "m7", ("c7", *bash("node scripts/resolve-ticket.js 42"))),
        result(1030, "c7"),
    ]
    (row,) = extract(tmp_path, monkeypatch, records)
    assert (row["classes"]["tests"], row["stall_min"]) == (10.17, 6.5)


def gh_stub(tmp_path, monkeypatch, script):
    gh = tmp_path / "gh"
    gh.write_text("#!/bin/sh\n" + script)
    gh.chmod(0o755)
    monkeypatch.setenv("WFC_GH", str(gh))


def test_a_failed_label_fetch_leaves_the_ticket_unlabelled(
    tmp_path, monkeypatch, capsys
):
    gh_stub(tmp_path, monkeypatch, "echo 'HTTP 502' >&2\nexit 1\n")
    (row,) = extract(tmp_path, monkeypatch, ticket_session(), labels={})
    assert row["kind"] == "unlabelled"
    assert "fail-open: o/demo-tracker from #42" in capsys.readouterr().err


def test_a_partial_label_reply_is_reported(tmp_path, monkeypatch, capsys):
    gh_stub(
        tmp_path,
        monkeypatch,
        """echo '{"data":{"repository":{"i42":null}}}'\necho 'HTTP 502' >&2\nexit 1\n""",
    )
    (row,) = extract(tmp_path, monkeypatch, ticket_session(), labels={})
    assert row["kind"] == "unlabelled"
    assert "kind 'unlabelled' for issues it did not return" in capsys.readouterr().err


def test_no_workflow_core_json_reads_the_tracker_from_origin_quietly(
    tmp_path, monkeypatch, capsys
):
    labels = {"o/from-remote#42": ["takes:implement"]}
    (row,) = extract(
        tmp_path,
        monkeypatch,
        ticket_session(),
        config=None,
        remote="https://github.com/o/from-remote.git",
        labels=labels,
    )
    assert (row["tracker"], row["kind"]) == ("o/from-remote", "implement")
    assert "fail-open" not in capsys.readouterr().err


def test_an_unparsable_workflow_core_json_is_reported(tmp_path, monkeypatch, capsys):
    labels = {"o/from-remote#42": ["takes:implement"]}
    (row,) = extract(
        tmp_path,
        monkeypatch,
        ticket_session(),
        config="{",
        remote="git@github.com:o/from-remote.git",
        labels=labels,
    )
    assert row["tracker"] == "o/from-remote"
    assert "fail-open: demo: tracker read from its origin remote" in (
        capsys.readouterr().err
    )


def test_a_repo_with_no_tracker_leaves_its_tickets_unlabelled(
    tmp_path, monkeypatch, capsys
):
    (row,) = extract(tmp_path, monkeypatch, ticket_session(), config=None)
    assert (row["tracker"], row["kind"]) == (None, "unlabelled")
    assert "fail-open: demo: no tracker, kind 'unlabelled'" in capsys.readouterr().err


@pytest.mark.parametrize(
    ("claim", "tracker"),
    [
        pytest.param(
            "node scripts/claim-issue.js 42 && grep -R docs/design-system x",
            "o/demo-tracker",
            id="grep-after-6233",
        ),
        pytest.param(
            "grep -R photos/footprints x; node scripts/claim-issue.js 42",
            "o/demo-tracker",
            id="grep-before-6233",
        ),
        pytest.param(
            "grep -R docs/x y & node scripts/claim-issue.js 42",
            "o/demo-tracker",
            id="grep-backgrounded-6233",
        ),
        pytest.param(
            "gh issue edit 42 -R o/other --add-assignee @me",
            "o/other",
            id="own-segment-flag",
        ),
        pytest.param(
            "gh issue edit 42 --add-assignee @me \\\n  -R o/other",
            "o/other",
            id="continued-line-flag",
        ),
    ],
)
def test_only_the_claims_own_segment_names_its_tracker(
    tmp_path, monkeypatch, claim, tracker
):
    records = ticket_session()
    records[0] = assistant(0, "m1", ("c1", *bash(claim)))
    labels = {f"{tracker}#42": {"labels": ["takes:implement"]}}
    (row,) = extract(tmp_path, monkeypatch, records, labels=labels)
    assert (row["tracker"], row["kind"]) == (tracker, "implement")


def test_a_transcript_gone_since_listing_is_skipped_quietly(
    tmp_path, monkeypatch, capsys
):
    proj = tmp_path / "seat" / "projects" / "-demo"
    proj.mkdir(parents=True)
    os.symlink(tmp_path / "gone.jsonl", proj / "gone.jsonl")
    extract(tmp_path, monkeypatch, ticket_session())
    assert "gone.jsonl" not in capsys.readouterr().err


def test_a_transcript_stat_cannot_read_is_reported(tmp_path, monkeypatch, capsys):
    proj = tmp_path / "seat" / "projects" / "-demo"
    proj.mkdir(parents=True)
    os.symlink(proj / "loop.jsonl", proj / "loop.jsonl")
    extract(tmp_path, monkeypatch, ticket_session())
    assert "loop.jsonl skipped" in capsys.readouterr().err


def test_a_transcript_that_fails_to_parse_is_skipped_and_reported(
    tmp_path, monkeypatch, capsys
):
    records = ticket_session()
    records[1]["timestamp"] = "not a time"
    assert extract(tmp_path, monkeypatch, records) == []
    assert "s1.jsonl skipped" in capsys.readouterr().err


def test_an_unreadable_transcript_is_skipped_and_reported(
    tmp_path, monkeypatch, capsys
):
    seat = write_seat(tmp_path, ticket_session(), "/nowhere")
    (tmp_path / "seat" / "projects" / "-demo" / "s1.jsonl").chmod(0)
    out = tmp_path / "rows.jsonl"
    c.main(
        [
            "--since",
            "2026-11-17T00:00:00Z",
            "--until",
            "2026-11-21T00:00:00Z",
            "--seat",
            seat,
            "--out",
            str(out),
        ]
    )
    captured = capsys.readouterr()
    assert out.read_text() == ""
    assert "s1.jsonl skipped" in captured.err
    assert captured.out.startswith("0 closed windows, mean processing 0.0 min")


def test_extract_without_its_window_is_a_usage_error(capsys):
    with pytest.raises(SystemExit) as stop:
        c.main(["--since", "2026-11-17T00:00:00Z"])
    assert stop.value.code == 2
    assert "extract needs --since, --until and --out" in capsys.readouterr().err


def row(**kw):
    base = {
        "repo": "r",
        "kind": "implement",
        "claim": "2026-11-17T00:00:00Z",
        "close": "2026-11-17T00:10:00Z",
        "processing_min": 10.0,
        "tool_calls": 10,
        "tool_responses": 10,
        "multi_call_responses": 0,
        "review_rounds": 1,
        "review_wait_min": 5.0,
        "job_dir_scratch_denies": 1,
    }
    return {**base, **kw}


def write_rows(path, rows):
    path.write_text("".join(json.dumps(r) + "\n" for r in rows))
    return str(path)


def live_from(repo="r", when="2026-11-17T00:00:00Z", levers="ABE"):
    return [arg for lv in levers for arg in ("--live-from", f"{lv}:{repo}={when}")]


BASE = [row(tool_calls=10 + i % 2) for i in range(200)]


def compare(
    tmp_path, capsys, after, *extra, base=BASE, live=None, until=None, opened=()
):
    end = until or max(r["close"] for r in after)
    (tmp_path / "a.open.json").write_text(
        json.dumps({"until": end, "open": list(opened)})
    )
    c.main(
        [
            "--compare",
            write_rows(tmp_path / "b.jsonl", base),
            write_rows(tmp_path / "a.jsonl", after),
            *(live_from() if live is None else live),
            *extra,
        ]
    )
    lines = capsys.readouterr().out.splitlines()
    heads = [i for i, ln in enumerate(lines) if ln[:2] in ("A:", "B:", "E:", "To")]
    return {
        lines[i][0]: lines[i : (heads + [len(lines)])[j + 1]]
        for j, i in enumerate(heads)
    }


def verdict(block):
    return next(x for x in block if "->" in x)


def after_row(**kw):
    return row(
        **{
            "tool_calls": 14,
            "review_wait_min": 1.0,
            "job_dir_scratch_denies": 0,
            "close": "2026-11-25T00:00:00Z",
            **kw,
        }
    )


def test_compare_passes_the_levers_whose_figures_moved(tmp_path, capsys):
    out = compare(tmp_path, capsys, [after_row() for _ in range(100)])
    assert verdict(out["A"]).endswith("PASS")
    assert verdict(out["B"]).endswith("PASS")
    assert verdict(out["E"]).endswith("PASS")


def test_compare_withholds_review_wait_under_80_reviewed_tickets(tmp_path, capsys):
    out = compare(tmp_path, capsys, [after_row() for _ in range(50)])
    assert "NO VERDICT: 50 rows < 80" in verdict(out["B"])


def test_zero_scratch_denies_bound_the_rate_by_the_exact_poisson_limit(
    tmp_path, capsys
):
    out = compare(tmp_path, capsys, [after_row() for _ in range(50)])
    assert any("one-sided 95% upper bound 0.060" in x for x in out["E"])


def test_each_lever_reads_its_own_live_date(tmp_path, capsys):
    live = [
        *live_from(levers="AB"),
        *live_from(levers="E", when="2026-11-24T12:00:00Z"),
    ]
    rows = [after_row() for _ in range(100)] + [
        after_row(claim="2026-11-24T13:00:00Z") for _ in range(100)
    ]
    out = compare(tmp_path, capsys, rows, live=live)
    assert verdict(out["A"]).endswith("PASS")
    assert "NO VERDICT: 1 d after-window still open in r" in verdict(out["E"])


def test_a_repo_with_no_live_date_is_left_out_and_named(tmp_path, capsys):
    base = BASE + [row(repo="q") for _ in range(200)]
    rows = [after_row() for _ in range(100)] + [
        after_row(repo="q", tool_calls=10) for _ in range(100)
    ]
    out = compare(tmp_path, capsys, rows, base=base)
    assert any("(n=100," in x for x in out["A"])
    assert "  no live date for A, left out: q" in out["A"]
    assert verdict(out["T"]).endswith(
        "NO READING until every base repo has A, B and E live dates; missing: q (A, B, E)"
    )


def test_the_after_window_is_fixed_not_a_floor(tmp_path, capsys):
    late = {"claim": "2026-11-26T00:00:00Z", "close": "2026-11-26T01:00:00Z"}
    rows = [after_row() for _ in range(100)] + [
        after_row(tool_calls=10, **late) for _ in range(100)
    ]
    out = compare(tmp_path, capsys, rows)
    assert any("(n=100," in x for x in out["A"])


def test_a_window_not_over_by_the_extract_end_gives_no_verdict(tmp_path, capsys):
    out = compare(
        tmp_path,
        capsys,
        [after_row(claim="2026-11-22T12:00:00Z") for _ in range(100)],
        live=live_from(when="2026-11-22T00:00:00Z"),
    )
    assert verdict(out["A"]).endswith("NO VERDICT: 7 d after-window still open in r")
    assert (
        "  7 d window and its 0.2 h closing allowance not over by the extract's end 2026-11-25T00:00:00Z: r"
        in out["A"]
    )
    assert verdict(out["E"]).endswith("PASS")


def test_one_repo_still_open_withholds_the_verdict_from_all(tmp_path, capsys):
    base = BASE + [row(repo="q") for _ in range(200)]
    live = [*live_from(), *live_from(repo="q", when="2026-11-22T00:00:00Z")]
    rows = [after_row() for _ in range(100)] + [
        after_row(repo="q", claim="2026-11-22T12:00:00Z") for _ in range(100)
    ]
    out = compare(tmp_path, capsys, rows, base=base, live=live)
    assert verdict(out["A"]).endswith("NO VERDICT: 7 d after-window still open in q")
    assert not any("CI" in x for x in out["A"])


def test_processing_under_its_window_prints_the_floor_note_only(tmp_path, capsys):
    out = compare(tmp_path, capsys, [after_row() for _ in range(100)])
    assert out["T"][0].endswith("NO VERDICT: 14 d after-window still open in r")
    assert not any("CI" in x for x in out["T"])


def test_processing_over_a_complete_window_is_context(tmp_path, capsys):
    rows = [after_row(close="2026-12-02T00:00:00Z") for _ in range(100)]
    out = compare(tmp_path, capsys, rows)
    assert any(x.endswith("context, no gate") for x in out["T"])


def test_minutes_per_ticket_count_only_kept_strata(tmp_path, capsys):
    rows = [after_row() for _ in range(100)] + [
        after_row(repo="new", tool_calls=1000, tool_responses=1000) for _ in range(100)
    ]
    out = compare(tmp_path, capsys, rows, live=[*live_from(), *live_from(repo="new")])
    saved = 14 * (1 / 1.05 - 1 / 1.4) * c.PER_RESPONSE_S / 60
    assert f"  minutes per ticket: {saved:.2f} (responses avoided x 3.2 s)" in out["A"]


def test_scratch_denies_are_post_stratified(tmp_path, capsys):
    base = [row() for _ in range(100)] + [
        row(kind="other", job_dir_scratch_denies=0) for _ in range(100)
    ]
    rows = [after_row(job_dir_scratch_denies=1) for _ in range(10)] + [
        after_row(kind="other") for _ in range(90)
    ]
    out = compare(tmp_path, capsys, rows, base=base)
    assert verdict(out["E"]).endswith("FAIL")
    assert any(
        x.startswith("  base  0.500  exact 95% CI 0.407-0.608") for x in out["E"]
    )


DAY = "2026-11-18T00:00:00Z"
LONG_BASE = [row() for _ in range(98)] + [row(close=DAY) for _ in range(2)]
LATE_CLAIM = "2026-11-23T23:00:00Z"


def test_the_closing_allowance_is_the_bases_99th_percentile_span():
    assert c.closing_allowance(LONG_BASE) == c.DAY_S
    assert c.closing_allowance([*LONG_BASE[:-1], row()]) == 600


def test_a_long_ticket_closed_inside_the_allowance_counts(tmp_path, capsys):
    rows = [after_row(close="2026-11-24T00:00:00Z") for _ in range(99)] + [
        after_row(claim=LATE_CLAIM, close="2026-11-24T20:00:00Z")
    ]
    out = compare(tmp_path, capsys, rows, base=LONG_BASE, until="2026-11-25T00:00:00Z")
    assert verdict(out["A"]).endswith("PASS")
    assert any("(n=100," in x for x in out["A"])
    assert (
        "  claims in the window still open at the extract's end: 0 of 100 (0.0%)"
        in out["A"]
    )


def test_a_long_ticket_still_open_gives_no_verdict(tmp_path, capsys):
    rows = [after_row(close="2026-11-24T00:00:00Z") for _ in range(99)]
    out = compare(
        tmp_path,
        capsys,
        rows,
        base=LONG_BASE,
        until="2026-11-24T20:00:00Z",
        opened=[{"repo": "r", "issue": 7, "claim": LATE_CLAIM}],
    )
    assert verdict(out["A"]).endswith("NO VERDICT: 7 d after-window still open in r")
    assert not any("CI" in x for x in out["A"])
    assert (
        "  claims in the window still open at the extract's end: 1 of 100 (1.0%)"
        in out["A"]
    )


def test_compare_needs_the_after_rows_open_claims(tmp_path):
    rows = write_rows(tmp_path / "a.jsonl", [after_row()])
    with pytest.raises(SystemExit) as stop:
        c.main(["--compare", rows, rows])
    assert "re-extract the after rows to write it" in stop.value.code


def test_compare_needs_rows_on_both_sides(tmp_path):
    empty = write_rows(tmp_path / "e.jsonl", [])
    with pytest.raises(SystemExit) as stop:
        c.main(["--compare", empty, empty])
    assert stop.value.code == "compare: both row files must hold rows"


def test_a_live_date_names_its_lever(tmp_path, capsys):
    with pytest.raises(SystemExit) as stop:
        compare(tmp_path, capsys, [after_row()], live=["--live-from", "r=2026-11-17"])
    assert stop.value.code == 2
    assert "--live-from takes LEVER:REPO=ISO" in capsys.readouterr().err
