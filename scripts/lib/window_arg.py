from __future__ import annotations

import re
from calendar import monthrange
from datetime import UTC, datetime, timedelta
from typing import NamedTuple

FULL_TIME_RE = re.compile(
    r"(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d)(?:\.(\d+))?)?(?:(Z)|([+-])(\d\d):(\d\d))",
    re.ASCII,
)
DATE_RE = re.compile(r"(\d{4})-(\d\d)-(\d\d)", re.ASCII)
DAYS_RE = re.compile(r"(\d+)d", re.ASCII)

DAY_MS = 86_400_000
EPOCH = datetime(1970, 1, 1, tzinfo=UTC)
ONE_MS = timedelta(milliseconds=1)
FIRST_MS = (datetime(1, 1, 1, tzinfo=UTC) - EPOCH) // ONE_MS
LAST_MS = (datetime(9999, 12, 31, 23, 59, 59, 999000, tzinfo=UTC) - EPOCH) // ONE_MS

FORMS = (
    "an RFC 3339 time with its offset (2026-11-10T16:13:04Z), a date read as 00:00 UTC "
    "(2026-11-10), or <N>d for N days before now (30d)"
)
ORDER_REFUSAL = "--since must fall before --until"
FUTURE_REFUSAL = "--until must be no later than now"


def form_refusal(flag: str, value: str) -> str:
    hint = f" (did you mean {value}d?)" if re.fullmatch(r"\d+", value, re.ASCII) else ""
    return f"{flag} takes {FORMS}: {value}{hint}"


class Window(NamedTuple):
    since: datetime | None
    until: datetime
    label: str

    def holds(self, t: datetime) -> bool:
        return (self.since is None or t >= self.since) and t < self.until


def _ms_of(t: datetime) -> int:
    return (t - EPOCH) // ONE_MS


def _at(ms: int | None) -> datetime | None:
    return EPOCH + ms * ONE_MS if ms is not None and FIRST_MS <= ms <= LAST_MS else None


def _utc_day(y: str, mo: str, d: str) -> int | None:
    year, month, day = int(y), int(mo), int(d)
    if not (1 <= year and 1 <= month <= 12 and 1 <= day <= monthrange(year, month)[1]):
        return None
    return _ms_of(datetime(year, month, day, tzinfo=UTC))


def _parse_time(value: str) -> datetime | None:
    m = FULL_TIME_RE.fullmatch(value)
    if not m:
        return None
    day = _utc_day(m[1], m[2], m[3])
    h, mi, s = int(m[4]), int(m[5]), int(m[6] or 0)
    oh, om = int(m[10] or 0), int(m[11] or 0)
    if day is None or h > 23 or mi > 59 or s > 59 or oh > 23 or om > 59:
        return None
    ms = int((m[7] or "").ljust(3, "0")[:3])
    offset = (-1 if m[9] == "-" else 1) * (oh * 60 + om) * 60_000
    return _at(day + ((h * 60 + mi) * 60 + s) * 1000 + ms - offset)


def _parse_bound(value: str, now: datetime) -> datetime | None:
    if days := DAYS_RE.fullmatch(value):
        n = int(days[1])
        return (
            now - timedelta(days=n) if n > 0 and _at(_ms_of(now) - n * DAY_MS) else None
        )
    return _parse_date_or_time(value)


def _parse_date_or_time(value: str) -> datetime | None:
    if date := DATE_RE.fullmatch(value):
        return _at(_utc_day(date[1], date[2], date[3]))
    return _parse_time(value)


def iso(t: datetime) -> str:
    t = t.astimezone(UTC)
    return (
        f"{t.year:04d}"
        + t.strftime("-%m-%dT%H:%M:%S.")
        + f"{t.microsecond // 1000:03d}Z"
    )


def parse_window(
    since: str | None,
    until: str | None,
    now: datetime,
    default_since: str | None = None,
) -> Window | str:
    until_t = now if until is None else _parse_bound(until, now)
    if until_t is None:
        return form_refusal("--until", str(until))
    since_t = None
    if since is not None:
        since_t = _parse_bound(since, now)
        if since_t is None:
            return form_refusal("--since", since)
    elif default_since is not None:
        since_t = _parse_bound(default_since, now)
        if since_t is None:
            raise ValueError(f"default since is not an accepted form: {default_since}")
    if until_t > now:
        return FUTURE_REFUSAL
    if since_t is not None and not since_t < until_t:
        return ORDER_REFUSAL
    return window_between(since_t, until_t)


def window_between(since: datetime | None, until: datetime) -> Window:
    label = (
        f"until {iso(until)}" if since is None else f"from {iso(since)} to {iso(until)}"
    )
    return Window(since, until, label)


def parse_instant(stamp: object) -> datetime | None:
    return _parse_date_or_time(stamp) if isinstance(stamp, str) else None
