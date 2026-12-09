#!/usr/bin/env python3
import argparse
import glob
import itertools
import json
import math
import os
import random
import re
import subprocess
import sys
from collections import Counter, defaultdict
from datetime import UTC, datetime
from pathlib import Path
from typing import NamedTuple

sys.path.insert(0, str(Path(__file__).resolve().parent / "lib"))
import transcript_corpus as tc
from fail_open import expected, fail_open
from is_under import relative_under
from wfc_bin import bin_path

TOOL_CAP_S = 610  # #6184 guess: the harness's 600 s foreground Bash cap plus 10 s slack
READ_CAP_S = 120  # #6184 guess: no Read, Edit, Write or Grep call runs past 2 min
IDLE_GAP_S = 120  # #6184 guess: a response 2 min after a turn end is not model time
REVIEW_JOIN_S = 60  # #6185 guess: a dispatch within 1 min of its round's end joins it
REVIEW_SKILL_S = (
    600  # #6185 guess: a code-review Skill call 10 min before a dispatch opens it
)
RESULT_HEAD = (
    300  # #6201 measured: all 511 of #6185's job-dir denies name it by character 160
)
NOTIF_HEAD = (
    400  # #6185 guess: a notification's tool-use id sits in its first 400 characters
)
DESC_HEAD = 80  # #6234 guess: a dispatch's first 80 description characters tell its rounds apart
SCAN_CHUNK = 1 << 20  # #6234 guess: 1 MiB reads keep the claim scan's memory flat
GH_TRIES = 2  # #6234 guess: one retry clears gh's occasional empty reply
ISSUE_BATCH = 80  # #6184 guess: issues per GraphQL call, under GitHub's node limit
LABELS_PER_ISSUE = 30  # #6184 guess: no ticket carries 30 labels

REPO_NAME = re.compile(r"[\w.-]+/[\w.-]+")
ASSIGNMENT = re.compile(r"[A-Za-z_]\w*=")
WRAPPER_WORDS = (
    "env",
    "setsid",
    "nohup",
    "time",
    "exec",
    "command",
    "do",
    "then",
    "else",
    "elif",
    "if",
    "while",
    "until",
    "!",
    "{",
)
HEREDOC = re.compile(r"(?<!<)<<(?!<)-?[ \t]*(['\"]?)([^\s'\";&|()<>]+)\1")
BG_RUN = "bg-run.sh"
LAUNCHER = "resolve-core.js"
ISSUE_NUMBER = re.compile(r"#?\d+")
VALUE_FLAGS = ("--comment-file", "--decision", "--reason")
ISSUE_URL = re.compile(r"github\.com/([\w.-]+/[\w.-]+)/issues/(\d+)")
CLAIM_NEEDLES = (b"claim-issue.js", b"--add-assignee", b"--assign-self")
NEEDLE_OVERLAP = max(map(len, CLAIM_NEEDLES)) - 1

BASH_CLASSES = [
    ("subagent", re.compile(r"watch-artefact\.js")),
    (
        "commit_landing",
        re.compile(
            r"ommit-paths|git\s+commit|session-checkout\.js\s+land|lander|git\s+push|in-flight-runs\.js|merge-queue|land-queue"
        ),
    ),
    (
        "tests",
        re.compile(
            r"(python3|node|bash|sh)\s+\S*\.test\.(py|js|sh)\b|bash\s+test/|test/all\.sh|VAULT_ALL_SUITES|run-vitest|vitest|run-pytest|pytest|npm\s+(run\s+)?test|queue-run"
        ),
    ),
    (
        "typecheck_lint",
        re.compile(
            r"typecheck|\btsc\b|biome|eslint|scripts/check-[\w-]+\.js|npm\s+run\s+(status|check|lint)"
        ),
    ),
    (
        "tracker_scripts",
        re.compile(
            r"scripts/(claim-issue|resolve-ticket|file-issue|read-hand-off|build-state|record-[\w-]+|post-[\w-]+|comment-[\w-]+|close-[\w-]+|tracker[\w-]*)\.js"
        ),
    ),
    ("gh", re.compile(r"(^|[\s;&|(])gh\s")),
    (
        "repo_scripts_other",
        re.compile(r"node\s+(\S*/)?scripts/|scripts/[\w-]+\.(sh|py)"),
    ),
    ("git", re.compile(r"(^|[\s;&|(])git\s")),
    ("waits", re.compile(r"\bsleep\s|tail\s+--pid|\bwait\b|timeout\s+\d")),
]
TOOL_CLASSES = {
    **dict.fromkeys(
        ("Read", "Edit", "Write", "MultiEdit", "Grep", "Glob", "NotebookEdit", "LS"),
        "read_edit",
    ),
    **dict.fromkeys(("Agent", "Task", "SendMessage"), "subagent"),
    **dict.fromkeys(
        ("Monitor", "TaskOutput", "BashOutput", "KillShell", "TaskStop"), "waits"
    ),
    **dict.fromkeys(("AskUserQuestion", "ExitPlanMode"), "founder_tool"),
    **dict.fromkeys(("WebFetch", "WebSearch"), "web"),
}
BGRUN_RUN = re.compile(r"bg-run\.sh\s+run\s+(\S+)\s+([^\n;&|]*)")
BGRUN_WAIT = re.compile(r"bg-run\.sh\s+(?:wait|check)\s+(\S+)")
NOTIF_ID = re.compile(r"<tool-use-id>([^<]+)</tool-use-id>")
SKIP_PREFIXES = (
    '{"type":"api-request',
    '{"type":"data-flow',
    '{"type":"file-history',
    '{"type":"custom-title',
    '{"type":"agent-name',
    '{"type":"last-prompt',
    '{"type":"mode',
    '{"type":"permission-mode',
    '{"type":"session-owner',
    '{"type":"atis-latch',
    '{"type":"tools-used',
    '{"type":"cost-state',
)
ROLL = {
    "model": "model",
    "idle_then_model": "idle_unexplained",
    "compaction": "compaction",
    "hook:Stop": "stop_hooks",
    "founder_wait": "FOUNDER",
    "tool:founder_tool": "FOUNDER",
}
REVIEWER = re.compile(r"(?:[\w-]+:)?code-reviewer\|")
ASYNC_RESULT = re.compile(r"(?i)async|launched|running in the background")
JOB_DIR_SCRATCH = "job directory's own tmp folder"


def ts_of(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


def iso(t):
    return datetime.fromtimestamp(t, UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _skip_heredocs(cmd, i, delims):
    for d in delims:
        while i < len(cmd):
            nl = cmd.find("\n", i)
            line, i = (cmd[i:], len(cmd)) if nl < 0 else (cmd[i:nl], nl + 1)
            if line.strip() == d:
                break
    return i


def _quoted_end(cmd, i):
    q = cmd[i]
    j = i + 1
    while j < len(cmd) and cmd[j] != q:
        j += 2 if q == '"' and cmd[j] == "\\" else 1
    return j if j < len(cmd) else None


def commands(cmd):
    cmds, words, word, delims = [], [], None, []
    i = 0
    while i < len(cmd):
        ch = cmd[i]
        heredoc = HEREDOC.match(cmd, i) if ch == "<" else None
        if ch in " \t\r;&|()\n" or heredoc:
            if word is not None:
                words.append(word)
                word = None
            if heredoc:
                delims.append(heredoc.group(2))
                i = heredoc.end()
                continue
            if ch not in " \t\r" and words:
                cmds.append(words)
                words = []
            i += 1
            if ch == "\n" and delims:
                i, delims = _skip_heredocs(cmd, i, delims), []
        elif ch == "#" and word is None:
            nl = cmd.find("\n", i)
            i = len(cmd) if nl < 0 else nl
        elif cmd.startswith("\\\n", i):
            i += 2
        elif ch == "\\":
            word = (word or "") + cmd[i + 1 : i + 2]
            i += 2
        elif ch in "'\"":
            j = _quoted_end(cmd, i)
            if j is None:
                return []
            word = (word or "") + cmd[i + 1 : j]
            i = j + 1
        else:
            word = (word or "") + ch
            i += 1
    if word is not None:
        words.append(word)
    if words:
        cmds.append(words)
    return [inner for words in cmds for inner in _inline_scripts(words)]


def _inline_scripts(words):
    run = from_program(words)
    if run[:1] in (["bash"], ["sh"]) and "-c" in run[:-1]:
        return commands(run[run.index("-c") + 1])
    return [words]


def from_program(words):
    while words:
        if ASSIGNMENT.match(words[0]) or words[0] in WRAPPER_WORDS:
            words = words[1:]
        elif words[0] in ("bash", "sh") and words[1:2] and words[1].endswith(BG_RUN):
            words = words[1:]
        elif words[0].endswith(BG_RUN) and words[1:2] == ["run"]:
            words = words[3:]
        elif words[0] == "timeout":
            words = words[1:]
            while words and words[0].startswith("-"):
                words = words[2:] if words[0] in ("-k", "-s") else words[1:]
            words = words[1:]
        else:
            break
    return words


def script_args(words, name):
    words = from_program(words)
    if words[:1] == ["node"]:
        words = words[1:]
    if words and words[0].endswith(LAUNCHER):
        words = words[1:]
    if words and (words[0] == name or words[0].endswith("/" + name)):
        return words[1:]
    return None


def issue_arg(args):
    rest = iter(args)
    for a in rest:
        if ISSUE_NUMBER.fullmatch(a):
            return int(a.lstrip("#"))
        if a in VALUE_FLAGS:
            next(rest, None)
    return None


def gh_issue(words, verb):
    words = from_program(words)
    if words[:3] == ["gh", "issue", verb] and len(words) > 3 and words[3].isdigit():
        return int(words[3])
    return None


def repo_flag(words):
    for flag, value in itertools.pairwise(words):
        if flag in ("-R", "--repo") and REPO_NAME.fullmatch(value):
            return value
    return None


def claim_of(words):
    n = gh_issue(words, "edit")
    if n is not None:
        return n if "--add-assignee" in words and "@me" in words else None
    args = script_args(words, "claim-issue.js")
    return None if args is None else issue_arg(args)


def close_of(words):
    n = gh_issue(words, "close")
    if n is not None:
        return n
    args = script_args(words, "resolve-ticket.js")
    return None if args is None else issue_arg(args)


def git_subcommand(words):
    words = from_program(words)
    if words[:1] != ["git"]:
        return None
    rest = words[1:]
    while rest and rest[0].startswith("-"):
        rest = rest[2:] if rest[0] in ("-C", "-c") else rest[1:]
    return rest[0] if rest else None


def lands(words):
    checkout = script_args(words, "session-checkout.js")
    return (
        (checkout is not None and checkout[:1] == ["land"])
        or script_args(words, "lander.js") is not None
        or git_subcommand(words) == "push"
    )


def assigns_self(words):
    args = script_args(words, "file-issue.js")
    return args is not None and "--assign-self" in args


def bash_class(cmd):
    for name, rx in BASH_CLASSES:
        if rx.search(cmd):
            return name
    return "shell_read_edit"


def tool_class(name, inp):
    if name == "Bash":
        return bash_class(inp.get("command") or "")
    return TOOL_CLASSES.get(name, "harness_other")


def text_of(content, sep=" "):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        out = []
        for b in content:
            if isinstance(b, dict):
                if b.get("type") == "text":
                    out.append(b.get("text") or "")
                elif b.get("type") == "tool_result":
                    out.append(text_of(b.get("content"), sep))
        return sep.join(out)
    return ""


def review_key(name, inp):
    if name in ("Agent", "Task"):
        return "%s|%s|%s|%s" % (
            inp.get("subagent_type"),
            inp.get("run_in_background"),
            (inp.get("description") or "")[:DESC_HEAD],
            "artefact" if "Artefact:" in (inp.get("prompt") or "") else "",
        )
    if name == "Skill":
        return inp.get("skill") or inp.get("command") or ""
    return ""


class ToolUse(NamedTuple):
    ts: float
    id: str
    name: str
    key: str


class ToolResult(NamedTuple):
    ts: float
    error: bool
    head: str


class Session:
    def __init__(self, until):
        self.until = until
        self.ev = []
        self.tools = {}
        self.bgruns = {}
        self.msgs = {}
        self.claims, self.closes, self.lands = [], [], []
        self.pending_assign, self.close_tool, self.land_tool = {}, {}, {}
        self.meta = {"cwd": None}
        self.uses = []
        self.results = {}
        self.notifs = []

    def feed(self, line, r):
        if line.startswith(SKIP_PREFIXES) or r.get("isSidechain"):
            return
        tss = r.get("timestamp")
        if not tss:
            return
        ts = ts_of(tss)
        if ts > self.until:
            return
        if self.meta["cwd"] is None and r.get("cwd"):
            self.meta["cwd"] = r["cwd"]
        t = r.get("type")
        if t == "assistant":
            self._assistant(ts, r)
        elif t == "user":
            self._user(ts, r)
        elif t == "attachment":
            self._attachment(ts, r)
        elif t == "system":
            self._system(ts, r)
        elif t == "queue-operation":
            txt = str(r.get("content") or "")
            if r.get("operation") == "enqueue" and "<task-notification>" in txt:
                self._notif(ts, txt)

    def _notif(self, ts, txt):
        mm = NOTIF_ID.search(txt)
        self.ev.append((ts, "N", mm.group(1) if mm else None))

    def _assistant(self, ts, r):
        m = r.get("message") or {}
        mid = m.get("id")
        u = m.get("usage") or {}
        out = u.get("output_tokens") or 0
        prev = self.msgs.get(mid)
        if prev is None or out >= prev["out"]:
            self.msgs[mid] = {"out": out, "model": m.get("model")}
        ids = []
        content = m.get("content") or []
        for b in content if isinstance(content, list) else []:
            if not isinstance(b, dict) or b.get("type") != "tool_use":
                continue
            inp = b.get("input") or {}
            name = b.get("name") or ""
            self.uses.append(ToolUse(ts, b.get("id"), name, review_key(name, inp)))
            self._tool_use(ts, b, mid)
            ids.append(b["id"])
        self.ev.append(
            (ts, "A", {"mid": mid, "tools": ids, "stop": m.get("stop_reason")})
        )

    def _tool_use(self, ts, b, mid):
        inp = b.get("input") or {}
        name = b.get("name") or ""
        cls = tool_class(name, inp)
        cmd = (inp.get("command") or "") if name == "Bash" else ""
        if name == "Bash":
            for mm in BGRUN_RUN.finditer(cmd):
                self.bgruns[mm.group(1)] = bash_class(mm.group(2))
            mw = BGRUN_WAIT.search(cmd)
            if mw and cls == "repo_scripts_other":
                cls = self.bgruns.get(mw.group(1), "waits")
            elif "landing-status.js" in cmd and cls == "repo_scripts_other":
                cls = "commit_landing"
        self.tools[b["id"]] = {
            "cls": cls,
            "start": ts,
            "end": None,
            "bg": bool(inp.get("run_in_background")),
            "name": name,
            "mid": mid,
        }
        if name != "Bash":
            return
        for words in commands(cmd):
            n = claim_of(words)
            if n is not None:
                self.claims.append((ts, n, repo_flag(words)))
            if assigns_self(words):
                self.pending_assign[b["id"]] = True
            n = close_of(words)
            if n is not None:
                self.close_tool[b["id"]] = n
            if lands(words):
                self.land_tool[b["id"]] = True

    def _user(self, ts, r):
        m = r.get("message") or {}
        c = m.get("content")
        blocks = [
            b
            for b in (c if isinstance(c, list) else [])
            if isinstance(b, dict) and b.get("type") == "tool_result"
        ]
        if blocks:
            results = []
            for b in blocks:
                tid = b.get("tool_use_id")
                results.append(tid)
                self.results[tid] = ToolResult(
                    ts,
                    bool(b.get("is_error")),
                    text_of(b.get("content"), "\n")[:RESULT_HEAD],
                )
                if tid in self.tools and self.tools[tid]["end"] is None:
                    self.tools[tid]["end"] = ts
                if tid in self.pending_assign:
                    mm = ISSUE_URL.search(text_of(c))
                    if mm:
                        self.claims.append(
                            (self.tools[tid]["start"], int(mm.group(2)), mm.group(1))
                        )
                if tid in self.close_tool:
                    self.closes.append((ts, self.close_tool[tid]))
                if tid in self.land_tool:
                    self.lands.append(ts)
            self.ev.append((ts, "R", results))
            return
        if not r.get("isMeta"):
            tx = text_of(c, "\n").lstrip()
            if tx.startswith("<task-notification"):
                self.notifs.append((ts, tx[:NOTIF_HEAD]))
        origin = (r.get("origin") or {}).get("kind")
        txt = text_of(c)
        if origin == "human" or r.get("promptSource") in ("typed", "queued"):
            self.ev.append((ts, "H", None))
        elif txt.lstrip().startswith("Stop hook feedback"):
            self.ev.append((ts, "SF", None))
        elif "<task-notification>" in txt:
            self._notif(ts, txt)
        else:
            self.ev.append((ts, "U", None))

    def _attachment(self, ts, r):
        a = r.get("attachment") or {}
        at = a.get("type") or ""
        if at == "queued_command":
            p = a.get("prompt")
            ptxt = p if isinstance(p, str) else text_of(p)
            if ptxt and ptxt.lstrip().startswith("<task-notification"):
                self.notifs.append((ts, ptxt[:NOTIF_HEAD]))
            origin = (a.get("origin") or {}).get("kind")
            txt = str(a.get("prompt") or a.get("content") or "")
            if origin == "task-notification" or "<task-notification>" in txt:
                self._notif(ts, txt)
            elif origin == "peer":
                self.ev.append((ts, "P", None))
            elif origin == "human":
                self.ev.append((ts, "H", None))
            else:
                self.ev.append((ts, "X", None))
        elif at.startswith("hook_"):
            self.ev.append((ts, "K", {"event": a.get("hookEvent")}))
        else:
            self.ev.append((ts, "X", None))

    def _system(self, ts, r):
        st = r.get("subtype")
        if st == "stop_hook_summary":
            self.ev.append((ts, "S", None))
        elif st == "compact_boundary":
            self.ev.append((ts, "C", None))
        else:
            self.ev.append((ts, "X", None))


def first_claims(claims):
    first = {}
    for ts, n, rf in sorted(claims, key=lambda c: (c[0], c[1])):
        first.setdefault(n, (ts, rf))
    return first


def windows_for(claims, closes, lands):
    first = first_claims(claims)
    wins = []
    for n, (cts, rf) in first.items():
        cl = [c[0] for c in closes if c[1] == n and c[0] >= cts]
        ld = [x for x in lands if x >= cts]
        if cl:
            wins.append(
                {
                    "n": n,
                    "repo_flag": rf,
                    "start": cts,
                    "end": max(cl),
                    "close_kind": "resolve",
                }
            )
        elif ld:
            wins.append(
                {
                    "n": n,
                    "repo_flag": rf,
                    "start": cts,
                    "end": max(ld),
                    "close_kind": "landing",
                }
            )
    return wins


def _binding(outstanding, tools):
    best, bend = None, -1
    for tid in outstanding:
        e = tools[tid]["end"] or 9e18
        if e > bend:
            best, bend = tid, e
    return tools[best]


def _tool_segments(tb, ts, nts):
    cap = None
    if tb["name"] in ("Bash", "TaskOutput", "BashOutput") and not tb["bg"]:
        cap = tb["start"] + TOOL_CAP_S
    elif tb["cls"] == "read_edit":
        cap = tb["start"] + READ_CAP_S
    if cap is not None and nts > cap:
        out = [(ts, cap, "tool:" + tb["cls"], None)] if cap > ts else []
        return out + [(max(ts, cap), nts, "stall:" + tb["cls"], None)]
    return [(ts, nts, "tool:" + tb["cls"], None)]


def _decided(nkind, ndata, *, idle, idle_gap, msgs, tools):
    if nkind == "C":
        return "compaction", None
    if nkind == "A":
        mid = ndata["mid"]
        if idle_gap:
            return "idle_then_model", mid
        if (msgs.get(mid) or {}).get("model") == "<synthetic>":
            return "api_error_limit", mid
        return "model", mid
    if nkind == "H":
        return "founder_wait", None
    if nkind in ("N", "P") and not idle:
        return "model", None
    if nkind == "N":
        t = tools.get(ndata)
        return ("bgwait:" + t["cls"]) if t else "bgwait:unknown", None
    if nkind == "P":
        return "bgwait:subagent", None
    if nkind in ("S", "SF") or (nkind == "K" and ndata.get("event") == "Stop"):
        return "hook:Stop", None
    if nkind == "R":
        return "model", None
    return None, None


def attribute(ev, tools, msgs):
    outstanding = set()
    pending_start = None
    idle = False
    segs = []
    for i in range(len(ev) - 1):
        ts, kind, data = ev[i]
        if kind == "A":
            outstanding.update(data["tools"])
            idle = not data["tools"] and data.get("stop") in (
                "end_turn",
                "stop_sequence",
                None,
            )
        elif kind == "R":
            outstanding.difference_update(data)
        nts, nkind, ndata = ev[i + 1]
        if nts <= ts:
            continue
        if outstanding:
            if pending_start is not None:
                segs.append((pending_start, ts, "model", None))
                pending_start = None
            segs.extend(_tool_segments(_binding(outstanding, tools), ts, nts))
            continue
        if pending_start is None:
            pending_start = ts
        decided, mid = _decided(
            nkind,
            ndata,
            idle=idle,
            idle_gap=idle and nts - pending_start > IDLE_GAP_S,
            msgs=msgs,
            tools=tools,
        )
        if decided:
            segs.append((pending_start, nts, decided, mid))
            pending_start = None
    return segs


def roll(c):
    if c in ROLL:
        return ROLL[c]
    if c.startswith("stall:"):
        return "stall_over_cap"
    if c.startswith("bgwait:"):
        return "BGWAIT"
    if c.startswith("tool:"):
        return c.split(":", 1)[1]
    return c


def review_rounds(s, t0, t1):
    notif_at = {}
    for t, txt in s.notifs:
        if t0 <= t <= t1:
            m = NOTIF_ID.search(txt)
            if m and m.group(1) not in notif_at:
                notif_at[m.group(1)] = t
    useseq = [u for u in s.uses if t0 <= u.ts <= t1]
    revdisp = [
        u for u in useseq if u.name in ("Agent", "Task") and REVIEWER.match(u.key)
    ]
    skills = [u.ts for u in useseq if u.name == "Skill" and "code-review" in u.key]

    def done_at(u):
        r = s.results.get(u.id)
        if r is None:
            return notif_at.get(u.id, u.ts)
        if ASYNC_RESULT.search(r.head):
            return notif_at.get(u.id, r.ts)
        return r.ts

    clusters = []
    for u in revdisp:
        d = done_at(u)
        if clusters and u.ts <= clusters[-1][1] + REVIEW_JOIN_S:
            clusters[-1][1] = max(clusters[-1][1], d)
        else:
            st = max(
                [x for x in skills if u.ts - REVIEW_SKILL_S <= x <= u.ts] or [u.ts]
            )
            clusters.append([st, max(d, u.ts)])
    out = []
    for j, (st, en) in enumerate(clusters):
        nxt = clusters[j + 1][0] if j + 1 < len(clusters) else t1
        out.append((min(en, nxt) - st) / 60)
    return out


def job_dir_denies(s, t0, t1):
    n = 0
    for u in s.uses:
        if not t0 <= u.ts <= t1:
            continue
        r = s.results.get(u.id)
        if (
            r
            and r.error
            and r.head.startswith("PreToolUse:")
            and JOB_DIR_SCRATCH in r.head
        ):
            n += 1
    return n


def window_row(s, w, segs):
    a, b = w["start"], w["end"]
    cls = defaultdict(float)
    mids = set()
    for s0, s1, c, mid in segs:
        lo, hi = max(s0, a), min(s1, b)
        if hi > lo:
            cls[roll(c)] += hi - lo
            if mid and c == "model":
                mids.add(mid)
    calls = [t for t in s.tools.values() if a <= t["start"] <= b]
    per_msg = Counter(t["mid"] for t in calls)
    founder, stall = cls.pop("FOUNDER", 0.0), cls.pop("stall_over_cap", 0.0)
    bgwait = cls.pop("BGWAIT", 0.0)
    rounds = review_rounds(s, a, b)
    return {
        "issue": w["n"],
        "repo_flag": w["repo_flag"],
        "close_kind": w["close_kind"],
        "claim": iso(a),
        "close": iso(b),
        "processing_min": round((b - a - founder - stall - bgwait) / 60, 2),
        "founder_wait_min": round(founder / 60, 2),
        "stall_min": round(stall / 60, 2),
        "bgwait_min": round(bgwait / 60, 2),
        "classes": {
            k: round(v / 60, 2) for k, v in sorted(cls.items()) if round(v / 60, 2)
        },
        "responses": len(mids),
        "tool_calls": len(calls),
        "tool_responses": len(per_msg),
        "multi_call_responses": sum(1 for v in per_msg.values() if v > 1),
        "review_rounds": len(rounds),
        "review_wait_min": round(sum(rounds), 2),
        "job_dir_scratch_denies": job_dir_denies(s, a, b),
    }


def repo_of(cwd, home):
    if not cwd:
        return None
    rel = relative_under(home, cwd)
    if not rel:
        return "tmp"
    name = rel.split(os.sep, 1)[0]
    if name == "workflow-core" and re.search(r"/\.claude/tmp/[^/]*manta", cwd):
        return "mantahostels-sandbox"
    return name


def read_session(path, until, tally):
    s = Session(until)
    for line, r in tc.records_with_lines(path, tally):
        s.feed(line, r)
    s.ev.sort(key=lambda e: e[0])
    return s


def session_rows(path, *, since, until, home, tally):
    s = read_session(path, until, tally)
    claims = [c for c in s.claims if c[0] >= since]
    if not s.ev or not claims:
        return [], []
    segs = attribute(s.ev, s.tools, s.msgs)
    repo = repo_of(s.meta["cwd"], home)
    rows = []
    wins = windows_for(claims, s.closes, s.lands)
    for w in wins:
        row = window_row(s, w, segs)
        row["repo"] = repo
        rows.append(row)
    closed = {w["n"] for w in wins}
    unclosed = [
        {"repo": repo, "repo_flag": rf, "issue": n, "claim": iso(ts)}
        for n, (ts, rf) in first_claims(claims).items()
        if n not in closed
    ]
    return rows, unclosed


def _holds_claim(path):
    tail = b""
    try:
        with open(path, "rb") as fh:
            while chunk := fh.read(SCAN_CHUNK):
                buf = tail + chunk
                if any(n in buf for n in CLAIM_NEEDLES):
                    return True
                tail = buf[-NEEDLE_OVERLAP:]
    except OSError as error:
        fail_open(error, f"{path} skipped")
    return False


def candidates(seat_dirs, since):
    best = {}
    for seat in seat_dirs:
        for p in glob.glob(os.path.join(seat, "projects", "*", "*.jsonl")):
            try:
                st = os.stat(p)
            except FileNotFoundError as error:
                expected(error, f"{p} gone since it was listed")
                continue
            except OSError as error:
                fail_open(error, f"{p} skipped")
                continue
            if st.st_mtime < since or not _holds_claim(p):
                continue
            sid = os.path.basename(p)
            if sid not in best or st.st_size > best[sid][0]:
                best[sid] = (st.st_size, p)
    return sorted(p for _, p in best.values())


def repo_tracker(repo, home):
    if not repo or repo == "tmp":
        return None
    root = os.path.join(home, repo.removesuffix("-sandbox"))
    try:
        with open(os.path.join(root, ".claude", "workflow-core.json")) as fh:
            declared = json.load(fh).get("tracker")
        if declared:
            return declared
    except FileNotFoundError as error:
        expected(error, f"{repo}: tracker read from its origin remote")
    except (OSError, ValueError) as error:
        fail_open(error, f"{repo}: tracker read from its origin remote")
    p = subprocess.run(
        [bin_path("git"), "-C", root, "remote", "get-url", "origin"],
        capture_output=True,
        text=True,
    )
    if p.returncode:
        fail_open(
            RuntimeError(p.stderr.strip()), f"{repo}: no tracker, kind 'unlabelled'"
        )
    m = re.search(r"github\.com[:/]([\w.-]+/[\w.-]+?)(?:\.git)?$", p.stdout.strip())
    return m.group(1) if m else None


def fetch_issues(want, selection, fallback):
    out = {}
    for tracker, nums in want.items():
        owner, name = tracker.split("/")
        nums = sorted(nums)
        for i in range(0, len(nums), ISSUE_BATCH):
            parts = " ".join(
                f"i{n}: issue(number: {n}) {{ {selection} }}"
                for n in nums[i : i + ISSUE_BATCH]
            )
            q = f'query {{ repository(owner: "{owner}", name: "{name}") {{ {parts} }} }}'
            for _attempt in range(GH_TRIES):
                p = subprocess.run(
                    [bin_path("gh"), "api", "graphql", "-f", f"query={q}"],
                    capture_output=True,
                    text=True,
                )
                if p.stdout.strip():
                    break
            try:
                doc = json.loads(p.stdout)
            except ValueError as error:
                fail_open(
                    error,
                    f"{tracker} from #{nums[i]}: nothing read, {fallback} ({p.stderr.strip()})",
                )
                continue
            data = (doc.get("data") or {}).get("repository") or {}
            no_issue = {
                e["path"][-1]
                for e in doc.get("errors", [])
                if e.get("type") == "NOT_FOUND" and e.get("path")
            }
            for alias, node in data.items():
                if node is not None or alias in no_issue:
                    out[issue_key(tracker, alias[1:])] = node
            if any(issue_key(tracker, n) not in out for n in nums[i : i + ISSUE_BATCH]):
                fail_open(
                    RuntimeError(p.stderr.strip()),
                    f"{tracker} from #{nums[i]}: {fallback} for issues it did not return",
                )
    return out


def issue_key(tracker, n):
    return f"{tracker}#{n}"


def fetch_labels(want):
    nodes = fetch_issues(
        want,
        f"labels(first: {LABELS_PER_ISSUE}) {{ nodes {{ name }} }}",
        "kind 'unlabelled'",
    )
    return {
        key: [x["name"] for x in node["labels"]["nodes"]]
        for key, node in nodes.items()
        if node
    }


def kind_of(labels):
    if labels is None:
        return "unlabelled"
    if "takes:implement" in labels:
        return "implement"
    if any(lab.startswith("wayfinder:") for lab in labels):
        return "wayfinder"
    return "other"


def tracker_of(r, trackers, home):
    if r["repo"] not in trackers:
        trackers[r["repo"]] = repo_tracker(r["repo"], home)
    return r["repo_flag"] or trackers[r["repo"]]


def label_rows(rows, *, home, cache):
    trackers = {}
    want = defaultdict(set)
    tracked = []
    for r in rows:
        tracker = tracker_of(r, trackers, home)
        tracked.append({**r, "tracker": tracker})
        if tracker and issue_key(tracker, r["issue"]) not in cache:
            want[tracker].add(r["issue"])
    labels = {**cache, **fetch_labels(want)}
    return [
        {**r, "kind": kind_of(labels.get(issue_key(r["tracker"], r["issue"])))}
        for r in tracked
    ]


def load_label_cache(path):
    if not path:
        return {}
    with open(path) as fh:
        raw = json.load(fh)
    return {k: v["labels"] if isinstance(v, dict) else v for k, v in raw.items()}


FIELDS = (
    "repo",
    "tracker",
    "issue",
    "kind",
    "close_kind",
    "claim",
    "close",
    "processing_min",
    "founder_wait_min",
    "stall_min",
    "bgwait_min",
    "classes",
    "responses",
    "tool_calls",
    "tool_responses",
    "multi_call_responses",
    "review_rounds",
    "review_wait_min",
    "job_dir_scratch_denies",
)


def extract(args):
    since, until = ts_of(args.since), ts_of(args.until)
    home = os.path.expanduser("~")
    seat_dirs = args.seat or list(tc.seats())
    rows, unclosed = [], []
    tally = Counter()
    for path in candidates(seat_dirs, since):
        try:
            session_closed, session_unclosed = session_rows(
                path, since=since, until=until, home=home, tally=tally
            )
        except ValueError as error:
            fail_open(error, f"{path} skipped")
            continue
        rows.extend(session_closed)
        unclosed.extend(session_unclosed)
    rows = label_rows(rows, home=home, cache=load_label_cache(args.labels))
    rows.sort(key=claim_order)
    with open(args.out, "w") as fh:
        for r in rows:
            fh.write(
                json.dumps({k: r[k] for k in FIELDS}, separators=(",", ":")) + "\n"
            )
    opened = still_open(unclosed, until=until, home=home)
    with open(open_path(args.out), "w") as fh:
        json.dump({"until": iso(until), "open": opened}, fh, separators=(",", ":"))
        fh.write("\n")
    mean = sum(r["processing_min"] for r in rows) / len(rows) if rows else 0.0
    print(
        f"{len(rows)} closed windows, mean processing {mean:.1f} min -> {args.out}; "
        f"{len(opened)} claims open at --until -> {open_path(args.out)} "
        + tc.counts_line(tally)
    )


def claim_order(r):
    return (r["claim"], r["repo"] or "", r["issue"])


def still_open(unclosed, *, until, home):
    trackers = {}
    first = {}
    for o in sorted(unclosed, key=claim_order):
        tracker = tracker_of(o, trackers, home)
        first.setdefault(
            (tracker, o["issue"]),
            {
                "repo": o["repo"],
                "tracker": tracker,
                "issue": o["issue"],
                "claim": o["claim"],
            },
        )
    want = defaultdict(set)
    for (tracker, n), o in first.items():
        if tracker:
            want[tracker].add(n)
        else:
            fail_open(
                RuntimeError(f"{o['repo']}: no tracker"), f"#{n} kept open unread"
            )
    found = fetch_issues(want, "closedAt", "kept open")

    def is_open(tracker, n):
        key = issue_key(tracker, n)
        if key not in found:
            return True
        node = found[key]
        return node is not None and (
            node["closedAt"] is None or ts_of(node["closedAt"]) > until
        )

    return [o for (t, n), o in first.items() if is_open(t, n)]


def open_path(rows_path):
    return str(Path(rows_path).with_suffix(".open.json"))


BOOT = 1000  # #6201 guess: resamples enough for a stable 5th percentile
ALPHA = 0.05  # #6200 guess: one-sided 95%, the practice note's example level
CONF = f"{100 * (1 - ALPHA):.0f}%"
EPS = sys.float_info.epsilon
TINY = (
    sys.float_info.min / EPS
)  # #6234 guess: Lentz's floor, the smallest float with room for one division
HOUR_S = 3600
DAY_S = 24 * HOUR_S
PER_RESPONSE_S = 3.2  # #6184 measured 3.16 s fixed cost per response, least squares
LEVER_DAYS = 7  # #6200 guess: one week holds day-of-week mix
REVIEWED_MIN = (
    80  # #6200 measured 80 reviewed tickets per arm for 80% power on a 30% cut
)
SCRATCH_DAYS = 1  # #6200 measured 0 denies passes 95% after about 2 h
PROCESSING_DAYS = 14  # #6200 guess: two weeks, as long as the base
CLOSING_Q = 0.99  # #6236 guess: a claim open past 99 in 100 of the base's spans is parked, not running
LIVE_LEVERS = ("A", "B", "E")
LIVE_FROM = re.compile(rf"([{''.join(LIVE_LEVERS)}]):([^=]+)=(.+)")
LEVERS = (
    ("A", "tool calls per tool-calling response", "rose", 0),
    ("B", "review-wait minutes per reviewed ticket", "fell", REVIEWED_MIN),
)


def stratum(r):
    return (r["repo"], r["kind"])


def ratio_parts(lever, r):
    if lever == "A":
        return r["tool_calls"], r["tool_responses"]
    if lever == "B":
        return r["review_wait_min"], 1 if r["review_rounds"] else 0
    if lever == "rounds":
        return r["review_rounds"], 1 if r["review_rounds"] else 0
    if lever == "batch":
        return r["multi_call_responses"], r["tool_responses"]
    if lever == "E":
        return r["job_dir_scratch_denies"], 1
    if lever == "calls":
        return r["tool_calls"], 1
    return r["processing_min"], 1


def strata_sums(rows, lever):
    out = defaultdict(lambda: [0.0, 0.0, 0])
    for r in rows:
        num, den = ratio_parts(lever, r)
        if den:
            acc = out[stratum(r)]
            acc[0] += num
            acc[1] += den
            acc[2] += 1
    return out


class Strata(NamedTuple):
    keep: list
    weights: dict
    coverage: float


def poststratified(sums, strata):
    w = strata.weights
    tot = sum(w[k] for k in strata.keep)
    return sum(w[k] * sums[k][0] / sums[k][1] for k in strata.keep) / tot


def kept_strata(bs, as_, ws):
    keep = sorted(
        (k for k in bs if as_.get(k) and as_[k][1] and bs[k][1] and k in ws), key=str
    )
    weights = {k: ws[k][2] for k in ws}
    coverage = sum(weights[k] for k in keep) / sum(weights.values()) if keep else 0.0
    return Strata(keep, weights, coverage)


def reading(base, after, lever, rng, *, weights_rows=None):
    bs, as_ = strata_sums(base, lever), strata_sums(after, lever)
    ws = strata_sums(weights_rows, lever) if weights_rows is not None else bs
    strata = kept_strata(bs, as_, ws)
    if not strata.keep:
        return None
    groups = {
        side: {
            k: [
                ratio_parts(lever, r)
                for r in rows
                if stratum(r) == k and ratio_parts(lever, r)[1]
            ]
            for k in strata.keep
        }
        for side, rows in (("base", base), ("after", after))
    }

    def draw(side):
        sums = {}
        for k, parts in groups[side].items():
            pick = [parts[rng.randrange(len(parts))] for _ in parts]
            den = sum(p[1] for p in pick)
            sums[k] = (sum(p[0] for p in pick), den or 1)
        return poststratified(sums, strata)

    boots = [(draw("base"), draw("after")) for _ in range(BOOT)]
    b_val, a_val = poststratified(bs, strata), poststratified(as_, strata)
    return {
        "base": b_val,
        "after": a_val,
        "base_ci": ci([x[0] for x in boots], ALPHA / 2),
        "after_ci": ci([x[1] for x in boots], ALPHA / 2),
        "diff": sorted(x[1] - x[0] for x in boots),
        "strata": strata,
        "n_after": sum(len(v) for v in groups["after"].values()),
    }


def ci(xs, tail):
    xs = sorted(xs)
    return xs[int(tail * (len(xs) - 1))], xs[int((1 - tail) * (len(xs) - 1))]


def gamma_p(a, x):
    if x <= 0:
        return 0.0
    front = math.exp(-x + a * math.log(x) - math.lgamma(a))
    if x < a + 1:
        term = total = 1.0 / a
        n = a
        while abs(term) > abs(total) * EPS:
            n += 1
            term *= x / n
            total += term
        return total * front
    b = x + 1 - a
    c, d = 1 / TINY, 1 / b
    h, i = d, 0
    while True:
        i += 1
        an = -i * (i - a)
        b += 2
        d = an * d + b
        d = 1 / (d if abs(d) >= TINY else TINY)
        c = b + an / c
        c = c if abs(c) >= TINY else TINY
        h *= d * c
        if abs(d * c - 1) <= EPS:
            return 1 - front * h


def gamma_quantile(p, shape, scale):
    lo, hi = 0.0, scale
    while gamma_p(shape, hi / scale) < p:
        lo, hi = hi, 2 * hi
    while lo < (mid := (lo + hi) / 2) < hi:
        lo, hi = (mid, hi) if gamma_p(shape, mid / scale) < p else (lo, mid)
    return hi


def standardised_rate(sums, strata, tail):
    keep = strata.keep
    total = sum(strata.weights[k] for k in keep)
    w = {k: strata.weights[k] / (total * sums[k][1]) for k in keep}
    y = sum(w[k] * sums[k][0] for k in keep)
    v = sum(w[k] ** 2 * sums[k][0] for k in keep)
    wm = max(w.values())
    lower = gamma_quantile(tail, y * y / v, v / y) if y else 0.0
    upper = gamma_quantile(
        1 - tail, (y + wm) ** 2 / (v + wm**2), (v + wm**2) / (y + wm)
    )
    return y, lower, upper


def binom_pmf(i, n, p):
    return math.exp(
        math.lgamma(n + 1)
        - math.lgamma(i + 1)
        - math.lgamma(n - i + 1)
        + i * math.log(p)
        + (n - i) * math.log1p(-p)
    )


def stratified_conditional_p(bs, as_, keep):
    observed = int(sum(as_[k][0] for k in keep))
    dist = [1.0]
    for k in keep:
        n = int(bs[k][0] + as_[k][0])
        p = as_[k][1] / (as_[k][1] + bs[k][1])
        pmf = [binom_pmf(i, n, p) for i in range(min(n, observed) + 1)]
        dist = [
            sum(dist[j] * pmf[i - j] for j in range(len(dist)) if 0 <= i - j < len(pmf))
            for i in range(min(len(dist) + len(pmf) - 1, observed + 1))
        ]
    return min(sum(dist), 1.0)


def load_rows(path):
    with open(path) as fh:
        return [json.loads(line) for line in fh if line.strip()]


def fmt(v):
    return f"{v:.3f}" if abs(v) < 10 else f"{v:.1f}"


def joined(repos):
    return ", ".join(map(str, repos))


def print_reading(label, rd, *, direction=None, floor=None):
    if rd is None:
        print(f"{label}  -> {floor or 'no stratum holds rows on both sides'}")
        return
    lo, hi = rd["base_ci"]
    alo, ahi = rd["after_ci"]
    print(f"{label}")
    print(f"  base  {fmt(rd['base'])}  {CONF} CI {fmt(lo)}-{fmt(hi)}")
    print(
        f"  after {fmt(rd['after'])}  {CONF} CI {fmt(alo)}-{fmt(ahi)}  (n={rd['n_after']}, base weight covered {100 * rd['strata'].coverage:.0f}%)"
    )
    d = rd["diff"]
    if direction is None:
        dlo, dhi = ci(d, ALPHA / 2)
        print(
            f"  change {fmt(rd['after'] - rd['base'])}  {CONF} CI {fmt(dlo)} to {fmt(dhi)}  — context, no gate"
        )
        return
    bound = (
        d[int(ALPHA * (len(d) - 1))]
        if direction == "rose"
        else d[int((1 - ALPHA) * (len(d) - 1))]
    )
    passed = bound > 0 if direction == "rose" else bound < 0
    side = "lower" if direction == "rose" else "upper"
    verdict = floor or ("PASS" if passed else "FAIL")
    print(
        f"  change {fmt(rd['after'] - rd['base'])}  one-sided {CONF} {side} bound {fmt(bound)}  gate: {direction}  -> {verdict}"
    )


class Window(NamedTuple):
    rows: list
    n_closed: int
    n_open: int
    undated: list
    unfinished: list
    held: list
    days: int

    @property
    def short(self):
        return sorted(set(self.unfinished) | set(self.held), key=str)


class AfterExtract(NamedTuple):
    end: float
    opened: list
    allowance: float


def closing_allowance(base):
    spans = sorted(ts_of(r["close"]) - ts_of(r["claim"]) for r in base)
    return spans[math.ceil(CLOSING_Q * len(spans)) - 1]


def after_window(after, starts, *, repos, days, ex):
    span = days * DAY_S
    dated = {r for r in repos if r in starts}

    def inside(x):
        return (
            x["repo"] in dated
            and starts[x["repo"]] <= ts_of(x["claim"]) < starts[x["repo"]] + span
        )

    closed = [x for x in after if inside(x)]
    opened = [x for x in ex.opened if inside(x)]
    unfinished = sorted((r for r in dated if starts[r] + span > ex.end), key=str)
    held = sorted(
        {x["repo"] for x in opened if ts_of(x["claim"]) + ex.allowance > ex.end},
        key=str,
    )
    rows = [x for x in closed if x["repo"] not in unfinished and x["repo"] not in held]
    undated = sorted((r for r in repos if r not in starts), key=str)
    return Window(rows, len(closed), len(opened), undated, unfinished, held, days)


def floor_of(win):
    if win.short:
        return (
            f"NO VERDICT: {win.days} d after-window still open in {joined(win.short)}"
        )
    if win.rows:
        return None
    return f"NO VERDICT: no repo has a complete {win.days} d after-window"


def print_left_out(win, what, ex):
    if win.undated:
        print(f"  no live date for {what}, left out: {joined(win.undated)}")
    if win.unfinished:
        print(
            f"  {win.days} d window not over by the extract's end {iso(ex.end)}: {joined(win.unfinished)}"
        )
    if win.held:
        print(
            f"  a claim in the window open under the closing allowance holds it open: {joined(win.held)}"
        )
    claims = win.n_closed + win.n_open
    if claims:
        print(
            f"  claims in the window still open at the extract's end: {win.n_open} of {claims} ({100 * win.n_open / claims:.1f}%)"
        )


def compare(base, after, live, open_doc):
    rng = random.Random(6200)
    ex = AfterExtract(
        ts_of(open_doc["until"]), open_doc["open"], closing_allowance(base)
    )
    repos = sorted(
        {r["repo"] for r in base}
        | {r["repo"] for r in after}
        | {o["repo"] for o in ex.opened},
        key=str,
    )
    print(
        f"base {len(base)} windows; after {len(after)} windows and {len(ex.opened)} open claims, extracted to {iso(ex.end)}"
    )
    print(
        f"A window counts once it is over and no claim in it has been open under {ex.allowance / HOUR_S:.1f} h, the base's {100 * CLOSING_Q:.0f}th-percentile claim-to-close span."
    )
    print(
        "Post-stratified to the base's repo x kind weights; strata absent from the after rows are dropped.\n"
    )
    for key, figure, direction, min_rows in LEVERS:
        win = after_window(after, live[key], repos=repos, days=LEVER_DAYS, ex=ex)
        rows, floor = win.rows, floor_of(win)
        rd = None if floor else reading(base, rows, key, rng)
        if not floor and rd and rd["n_after"] < min_rows:
            floor = f"NO VERDICT: {rd['n_after']} rows < {min_rows}"
        print_reading(f"{key}: {figure}", rd, direction=direction, floor=floor)
        print_left_out(win, key, ex)
        if key == "A" and rd:
            calls = poststratified(strata_sums(rows, "calls"), rd["strata"])
            saved = calls * (1 / rd["base"] - 1 / rd["after"]) * PER_RESPONSE_S / 60
            print(
                f"  minutes per ticket: {saved:.2f} (responses avoided x {PER_RESPONSE_S} s)"
            )
            print_reading(
                "   context: batch share (responses issuing more than one call)",
                reading(base, rows, "batch", rng),
            )
        if key == "B" and rd:
            print_reading(
                "   context: review rounds per reviewed ticket",
                reading(base, rows, "rounds", rng),
            )
        print()
    print_scratch(
        base,
        after_window(after, live["E"], repos=repos, days=SCRATCH_DAYS, ex=ex),
        ex,
    )
    print_processing(base, after, live, repos=repos, ex=ex, rng=rng)
    print("\nD and C: their figures come from #6196 and #6197, not from these rows.")


def print_scratch(base, win, ex):
    print("E: job-dir-scratch denies per window")
    bs, as_ = strata_sums(base, "E"), strata_sums(win.rows, "E")
    strata = kept_strata(bs, as_, bs)
    keep = strata.keep
    floor = floor_of(win) or (None if keep else "no stratum holds rows on both sides")
    if not floor:
        kb, nb = (sum(bs[k][i] for k in keep) for i in (0, 1))
        ka, na = (sum(as_[k][i] for k in keep) for i in (0, 1))
        rate, lo, hi = standardised_rate(bs, strata, ALPHA / 2)
        print(
            f"  base  {rate:.3f}  exact {CONF} CI {lo:.3f}-{hi:.3f}  ({kb:.0f} in {nb:.0f} windows)"
        )
        rate, _, upper = standardised_rate(as_, strata, ALPHA)
        print(
            f"  after {rate:.3f}  one-sided {CONF} upper bound {upper:.3f}  ({ka:.0f} in {na:.0f} windows, base weight covered {100 * strata.coverage:.0f}%)"
        )
        p = stratified_conditional_p(bs, as_, keep)
        print(
            f"  conditional Poisson test, stratified, exposure in windows: p = {p:.4f}"
        )
        verdict = "PASS" if p < ALPHA else "FAIL"
    print(f"  gate: fell  -> {floor or verdict}")
    print_left_out(win, "E", ex)
    print()


def print_processing(base, after, live, *, repos, ex, rng):
    label = "Total processing minutes per ticket"
    base_repos = sorted({r["repo"] for r in base}, key=str)
    lacking = {
        repo: [lv for lv in LIVE_LEVERS if repo not in live[lv]] for repo in repos
    }
    missing = [
        f"{repo} ({', '.join(lacking[repo])})" for repo in base_repos if lacking[repo]
    ]
    if missing:
        print(
            f"{label}  -> NO READING until every base repo has A, B and E live dates; missing: {', '.join(missing)}"
        )
        return
    starts = {
        repo: max(live[lv][repo] for lv in LIVE_LEVERS)
        for repo in repos
        if not lacking[repo]
    }
    win = after_window(after, starts, repos=repos, days=PROCESSING_DAYS, ex=ex)
    floor = floor_of(win)
    rd = None if floor else reading(base, win.rows, "processing", rng)
    print_reading(label, rd, floor=floor)
    print_left_out(win, "all of A, B and E", ex)
    if rd is None:
        return
    t0 = min(ts_of(r["claim"]) for r in base)
    weeks = [
        [r for r in base if int((ts_of(r["claim"]) - t0) // (7 * DAY_S)) == w]
        for w in (0, 1)
    ]
    if weeks[0] and weeks[1]:
        drift = reading(weeks[0], weeks[1], "processing", rng, weights_rows=base)
        if drift:
            pct = 100 * (drift["after"] - drift["base"]) / drift["base"]
            print(
                f"  beside the base's own drift: week 1 {drift['base']:.1f} -> week 2 {drift['after']:.1f} min ({pct:+.0f}%), no lever"
            )


def main(argv=None):
    ap = argparse.ArgumentParser(
        description="Claim-to-close windows: extract rows, or compare two row sets."
    )
    ap.add_argument(
        "--compare",
        nargs=2,
        metavar=("BASE", "AFTER"),
        help="compare two rows files; AFTER's <stem>.open.json must sit beside it",
    )
    ap.add_argument(
        "--live-from",
        action="append",
        default=[],
        metavar="LEVER:REPO=ISO",
        help="with --compare: lever A, B or E went live in a repo here (repeatable)",
    )
    ap.add_argument("--since", help="claims at or after this ISO time")
    ap.add_argument("--until", help="ignore records stamped after this ISO time")
    ap.add_argument(
        "--out",
        help="rows file to write (JSONL); the claims still open at --until go beside it as <stem>.open.json",
    )
    ap.add_argument(
        "--labels", help="label cache JSON; tickets missing from it are fetched"
    )
    ap.add_argument(
        "--seat",
        action="append",
        help="Claude config dir to read (repeatable); default every seat",
    )
    args = ap.parse_args(argv)
    if args.compare:
        live = {lv: {} for lv in LIVE_LEVERS}
        for item in args.live_from:
            m = LIVE_FROM.fullmatch(item)
            if not m:
                ap.error(
                    f"--live-from takes LEVER:REPO=ISO, LEVER one of {', '.join(LIVE_LEVERS)}, not {item!r}"
                )
            live[m[1]][m[2]] = ts_of(m[3])
        base, after = (load_rows(p) for p in args.compare)
        if not base or not after:
            sys.exit("compare: both row files must hold rows")
        try:
            with open(open_path(args.compare[1])) as fh:
                open_doc = json.load(fh)
        except FileNotFoundError:
            sys.exit(
                f"compare: no {open_path(args.compare[1])}; re-extract the after rows to write it"
            )
        compare(base, after, live, open_doc)
        return
    if not (args.since and args.until and args.out):
        ap.error("extract needs --since, --until and --out (or use --compare)")
    extract(args)


if __name__ == "__main__":
    main()
