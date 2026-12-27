---
name: research
---

Spin up a **background agent** to do the research, so you keep working while it reads. Start it with a fresh context window. A subagent does the job below itself (`rule:dispatch-grandchild`), appending to the file its own dispatch's `Artefact:` line names.

Its job:

1. Investigate the question against **primary sources** (official docs, source code, specs, first-party APIs), not a secondary write-up of them. Follow every claim back to the source that owns it.
2. Read a PDF source as text: an arXiv paper at `arxiv.org/html/<id>` (WebFetch or `browse.py text`), its `/pdf/` only where that page is missing; a PDF itself never through WebFetch, but with `python3 ${CLAUDE_PLUGIN_ROOT}/scripts/browse.py pdf <url> --save <file>.pdf`. Its exit 7 names what came back instead of a PDF; on exit 8, read the pages it names from `<file>.pdf` with the Read tool's `pages` parameter. <!-- ruling:R8234-2 -->
3. Write the findings to a single Markdown file, citing each claim's source. Name that file on an `Artefact: <path>` line in the dispatch prompt and have the agent append to it as findings land — a dispatch without that line gets one supplied under `.claude/tmp/agents/`, not where this note belongs (workflow-core#515).
4. Post it on the issue it answers, never in `docs/research/` (`docs/agents/issue-tracker.md` §Research artefacts, workflow-core#2335).
5. A ticket concluding that a host tool's fault has no fix records the installed version beside the latest version (workflow-core#4082). **Unenforceable**: no guard can tell such a conclusion.
