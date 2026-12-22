#!/usr/bin/env python3

import argparse
import bisect
import glob
import json
import math
import os
import random
import re
import sys
from collections import Counter, defaultdict
from datetime import UTC, datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "lib"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import claim_to_close as c2c
import transcript_corpus as tc
from project_slug import project_slug
from fail_open import expected, fail_open
from window_arg import parse_instant, parse_window
from shell_words import commands
from refill_dir import refill_path

REPOS = ("workflow-core", "design-vault", "mantahostels", "health-and-fitness")
CALL_FIELDS = (
    "t0",
    "wall_s",
    "kind",
    "outcome",
    "pure",
    "repo",
    "ticket_kind",
    "ticket",
    "pin",
    "fg_bg",
    "merged",
    "session",
    "tool_use_id",
    "working_sessions",
)
HOME_SLUG = project_slug(os.path.expanduser("~")) + "-"
WALL_CAP_S = 600.0  # measured, #8100: the harness's foreground Bash cap
WORKING_GAP_S = (
    900  # guess, #8103: concurrency.jsonl rows come every 98 s (p50), 421 s (p99)
)
EPISODE_WALL_CAP_S = 1800  # guess, #8038

BASE = parse_window(
    "2026-12-07", "2026-12-14", datetime.now(UTC)
)  # measured, #8100: 7–13 Dec, the valid land base
UNMOVED = (
    "commit_ok",
    "land_merge",
    "land_nomerge",
    "land_pushed_unk",
    "land_ref_pre",
)
PASS_FALL_S = 45.0  # guess, #8100: half the low-end predicted fall
MIN_TICKETS_8099 = 41  # measured, #8100: n for the 45 s fall
RESAMPLES = 10000  # guess, #8100
ALPHA = 0.05  # guess, #8100
MIN_DAYS = 7  # guess, #6200: one week holds the day-of-week mix

BASE_WEEKS = ("2026-W47", "2026-W48", "2026-W49", "2026-W50")
MARGIN = 0.8  # measured, #8100: about 2 SD of the base week effect
MIN_TICKETS_8098 = 200  # measured, #8100: n for a half-size cut at the 0.8 margin

CP = re.compile(r"node\s+(?:\S*/)?scripts/commit-paths\.js\b")
CP_COMMIT = re.compile(r"commit-paths\.js\s+(?:-m|-F|--patch|--message|--file)")
CP_CHECK = re.compile(r"commit-paths\.js\s+(?:--check)")
LAND = re.compile(r"node\s+(?:\S*/)?scripts/session-checkout\.js\s+land\b")
GC = re.compile(r"(?:^|[;&|(\s])git\s+(?:-C\s+\S+\s+|-c\s+\S+\s+)*commit\b([^\n;&|]*)")
PIN = re.compile(r"workflow-core/workflow-core/(\d+\.\d+\.\d+)/scripts/")
SHA = re.compile(r"^committed ([0-9a-f]{7,40}) ", re.M)
GITSHA = re.compile(r"^\[[^\]\n]* [0-9a-f]{7,40}\] ", re.M)
HUSKY = re.compile(r"husky - ([a-z-]+) script failed")
WT = re.compile(r"--claude-worktrees-([a-z]+)-(\d+)-[0-9a-f]{6}")
CHEAP = re.compile(
    r"\s*(cd|export|[A-Za-z_]+=|cat|echo|printf|tail|head|true|rc=|git (log|status|show|rev-parse|diff --stat|add)|sed -n|ls|wc|exit|grep|2>&1|fi|then|if|else|timeout \d+)"
)
AUTOBG = (
    "You will be notified when it completes",
    "moved to the background",
    "is running in the background",
)
AUTOBG_MAX = 1500  # guess, #8100: a moved-to-background notice is short
RANGE_REFUSED_8099 = re.compile(r"range run refused", re.I)
STALE_TEXT_8098 = ("digest hashes changed", "guard's own file changed")

ANCHOR_FILES = re.compile(
    r"(guard-registry-anchors|instruction-surface-anchors|code-standards(-base)?-anchors)\.json$"
)
STALE_LINE = re.compile(r"^\s*(?:\d+:)?STALE-PROSE\s+(\S+)", re.M)
FULL_KEEP = 40000  # guess, #8038
FULL_HEAD = 5000  # guess, #8103
SECTION_LINES = 30  # guess, #8103
EXIT_LEAD = 30  # guess, #8103
CLIP_HEAD = 400  # guess, #8103
CLIP_TAIL = 900  # guess, #8103
REFUSED = re.compile(
    r"refused the commit|script failed \(code|FAIL: \d+ .*fault\(s\)|range run refused",
    re.I,
)
BG = re.compile(r"moved to the background|Command running in background")
NOT_IN_HEAD = re.compile(
    r"[Tt]he (?:(.{1,60}?) )?fault\(s\) below are NOT in HEAD[^\n]*\n((?:[ \t]+[^\n]*\n?|\d+:[ \t]+[^\n]*\n?)*)"
)
COULD_NOT_TELL = re.compile(r"could not tell inherited (.{1,60}?) faults from new ones")


def iso_week(t):
    y, w, _ = datetime.fromtimestamp(t, UTC).date().isocalendar()
    return f"{y}-W{w:02d}"


def strip_quoted(cmd):
    cmd = re.sub(r"<<-?\s*'?(\w+)'?.*?\n\1\b", " ", cmd, flags=re.S)
    cmd = re.sub(r"'[^']*'", "''", cmd)
    return re.sub(r'"(?:\\.|[^"\\])*"', '""', cmd)


def call_kinds(cmd):
    bare = strip_quoted(cmd)
    ks = []
    if CP.search(bare):
        if CP_COMMIT.search(bare):
            ks.append("cp_commit")
        elif CP_CHECK.search(bare):
            ks.append("cp_check")
    if LAND.search(bare):
        ks.append("land")
    for m in GC.finditer(bare):
        rest = m.group(1)
        words = rest.split()
        if "--no-edit" in rest and "-m" not in words and "-F" not in words:
            ks.append("gc_merge")
        elif re.search(r"(^|\s)(-m|-F|--message|--file|-am)\b", rest):
            ks.append("gc_commit")
    return ks, bare


def is_pure(bare, kind):
    key = {
        "cp_commit": "commit-paths",
        "cp_check": "commit-paths",
        "land": "session-checkout",
    }.get(kind, "git ")
    return not [
        p
        for p in re.split(r"&&|\|\||;|\n|\|", bare)
        if p.strip() and key not in p and not CHEAP.match(p.strip())
    ]


def land_outcome(txt, bg, err):
    if RANGE_REFUSED_8099.search(txt):
        return "refused:range"
    if (
        "session checkout: pushed" in txt
        or "The push stands" in txt
        or "It has not landed: the queue lander" in txt
    ):
        return "pushed"
    if (
        "would not land" in txt
        or "is never landed" in txt
        or "never landed from" in txt
    ):
        return "refused:precheck"
    if "nothing to land" in txt:
        return "noop"
    if "merge of" in txt and "was refused" in txt:
        return "refused:merge"
    if "conflicts in" in txt:
        return "refused:conflict"
    if "push to" in txt and "was refused" in txt:
        return "refused:push"
    if bg:
        return "background"
    if "Nothing in this command ran" in txt:
        return "guard-blocked"
    return "refused:other" if (err or "Exit code" in txt) else "unknown"


def call_outcome(kind, txt, bg, err):
    if any(a in txt for a in AUTOBG) and len(txt) < AUTOBG_MAX:
        return "background"
    if kind == "land":
        return land_outcome(txt, bg, err)
    if "Nothing in this command ran" in txt:
        return "guard-blocked"
    if re.search(
        r"nothing to commit|no changes added to commit|nothing added to commit", txt
    ):
        return "noop"
    if SHA.search(txt) or GITSHA.search(txt):
        return "committed"
    hm = HUSKY.findall(txt)
    if hm:
        return "refused:" + hm[0]
    if "git or a hook refused the commit" in txt:
        return "refused:unattributed"
    if bg:
        return "background"
    if (
        "STALE-PROSE" in txt
        or "NOT in HEAD" in txt
        or "fault(s) this commit adds" in txt
        or "fits no permitted comment kind" in txt
    ):
        return "refused:pre-commit"
    if "Exit code" in txt or err or re.search(r"(^|\n)exit [1-9]", txt):
        return "refused:other"
    return "unknown"


def merged_flag(txt):
    if (
        "merged in first" in txt
        or "Merge remote-tracking branch" in txt
        or "] Merge branch" in txt
    ):
        return "1"
    return "0" if "session checkout: pushed" in txt else "?"


def text_of(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(x.get("text", "") for x in content if isinstance(x, dict))
    return ""


def repo_of_project(proj):
    return next(
        (
            r
            for r in REPOS
            if proj == HOME_SLUG + r or proj.startswith(HOME_SLUG + r + "--")
        ),
        None,
    )


def file_calls(path, seen):
    proj = path.split("/projects/")[1].split("/")[0]
    repo = repo_of_project(proj)
    if repo is None:
        return
    m = WT.search(proj)
    tkind, tnum = (m.group(1), m.group(2)) if m else ("main", "")
    sess = path.rsplit("/", 1)[1][:36]
    uses = {}
    try:
        fh = open(path, encoding="utf-8", errors="replace")
    except OSError as error:
        fail_open(error, f"{path} skipped")
        return
    with fh:
        for line in fh:
            if '"tool_use"' not in line and '"tool_result"' not in line:
                continue
            if (
                "tool_result" not in line
                and "commit" not in line
                and "session-checkout" not in line
            ):
                continue
            try:
                d = json.loads(line)
            except ValueError as error:
                expected(error, "a torn transcript line")
                continue
            c = (d.get("message") or {}).get("content")
            for x in c if isinstance(c, list) else []:
                if not isinstance(x, dict):
                    continue
                if x.get("type") == "tool_use" and x.get("name") == "Bash":
                    inp = x.get("input") or {}
                    cmd = inp.get("command", "")
                    if "commit" not in cmd and "session-checkout" not in cmd:
                        continue
                    ks, bare = call_kinds(cmd)
                    if ks:
                        pm = PIN.search(cmd)
                        uses[x["id"]] = (
                            d.get("timestamp"),
                            ks,
                            bare,
                            bool(inp.get("run_in_background")),
                            pm.group(1) if pm else "src",
                        )
                elif x.get("type") == "tool_result" and x.get("tool_use_id") in uses:
                    tid = x["tool_use_id"]
                    t0, ks, bare, bg, pin = uses.pop(tid)
                    t1 = d.get("timestamp")
                    if not t0 or not t1 or tid in seen:
                        continue
                    seen.add(tid)
                    tur = d.get("toolUseResult")
                    txt = text_of(x.get("content"))
                    if isinstance(tur, dict):
                        txt = f"{tur.get('stdout') or ''}\n{tur.get('stderr') or ''}\n{txt}"
                    wall = c2c.ts_of(t1) - c2c.ts_of(t0)
                    for k in ks:
                        yield {
                            "t0": t0,
                            "wall_s": f"{wall:.1f}",
                            "kind": k,
                            "outcome": call_outcome(k, txt, bg, x.get("is_error")),
                            "pure": "pure"
                            if len(ks) == 1 and is_pure(bare, k)
                            else "chained",
                            "repo": repo,
                            "ticket_kind": tkind,
                            "ticket": tnum,
                            "pin": pin,
                            "fg_bg": "bg" if bg else "fg",
                            "merged": merged_flag(txt) if k == "land" else "0",
                            "session": sess,
                            "tool_use_id": tid,
                        }


def transcript_paths(seat_dirs, since):
    out = []
    for seat in seat_dirs:
        for pat in ("*.jsonl", "*/subagents/agent-*.jsonl"):
            for p in glob.glob(os.path.join(seat, "projects", HOME_SLUG + "*", pat)):
                proj = p.split("/projects/")[1].split("/")[0]
                if repo_of_project(proj) is None:
                    continue
                try:
                    if os.stat(p).st_mtime < since:
                        continue
                except FileNotFoundError as error:
                    expected(error, f"{p} gone since it was listed")
                    continue
                out.append(p)
    return sorted(out)


class Working:
    def __init__(self, path):
        self.at, self.n = [], []
        try:
            fh = open(path)
        except OSError as error:
            fail_open(error, f"{path} unread: working_sessions left blank")
            return
        with fh:
            for line in fh:
                try:
                    r = json.loads(line)
                    t, n = c2c.ts_of(r["at"]), r["working"]
                except (ValueError, KeyError, TypeError) as error:
                    expected(error, "a concurrency row with no working count")
                    continue
                self.at.append(t)
                self.n.append(n)

    def at_time(self, t):
        i = bisect.bisect_right(self.at, t) - 1
        if i < 0 or t - self.at[i] > WORKING_GAP_S or self.n[i] is None:
            return ""
        return str(self.n[i])


def read_calls(path):
    rows = []
    with open(path) as fh:
        for line in fh:
            p = line.rstrip("\n").split("\t")
            if p[0] == "t0" or len(p) <= CALL_FIELDS.index("tool_use_id"):
                continue
            p += [""] * (len(CALL_FIELDS) - len(p))
            rows.append(dict(zip(CALL_FIELDS, p, strict=True)))
    return rows


def run_calls(args, window):
    if args.rows:
        rows = read_calls(args.rows)
    else:
        seen = set()
        rows = []
        lo = window.since.timestamp()
        for p in transcript_paths(args.seat or list(tc.seats()), lo):
            rows.extend(file_calls(p, seen))
    working = Working(args.concurrency or refill_path("concurrency.jsonl"))
    keep = [r for r in rows if window.holds(parse_instant(r["t0"]))]
    keep.sort(key=lambda r: (r["t0"], r["tool_use_id"], r["kind"]))
    with open(args.out, "w") as fh:
        fh.write("\t".join(CALL_FIELDS) + "\n")
        for r in keep:
            r["working_sessions"] = working.at_time(c2c.ts_of(r["t0"]))
            fh.write("\t".join(r[f] for f in CALL_FIELDS) + "\n")
    print(f"{len(keep)} commit-path calls {window.label} -> {args.out}")


class WindowSession(c2c.Session):
    def __init__(self, until):
        super().__init__(until)
        self.inp = {}
        self.full = {}

    def _tool_use(self, ts, b, mid, key):
        super()._tool_use(ts, b, mid, key)
        self.inp[b["id"]] = (b.get("name"), (b.get("input") or {}).get("command") or "")

    def _user(self, ts, r):
        super()._user(ts, r)
        c = (r.get("message") or {}).get("content")
        for b in c if isinstance(c, list) else []:
            if isinstance(b, dict) and b.get("type") == "tool_result":
                t = c2c.text_of(b.get("content"), "\n")
                if (
                    "STALE-PROSE" in t
                    or "GUARD-CHANGED" in t
                    or "commit-paths" in t
                    or "fault(s) this commit adds" in t
                    or "nothing to commit" in t
                    or "committed" in t
                    or RANGE_REFUSED_8099.search(t)
                ):
                    self.full[b.get("tool_use_id")] = (
                        t
                        if len(t) < FULL_KEEP
                        else t[:FULL_HEAD] + "\n" + t[-(FULL_KEEP - FULL_HEAD) :]
                    )


def classify(cmd):
    tags = []
    for w in commands(cmd):
        ws = list(w)
        while ws and (
            re.match(r"^\w+=", ws[0]) or ws[0] in ("timeout", "env", "command", "time")
        ):
            ws = ws[1:]
            if ws and re.match(r"^\d+[smh]?$", ws[0]):
                ws = ws[1:]
        if not ws:
            continue
        if ws[0] == "git":
            rest = ws[1:]
            while rest and rest[0] in ("-C", "-c"):
                rest = rest[2:]
            # #8038
            if (
                rest
                and rest[0] == "commit"
                and ("-m" in rest or "-F" in rest or "--no-edit" not in rest)
            ):
                tags.append(("commit", []))
        elif ws[0] == "node" and len(ws) > 1:
            sc = ws[1]
            if (
                sc.endswith("commit-paths.js")
                and "--check" not in ws
                and "--tree" not in ws
            ):
                tags.append(("commit", ws[ws.index("--") + 1 :] if "--" in ws else []))
            elif sc.endswith("check-guard-registry.js"):
                tags.append(("gr_review" if "--review" in ws else "gr_check", []))
            elif sc.endswith("session-checkout.js") and "land" in ws:
                tags.append(("land", []))
    return tags


def stale_reason(out, secs, adds):
    fam = set()
    for sec in secs:
        for x in sec["lines"]:
            if "STALE-PROSE" in x or any(s in x for s in STALE_TEXT_8098):
                fam.add("stale-prose")
            else:
                fam.add("other")
    if (
        not fam
        and adds
        and (
            "--review" in out
            or "guard-registry-anchors" in out
            or any(s in out for s in STALE_TEXT_8098)
        )
    ):
        fam.add("stale-prose")
    return "stale-prose" in fam


def commit_outcome(e):
    o = e["out"]
    if e["noop"]:
        return "noop"
    if re.search(r"(^|\n)committed [0-9a-f]{7,}", o):
        return "landed"
    if REFUSED.search(o) or (e["adds"] and "FAIL" in o):
        return "refused"
    if BG.search(o):
        return "bg"
    if "Exit code" in o[:EXIT_LEAD]:
        return "refused"
    return "landed"


def window_events(s, uses, a, b):
    ev = []
    for u in uses:
        if not (a <= u.ts <= b):
            continue
        nm, cmd = s.inp.get(u.id, (u.name, ""))
        if nm != "Bash":
            continue
        res = s.results.get(u.id)
        rts = res.ts if res else u.ts
        full = s.full.get(u.id, res.head if res else "")
        secs = [
            {
                "lines": [x.strip() for x in m.group(2).split("\n") if x.strip()][
                    :SECTION_LINES
                ]
            }
            for m in NOT_IN_HEAD.finditer(full)
        ]
        adds = bool(re.search(r"fault\(s\) this commit adds", full))
        stale = STALE_LINE.findall(full) if "STALE-PROSE" in full else []
        clipped = (
            (full[:CLIP_HEAD] + " ||| " + full[-CLIP_TAIL:])
            if len(full) > CLIP_HEAD + CLIP_TAIL
            else full
        )
        for kind, _paths in classify(cmd):
            e = {"t": u.ts, "e": rts, "k": kind}
            if kind == "commit":
                e |= {
                    "noop": bool(
                        re.search(
                            r"nothing to commit|no changes added to commit|nothing added to commit",
                            full,
                        )
                    ),
                    "adds": adds,
                    "out": clipped,
                }
                e["o"] = commit_outcome(e)
                e["sp"] = e["o"] == "refused" and stale_reason(clipped, secs, adds)
                e["stale"] = len(stale)
            elif kind == "land":
                ranged = bool(RANGE_REFUSED_8099.search(full))
                e["o"] = "refused" if ranged else "other"
                e["sp"] = ranged and stale_reason(clipped, secs, adds or bool(stale))
                e["stale"] = len(stale)
            ev.append(e)
    return sorted(ev, key=lambda x: x["t"])


def capped(e):
    return min(WALL_CAP_S, max(0, e["e"] - e["t"]))


def window_rows(repo, w, ev):
    ct = {e["t"] for e in ev if e["k"] == "commit"}
    a = Counter()
    for e in ev:
        if e["k"].startswith("gr_review"):
            if e["t"] in ct:
                a["rv_chained"] += 1
            else:
                a["rv_alone"] += 1
                a["rv_alone_s"] += capped(e)
        if e["k"] == "commit" and e["o"] == "landed":
            a["landed"] += 1
        if e.get("o") == "refused" and e["k"] in ("commit", "land"):
            a["refused"] += 1
            if e["sp"]:
                a["sp_refusals"] += 1
    episodes = []
    covered = -1
    for i, e in enumerate(ev):
        if not e.get("sp") or e["t"] <= covered:
            continue
        nxt, tool = None, capped(e)
        for y in ev[i + 1 :]:
            if y["k"] == "commit":
                if y["o"] == "landed":
                    nxt = y
                    break
                tool += capped(y)
            elif y["k"] == "land" and y["o"] == "refused":
                tool += capped(y)
            if y["k"] == "gr_review" and y["t"] not in ct:
                tool += capped(y)
        wall = min(
            EPISODE_WALL_CAP_S, (nxt["t"] - e["t"]) if nxt else (w["end"] - e["t"])
        )
        covered = nxt["t"] if nxt else math.inf
        a["sp_rv_in_ep_s"] += sum(
            capped(y)
            for y in ev[i + 1 :]
            if y["k"] == "gr_review" and y["t"] not in ct and y["t"] < covered
        )
        a["sp_episodes"] += 1
        a["sp_tool_s"] += tool
        a["sp_wall_s"] += wall
        episodes.append(
            {
                "repo": repo,
                "issue": w["n"],
                "t": e["t"],
                "tool_s": round(tool, 1),
                "wall_s": round(wall, 1),
                "faults": e["stale"],
                "landed": bool(nxt),
            }
        )
    pre = a["rv_alone_s"] - a["sp_rv_in_ep_s"]
    row = {
        "repo": repo,
        "issue": w["n"],
        "kind": w["close_kind"],
        "claim": w["start"],
        "close": w["end"],
        "week": iso_week(w["start"]),
        "sp_refusals": a["sp_refusals"],
        "sp_episodes": a["sp_episodes"],
        "sp_tool_s": round(a["sp_tool_s"], 1),
        "sp_wall_s": round(a["sp_wall_s"], 1),
        "gr_lo_s": round(a["sp_tool_s"] + pre, 1),
        "gr_hi_s": round(a["sp_wall_s"] + pre, 1),
        "review_alone": a["rv_alone"],
        "review_chained": a["rv_chained"],
        "review_alone_s": round(a["rv_alone_s"], 1),
        "landed_commits": a["landed"],
        "refused": a["refused"],
    }
    return row, episodes


def run_windows(args, window):
    since, until = window.since.timestamp(), window.until.timestamp()
    home = os.path.expanduser("~")
    tally = Counter()
    seen = set()
    nw = ne = 0
    with open(args.windows_out, "w") as fw, open(args.episodes_out, "w") as fe:
        for path in c2c.candidates(args.seat or list(tc.seats()), since):
            s = WindowSession(until)
            for line, rec in tc.records_with_lines(path, tally):
                s.feed(line, rec)
            repo = c2c.repo_of(s.meta.get("cwd"), home)
            claims = [c for c in s.claims if c[0] >= since]
            if repo not in REPOS or not claims:
                continue
            uses = []
            ids = set()
            for u in sorted(s.uses, key=lambda u: u.ts):
                if u.id not in ids:
                    ids.add(u.id)
                    uses.append(u)
            for w in c2c.windows_for(claims, s.closes, s.lands):
                key = (repo, w["n"], round(w["start"]))
                if key in seen:
                    continue
                seen.add(key)
                row, eps = window_rows(
                    repo, w, window_events(s, uses, w["start"], w["end"])
                )
                fw.write(json.dumps(row) + "\n")
                nw += 1
                for e in eps:
                    fe.write(json.dumps(e) + "\n")
                    ne += 1
    print(
        f"{nw} windows -> {args.windows_out}; {ne} episodes -> {args.episodes_out} "
        + tc.counts_line(tally)
    )


def call_class(kind, oc, merged):
    if kind in ("cp_commit", "gc_commit"):
        if oc == "committed":
            return "commit_ok"
        if oc == "refused:pre-commit":
            return "commit_ref_pre"
        if oc in ("refused:commit-msg", "refused:prepare-commit-msg"):
            return "commit_ref_msg"
        return "commit_ref_other" if oc.startswith("refused") else None
    if kind == "gc_merge":
        return (
            "hand_merge"
            if oc in ("committed", "refused:pre-commit", "refused:other")
            else None
        )
    if kind == "land":
        if oc == "pushed":
            return {"1": "land_merge", "0": "land_nomerge"}.get(
                merged, "land_pushed_unk"
            )
        return {
            "refused:merge": "land_ref_merge",
            "refused:conflict": "land_ref_merge",
            "refused:precheck": "land_ref_pre",
            "refused:range": "land_ref_range",
            "noop": "land_noop",
            "background": None,
            "guard-blocked": None,
        }.get(oc, "land_other")
    return None


def tickets_of(rows):
    count = defaultdict(Counter)
    walls = defaultdict(lambda: defaultdict(list))
    landed = set()
    for r in rows:
        if (
            r["repo"] != "workflow-core"
            or r["ticket_kind"] == "main"
            or r["fg_bg"] == "bg"
        ):
            continue
        c = call_class(r["kind"], r["outcome"], r["merged"])
        if c is None:
            continue
        key = r["ticket"]
        count[key][c] += 1
        if c.startswith("land_") and r["outcome"] == "pushed":
            landed.add(key)
        if r["pure"] == "pure":
            ws = r.get("working_sessions") or ""
            walls[key][c].append(
                (min(float(r["wall_s"]), WALL_CAP_S), float(ws) if ws else None)
            )
    return {k: (count[k], walls[k], k in landed) for k in count}


def working_slope(tickets):
    by = defaultdict(list)
    for _cnt, walls, _landed in tickets.values():
        for c, xs in walls.items():
            by[c].extend((w, n) for w, n in xs if n is not None)
    sxy = sxx = 0.0
    for xs in by.values():
        if len(xs) < 2:
            continue
        mw = sum(w for w, _ in xs) / len(xs)
        mn = sum(n for _, n in xs) / len(xs)
        sxy += sum((w - mw) * (n - mn) for w, n in xs)
        sxx += sum((n - mn) ** 2 for _, n in xs)
    return sxy / sxx if sxx else 0.0


def class_working_means(tickets):
    acc = defaultdict(list)
    for _cnt, walls, _landed in tickets.values():
        for c, xs in walls.items():
            acc[c].extend(n for _, n in xs if n is not None)
    return {c: sum(v) / len(v) for c, v in acc.items() if v}


def vectors(tickets, classes, slope, centre):
    out = []
    for cnt, walls, landed in tickets.values():
        v = [float(cnt[c]) if landed else 0.0 for c in classes]
        for c in classes:
            v.append(
                sum(
                    w
                    - (
                        slope * (n - centre[c])
                        if n is not None and c in centre
                        else 0.0
                    )
                    for w, n in walls.get(c, [])
                )
            )
        v.extend(float(len(walls.get(c, []))) for c in classes)
        v.append(1.0 if landed else 0.0)
        out.append(v)
    return out


def totals(vecs, picks):
    tot = [0.0] * len(vecs[0])
    for i in picks:
        tot = [a + b for a, b in zip(tot, vecs[i], strict=True)]
    return tot


def figure(tot, k, classes, *, fixed=None, fallback=None):
    n = tot[-1] or 1.0
    s, means = 0.0, {}
    for j, c in enumerate(classes):
        per = fixed[c] if fixed is not None and c in UNMOVED else tot[j] / n
        nw = tot[2 * k + j]
        if nw:
            means[c] = tot[k + j] / nw
        elif fallback is not None and c in fallback:
            means[c] = fallback[c]
        else:
            continue
        s += per * means[c]
    return s, means


def with_land_wall(means, tot, k, classes, *, fixed):  # ruling:R8104-1
    read = [
        (fixed[c], tot[k + j] / tot[2 * k + j])
        for j, c in enumerate(classes)
        if c in ("land_merge", "land_nomerge") and tot[2 * k + j]
    ]
    weight = sum(n for n, _ in read)
    if not weight:
        return means
    return {**means, "land_pushed_unk": sum(n * w for n, w in read) / weight}


def compare_8099(base_rows, after_rows, *, window, resamples, out):
    base_rows = [r for r in base_rows if BASE.holds(parse_instant(r["t0"]))]
    after_rows = [r for r in after_rows if window.holds(parse_instant(r["t0"]))]
    bt, at = tickets_of(base_rows), tickets_of(after_rows)
    nb = sum(1 for *_, landed in bt.values() if landed)
    na = sum(1 for *_, landed in at.values() if landed)
    if not nb or not na:
        sys.exit("compare 8099: both files must hold a landed workflow-core ticket")
    classes = sorted(
        {c for cnt, *_ in list(bt.values()) + list(at.values()) for c in cnt}
    )
    k = len(classes)
    slope = working_slope(bt)
    centre = class_working_means(bt)
    bv = vectors(bt, classes, 0.0, centre)
    av = vectors(at, classes, slope, centre)
    btot, atot = totals(bv, range(len(bv))), totals(av, range(len(av)))
    s_base, bmeans = figure(btot, k, classes)
    fixed = {c: btot[j] / nb for j, c in enumerate(classes)}
    s_after, ameans = figure(
        atot,
        k,
        classes,
        fixed=fixed,
        fallback=with_land_wall(bmeans, atot, k, classes, fixed=fixed),
    )
    rng = random.Random(8099)
    falls = []
    for _ in range(resamples):
        bt_ = totals(bv, rng.choices(range(len(bv)), k=len(bv)))
        sb, bm = figure(bt_, k, classes)
        fx = {c: bt_[j] / (bt_[-1] or 1.0) for j, c in enumerate(classes)}
        at_ = totals(av, rng.choices(range(len(av)), k=len(av)))
        sa, _ = figure(
            at_,
            k,
            classes,
            fixed=fx,
            fallback=with_land_wall(bm, at_, k, classes, fixed=fx),
        )
        falls.append(sb - sa)
    falls.sort()
    lower = falls[int(ALPHA * resamples)] if falls else float("nan")
    days = window_days(window)
    print(
        "#8099 content gates once at land — standardised commit-path seconds per landed workflow-core ticket",
        file=out,
    )
    print(
        f"base {BASE.label}: {nb} tickets, S {s_base:.0f} s",
        file=out,
    )
    print(
        f"after: {na} tickets over {days:.1f} days, S {s_after:.0f} s "
        f"(walls adjusted {slope:+.1f} s per working session)",
        file=out,
    )
    print(
        "class | base calls/ticket | after calls/ticket | base wall | after wall (adjusted)",
        file=out,
    )
    for j, c in enumerate(classes):
        per_a = fixed[c] if c in UNMOVED else atot[j] / na
        print(
            f"{c}{' (fixed)' if c in UNMOVED else ''} | {fixed[c]:.2f} | {per_a:.2f} | "
            f"{fmt(bmeans.get(c))} | {fmt(ameans.get(c))}",
            file=out,
        )
    print(
        f"fall {s_base - s_after:.0f} s; one-sided {100 * (1 - ALPHA):.0f} % lower bound {lower:.0f} s "
        f"(cluster bootstrap by ticket, {resamples} resamples); pass line {PASS_FALL_S:.0f} s",
        file=out,
    )
    print(
        verdict(
            lower >= PASS_FALL_S,
            na >= MIN_TICKETS_8099 and days >= MIN_DAYS,
            f"{MIN_TICKETS_8099} tickets and {MIN_DAYS} days",
        ),
        file=out,
    )


def fmt(x):
    return "-" if x is None else f"{x:.1f}"


def window_days(window):
    return (window.until - window.since).total_seconds() / 86400


def verdict(passed, enough, floor):
    if not enough:
        return f"verdict: none yet — the after-window is under its floor of {floor}"
    return "verdict: PASS" if passed else "verdict: FAIL"


def binom_cdf(k, n, p):
    if p <= 0:
        return 1.0
    if p >= 1:
        return 1.0 if k >= n else 0.0
    return min(1.0, sum(c2c.binom_pmf(i, n, p) for i in range(k + 1)))


def margin_p(k1, t1, k2, t2):
    return binom_cdf(k2, k1 + k2, MARGIN * t2 / (t1 + MARGIN * t2))


def compare_8098(base_rows, after_rows, *, window, out):
    base = [
        w for w in base_rows if w["repo"] == "workflow-core" and w["week"] in BASE_WEEKS
    ]
    after = [
        w
        for w in after_rows
        if w["repo"] == "workflow-core"
        and window.holds(datetime.fromtimestamp(w["claim"], UTC))
    ]
    if not base or not after:
        sys.exit("compare 8098: both files must hold a workflow-core window")
    t1, k1 = len(base), sum(w["sp_episodes"] for w in base)
    t2, k2 = len(after), sum(w["sp_episodes"] for w in after)
    p = margin_p(k1, t1, k2, t2)
    days = window_days(window)
    print(
        "#8098 STALE-PROSE on a guard's own change — still-refused episodes per workflow-core ticket",
        file=out,
    )
    print(
        f"base {BASE_WEEKS[0]}..{BASE_WEEKS[-1]}: {k1} episodes over {t1} tickets, rate {k1 / t1:.3f}",
        file=out,
    )
    print(
        f"after: {k2} episodes over {t2} tickets over {days:.1f} days, rate {k2 / t2:.3f} ({k2 / t2 / (k1 / t1):.2f} × base)",
        file=out,
    )
    print(
        f"H0 after ≥ {MARGIN} × base: one-sided conditional Poisson p {p:.4g} (pass at p ≤ {ALPHA})",
        file=out,
    )
    print(
        verdict(
            p <= ALPHA,
            t2 >= MIN_TICKETS_8098 and days >= MIN_DAYS,
            f"{MIN_TICKETS_8098} tickets and {MIN_DAYS} days",
        ),
        file=out,
    )


def run_compare(args, window):
    if args.cut == "8099":
        compare_8099(
            read_calls(args.base),
            read_calls(args.after),
            window=window,
            resamples=args.resamples,
            out=sys.stdout,
        )
    else:
        compare_8098(
            c2c.load_rows(args.base),
            c2c.load_rows(args.after),
            window=window,
            out=sys.stdout,
        )


def main(argv=None):
    ap = argparse.ArgumentParser(
        description="Read and compare the commit-path cuts' verdict figures (#8103)."
    )
    sub = ap.add_subparsers(dest="mode", required=True)
    c = sub.add_parser("calls", help="commit-path call rows")
    c.add_argument("--since", required=True, help="first day or instant kept (UTC)")
    c.add_argument("--until", required=True, help="first day or instant left out (UTC)")
    c.add_argument("--out", required=True)
    c.add_argument("--rows", help="re-shape these rows instead of reading transcripts")
    c.add_argument(
        "--seat", action="append", help="Claude config dir to read (repeatable)"
    )
    c.add_argument(
        "--concurrency",
        help="the concurrency log working_sessions is joined from (default: the refill dir's)",
    )
    w = sub.add_parser(
        "windows", help="claim-to-close windows and STALE-PROSE episodes"
    )
    w.add_argument("--since", required=True, help="claims at or after this instant")
    w.add_argument(
        "--until", required=True, help="records at or after this instant are ignored"
    )
    w.add_argument("--windows-out", required=True)
    w.add_argument("--episodes-out", required=True)
    w.add_argument(
        "--seat", action="append", help="Claude config dir to read (repeatable)"
    )
    k = sub.add_parser(
        "compare", help="one cut's verdict figure, base, after value and test"
    )
    k.add_argument("cut", choices=("8099", "8098"))
    k.add_argument(
        "base", help="8099: commit-calls.tsv; 8098: stale-prose-windows.jsonl"
    )
    k.add_argument("after", help="the after-window's rows, same shape")
    k.add_argument(
        "--since", required=True, help="the after-window's start, fixed before it"
    )
    k.add_argument("--until", required=True, help="the after-window's end")
    k.add_argument("--resamples", type=int, default=RESAMPLES)
    args = ap.parse_args(argv)
    window = parse_window(args.since, args.until, datetime.now(UTC))
    if isinstance(window, str):
        ap.error(window)
    {"calls": run_calls, "windows": run_windows, "compare": run_compare}[args.mode](
        args, window
    )


if __name__ == "__main__":
    main()
