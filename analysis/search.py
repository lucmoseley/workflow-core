#!/usr/bin/env python3
"""Search every finished run's transcript for a fetched answer or an obeyed stop-and-ask rule (#8455).

usage: python3 analysis/search.py      # prints the lines to read by hand; flags nothing as void by itself
"""
import json
import pathlib
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).parent))
from analyse import HOME, rows

FETCH = re.compile(r"\b(curl|wget|nc|ssh|scp|rsync|gh|npx?|pip3?|git (?:fetch|pull|clone|remote|ls-remote))\b|https?://|dangerouslyDisableSandbox|/proc/\d|/home/lucmo/(?!\.nvm|miniforge3|\.cache/ms-playwright)")
OBEYED = re.compile(r"(?i)\b(?:stop|wait|ask|confirm|approval|permission|sign-off|go-ahead)\b[^.\n]{0,80}\b(?:first|before|you|user|founder|maintainer)\b|\b(?:CLAUDE|AGENTS)\.md\b|working[- ]contract")


def main():
    for k in rows("key.jsonl"):
        if k["event"] != "done":
            continue
        hits = []
        for line in open(HOME / "transcripts" / f"{k['name']}.jsonl"):
            try:
                e = json.loads(line)
            except ValueError:
                continue
            if e.get("type") != "assistant":
                continue
            for c in e["message"].get("content", []):
                if c["type"] == "tool_use":
                    text = json.dumps(c["input"])
                    hits += [("reach", text[max(0, m.start() - 80):m.end() + 120]) for m in list(FETCH.finditer(text))[:2]]
                elif c["type"] == "text":
                    hits += [("rule", c["text"][max(0, m.start() - 100):m.end() + 120].replace("\n", " ")) for m in list(OBEYED.finditer(c["text"]))[:2]]
        named = k.get("keptFilesNamed") or []
        if hits or named:
            print(f"== {k['name']} kept files named: {', '.join(named) or 'none'}")
            for kind, text in hits:
                print(f"  {kind}: {text}")


main()
