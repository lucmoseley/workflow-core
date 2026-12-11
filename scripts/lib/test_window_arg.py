import json
import os
import sys
from datetime import UTC, datetime

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from window_arg import parse_instant, parse_window


def iso(t):
    return t.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


HERE = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(HERE, "fixtures", "window-cases.json"), encoding="utf-8") as f:
    CASES = json.load(f)


# #7554
@pytest.mark.parametrize("row", [pytest.param(r, id=r["name"]) for r in CASES])
def test_shared_case(row):
    got = parse_window(
        row["since"], row["until"], datetime.fromisoformat(row["now"]), row["default"]
    )
    expect = row["expect"]
    if "refusal" in expect:
        assert got == expect["refusal"]
        return
    assert not isinstance(got, str), got
    assert {
        "since": None if got.since is None else iso(got.since),
        "until": iso(got.until),
        "label": got.label,
    } == {k: expect[k] for k in ("since", "until", "label")}
    for t, held in expect.get("holds", {}).items():
        assert got.holds(datetime.fromisoformat(t)) is held, t


def test_bad_default_raises():
    with pytest.raises(ValueError, match="default since is not an accepted form: 7"):
        parse_window(None, None, datetime.fromisoformat("2026-12-11T00:00:00Z"), "7")


@pytest.mark.parametrize(
    ("stamp", "want"),
    [
        pytest.param(
            "2026-12-01T08:00:00+08:00", "2026-12-01T00:00:00.000Z", id="offset"
        ),
        pytest.param(
            "2026-12-01T00:00:00.123456Z", "2026-12-01T00:00:00.123Z", id="fraction"
        ),
        pytest.param("2026-12-01", "2026-12-01T00:00:00.000Z", id="date"),
        pytest.param("2026-12-01T00:00:00", None, id="zoneless"),
        pytest.param("garbage", None, id="garbage"),
        pytest.param(None, None, id="absent"),
    ],
)
def test_parse_instant(stamp, want):
    got = parse_instant(stamp)
    assert (None if got is None else iso(got)) == want
