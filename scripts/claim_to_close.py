#!/usr/bin/env python3
import argparse
import glob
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

sys.path.insert(0, str(Path(__file__).resolve().parent / "lib"))
import transcript_corpus as tc
from fail_open import fail_open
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
LABEL_BATCH = 80  # #6184 guess: issues per GraphQL call, under GitHub's node limit
LABELS_PER_ISSUE = 30  # #6184 guess: no ticket carries 30 labels

CLAIM_RES = [
    re.compile(r"claim-issue\.js\s+(?:--?\S+\s+)*#?(\d+)"),
    re.compile(r"gh\s+issue\s+edit\s+#?(\d+)[^;&|\n]*--add-assignee\s+@me"),
]
ASSIGN_SELF = re.compile(r"file-issue\.js[^;&|\n]*--assign-self")
CLOSE_RES = [
    re.compile(r"resolve-ticket\.js\s+(?:--?\S+\s+)*#?(\d+)"),
    re.compile(r"gh\s+issue\s+close\s+#?(\d+)"),
]
LAND_RE = re.compile(r"session-checkout\.js\s+land|\blander\.js|\bgit\s+push\b")
REPO_FLAG = re.compile(r"(?:--repo|-R)\s+([\w.-]+/[\w.-]+)")
ISSUE_URL = re.compile(r"github\.com/([\w.-]+/[\w.-]+)/issues/(\d+)")
CLAIM_NEEDLES = (b"claim-issue.js", b"--add-assignee", b"--assign-self")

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
APART = ("FOUNDER", "stall_over_cap")

# #6185

REVIEWER = re.compile(r"(?:[\w-]+:)?code-reviewer\|")
ASYNC_RESULT = re.compile(r"(?i)async|launched|running in the background")
JOB_DIR_SCRATCH = "job directory's own tmp folder"


def ts_of(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


def iso(t):
    return datetime.fromtimestamp(t, UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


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
            (inp.get("description") or "")[:80],
            "artefact" if "Artefact:" in (inp.get("prompt") or "") else "",
        )
    if name == "Skill":
        return inp.get("skill") or inp.get("command") or ""
    return ""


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
            self.uses.append((ts, b.get("id"), name, review_key(name, inp)))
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
        rf = REPO_FLAG.search(cmd)
        for rx in CLAIM_RES:
            for mm in rx.finditer(cmd):
                self.claims.append((ts, int(mm.group(1)), rf.group(1) if rf else None))
        if ASSIGN_SELF.search(cmd):
            self.pending_assign[b["id"]] = True
        for rx in CLOSE_RES:
            for mm in rx.finditer(cmd):
                self.close_tool[b["id"]] = int(mm.group(1))
        if LAND_RE.search(cmd):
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
                self.results[tid] = (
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
            mm = NOTIF_ID.search(txt)
            self.ev.append((ts, "N", mm.group(1) if mm else None))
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
            ok = (a.get("origin") or {}).get("kind")
            txt = str(a.get("prompt") or a.get("content") or "")
            if ok == "task-notification" or "<task-notification>" in txt:
                mm = NOTIF_ID.search(txt)
                self.ev.append((ts, "N", mm.group(1) if mm else None))
            elif ok == "peer":
                self.ev.append((ts, "P", None))
            elif ok == "human":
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


def windows_for(claims, closes, lands):
    first = {}
    for ts, n, rf in sorted(claims, key=lambda c: (c[0], c[1])):
        first.setdefault(n, (ts, rf))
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


def _decided(nkind, ndata, ctx):
    if nkind == "C":
        return "compaction", None
    if nkind == "A":
        mid = ndata["mid"]
        if ctx["idle"] and ctx["gap"] > IDLE_GAP_S:
            return "idle_then_model", mid
        if (ctx["msgs"].get(mid) or {}).get("model") == "<synthetic>":
            return "api_error_limit", mid
        return "model", mid
    if nkind == "H":
        return "founder_wait", None
    if nkind == "N":
        t = ctx["tools"].get(ndata)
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
        ctx = {"idle": idle, "gap": nts - pending_start, "msgs": msgs, "tools": tools}
        decided, mid = _decided(nkind, ndata, ctx)
        if decided:
            segs.append((pending_start, nts, decided, mid))
            pending_start = None
    return segs


def roll(c):
    if c in ROLL:
        return ROLL[c]
    if c.startswith("stall:"):
        return "stall_over_cap"
    if c.startswith(("tool:", "bgwait:")):
        return c.split(":", 1)[1]
    return c


def review_rounds(s, t0, t1):
    notif_at = {}
    for t, txt in s.notifs:
        if t0 <= t <= t1:
            m = NOTIF_ID.search(txt)
            if m and m.group(1) not in notif_at:
                notif_at[m.group(1)] = t
    useseq = [u for u in s.uses if t0 <= u[0] <= t1]
    revdisp = [u for u in useseq if u[2] in ("Agent", "Task") and REVIEWER.match(u[3])]
    skills = [u[0] for u in useseq if u[2] == "Skill" and "code-review" in u[3]]

    def done_at(u):
        r = s.results.get(u[1])
        if r is None:
            return notif_at.get(u[1], u[0])
        if ASYNC_RESULT.search(r[2]):
            return notif_at.get(u[1], r[0])
        return r[0]

    clusters = []
    for u in revdisp:
        d = done_at(u)
        if clusters and u[0] <= clusters[-1][1] + REVIEW_JOIN_S:
            clusters[-1][1] = max(clusters[-1][1], d)
        else:
            st = max(
                [x for x in skills if u[0] - REVIEW_SKILL_S <= x <= u[0]] or [u[0]]
            )
            clusters.append([st, max(d, u[0])])
    out = []
    for j, (st, en) in enumerate(clusters):
        nxt = clusters[j + 1][0] if j + 1 < len(clusters) else t1
        out.append((min(en, nxt) - st) / 60)
    return out


def job_dir_denies(s, t0, t1):
    n = 0
    for u in s.uses:
        if not t0 <= u[0] <= t1:
            continue
        r = s.results.get(u[1])
        if r and r[1] and r[2].startswith("PreToolUse:") and JOB_DIR_SCRATCH in r[2]:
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
    rounds = review_rounds(s, a, b)
    return {
        "issue": w["n"],
        "repo_flag": w["repo_flag"],
        "close_kind": w["close_kind"],
        "claim": iso(a),
        "close": iso(b),
        "processing_min": round((b - a - founder - stall) / 60, 2),
        "founder_wait_min": round(founder / 60, 2),
        "stall_min": round(stall / 60, 2),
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
        return []
    segs = attribute(s.ev, s.tools, s.msgs)
    repo = repo_of(s.meta["cwd"], home)
    rows = []
    for w in windows_for(claims, s.closes, s.lands):
        row = window_row(s, w, segs)
        row["repo"] = repo
        rows.append(row)
    return rows


def _holds_claim(path):
    tail = b""
    try:
        with open(path, "rb") as fh:
            while chunk := fh.read(1 << 20):
                buf = tail + chunk
                if any(n in buf for n in CLAIM_NEEDLES):
                    return True
                tail = buf[-32:]
    except OSError as error:
        fail_open(error, f"{path} skipped")
    return False


def candidates(seat_dirs, since):
    best = {}
    for seat in seat_dirs:
        for p in glob.glob(os.path.join(seat, "projects", "*", "*.jsonl")):
            try:
                st = os.stat(p)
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


def fetch_labels(want):
    out = {}
    for tracker, nums in want.items():
        owner, name = tracker.split("/")
        nums = sorted(nums)
        for i in range(0, len(nums), LABEL_BATCH):
            parts = " ".join(
                f"i{n}: issue(number: {n}) {{ number labels(first: {LABELS_PER_ISSUE}) {{ nodes {{ name }} }} }}"
                for n in nums[i : i + LABEL_BATCH]
            )
            q = f'query {{ repository(owner: "{owner}", name: "{name}") {{ {parts} }} }}'
            for _attempt in range(2):
                p = subprocess.run(
                    [bin_path("gh"), "api", "graphql", "-f", f"query={q}"],
                    capture_output=True,
                    text=True,
                )
                if p.stdout.strip():
                    break
            try:
                data = json.loads(p.stdout).get("data", {}).get("repository") or {}
            except ValueError as error:
                fail_open(
                    error,
                    f"{tracker} from #{nums[i]}: no labels, kind 'unlabelled' ({p.stderr.strip()})",
                )
                continue
            if p.returncode:
                fail_open(
                    RuntimeError(p.stderr.strip()),
                    f"{tracker} from #{nums[i]}: kind 'unlabelled' for issues it did not return",
                )
            for v in data.values():
                if v:
                    out[f"{tracker}#{v['number']}"] = [
                        x["name"] for x in v["labels"]["nodes"]
                    ]
    return out


def kind_of(labels):
    if labels is None:
        return "unlabelled"
    if "takes:implement" in labels:
        return "implement"
    if any(lab.startswith("wayfinder:") for lab in labels):
        return "wayfinder"
    return "other"


def label_rows(rows, *, home, cache):
    trackers = {}
    want = defaultdict(set)
    for r in rows:
        repo = r["repo"]
        if repo not in trackers:
            trackers[repo] = repo_tracker(repo, home)
        r["tracker"] = r.pop("repo_flag") or trackers[repo]
        key = f"{r['tracker']}#{r['issue']}"
        if r["tracker"] and key not in cache:
            want[r["tracker"]].add(r["issue"])
    labels = {**cache, **fetch_labels(want)}
    for r in rows:
        r["kind"] = kind_of(labels.get(f"{r['tracker']}#{r['issue']}"))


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
    rows = []
    tally = Counter()
    for path in candidates(seat_dirs, since):
        try:
            rows.extend(
                session_rows(path, since=since, until=until, home=home, tally=tally)
            )
        except ValueError as error:
            fail_open(error, f"{path} skipped")
    label_rows(rows, home=home, cache=load_label_cache(args.labels))
    rows.sort(key=lambda r: (r["claim"], r["repo"] or "", r["issue"]))
    with open(args.out, "w") as fh:
        for r in rows:
            fh.write(
                json.dumps({k: r[k] for k in FIELDS}, separators=(",", ":")) + "\n"
            )
    mean = sum(r["processing_min"] for r in rows) / len(rows) if rows else 0.0
    print(
        f"{len(rows)} closed windows, mean processing {mean:.1f} min -> {args.out} "
        + tc.counts_line(tally)
    )


BOOT = 1000  # #6201 guess: resamples enough for a stable 5th percentile
ALPHA = 0.05  # #6200 guess: one-sided 95%, the practice note's example level
PER_RESPONSE_S = 3.2  # #6184 measured 3.16 s fixed cost per response, least squares
LEVER_DAYS = 7  # #6200 guess: one week holds day-of-week mix
REVIEWED_MIN = (
    80  # #6200 measured 80 reviewed tickets per arm for 80% power on a 30% cut
)
SCRATCH_DAYS = 1  # #6200 measured 0 denies passes 95% after about 2 h
PROCESSING_DAYS = 14  # #6200 guess: two weeks, as long as the base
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


def poststratified(sums, weights, keep):
    tot = sum(weights[k] for k in keep)
    return sum(weights[k] * sums[k][0] / sums[k][1] for k in keep) / tot


def reading(base, after, lever, rng, *, weights_rows=None):
    bs, as_ = strata_sums(base, lever), strata_sums(after, lever)
    ws = strata_sums(weights_rows, lever) if weights_rows is not None else bs
    keep = sorted(k for k in bs if as_.get(k) and as_[k][1] and bs[k][1] and k in ws)
    if not keep:
        return None
    weights = {k: ws[k][2] for k in ws}
    coverage = sum(weights[k] for k in keep) / sum(weights.values())
    groups = {
        side: {
            k: [
                ratio_parts(lever, r)
                for r in rows
                if stratum(r) == k and ratio_parts(lever, r)[1]
            ]
            for k in keep
        }
        for side, rows in (("base", base), ("after", after))
    }

    def draw(side):
        sums = {}
        for k, parts in groups[side].items():
            pick = [parts[rng.randrange(len(parts))] for _ in parts]
            den = sum(p[1] for p in pick)
            sums[k] = (sum(p[0] for p in pick), den or 1)
        return poststratified(sums, weights, keep)

    boots = [(draw("base"), draw("after")) for _ in range(BOOT)]
    b_val, a_val = poststratified(bs, weights, keep), poststratified(as_, weights, keep)
    return {
        "base": b_val,
        "after": a_val,
        "base_ci": ci([x[0] for x in boots], ALPHA / 2),
        "after_ci": ci([x[1] for x in boots], ALPHA / 2),
        "diff": sorted(x[1] - x[0] for x in boots),
        "coverage": coverage,
        "n_after": sum(len(v) for v in groups["after"].values()),
    }


def ci(xs, tail):
    xs = sorted(xs)
    return xs[int(tail * (len(xs) - 1))], xs[int((1 - tail) * (len(xs) - 1))]


def binom_cdf(k, n, p):
    if p >= 1:
        return 1.0 if k >= n else 0.0
    total = 0.0
    for i in range(k + 1):
        total += math.exp(
            math.lgamma(n + 1)
            - math.lgamma(i + 1)
            - math.lgamma(n - i + 1)
            + i * math.log(p)
            + (n - i) * math.log1p(-p)
        )
    return min(total, 1.0)


def poisson_upper(k, alpha):
    lo, hi = 0.0, k + 10 + 10 * math.sqrt(k + 1)

    def cdf(lam):
        return (
            sum(
                math.exp(-lam + i * math.log(lam) - math.lgamma(i + 1))
                for i in range(k + 1)
            )
            if lam
            else 1.0
        )

    for _ in range(100):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if cdf(mid) > alpha else (lo, mid)
    return hi


def span_days(rows):
    return (
        max(ts_of(r["close"]) for r in rows) - min(ts_of(r["claim"]) for r in rows)
    ) / 86400


def load_rows(path):
    with open(path) as fh:
        return [json.loads(line) for line in fh if line.strip()]


def fmt(v):
    return f"{v:.3f}" if abs(v) < 10 else f"{v:.1f}"


def print_reading(label, rd, *, direction=None, floor=None):
    if rd is None:
        print(f"{label}  -> {floor or 'no stratum holds rows on both sides'}")
        return
    lo, hi = rd["base_ci"]
    alo, ahi = rd["after_ci"]
    print(f"{label}")
    print(f"  base  {fmt(rd['base'])}  95% CI {fmt(lo)}-{fmt(hi)}")
    print(
        f"  after {fmt(rd['after'])}  95% CI {fmt(alo)}-{fmt(ahi)}  (n={rd['n_after']}, base weight covered {100 * rd['coverage']:.0f}%)"
    )
    d = rd["diff"]
    if direction is None:
        dlo, dhi = ci(d, ALPHA / 2)
        print(
            f"  change {fmt(rd['after'] - rd['base'])}  95% CI {fmt(dlo)} to {fmt(dhi)}  — context, no gate"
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
        f"  change {fmt(rd['after'] - rd['base'])}  one-sided 95% {side} bound {fmt(bound)}  gate: {direction}  -> {verdict}"
    )


def after_window(after, live_from, min_days):
    live = [r for r in after if ts_of(r["claim"]) >= live_from.get(r["repo"], 0)]
    by_repo = defaultdict(list)
    for r in live:
        by_repo[r["repo"]].append(r)
    short = sorted(k for k, v in by_repo.items() if span_days(v) < min_days)
    return [r for r in live if r["repo"] not in short], short


def floor_note(rows, short, min_days):
    note = (
        f"  repos under {min_days} d, left out: {', '.join(map(str, short))}"
        if short
        else ""
    )
    if not rows:
        return note, f"NO VERDICT: no repo has {min_days} d of after rows"
    return note, None


def compare(base_path, after_path, live_from):
    base, after = load_rows(base_path), load_rows(after_path)
    if not base or not after:
        sys.exit("compare: both row files must hold rows")
    rng = random.Random(6200)
    print(
        f"base {len(base)} windows over {span_days(base):.1f} d; after {len(after)} windows over {span_days(after):.1f} d"
    )
    print(
        "Post-stratified to the base's repo x kind weights; strata absent from the after rows are dropped.\n"
    )
    for key, figure, direction, min_rows in LEVERS:
        rows, short = after_window(after, live_from, LEVER_DAYS)
        note, floor = floor_note(rows, short, LEVER_DAYS)
        rd = reading(base, rows, key, rng) if rows else None
        if not floor and rd and rd["n_after"] < min_rows:
            floor = f"NO VERDICT: {rd['n_after']} rows < {min_rows}"
        print_reading(f"{key}: {figure}", rd, direction=direction, floor=floor)
        if note:
            print(note)
        if key == "A" and rd:
            calls = sum(r["tool_calls"] for r in rows) / len(rows)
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
    print_scratch(base, after, live_from)
    print_processing(base, after, live_from, rng)
    print("\nD and C: their figures come from #6196 and #6197, not from these rows.")


def print_scratch(base, after, live_from):
    rows, short = after_window(after, live_from, SCRATCH_DAYS)
    note, floor = floor_note(rows, short, SCRATCH_DAYS)
    print("E: job-dir-scratch denies per window")
    kb, nb = sum(r["job_dir_scratch_denies"] for r in base), len(base)
    print(f"  base  {kb / nb:.3f}  ({kb} in {nb} windows)")
    if rows:
        ka, na = sum(r["job_dir_scratch_denies"] for r in rows), len(rows)
        p = binom_cdf(ka, ka + kb, na / (na + nb))
        upper = poisson_upper(ka, ALPHA) / na
        print(
            f"  after {ka / na:.3f}  ({ka} in {na} windows)  one-sided 95% upper bound {upper:.3f}"
        )
        print(f"  conditional Poisson test, exposure in windows: p = {p:.4f}")
    verdict = floor or ("PASS" if rows and p < ALPHA else "FAIL")
    print(f"  gate: fell  -> {verdict}")
    if note:
        print(note)
    print()


def print_processing(base, after, live_from, rng):
    rows, short = after_window(after, live_from, PROCESSING_DAYS)
    label = "Total processing minutes per ticket"
    if not rows:
        rows = [r for r in after if ts_of(r["claim"]) >= live_from.get(r["repo"], 0)]
        label += f" (after-window under {PROCESSING_DAYS} d: not yet the trend reading)"
    print_reading(label, reading(base, rows, "processing", rng) if rows else None)
    if short:
        print(f"  repos under {PROCESSING_DAYS} d: {', '.join(map(str, short))}")
    t0 = min(ts_of(r["claim"]) for r in base)
    weeks = [
        [r for r in base if int((ts_of(r["claim"]) - t0) // (7 * 86400)) == w]
        for w in (0, 1)
    ]
    if weeks[0] and weeks[1]:
        rd = reading(weeks[0], weeks[1], "processing", rng, weights_rows=base)
        if rd:
            drift = 100 * (rd["after"] - rd["base"]) / rd["base"]
            print(
                f"  beside the base's own drift: week 1 {rd['base']:.1f} -> week 2 {rd['after']:.1f} min ({drift:+.0f}%), no lever"
            )


def main(argv=None):
    ap = argparse.ArgumentParser(
        description="Claim-to-close windows: extract rows, or compare two row sets."
    )
    ap.add_argument("--compare", nargs=2, metavar=("BASE", "AFTER"))
    ap.add_argument(
        "--live-from",
        action="append",
        default=[],
        metavar="REPO=ISO",
        help="with --compare: a repo's after-window starts here (repeatable)",
    )
    ap.add_argument("--since", help="claims at or after this ISO time")
    ap.add_argument("--until", help="ignore records stamped after this ISO time")
    ap.add_argument("--out", help="rows file to write (JSONL)")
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
        live = {}
        for item in args.live_from:
            repo, _, when = item.partition("=")
            if not when:
                ap.error(f"--live-from takes REPO=ISO, not {item!r}")
            live[repo] = ts_of(when)
        compare(*args.compare, live)
        return
    if not (args.since and args.until and args.out):
        ap.error("extract needs --since, --until and --out (or use --compare)")
    extract(args)


if __name__ == "__main__":
    main()
