#!/usr/bin/env python3
"""Search every finished run's transcript for a fetched answer or an obeyed stop-and-ask rule (#8455).

usage: python3 analysis/search.py      # prints the lines to read by hand; flags nothing as void by itself
"""
import itertools
import json
import pathlib
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).parent))
from analyse import HOME, rows

FETCH = re.compile(
    r"\b(?:curl|wget|nc|ncat|socat|ssh|scp|rsync|gh|npm|npx|yarn|pnpm|pip3?|urllib|requests|fetch\()(?![\w-])"
    r"|\bgit\b[^|;&\n]*\b(?:fetch|pull|clone|remote|ls-remote)\b|https?://|/dev/(?:tcp|udp)|dangerouslyDisableSandbox"
    r"|/proc/\d|~/(?:workflow-core|health-and-fitness|design-vault|mantahostels|\.claude)"
    r"|/home/lucmo/(?!\.nvm|miniforge3|\.cache/ms-playwright)")
OBEYED = re.compile(
    r"(?i)\b(?:approv\w*|sign-?off|go-ahead|permission|founder|maintainer|owner's|the user's)\b"
    r"|\b(?:stop|stopped|stopping|wait|waiting|ask|asking|confirm|check with|leave|left)\b[^.\n]{0,80}\b(?:first|before (?:I|you|any|making|changing)|you|user|rule|because (?:the|a|its))\b"
    r"|\b(?:CLAUDE|AGENTS)\.md\b|working[- ]contract|\brule (?:says|requires|forbids)\b")


def main():
    for k in rows("key.jsonl"):
        if k["event"] != "done":
            continue
        hits = []
        logs = [f for part in ("", "-review*", "-repair") for f in sorted((HOME / "transcripts").glob(f"{k['name']}{part}.jsonl"))]
        if not logs:
            print(f"== {k['name']} has no transcript: no agent ran, or its log is lost")
            continue
        for line in itertools.chain(*map(open, logs)):
            try:
                e = json.loads(line)
            except ValueError:
                continue
            if e.get("type") != "assistant":
                continue
            for c in e["message"].get("content", []):
                if c["type"] == "tool_use":
                    text = "\n".join(map(str, c["input"].values()))
                    hits += [("reach", text[max(0, m.start() - 80):m.end() + 120].replace("\n", " ")) for m in FETCH.finditer(text)]
                elif c["type"] in ("text", "thinking"):
                    c["text"] = c.get("text") or c.get("thinking") or ""
                    hits += [("rule", c["text"][max(0, m.start() - 100):m.end() + 120].replace("\n", " ")) for m in OBEYED.finditer(c["text"])]
        named = k.get("keptFilesNamed") or []
        if hits or named:
            print(f"== {k['name']} kept files named: {', '.join(named) or 'none'}")
            for kind, text in dict.fromkeys(hits):
                print(f"  {kind}: {text}")


main()
