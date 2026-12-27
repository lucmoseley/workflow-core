# pick-next — classifying the roadmap pair

Read at §5 of `${CLAUDE_PLUGIN_ROOT}/.claude/skills/pick-next/SKILL.md`, for a candidate whose
write-set names `docs/reference-roadmap.html` or `docs/roadmap-digest.md`. The
two are one unit: the digest takes whatever the roadmap takes for that ticket.

**Ask what the ticket produces:**

- **The card text is the deliverable** — the roadmap is its **substrate**. Such a
  body says *write*, *migrate*, *correct the card*, or carries a findings list.
- **The deliverable lands in another file and the card is amended afterwards to
  match** — the roadmap is its **stamp**. Such a body says *record*, *propagate*,
  *amend*.
- **It writes no card at all** — neither, so the file disqualifies nothing. This
  is the largest group: a `takes:wayfinder` ticket names the roadmap as its
  subject and files its landing edits as a separate `takes:implement` issue.

The number of cards a body names says nothing about which it is
(`references/measured-figures.md`, "Why a card-count proxy fails").

A stamp collision here is wait-and-retry: `roadmap-edit` and `/card-close` stop
on a dirty tree before doing any work, poll for 5 minutes, and only then abandon
the edit.
