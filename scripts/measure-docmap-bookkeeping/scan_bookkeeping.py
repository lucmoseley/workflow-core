#!/usr/bin/env python3

import os
import json
import re
import pickle
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "lib"))
import transcript_corpus as tc
from shell_words import commands, from_program, git_subcommand, heredocs, script_args

OUTDIR = os.environ.get("CLAUDE_JOB_DIR", "/tmp") + "/tmp"

TARGETS = {
    "doc-map": re.compile(r"doc-map\.md(?!\.\w)"),
    "roadmap-html": re.compile(r"reference-roadmap\.html"),
    "digest": re.compile(r"roadmap-digest\.md"),
    "manual": re.compile(r"operating-manual\.md"),
    "CLAUDE.md": re.compile(r"\bCLAUDE\.md\b"),
    "AGENTS.md": re.compile(r"\bAGENTS\.md\b"),
    "issue-tracker": re.compile(r"issue-tracker\.md"),
}

READ_VERBS = {
    "cat",
    "head",
    "tail",
    "less",
    "bat",
    "sed",
    "awk",
    "grep",
    "rg",
    "ag",
    "nl",
    "cut",
    "diff",
    "comm",
    "sort",
    "uniq",
    "tr",
    "python3",
    "python",
    "perl",
    "jq",
}
SIZE_VERBS = {"wc", "ls", "stat", "du", "file", "find"}


HISTORY_SUBCOMMANDS = ("log", "show", "diff", "blame")
SCRIPT_RUNNERS = ("node", "npm", "npx", "bash", "sh")
WRITE_VERBS = ("tee", "cp", "mv", "rm", "touch", "mkdir", "echo", "printf")
ARBITER = "session-arbiter.js"
SCRIPT_PATH = re.compile(r"scripts/[\w.-]+")
NPM_SCRIPT = re.compile(r"[\w:-]+")
PRIORITY = {
    "read": 0,
    "git_history": 1,
    "script_read": 2,
    "arbiter": 3,
    "gh": 4,
    "git_plumbing": 5,
    "size": 6,
    "write": 7,
    "other": 8,
}


def script_named(run):
    for word, after in zip(run, [*run[1:], ""], strict=True):
        if path := SCRIPT_PATH.search(word):
            return path.group(0)
        if word == "run" and (name := NPM_SCRIPT.match(after)):
            return "run " + name.group(0)
    return None


def route_of(words):
    run = from_program(words)
    verb = os.path.basename(run[0]) if run else ""
    if verb in READ_VERBS:
        return ("read", verb)
    if verb in SIZE_VERBS:
        return ("size", verb)
    if verb == "git":
        sub = (git_subcommand(run) or ["?"])[0]
        return ("git_history" if sub in HISTORY_SUBCOMMANDS else "git_plumbing", sub)
    if verb in SCRIPT_RUNNERS:
        arbiter_args = script_args(run, ARBITER)
        if arbiter_args:
            return ("arbiter", arbiter_args[0])
        return ("script_read", script_named(run) or verb)
    if verb == "gh":
        return ("gh", run[1] if run[1:] else "?")
    if verb in WRITE_VERBS:
        return ("write", verb)
    return ("other", verb or "?")


def classify(cmd, target_re):
    best = ("other", "")
    for words in commands(cmd):
        if any(target_re.search(w) for w in words):
            cand = route_of(words)
            if PRIORITY[cand[0]] < PRIORITY[best[0]]:
                best = cand
    if best == ("other", "") and any(target_re.search(b) for b in heredocs(cmd)):
        best = ("other", "heredoc")
    return best


def get_result_text(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for b in content:
            if isinstance(b, str):
                parts.append(b)
            elif isinstance(b, dict):
                t = b.get("text")
                parts.append(
                    t if isinstance(t, str) else json.dumps(b, ensure_ascii=False)
                )
        return "".join(parts)
    if isinstance(content, dict):
        return json.dumps(content, ensure_ascii=False)
    return ""


def scan_file(path, tally):
    pending = {}
    out = []
    for d in tc.records(path, tally):
        t = d.get("type")
        if t == "assistant":
            msg = d.get("message", {})
            content = msg.get("content")
            if not isinstance(content, list):
                continue
            for b in content:
                if not isinstance(b, dict) or b.get("type") != "tool_use":
                    continue
                name = b.get("name")
                inp = b.get("input", {}) or {}
                if name == "Bash":
                    cmd = inp.get("command", "") or ""
                    hits = {}
                    for tname, tre in TARGETS.items():
                        if tre.search(cmd):
                            hits[tname] = classify(cmd, tre)
                    if hits:
                        pending[b.get("id")] = ("Bash", cmd, hits)
                elif name in ("Read", "Edit", "Write", "MultiEdit", "NotebookEdit"):
                    fp = inp.get("file_path", "") or ""
                    hits = {}
                    for tname, tre in TARGETS.items():
                        if tre.search(fp):
                            r = (
                                "Read-partial"
                                if (
                                    name == "Read"
                                    and (inp.get("offset") or inp.get("limit"))
                                )
                                else ("Read-whole" if name == "Read" else name)
                            )
                            hits[tname] = (r, "")
                    if hits:
                        pending[b.get("id")] = (name, fp, hits)
        elif t == "user":
            msg = d.get("message", {})
            content = msg.get("content")
            if not isinstance(content, list):
                continue
            for b in content:
                if not isinstance(b, dict) or b.get("type") != "tool_result":
                    continue
                info = pending.pop(b.get("tool_use_id"), None)
                if info is None:
                    continue
                tool, cmd, hits = info
                rc = b.get("content")
                sz = tc.jlen(rc)
                out.append(
                    {
                        "tool": tool,
                        "cmd": cmd[:4000],
                        "bytes": sz,
                        "hits": hits,
                        "n_targets": len(hits),
                        "head": get_result_text(rc)[:600],
                        "session": os.path.basename(path)[:-6],
                    }
                )
    return out


def main():
    files = tc.main_transcripts()
    print(f"transcripts: {len(files)}")
    rows = []
    tally = Counter()
    for i, p in enumerate(files):
        rows.extend(scan_file(p, tally))
        if (i + 1) % 400 == 0:
            print(f"...{i + 1}/{len(files)}", flush=True)
    os.makedirs(OUTDIR, exist_ok=True)
    with open(os.path.join(OUTDIR, "bookkeeping_rows.pkl"), "wb") as f:
        pickle.dump(rows, f)
    print(f"rows: {len(rows)} -> {OUTDIR}/bookkeeping_rows.pkl")
    print(tc.counts_line(tally))


if __name__ == "__main__":
    main()
