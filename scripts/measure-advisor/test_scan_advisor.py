import json
import os
import sys
from collections import Counter
from datetime import UTC, datetime

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "..", "measure-burn"))

import scan_burn as sb  # noqa: E402 - imported after HERE, which the sys.path.insert above reads (#1272)
import scan_advisor as sa  # noqa: E402 - imported after HERE, which the sys.path.insert above reads (#1272)

NOW = datetime(2026, 12, 1, tzinfo=UTC)


def rec(
    rid,
    *,
    ts="2026-08-23T10:00:00.000Z",
    session="s1",
    entrypoint="cli",
    advisor_configured=False,
    advisor_iterations=None,
    advisor_content_block=False,
    out=100,
    cr=1000,
    cw=0,
    fi=0,
):
    use = {
        "input_tokens": fi,
        "output_tokens": out,
        "cache_creation_input_tokens": cw,
        "cache_read_input_tokens": cr,
        "server_tool_use": {"web_search_requests": 0, "web_fetch_requests": 0},
    }
    if advisor_iterations is not None:
        use["iterations"] = advisor_iterations
    content = []
    if advisor_content_block:
        content.append(
            {
                "type": "server_tool_use",
                "id": "srvtoolu_" + rid,
                "name": "advisor",
                "input": {},
            }
        )
    m = {
        "type": "assistant",
        "requestId": rid,
        "timestamp": ts,
        "entrypoint": entrypoint,
        "sessionId": session,
        "message": {
            "id": "msg_" + rid,
            "model": "claude-sonnet-5",
            "content": content,
            "usage": use,
        },
    }
    if advisor_configured:
        m["advisorModel"] = "claude-opus-5"
    return m


def advisor_round(
    *, fi=50000, out=5000, cr=0, cw=0, model="claude-opus-5", cw5m=None, cw1h=None
):
    r = {
        "type": "advisor_message",
        "input_tokens": fi,
        "output_tokens": out,
        "cache_read_input_tokens": cr,
        "cache_creation_input_tokens": cw,
        "model": model,
    }
    if cw5m is not None or cw1h is not None:
        r["cache_creation"] = {
            "ephemeral_5m_input_tokens": cw5m or 0,
            "ephemeral_1h_input_tokens": cw1h or 0,
        }
    return r


def message_round(fi=0, out=0, cr=0, cw=0):
    return {
        "type": "message",
        "input_tokens": fi,
        "output_tokens": out,
        "cache_read_input_tokens": cr,
        "cache_creation_input_tokens": cw,
    }


def test_server_tool_use_field_alone_is_not_an_advisor_call(corpus):
    corpus("sess", [rec("a")])
    reqs = list(sa.requests_with_advisor(Counter()))
    assert all(r["n"] == 0 for r in reqs)


def test_advisor_configured_without_a_fired_call_is_not_a_call(corpus):
    corpus(
        "sess", [rec("a", advisor_configured=True), rec("b", advisor_configured=True)]
    )
    reqs = list(sa.requests_with_advisor(Counter()))
    assert all(r["n"] == 0 for r in reqs)
    assert all(r["configured"] for r in reqs)


def test_a_fired_call_is_counted_from_its_nested_iteration(corpus):
    corpus(
        "sess",
        [
            rec(
                "a",
                advisor_configured=True,
                advisor_iterations=[advisor_round(fi=54510, out=5143)],
            )
        ],
    )
    (r,) = list(sa.requests_with_advisor(Counter()))
    assert r["n"] == 1
    assert r["fi"] == 54510
    assert r["out"] == 5143
    assert r["model"] == "claude-opus-5"


def test_only_advisor_message_iterations_are_counted_not_every_iteration(corpus):
    corpus(
        "sess",
        [
            rec(
                "a",
                advisor_iterations=[
                    message_round(fi=200000, out=20000),
                    advisor_round(fi=54510, out=5143),
                    message_round(fi=90000, out=9000),
                ],
            )
        ],
    )
    (r,) = list(sa.requests_with_advisor(Counter()))
    assert r["n"] == 1
    assert r["fi"] == 54510
    assert r["out"] == 5143


def test_advisor_tokens_are_excluded_from_the_parent_requests_own_totals(corpus):
    corpus(
        "sess",
        [
            rec(
                "a",
                out=502,
                cr=96903,
                advisor_iterations=[advisor_round(fi=54510, out=5143)],
            )
        ],
    )
    parent = next(r for r in sb.requests(Counter()) if r["session"] == "s1")
    assert (parent["out"], parent["cr"]) == (502, 96903)
    (advisor,) = [r for r in sa.requests_with_advisor(Counter()) if r["n"] > 0]
    assert (advisor["fi"], advisor["out"]) == (54510, 5143)


def test_a_server_tool_use_content_block_named_advisor_carries_no_cost_alone(corpus):
    corpus("sess", [rec("a", advisor_content_block=True)])
    reqs = list(sa.requests_with_advisor(Counter()))
    assert all(r["n"] == 0 for r in reqs)


def test_streamed_duplicate_records_are_maxed_not_summed(corpus):
    corpus("parent", [rec("p0")])
    corpus(
        "sub",
        [
            rec("shared", advisor_iterations=[advisor_round(fi=20000, out=2000)]),
            rec("shared", advisor_iterations=[advisor_round(fi=54510, out=5143)]),
        ],
        subagent_of="parent",
    )
    calls = [r for r in sa.requests_with_advisor(Counter()) if r["n"] > 0]
    assert len(calls) == 1
    assert calls[0]["fi"] == 54510
    assert calls[0]["out"] == 5143


def test_subagent_advisor_call_attributes_to_the_owning_session(corpus):
    corpus("parent", [rec("p0")])
    corpus(
        "sub",
        [rec("sub-call", advisor_iterations=[advisor_round()])],
        subagent_of="parent",
    )
    calls = [r for r in sa.requests_with_advisor(Counter()) if r["n"] > 0]
    assert calls[0]["owner"] == "parent"
    assert calls[0]["sub"] is True


def test_window_filters_on_the_requests_earliest_record(corpus):
    corpus(
        "old",
        [
            rec(
                "o0",
                ts="2026-08-01T10:00:00.000Z",
                advisor_iterations=[advisor_round()],
            )
        ],
    )
    corpus(
        "new",
        [
            rec(
                "n0",
                ts="2026-08-24T10:00:00.000Z",
                advisor_iterations=[advisor_round()],
            )
        ],
    )
    window = sa.parse_window("2026-08-23", None, NOW)
    calls = [r for r in sa.requests_with_advisor(Counter(), window) if r["n"] > 0]
    assert {r["owner"] for r in calls} == {"new"}


def test_an_offset_bound_is_compared_as_an_instant(corpus):
    corpus(
        "edge",
        [
            rec(
                "e0",
                ts="2026-08-22T23:00:00.000Z",
                advisor_iterations=[advisor_round()],
            )
        ],
    )
    window = sa.parse_window("2026-08-23T06:00:00+08:00", None, NOW)
    calls = [r for r in sa.requests_with_advisor(Counter(), window) if r["n"] > 0]
    assert {r["owner"] for r in calls} == {"edge"}


def test_main_defaults_the_window_to_its_own_since(corpus, capsys):
    corpus("sess", [rec("a", advisor_iterations=[advisor_round()])])
    sa.main([])
    assert "window: from 2026-08-23T00:00:00.000Z to " in capsys.readouterr().out


def test_main_refuses_a_zoneless_since(capsys):
    with pytest.raises(SystemExit) as stop:
        sa.main(["--since", "2026-08-23T00:00"])
    assert stop.value.code == 2
    assert "--since takes an RFC 3339 time" in capsys.readouterr().err


def test_one_transcript_under_two_seat_roots_is_counted_once(seat_roots):
    for r in seat_roots(2):
        (r / "s.jsonl").write_text(
            json.dumps(rec("a", advisor_iterations=[advisor_round()])) + "\n"
        )
    assert sum(r["n"] > 0 for r in sa.requests_with_advisor(Counter())) == 1


def write_only(cw, **split):
    return advisor_round(fi=0, out=0, cw=cw, **split)


def test_an_advisor_1_hour_write_is_priced_at_2x_fresh_input(corpus):
    corpus(
        "sess", [rec("a", advisor_iterations=[write_only(1_000_000, cw1h=1_000_000)])]
    )
    (r,) = [r for r in sa.requests_with_advisor(Counter()) if r["n"] > 0]
    assert sb.usd(r) == pytest.approx(30.0)


def test_an_advisor_write_with_no_split_is_priced_at_the_5_minute_rate(corpus):
    corpus("sess", [rec("a", advisor_iterations=[write_only(1_000_000)])])
    (r,) = [r for r in sa.requests_with_advisor(Counter()) if r["n"] > 0]
    assert sb.usd(r) == pytest.approx(18.75)


def test_one_rounds_oversized_split_does_not_absorb_anothers_unsplit_write(corpus):
    corpus(
        "sess",
        [
            rec(
                "a",
                advisor_iterations=[
                    write_only(1_000_000, cw5m=1_000_000, cw1h=1_000_000),
                    write_only(1_000_000),
                ],
            )
        ],
    )
    (r,) = [r for r in sa.requests_with_advisor(Counter()) if r["n"] > 0]
    assert sb.usd(r) == pytest.approx(18.75 * 2 + 30)


def test_the_reported_total_prices_each_ttl_at_its_own_rate(corpus, capsys):
    corpus(
        "sess",
        [
            rec("a", advisor_iterations=[write_only(1_000_000, cw1h=1_000_000)]),
            rec("b", advisor_iterations=[write_only(1_000_000)]),
        ],
    )
    tally = Counter()
    sa.report(sa.requests_with_advisor(tally), "whole corpus", tally)
    assert "cost-equivalent total: $48.75" in capsys.readouterr().out


def test_one_rounds_1_hour_write_counts_once_when_a_later_record_drops_the_split(
    corpus,
):
    corpus(
        "sess",
        [
            rec("a", advisor_iterations=[write_only(1_000_000, cw1h=1_000_000)]),
            rec("a", advisor_iterations=[write_only(1_000_000)]),
        ],
    )
    (r,) = [r for r in sa.requests_with_advisor(Counter()) if r["n"] > 0]
    assert sb.usd(r) == pytest.approx(30.0)
