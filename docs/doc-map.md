# workflow-core document map

v1.27 · 21 December 2026

> Three things live here. **Section A** says what each document is and who may edit it, rendered from `docs/doc-map-classes.json` by `npm run gen:doc-map-section-a`. **Section B** is the figure registry: a number or claim restated in more than one place, with its owner. **Section C** routes a question to the document that answers it. `scripts/check-doc-map.js` gates all three, and refuses a `docs/doc-map.md §<name>` reference that names no section here, outside binary assets and tests. **§The propagation pass** carries a settled fact to every copy of it; **§Capture and placement**, last, says where a settled fact goes and caps what every session loads.

---

## Authority classes

| Class | Meaning | Update route |
|---|---|---|
| `source-of-truth` | Owns facts nothing else may contradict | Direct, or via the named skill |
| `derived` | Regenerated from a source; hand-editing breaks CI | Regenerate only |
| `generated-only` | Re-synthesised wholesale by a skill | That skill only |
| `free-edit` | Working material with no authority | Direct |
| `binary-asset` | A non-text file | Replace wholesale |

## Section A — document register

**The tables below are generated. Never edit a row by hand** — register the document, which writes one key to `docs/doc-map-classes.json` and lets the row render:

```
node scripts/register-doc.js <path> --class <token> --section <name> [--reader <token>] [--qualifier <text>] [--role <text>] [--route <text>] [--new-section]
npm run gen:doc-map-section-a
```

`--class` takes one of the five tokens in §Authority classes. `--section` must spell a heading below exactly, and `--new-section` mints a new one. `role`, `route` and `consumes` override a generated default, and are written only where the row must carry what the default cannot. **`route` is the one whose default can be wrong**: a vendored skill defaults to `Direct` and must never be hand-edited. `reader` (`agent`, `human` or `both`) is required on every `.md` and `.html` key and refused on any other (assertion 31). The prose around the tables, this included, is hand-written, and the generator keeps it byte for byte.

**Registering a document owes an orphan check** (mantahostels#3198), unless its subsection is in `register-doc.js`'s `ORPHAN_CHECK_EXEMPT` — an exemption list, so a subsection minted later owes the check by default. Read the file for a commitment — work, a decision or a constraint carrying a completion condition — that names no card and no issue. Dispose of a hit in the same session: where the `roadmap` module is on, a card through `roadmap-edit` or a trigger line on the card that fires it; where it is off, an issue; or the document's own gap line gaining its owner. A ruling given no card or issue goes to the founder priced first. **Named residual:** a key written by direct edit, a bulk write and a re-sectioning meet no reminder.

**A `consumes` gloss scopes to the reference it hangs on.** Where it also covers the reference immediately before it, open it `with <other-ref>: `, spelling that reference as §A prints it — `check-doc-map.js` FAILs a prefix naming anything else (mantahostels#2647) — or word it to name more than one thing on its face: a plural, or two nouns coordinated.

### Repo-root contracts

| Path | Role | Class | Update route | Consumes |
|---|---|---|---|---|
| `CLAUDE.md` | CLAUDE.md | `source-of-truth` | Direct | — |

### Domain decisions

| Path | Role | Class | Update route | Consumes |
|---|---|---|---|---|
| `GLOSSARY.md` | The domain glossary: one entry per term the repo's machinery and its rules use, each with its _Avoid_ list | `source-of-truth` | Direct, or through the `domain-modeling` skill | — |
| `docs/adr/*` | Every file under `docs/adr/` — architecture decision records | `source-of-truth` | Direct | — |
| `docs/practice-crafts.md` | The practice craft list the shipped practice guard hands over and judges a note's slug against, one `- <slug>: <what it covers>` line per craft (#5344); outside `docs/practice/` so it is never judged as a note | `source-of-truth` | Direct. A new craft comes by a workflow-core ticket; `~/.claude/practice-crafts.md` is the founder's copy, held equal by `npm run check:settings` | — |
| `docs/practice/*` | Every file under `docs/practice/` — one practice note per craft, `docs/practice/<craft>.md`, holding what leading professionals of that craft do and use, under one `Researched:` date (#2258) | `source-of-truth` | Direct. A refresh rewrites the note in place, git history the record | — |

### Governance & process docs

| Path | Role | Class | Update route | Consumes |
|---|---|---|---|---|
| `.claude/output-styles/core-voice.md` | Core voice — output style | `source-of-truth` | Direct | `docs/working-contract.md` (§Working patterns: the reader model it took over) |
| `docs/adopter-boundary.md` | The founder's page of what an adopter gets: what ships in the plugin, what is written into the adopter, what reaches it only through this machine, and what stays core-only, each item naming its path (#5294). Core-only. | `source-of-truth` | Direct, in the commit that moves a path across the boundary; `scripts/check-adopter-boundary.js` refuses a drift | — |
| `docs/always-loaded-passes.json` | The newest concision pass over the always-loaded pool. `scripts/check-always-loaded-pass.js` reads it on `npm run status` and reports when a pass is due — a calendar month on, or the pool's headroom under its 220 B margin. | `source-of-truth` | Replaced by the session that ran the pass, in the commit carrying the cuts | `scripts/check-always-loaded-pass.js` (the checker that reads it) · `.claude/skills/concision-pass/SKILL.md` (§6: which writes it) |
| `docs/clobber-reviewed.json` | This repo's settled issue-body clobber findings, CLOBBERED and SUSPECT alike, keyed by the check's `#N<TAB><edit time>` identity, each value naming what the deliberate rewrite did (#1700, #1877, #4636). `scripts/check-clobbered-bodies.js`'s header owns the shape. | `source-of-truth` | Direct, one entry per CLOBBERED or SUSPECT judged a rewrite from the issue's `userContentEdits`; a race is restored on the issue instead | `scripts/check-clobbered-bodies.js` (the checker that reads it) |
| `docs/code-standards-base.md` | The code-standards base the plugin ships and every repo's review reads in place (#947): the rules true in any repo, routed by code kind, with stack clauses keyed to a tool's tell and house clauses on by default. Its line pins resolve at the plugin root, anchored in `scripts/code-standards-base-anchors.json`. | `source-of-truth` | Direct | — |
| `docs/code-standards.md` | The core's local standards file, read beside `code-standards-base.md` (#967): its changes to the base (exception rows only), its route rows, and the core's own sections. **§W is the live tooling matrix** (mantahostels#1537), the check a candidate rule passes before it is written: which checker sees which surface, which CI gate runs each checker and whether it refuses, and what is not measured by decision; the pre-commit floor is base §0's. Then Smells not raised and Out of scope. Never shipped: an adopter keeps its own. | `source-of-truth` | Direct | — |
| `docs/comment-kinds.md` | The comment keep-list (#5455): the seven kinds a code comment may be, each with its keep-when test and form, and the tie rule. /code-review's Comments axis and concision-pass's comment criterion paste it whole. | `source-of-truth` | Direct | — |
| `docs/doc-map-admissions.json` | The admission record mantahostels#2884 asked for and mantahostels#3225 gated: one row per §B entry admitted since 6 September 2026, naming the settling issue, what the founder answered and the permalink of the comment recording it. Rows are never deleted, so a later-removed id keeps its record. | `source-of-truth` | Direct, in the same commit that adds the `### B<n>` entry — never after it; `check-doc-map.js` assertion 29 FAILs a birth with no row | — |
| `docs/doc-map-classes.json` | Doc map classes — data file | `source-of-truth` | Direct, or `node scripts/register-doc.js <path> --class <token> --section <name>` for a new key, which claims `A:<path>` first and refuses a `--section` §A does not already carry unless `--new-section` is given | `mantahostels#1808` · `mantahostels#1848` |
| `docs/doc-map-high-water.json` | The high-water mark: the highest §B id ever removed. A new id sits above it, so a removed id is never reused (mantahostels#892); `check-doc-map.js` assertions 12 and 13. | `source-of-truth` | Direct, in the commit that removes a `### B<n>` entry above it; never lowered | — |
| `docs/doc-map-restatements.json` | This file, not the entry, is where a reader finds which part of each file holds the copy (mantahostels#1474). | `source-of-truth` | Direct, alongside the §B entry it serves | — |
| `docs/doc-map-retired-vocabulary.json` | Doc map retired vocabulary — data file | `source-of-truth` | Direct, alongside the §B entry it serves | — |
| `docs/doc-map-superseded.json` | Doc map superseded — data file | `source-of-truth` | Direct, alongside the §B entry it serves | — |
| `docs/doc-map.md` | Doc map | `source-of-truth` | Direct; bump the stamp's version and date on every edit — the hand-written regions only. A §A row rendered by `npm run gen:doc-map-section-a` needs no bump: the generator never touches the stamp, and mantahostels#845 left the version hand-set because the MAJOR/MINOR split cannot be read off the file (mantahostels#2313). | — |
| `docs/effort-guide.md` | Effort guide | `source-of-truth` | Direct | `scripts/lib/model-routing.json` (§Routing's block is derived from it, rendered by scripts/generate-effort-guide-routing.js and never edited directly) · `mantahostels:research/claude-model-lineup-2026-08.md` · `mantahostels:research/max-plan-limits-and-ultrareview.md` · `mantahostels:research/opus-effort-lever-status.md` · `mantahostels:research/opusplan-plan-mode-gate.md` |
| `docs/environment-incidents.md` | Environment incidents | `source-of-truth` | Direct; one entry per measured incident, re-verified against the logs it cites | — |
| `docs/environment.md` | Environment | `source-of-truth` | Direct; re-verify against the live system, never from recall | — |
| `docs/machinery-superseded.json` | §B registers Manta's world and earns these no entry (mantahostels#1440); the checker's header owns the shape, including the rule that a share carries both the percent and the decimal-fraction spelling | `source-of-truth` | Direct, alongside the figure it retires; the checker exempts it from its own scan | — |
| `docs/memwatch-minute-fields.md` | memwatch minute line fields: each field of ~/memwatch-minute.jsonl, read by the rules in docs/environment.md §4 | `source-of-truth` | Direct; re-verify against its writer ~/memwatch.sh, outside this repo, never from recall | — |
| `docs/new-repo.md` | What /new-repo does, what the founder approves and gets, and what to do when a run stops part-way (#713, #724) | `source-of-truth` | Direct | `.claude/skills/new-repo/scripts/new-repo.js` (the script whose resume form and exit codes it quotes) |
| `docs/pool-admission-ledger.json` | The admission ledger (#1943): one entry per top-level rule in the always-loaded pool, keyed by file and headline, giving its removal claim and route — no-trigger, trigger with the ticket whose guard will print it, or pre-first-tool-call. `scripts/check-context-budget.js --against HEAD`, in land's range run, refuses a ticket's range adding a pool rule with no entry. | `source-of-truth` | Direct, in the same commit that adds or rewords the pool rule; a headline reworded moves its entry | `scripts/check-context-budget.js` (the gate that reads it) |
| `docs/working-contract.md` | How work is sequenced and approved; style and self-containment live in `.claude/output-styles/core-voice.md` (mantahostels#1504, mantahostels#1618) | `source-of-truth` | Direct | — |

### Research runs

| Path | Role | Class | Update route | Consumes |
|---|---|---|---|---|
| `docs/research/adopter-suite-cost.md` | How long fantasy-books' and design-vault's suites take and what share is boundary cost a core would remove (#2238): fantasy-books 810 s serial, program-spawn share 0.70, measured cut 23-48%; design-vault 1,061 s, spawn share 0.13, Chromium 0.78, cut 7-11%. Splits one program call into node start, own git, logic. Holds the node:test and Python instrument. | `free-edit` | Direct | — |
| `docs/research/always-loaded-shed-candidates.md` | The standing register of always-loaded shed candidates — Register I (C1–C11), II (R1–R21) and III (G1–G7), all spent but G7 — with each tranche's behavioural trigger audit, fragment and span bytes, and the shed that landed. Route (f) cut 50–71% of a cluster where route (e) landed 38.8%. `guard-push-rules.sh`'s **220** fires against `guard-pull-form.sh`'s **17** (12.9:1) bear out the >5:1 push-over-pull prediction. | `source-of-truth` | Replaced whole when the shed ledger is re-measured; read by context-budget-pathspecs.js and count-guard-fires.js | `docs/doc-map.md` (§Capture and placement §3: the routes it classifies against; §5: the ledger of prior sheds it must not re-propose) · `mantahostels:docs/research/context-reread-composition.md` (mantahostels#1081, what a pool KB costs) · `scripts/check-context-budget.js` · `mantahostels#1225` (the ticket that takes these cuts) · `mantahostels#2140` (the guard-fire counts it reads off) |
| `docs/research/core-movable-logic.md` | How much logic in the 20 costliest test files and 10 bash guards could move to an in-process core behind ports, and what it saves (#2205): 3,586 of 3,706 cases movable, 102-274 s at measured prices, guard-parse.sh the main unit to port. | `free-edit` | Direct | — |
| `docs/research/guard-port-cut-band.md` | How much of the bash-guard test time a Node core removes (#2202): guard is 74-99% of 11 measured files' time, predicted class cut 70-87% (wide 42-96%), about 275-340 s of CI Vitest; read a port on its own files' guard share, never CI wall. Q5: three of four shell subjects in #5135's class missed their bands; re-fit in CPU before predicting one. Holds the measuring instrument. | `free-edit` | Direct | — |
| `docs/research/hexagonal-testing.md` | What published research and practice say about ports and adapters, functional core / imperative shell and the test-shape models (#2192): no measured run-time or defect effect, no sourced end-to-end count, and a contract test for every owned fake; plus the gh stub drift (#2220). | `free-edit` | Direct | — |
| `docs/research/injected-tracker-docs-shed-candidates.md` | Headline: **11,589 B available, 20% of the 57,652 B surface**, and **only three of the twelve candidates are route (e)**, route (a) being closed by the vendored hash lock. **Subset injection returns no headroom at all**, a scope change being byte-neutral […] | `source-of-truth` | Replaced whole when the shed ledger is re-measured; read by context-budget-pathspecs.js and count-guard-fires.js | `docs/research/always-loaded-shed-candidates.md` (mantahostels#1222, the pool's equivalent list and the shape this follows) · `docs/doc-map.md` (§Capture and placement §3: the routes it classifies against; §4: the injection cap and its named residual) · `mantahostels:docs/research/tracker-index-prototype.md` (mantahostels#1118, the cheaper alternative it defers to) · `scripts/lib/tracker-inject-text.js` (the subject) · `scripts/check-context-budget.js` |
| `docs/research/instruction-surface-census-2026-10-15.md` | The census `scripts/check-instruction-surface.js` reads (#1604): 55 always-loaded rules (42 printed by nothing at need), 68 hook entries, 73 guards each fed a triggering payload, 41 skill directories. Its first section lists the guard defects the measurement found, filed at #1717. | `source-of-truth` | Replaced whole by the next census; anchored by scripts/instruction-surface-anchors.json | — |
| `docs/research/primitives-heresies-exemplars.md` | #2198's survey of published codebases and factories that declare primitives (Dodds' term: the one way to do a recurring job, with an exemplar) and police heresies (Yegge's term: agent-spread wrong patterns), ranked by form: lint whose message names the primitive, with a ratchet; a checked primitives map that risk-labels each PR; scheduled agent sweeps; named heresies in priming; LLM review criteria. ⚠ No study isolates agents copying a bad pattern from neighbouring files. | `free-edit` | Direct | — |
| `docs/research/repeated-review-runs.md` | Repeated review runs — research run | `free-edit` | Direct | — |
| `docs/research/startup-load-before-after-test.md` | Design of the one before/after rule-following test of a cut startup load: tasks, arms, score, runs per arm, cost (#1940) | `source-of-truth` | Rewritten in place while the before/after test it specifies runs (#1996) | — |
| `docs/research/test-cost-practices.md` | Which test-cost practices precedent and published guidance support, and the efficacy fault each caused (#1792): build once with fresh copies, the in-process seam with one real-boundary case, one pass with a byte-identical check, timing reported never refused. | `free-edit` | Direct | — |
| `docs/research/test-wait.md` | Where test wait falls in workflow-core and mantahostels, and how much is boundary cost (#2194): push-selected runs and queue wait dominate locally, CI Vitest is 82% of the job and bounded by total file-seconds, bash-guard tests 26% of CI file-seconds. | `free-edit` | Direct | — |

### Skills & settings

| Path | Role | Class | Update route | Consumes |
|---|---|---|---|---|
| `.claude/agents/code-reviewer.md` | The code-review axis agent: pins the review axes to Opus 5.5 at high effort through its frontmatter (#363) | `source-of-truth` | Direct | — |
| `.claude/agents/concision-reader.md` | The concision pass's fresh-reader agent: pins the reader to Haiku through its frontmatter, its effort set by the routing file's per-class row (#6229) | `source-of-truth` | Direct | — |
| `.claude/guard-registry-anchors.json` | Guard registry anchors — data file | `source-of-truth` | Direct | — |
| `.claude/implicit-behaviours.json` | Each wired script's IMPLICIT / JUSTIFIED / DEFEAT / TREE / IF row, checked both ways against the wiring by scripts/check-guard-registry.js (#5477) | `source-of-truth` | Direct | — |
| `.claude/plugin-context-cost.json` | Plugin context cost — data file | `source-of-truth` | Direct | — |
| `.claude/settings.json` | Settings — data file | `free-edit` | Direct | — |
| `.claude/skills/THIRD-PARTY-NOTICES.md` | Licence notices for the vendored skills | `source-of-truth` | Upstream's licence text, verbatim, one `## <source>` section per `skills-lock.json` source, its `Skills:` line matching the lock; `scripts/check-vendored-skills.js` and the release render refuse a mismatch (#1939) | — |
| `.claude/skills/animate` | Animate — skill | `source-of-truth` | Vendored from `emilkowalski/skills` | `mantahostels:docs/inspiration/catalogue.json` (hard rule 6 reads the entries' motion blocks once step 2 has named a purpose) · `~/design-vault/data/gallery.json` (hard rule 6's source where a repo has no catalogue) |
| `.claude/skills/architecture-scan/SKILL.md` | Architecture scan — skill | `source-of-truth` | Direct | `.agents/skills/improve-codebase-architecture/SKILL.md` (the vendored scan it wraps) · `scripts/report-arch-scan-due.js` (§1 and §3: the counter it reads) · `docs/data/arch-scan-runs.jsonl` (§7: which it appends) · #6103 (the spec of its one-build run) |
| `.claude/skills/ask-matt` | Ask matt — skill | `source-of-truth` | Vendored from `mattpocock/skills` — re-vendor rather than hand-edit; local changes are lost on update | — |
| `.claude/skills/browser-ladder/SKILL.md` | Browser ladder — skill | `source-of-truth` | Direct | `scripts/browse.py` (rung 2) · `docs/agents/rules/founder-handover.txt` (the auto-mode refusal rule and the acts the founder does by hand) · `~/.claude/CLAUDE.md` (the ban on paid research and data services) · #1063 (the spec it shipped under) · #1092 (the spec behind its climbing rules and send hand-over) |
| `.claude/skills/burn-mode/SKILL.md` | Burn mode — skill | `source-of-truth` | Direct | `scripts/burn-mode.sh` (the toggle it wraps) · `docs/effort-guide.md` (§Burn mode, the rule it drives) |
| `.claude/skills/capture-drain/SKILL.md` | Capture drain — skill | `source-of-truth` | Direct | `docs/doc-map.md` (§Capture and placement: the rule it applies) · `scripts/capture-drain.js` (the queue and the mark) |
| `.claude/skills/card-close/SKILL.md` | Card close — skill | `source-of-truth` | Direct | `.claude/skills/roadmap-edit/SKILL.md` (the loop it delegates to) · `docs/agents/issue-tracker.md` (title convention) |
| `.claude/skills/code-review` | Code review — skill | `source-of-truth` | Vendored (as above) | — |
| `.claude/skills/codebase-design` | Codebase design — skill | `source-of-truth` | Vendored | — |
| `.claude/skills/concision-pass/SKILL.md` | Concision pass — skill | `source-of-truth` | Direct | `working-contract.md` (the standard it enforces) |
| `.claude/skills/concision-pass/scripts/check-facts.js` | Check facts — skill | `source-of-truth` | Direct | — |
| `.claude/skills/concision-pass/scripts/check-facts.test.ts` | Check facts.test — skill | `source-of-truth` | Direct; extend as above | `check-facts.js` |
| `.claude/skills/concision-pass/scripts/concision-scope.js` | Concision scope — skill | `source-of-truth` | Direct | `SKILL.md` (the floor it compares against) |
| `.claude/skills/concision-pass/scripts/concision-scope.test.ts` | Concision scope.test — skill | `source-of-truth` | Direct; extend as above | `concision-scope.js` |
| `.claude/skills/concision-pass/scripts/mark-pass.js` | Mark pass — skill | `source-of-truth` | Direct | — |
| `.claude/skills/concision-pass/scripts/mark-pass.test.ts` | Mark pass.test — skill | `source-of-truth` | Direct; extend as above | — |
| `.claude/skills/concision-pass/scripts/tenure.js` | Tenure — skill | `source-of-truth` | Direct | `SKILL.md` (the reading it hands back) |
| `.claude/skills/concision-pass/scripts/tenure.test.ts` | Tenure.test — skill | `source-of-truth` | Direct; extend when a new failure mode is found | `tenure.js` |
| `.claude/skills/design-mode/SKILL.md` | Design mode — skill | `source-of-truth` | Direct | `scripts/design-mode.sh` (the toggle it wraps) · `~/.claude/statusline.sh` (outside the repo; reads the same boolean — see `claude-user-settings.md`) |
| `.claude/skills/diagnosing-bugs` | Diagnosing bugs — skill | `source-of-truth` | Vendored | — |
| `.claude/skills/domain-modeling` | Domain modeling — skill | `source-of-truth` | Vendored | — |
| `.claude/skills/grill-me` | Grill me — skill | `source-of-truth` | Vendored | — |
| `.claude/skills/grill-with-docs` | Grill with docs — skill | `source-of-truth` | Vendored | — |
| `.claude/skills/grilling` | Grilling — skill | `source-of-truth` | Vendored | — |
| `.claude/skills/handoff` | Handoff — skill | `source-of-truth` | Vendored | — |
| `.claude/skills/heresy-sweep/SKILL.md` | Heresy sweep — skill | `source-of-truth` | Direct | `docs/code-standards-base.md` (§1: the base primitives table it reads first) · `docs/code-standards.md` (§1: the local primitives table it reads first) · `scripts/check-primitives.js` (§1 and §6: the table checker, whose new-heresies count reads the due issue's `**Filed:**` line) · `scripts/resolve-ticket.js` (§6: which closes the due issue) · #3365 (the spec it shipped under) |
| `.claude/skills/implement` | Implement — skill | `source-of-truth` | Vendored | — |
| `.claude/skills/improve-codebase-architecture` | Improve codebase architecture — skill | `source-of-truth` | Vendored | — |
| `.claude/skills/machinery-rescore/SKILL.md` | Machinery rescore — skill | `source-of-truth` | Direct | `scripts/rescore-machinery.mts` (§3 and §5: the judge it runs) · `docs/data/machinery-units.json` (§1: the registry it updates) · `scripts/report-machinery-rescore-due.mts` (the reporter that files its due issue) · #8065 (the spec it shipped under) |
| `.claude/skills/manual-sync/SKILL.md` | Manual sync — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/SKILL.md` | New repo — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-bashrc-kept.test.ts` | New repo bashrc kept.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-bashrc.test.ts` | New repo bashrc.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-copy-gitignore.test.ts` | New repo copy gitignore.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-copy-mirror.test.ts` | New repo copy mirror.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-copy-refuses.test.ts` | New repo copy refuses.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-copy-resume-finish-clone.test.ts` | New repo copy resume finish clone.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-copy-resume-finish-gitignore.test.ts` | New repo copy resume finish gitignore.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-copy-resume-finish-init-adopter.test.ts` | New repo copy resume finish init adopter.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-copy-resume-finish-push.test.ts` | New repo copy resume finish push.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-copy-resume-finish-set-aside.test.ts` | New repo copy resume finish set aside.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-copy-resume-finish-source-docs.test.ts` | New repo copy resume finish source docs.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-copy-resume-finish-source-repo.test.ts` | New repo copy resume finish source repo.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-copy-resume-hook.test.ts` | New repo copy resume hook.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-copy-resume-reconcile.test.ts` | New repo copy resume reconcile.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-copy-resume.test.ts` | New repo copy resume.test — skill | `source-of-truth` | Direct; extend as above | — |
| `.claude/skills/new-repo/scripts/new-repo-copy-set-aside-edited.test.ts` | New repo copy set aside edited.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-copy-set-aside-finish-shell.test.ts` | New repo copy set aside finish shell.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-copy-set-aside-finish.test.ts` | New repo copy set aside finish.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-copy-set-aside-shell.test.ts` | New repo copy set aside shell.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-copy-set-aside.test.ts` | New repo copy set aside.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-copy-tag.test.ts` | New repo copy tag.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-copy.test.ts` | New repo copy.test — skill | `source-of-truth` | Direct; extend as above | — |
| `.claude/skills/new-repo/scripts/new-repo-empty-project.test.ts` | New repo empty project.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-page.test.ts` | New repo page.test — skill | `source-of-truth` | Direct; extend as above | — |
| `.claude/skills/new-repo/scripts/new-repo-part-way.test.ts` | New repo part way.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-rerun.test.ts` | New repo rerun.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-resume-end-state.test.ts` | New repo resume end state.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-resume-finish-clone.test.ts` | New repo resume finish clone.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-resume-finish-commit.test.ts` | New repo resume finish commit.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-resume-finish-init.test.ts` | New repo resume finish init.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-resume-finish-project.test.ts` | New repo resume finish project.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-resume-finish-push.test.ts` | New repo resume finish push.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-resume-finish-repo.test.ts` | New repo resume finish repo.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-resume-hook.test.ts` | New repo resume hook.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-resume-index.test.ts` | New repo resume index.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-resume-stops.test.ts` | New repo resume stops.test — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo-resume.test.ts` | New repo resume.test — skill | `source-of-truth` | Direct; extend as above | — |
| `.claude/skills/new-repo/scripts/new-repo-testkit.ts` | New repo testkit — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo.js` | New repo — skill | `source-of-truth` | Direct | — |
| `.claude/skills/new-repo/scripts/new-repo.test.ts` | New repo.test — skill | `source-of-truth` | Direct; extend as above | — |
| `.claude/skills/pick-next/SKILL.md` | Pick next — skill | `source-of-truth` | Direct | `scripts/pick-next.js` (the shortlist it wraps) · `docs/agents/issue-tracker.md` (the frontier rules it inherits) · `references/measured-figures.md` (the figures its steps cite) |
| `.claude/skills/pick-next/references/measured-figures.md` | Measured figures — skill | `source-of-truth` | Direct — a re-measurement supersedes the paragraph it lands in, condition and all; never quote a figure without it | `scripts/pick-next.js` · `scripts/measure-bundle-cost.js` (mantahostels#1094's measurement — the two the figures are read off) |
| `.claude/skills/pressure-test/SKILL.md` | Pressure test — skill | `source-of-truth` | Direct | `.agents/skills/writing-for-agents/SKILL.md` (the prose levers) · `CLAUDE.md` (§Subagent dispatch: the stall fallback) · `docs/practice/llm-evaluation.md` (§Plain baseline: step 7's evidence) |
| `.claude/skills/prototype` | Prototype — skill | `source-of-truth` | Vendored | `mantahostels:docs/inspiration/catalogue.json` (`UI.md` §2 reads the surface's group before drafting variants) |
| `.claude/skills/rescue-sessions/SKILL.md` | Rescue sessions — skill | `source-of-truth` | Direct | `scripts/rescue-sessions.js` (the engine it drives — list, snapshot, stop, probe, takeover) · `scripts/dispatch-sessions.js` (how the successor sessions are launched) |
| `.claude/skills/rescue-sessions/references/RESUMPTION.md` | RESUMPTION.md — skill | `source-of-truth` | Direct | — |
| `.claude/skills/research` | Research — skill | `source-of-truth` | Vendored | — |
| `.claude/skills/retire-to-roadmap/SKILL.md` | Retire to roadmap — skill | `source-of-truth` | Direct | `roadmap-edit/SKILL.md` (the loop it defers to) |
| `.claude/skills/retro` | Retro — skill | `source-of-truth` | Vendored | — |
| `.claude/skills/retro-sweep/SKILL.md` | Retro sweep — skill | `source-of-truth` | Direct | `.agents/skills/retro/SKILL.md` (the per-session retro it wraps) · `scripts/pick-retro-sessions.js` (the picker) · `scripts/retro-transcript.js` (the log reducer) · #948 (the spec it carries out) |
| `.claude/skills/retro-sweep/brief.md` | The per-session subagent brief retro-sweep fills and dispatches: retro as written, this machine's substitutions, the coverage pass and the artefact order. | `source-of-truth` | Direct | `.claude/skills/retro-sweep/SKILL.md` (§4: which fills it) |
| `.claude/skills/roadmap-edit/FIELDS.md` | FIELDS.md — skill | `source-of-truth` | Direct | `scripts/templates/adopter/reference-roadmap.html` (the shape it describes) |
| `.claude/skills/roadmap-edit/SKILL.md` | Roadmap edit — skill | `source-of-truth` | Direct | `FIELDS.md` (the schema it defers to) |
| `.claude/skills/roadmap-edit/scripts/gen-roadmap-digest.js` | Gen roadmap digest — skill | `source-of-truth` | Direct | — |
| `.claude/skills/roadmap-edit/scripts/gen-roadmap-digest.test.ts` | Gen roadmap digest.test — skill | `source-of-truth` | Direct; extend as above | `gen-roadmap-digest.js` · `.claude/skills/roadmap-edit/scripts/roadmap-fixture.ts` (the fake roadmaps it runs against) |
| `.claude/skills/roadmap-edit/scripts/roadmap-fixture.ts` | Roadmap fixture — skill | `source-of-truth` | Direct; mirror any change to the HTML's `ITEMS`/`AREAS`/`PHASES` shape | — |
| `.claude/skills/roadmap-edit/scripts/validate.js` | Validate — skill | `source-of-truth` | Direct | — |
| `.claude/skills/roadmap-edit/scripts/validate.test.ts` | Validate.test — skill | `source-of-truth` | Direct; extend when a new failure mode is found | `validate.js` · `.claude/skills/roadmap-edit/scripts/roadmap-fixture.ts` (the fake roadmaps it runs against) |
| `.claude/skills/setup-matt-pocock-skills` | Setup matt pocock skills — skill | `source-of-truth` | Vendored | — |
| `.claude/skills/tdd` | Tdd — skill | `source-of-truth` | Vendored | — |
| `.claude/skills/teach` | Teach — skill | `source-of-truth` | Vendored | — |
| `.claude/skills/to-questionnaire` | To questionnaire — skill | `source-of-truth` | Vendored | — |
| `.claude/skills/to-spec` | To spec — skill | `source-of-truth` | Vendored | — |
| `.claude/skills/to-tickets` | To tickets — skill | `source-of-truth` | Vendored | — |
| `.claude/skills/triage` | Triage — skill | `source-of-truth` | Vendored | — |
| `.claude/skills/wait-what/SKILL.md` | Wait what — skill | `source-of-truth` | Direct. **De-vendored at mantahostels#1502**: the body is repo-owned now, so a pack refresh must not re-link it. **The upstream copy is gone (mantahostels#1757)**: `.agents/skills/wait-what/` and its `skills-lock.json` entry were both deleted, the entry being what a pack refresh would have re-fetched from | `.claude/output-styles/core-voice.md` (§Comprehension: the no-bare-references rule it enforces on demand) |
| `.claude/skills/wayfinder` | Wayfinder — skill | `source-of-truth` | Vendored | — |
| `.claude/skills/wfc-delivery/*` | The delivery mod (#849, #854, #856): a thin loop that appends a report this session's own start produced, or a sweep verdict that changed mid-session, into the live session; README states the tested version, the floor and the off-switch | `source-of-truth` | Direct | `scripts/deliver-to-session.js` (the script it runs each changed tick) |
| `.claude/skills/wfc-liveness/*` | The liveness mod (#863, #865, #866): names a stalled subagent in the status line as a fact and lists every subagent in a pane on /liveness; README states the tested version, the floor, how to open the pane and the off-switch | `source-of-truth` | Direct | — |
| `.claude/skills/writing-for-agents` | Writing for agents — skill | `source-of-truth` | Vendored | — |
| `.claude/workflow-core.doc-map.md` | The doc-map method every adopter receives as a core-owned file: this repo's authority classes, §A and §B preambles, propagation pass and capture-and-placement §1–4 (#5294) | `derived` | `node scripts/generate-core-docs.js`, re-rendered from `docs/doc-map.md`. `--check` gates it in .husky/pre-commit. | — |
| `.claude/workflow-core.glossary.md` | The core glossary every adopter receives as a core-owned file: this repo's GLOSSARY.md under a CORE-OWNED header, cited by the shipped rules for a core term (#5294) | `derived` | `node scripts/generate-core-docs.js`, re-rendered from `GLOSSARY.md`. `--check` gates it in .husky/pre-commit. | — |
| `.claude/workflow-core.json` | The adopter's config — contract, modules, commands | `source-of-truth` | Direct | — |
| `docs/claude-user-settings.md` | Claude user settings | `derived` the JSON and file blocks only; the prose around them is edited directly, to describe the keys as the live file uses them (#358) and to hold the procedures the browser guard's refusals point to (#2041) | **Re-copy only** for the JSON and file blocks, from `~/.claude/settings.json` (every key but `model` and `modelSettings`, which the routing file sets), `~/.claude/statusline.sh` and `~/.claude/CLAUDE.md` (less its working-rule sections, held to `docs/working-contract.md`), and re-date it. Never edit a block here to change behaviour — edit the live file, then re-copy. No **CI** guard is possible — the source is outside the repo, so a runner could only skip. Guarded **locally** instead by `scripts/check-user-settings-drift.js` (semantic JSON compare, text compare for the file blocks; warn-only after every commit, hard via `npm run check:settings`; SKIPs where the source is absent) | `~/.claude/settings.json` (outside the repo) · `~/.claude/statusline.sh` (outside the repo) · `~/.claude/CLAUDE.md` (outside the repo) · `scripts/lib/model-routing.json` (the `model` and `modelSettings` keys the JSON block leaves out) |

### Agent-skill configuration

| Path | Role | Class | Update route | Consumes |
|---|---|---|---|---|
| `docs/agents/adopter-upgrade.md` | Adopter upgrade — agent guide | `source-of-truth` | Direct | — |
| `docs/agents/autonomy-ceiling.md` | Autonomy ceiling — agent guide | `source-of-truth` | Direct, and only on a founder ruling — the line is not an agent's to move | `CLAUDE.md` (§Conventions: the write-scope rule that bars R3, and the *driven session* the definition serves) |
| `docs/agents/blind-dispatch.md` | Blind dispatch — agent guide | `source-of-truth` | Direct | — |
| `docs/agents/config-keys.md` | Config keys — adopter guide: what `.claude/workflow-core.json` keys mean where their type does not say | `source-of-truth` | Direct | — |
| `docs/agents/dependabot.md` | Dependabot — agent guide | `source-of-truth` | Direct | — |
| `docs/agents/domain.md` | Domain — agent guide | `source-of-truth` | Direct | — |
| `docs/agents/duet-dispatch.md` | The daily run that hands workflow-core build tickets to Claude Duet threads (#7891) | `source-of-truth` | Direct | — |
| `docs/agents/duet-thread-brief.md` | The brief every Duet thread follows; public, so it carries no ticket text (#7891) | `source-of-truth` | Direct | — |
| `docs/agents/guard-authoring.md` | Settled at mantahostels#1239, which refused a generator; surface 7, the fire-needles entry, added at mantahostels#1418 | `source-of-truth` | Direct | `scripts/hook-registrations.test.ts` (the wiring evidence it quotes) · `scripts/guard-fire-needles.json` (surface 7) · `scripts/check-guard-registry.js` (the gate on surface 8) · `docs/effort-guide.md` (a rule region outside the always-loaded pool) |
| `docs/agents/guard-registry.md` | The enforcement record of rules a guard prints at need, kept out of the always-loaded pool (#1942): each rule's marker, guard path and citations, in a guard-registry region `scripts/check-guard-registry.js` reads. A new guard's rule sentence lands here by default. | `source-of-truth` | Direct | `scripts/check-guard-registry.js` (the checker that reads its region) |
| `docs/agents/helper-surface.md` | Helper surface — agent guide | `source-of-truth` | Direct | `scripts/lib/resolve-core.js` (the resolver whose CI variable the workflow sets) · `scripts/lib/adopter-ci.js` (the workflow its CI section describes) |
| `docs/agents/issue-tracker.md` | Issue tracker — agent guide | `source-of-truth` | Direct | `its close, placement, claiming and labelling rules are backstopped by seven report-only checks, none of which may write to a tracked file` · `scripts/check-issue-card-drift.js` · `check-ticket-criteria.js` · `check-issue-citations.js` · `check-issue-orphans.js` · `check-issue-labels.js` · `check-stale-claims.js` · `check-clobbered-bodies.js` |
| `docs/agents/mutation-testing.md` | Mutation testing — agent guide | `source-of-truth` | Direct | `mantahostels:AGENTS.md` (§Supervision priors: the loop it qualifies) |
| `docs/agents/partial-commit.md` | Partial commit — agent guide | `source-of-truth` | Direct | `docs/agents/rules/commit-pathspec.txt` (the rule it extends) |
| `docs/agents/rules/*` | Only the HAND-WRITTEN files under `docs/agents/rules/` — `README.md`, and every fragment with no row of its own | `source-of-truth` | Direct, and ONLY for a file with no row of its own: a hand edit to a generated fragment is overwritten silently by `npm run gen:rule-fragments` (mantahostels#2586). However it is authored, a fragment reaches a session by one of two routes, or `scripts/check-guard-registry.js` FAILs. Printed: it lands alongside the accessor call in a wired emitter (a guard, a hook, a workflow, or a lib one of them reaches), or UNPRINTED-RULE. Session-fetched: `docs/agents/rules/manifest.json` lists it and a wired command index names it, or UNINDEXED-RULE (mantahostels#2496). A `rule:<id>` trigger naming no fragment FAILs on ORPHAN-TRIGGER, and a manifest id naming none on MANIFEST-ORPHAN. **Nothing asserts that a fragment keeps a trigger line** (mantahostels#2006), so never keep one believing a gate requires it | `mantahostels#1644` (the ticket that built the store) · `mantahostels#1641` (the spec relocating the guard-backed rules) · `scripts/lib/rule-text.js` · `scripts/lib/rule-text.sh` |
| `docs/agents/rules/card-close-route.txt` | Card close route — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/issue-tracker.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/citation-inferred-number.txt` | Citation inferred number — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/issue-tracker.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/citation-number-first.txt` | Citation number first — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/issue-tracker.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/close-outstanding-line.txt` | Close outstanding line — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/issue-tracker.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/close-outstanding-where.txt` | Close outstanding where — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored span in `docs/agents/issue-tracker.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/commit-closes-keyword.txt` | Commit closes keyword — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/issue-tracker.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/create-command-shape.txt` | Create command shape — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/triage-labels.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/decisions-search-first.txt` | Decisions search first — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/issue-tracker.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/dependency-edge-false-success.txt` | Dependency edge false success — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/issue-tracker.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/founder-acts.txt` | Founder acts — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored span in `docs/agents/triage-labels.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/founder-deliverable.txt` | Founder deliverable — agent rule: how a founder-facing item is filed at once, under which takes: label, and the takes:human body template ending in a Close-when line (#983, spec #958) | `source-of-truth` | Direct | `scripts/lib/issue-create-label.js` (the guard-issue-create-label core, which refuses a takes:human body without the Close-when line, printing this) · `scripts/file-issue.js` (prints this whenever it applies takes:human) · `scripts/guard-session-ceiling.js` (prints this in full on a ceiling band's first block, a pointer to it on every repeat) · `scripts/guard-inventory.js` (prints this under every refused founder inventory) |
| `docs/agents/rules/gate-basis-line.txt` | Gate basis line — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored span in `docs/agents/issue-tracker.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/gh-cli-limits.txt` | Gh cli limits — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/issue-tracker.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/hot-path-cost.txt` | Hot path cost — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/code-standards-base.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/install-scripts-first.txt` | Install scripts first — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored span in `docs/agents/dependabot.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/issue-body-raw-write.txt` | Issue body raw write — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/issue-tracker.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/issue-body-success-signal.txt` | Issue body success signal — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/issue-tracker.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/issue-claim-scope.txt` | Issue claim scope — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/issue-tracker.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/issue-created-assigned.txt` | Issue created assigned — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/issue-tracker.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/issue-parent-unplaced.txt` | Issue parent unplaced — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/issue-tracker.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/issue-title-card-id.txt` | Issue title card id — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/issue-tracker.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/job-dir-path-unresolved.txt` | Job dir path unresolved — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/issue-tracker.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/kind-label-vocabulary.txt` | Kind label vocabulary — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/triage-labels.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/manifest.json` | The rule store's index — every generated fragment, its id and the anchored region it came from | `generated-only` | `npm run gen:rule-fragments`, which re-derives it from the generator's own `TRIGGERS` table and each anchor's source path. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/no-command-opens-shape.txt` | No command opens shape — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored span in `docs/agents/triage-labels.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/repo-file-act.txt` | Repo file act — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored span in `docs/agents/triage-labels.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/research-artefact-scratch.txt` | Research artefact scratch — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/issue-tracker.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/roadmap-gating.txt` | Roadmap gating — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/issue-tracker.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/spec-only-contract.txt` | Spec only contract — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/issue-tracker.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/takes-label-nuances.txt` | Takes label nuances — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/triage-labels.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/takes-value-vocabulary.txt` | Takes value vocabulary — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/triage-labels.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/test-reads-visible.txt` | Test reads visible — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/code-standards-base.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/test-run-cost.txt` | Test run cost — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/code-standards-base.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/test-time-seam.txt` | Test time seam — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/code-standards-base.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/ticket-criteria-unticked.txt` | Ticket criteria unticked — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/issue-tracker.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/ts-module-load.txt` | Ts module load — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/code-standards-base.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/waiting-external-vocabulary.txt` | Waiting external vocabulary — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/triage-labels.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/rules/wayfinder-ops-shapes.txt` | Wayfinder ops shapes — agent rule | `generated-only` | `npm run gen:rule-fragments`, re-rendered from the anchored region in `docs/agents/issue-tracker.md`. `--check` gates it in .husky/pre-commit. | — |
| `docs/agents/tool-output.md` | Tool output — agent guide | `source-of-truth` | Direct | `scripts/lib/wide-read.js` (the warn-only guard it registers) · `scripts/lib/echo-call.js` (the sibling PreToolUse Bash\|Read guard it registers, mantahostels#2615) · `docs/agents/guard-authoring.md` (the surfaces a guard satisfies) · `scripts/lib/image-budget.js` (the PostToolUse Read core it registers, #1784) |
| `docs/agents/tracker-fields.md` | Tracker fields — agent guide | `source-of-truth` | Direct; add a row whenever a skill starts writing a new field, and name the consumer | `docs/agents/issue-tracker.md` (the rule, which points here) |
| `docs/agents/triage-labels.md` | Triage labels — agent guide | `source-of-truth` | Direct | — |
| `docs/agents/verification.md` | Verification — agent guide | `source-of-truth` | Direct | `mutation-testing.md` (the craft its tested-guarantee branch reaches) |

### Non-prose

| Path | Role | Class | Update route | Consumes |
|---|---|---|---|---|
| `docs/data/session-cost-table.json` | Per-session cost table the capped launch reads (#371, #372): mean and 41 quantiles of what a dispatched Opus 5.5 or Sonnet 5 session spends, subagents included, advisor not; the tail's mean remainder past the second-highest quantile; and the share of spend landed by each hour mark (#2925). The mean times points-per-dollar is the per-session bar figure; the quantiles and tail give a running session's expected remainder; the landed shares count only what lands before a bar resets. | `generated-only` | `node scripts/measure-session-cost.js --write`, re-derived from the dispatch ledger and every seat's transcripts; never hand-edited, never run at launch. | — |
| `docs/test-read-edges.json` | The read-graph vitest cannot see: a tracked file mapped to the test files reaching it through readFileSync rather than an import. `--changed` unions these in, so a doc change selects the tests asserting over it instead of the zero it selected at mantahostels#2031. | `generated-only` | `npm run gen:test-read-edges`, re-derived from the tracked test corpus; never hand-edited. The queue lander regenerates and commits it once per merged stack. | — |
| `hooks/hooks.json` | The plugin's hook manifest: self-plugin/hooks/hooks.json's hooks, less the self-plugin's marker writer, with every scripts/ path spelled through the plugin root, quoted in shell form and bare in exec form. What a --plugin-dir load of this repo registers; a release renders its own copy. | `generated-only` | `node scripts/generate-plugin-hooks.js`, re-derived from self-plugin/hooks/hooks.json; never hand-edited. `--check` gates it in .husky/pre-commit. | — |
| `hooks/register.ts` | The plugin's entry module: imports each shipped mod's register and calls it with on, so an adopter loads both mods from the install cache. hooks/hooks.json names it under modules; the core itself never enables the plugin. | `source-of-truth` | Edited directly. A new mod is one import and one call here, plus the tests that list each mod; npm run typecheck's fifth pass checks it. | — |
| `hooks/tsconfig.json` | Type-checks hooks/register.ts, with the liveness mod's copy of the engine's declarations and the liveness and delivery mods' state contracts. | `source-of-truth` | Edited directly; npm run typecheck runs it as its fifth pass. | — |
| `self-plugin/.claude-plugin/marketplace.json` | The wfc-self local marketplace: one plugin entry whose source is its own directory, so self-plugin/ loads in place as a plugin carrying only hooks/hooks.json. No plugin.json; this entry is the manifest. | `source-of-truth` | Edited directly. Each machine registers it once, by the setup step in docs/environment.md §13; never shipped to adopters. | — |
| `self-plugin/hooks/hooks.json` | The core's own hook registration: every hook workflow-core runs on itself, loaded in place as the wfc-self plugin at session start. .claude/settings.json keeps only the canary that refuses a session this did not load. | `source-of-truth` | Edited directly, an ordinary repo edit with no permission prompt; then re-render hooks/hooks.json with `node scripts/generate-plugin-hooks.js`, which also writes each PreToolUse hook's `onFailure`, `block` on exactly the deny-capable ones (#2670). check-registrations.js refuses a command registered here and in .claude/settings.json. | — |

### Evidence & data

| Path | Role | Class | Update route | Consumes |
|---|---|---|---|---|
| `.claude/rulings/anchors.jsonl` | The ruling-anchor sidecar: one JSON row per line or JSON value a ruling governs that cannot carry an inline `ruling:<id>` anchor — its `path`, its whitespace-collapsed `text` or a `pointer`, and its `ids`; `scripts/check-ruling-anchors.mts` holds the tied line or value to it at commit | `source-of-truth` | Direct, by the session placing a tie | — |
| `.claude/rulings/delegated.jsonl` | The tracked delegated-decision ids: one JSON row per minted id — its `id`, `issue`, decision `comment` URL, `governs` and any `supersedes`; `scripts/check-ruling-anchors.mts` resolves an anchor against it and the register at commit, and the mint reads it | `source-of-truth` | Appended by `scripts/record-delegated-decision.js` in the worktree and committed with the anchors; `scripts/backfill-delegated-ids.mts` gives an older anchor its row; never hand-edited | — |
| `.claude/rulings/keys.json` | The rulings register's key index: each entry's key and the line it sits on, so a writer skips a ruling already held | `source-of-truth` | Written beside `.claude/rulings/register.jsonl` by the same scripts; never hand-edited | — |
| `.claude/rulings/paid.jsonl` | The rulings register's paid ledger: one JSON line per round question a session paid (`ask <digest>`), and one per round answered on GitHub it paid in full, so `scripts/claim-issue.js` on any clone owes neither again; `check` names the check that raised the debt where `source` does not | `source-of-truth` | Appended by `scripts/record-ruling.mts`, committed by pathspec with the payment; never hand-edited | — |
| `.claude/rulings/register.jsonl` | The rulings register: one JSON line per binding founder ruling, an overturned one deleted and named by its successor; `scripts/rulings-review.mts` reads the in-force entries for the Spec axis | `source-of-truth` | Written by `scripts/record-ruling.mts`, committed by pathspec in that session, and cut to binding rulings by `scripts/cut-rulings-register.mts`; never hand-edited | — |
| `.claude/rulings/retired.json` | Each ticket's highest ruling-id number that has left the register, so `nextNumber` in `scripts/lib/rulings-write.mts` never mints one again | `source-of-truth` | Raised by every script that writes the register, seeded from its git history by `scripts/cut-rulings-register.mts retired`; never hand-edited | — |
| `docs/data/arch-scan-runs.jsonl` | One JSON line per architecture-scan event, oldest first (#1362, spec #1348): a seed line's since; a scan line's head, since, hot files, build ticket, candidate count and defects. Older rows of every mode stay as history. | `source-of-truth` | Appended by the architecture-scan run that produced it, committed by pathspec in that session | `scripts/report-arch-scan-due.js` (the counter that reads it) |
| `docs/data/claim-to-close-baseline-2026-12-01/labels.json` | The labels #6184 read for every base ticket (null where GitHub resolves none), which set each row's kind; a rerun of the base reads them and fetches nothing live. | `generated-only` | Trimmed from #6184's label cache by #6201; never hand-edited | — |
| `docs/data/claim-to-close-baseline-2026-12-01/windows.jsonl` | #6201's first claim-to-close base; `docs/data/claim-to-close-baseline-2026-12-02/windows.jsonl` replaces it as the base (#6233). | `generated-only` | `python3 -I scripts/claim_to_close.py --since 2026-11-17T00:00:00Z --until 2026-12-01T14:18:12Z --labels docs/data/claim-to-close-baseline-2026-12-01/labels.json --out <path>`, run from `scripts/claim_to_close.py` at f46d4e4fc, reproduces it byte for byte while the transcripts last (to about 22 Dec 2026); never edited | — |
| `docs/data/claim-to-close-baseline-2026-12-02/labels.json` | The labels every base ticket's tracker carries (null where GitHub resolves none), which set each row's kind; a rerun of the base reads them and fetches nothing live. | `generated-only` | Trimmed to the base's tickets by #6233; never hand-edited | — |
| `docs/data/claim-to-close-baseline-2026-12-02/windows.jsonl` | #6233's claim-to-close base; `docs/data/claim-to-close-baseline-2026-12-09/windows.jsonl` replaces it as the base (#7433). | `generated-only` | `python3 -I scripts/claim_to_close.py --since 2026-11-17T00:00:00Z --until 2026-12-01T14:18:12Z --labels docs/data/claim-to-close-baseline-2026-12-02/labels.json --out <path>`, run from `scripts/claim_to_close.py` at f4e38ab24, reproduces it byte for byte while the transcripts last (to about 22 Dec 2026); never edited | — |
| `docs/data/claim-to-close-baseline-2026-12-09/labels.json` | The labels every base ticket's tracker carries, which set each row's kind; a rerun of the base reads them and fetches nothing live. | `generated-only` | Trimmed to the base's tickets by #7433; never hand-edited | — |
| `docs/data/claim-to-close-baseline-2026-12-09/windows.jsonl` | #7433's claim-to-close base; `docs/data/claim-to-close-baseline-2026-12-11/windows.jsonl` replaces it as the base (#7563). | `generated-only` | `python3 -I scripts/claim_to_close.py --since 2026-11-17T00:00:00Z --until 2026-12-01T14:18:12Z --labels docs/data/claim-to-close-baseline-2026-12-09/labels.json --out <path>`, run from `scripts/claim_to_close.py` at a79bf0d33, reproduces it byte for byte while the transcripts last (to about 22 Dec 2026); never edited | — |
| `docs/data/claim-to-close-baseline-2026-12-11/labels.json` | The labels every base ticket's tracker carries, which set each row's kind; a rerun of the base reads them and fetches nothing live. | `generated-only` | Copied from `docs/data/claim-to-close-baseline-2026-12-09/labels.json` by #7563; never hand-edited | — |
| `docs/data/claim-to-close-baseline-2026-12-11/windows.jsonl` | #7563's claim-to-close base; `docs/data/claim-to-close-baseline-2026-12-11b/windows.jsonl` replaces it as the base (#7571). | `generated-only` | `python3 -I scripts/claim_to_close.py --since 2026-11-17T00:00:00Z --until 2026-12-01T14:18:12Z --labels docs/data/claim-to-close-baseline-2026-12-11/labels.json --out <path>`, run from `scripts/claim_to_close.py` at caf120380, reproduces it byte for byte while the transcripts last (to about 22 Dec 2026); never edited | — |
| `docs/data/claim-to-close-baseline-2026-12-11b/labels.json` | The labels every base ticket's tracker carries, which set each row's kind; a rerun of the base reads them and fetches nothing live. | `generated-only` | Copied from `docs/data/claim-to-close-baseline-2026-12-11/labels.json` by #7571; never hand-edited | — |
| `docs/data/claim-to-close-baseline-2026-12-11b/windows.jsonl` | #7571's claim-to-close base; `docs/data/claim-to-close-baseline-2026-12-11c/windows.jsonl` replaces it as the base (#6216). | `generated-only` | `python3 -I scripts/claim_to_close.py --since 2026-11-17T00:00:00Z --until 2026-12-01T14:18:12Z --labels docs/data/claim-to-close-baseline-2026-12-11b/labels.json --out <path>`, run from `scripts/claim_to_close.py` at b4bd932ad, reproduces it byte for byte while the transcripts last (to about 22 Dec 2026); never edited | — |
| `docs/data/claim-to-close-baseline-2026-12-11c/labels.json` | The labels every base ticket's tracker carries, which set each row's kind; a rerun of the base reads them and fetches nothing live. | `generated-only` | Copied from `docs/data/claim-to-close-baseline-2026-12-11b/labels.json` by #6216; never hand-edited | — |
| `docs/data/claim-to-close-baseline-2026-12-11c/windows.jsonl` | #6216's claim-to-close base: one row per closed ticket window on every seat, with each ticket's review-blocked minutes, counting only waits on a reviewer or on a watch of a review artefact. #6200's lever readings compare an after-window against it with `--compare`. | `generated-only` | `python3 -I scripts/claim_to_close.py --since 2026-11-17T00:00:00Z --until 2026-12-01T14:18:12Z --labels docs/data/claim-to-close-baseline-2026-12-11c/labels.json --out <path>`, run from `scripts/claim_to_close.py` at 741393b01, reproduces it byte for byte while the transcripts last (to about 22 Dec 2026); a rule change re-reads it into a new folder, never edits it | — |
| `docs/data/close-rounds-2026-10-09/answered-close-rounds.json` | #1091's close-round baseline: the 82 close rounds the founder answered from 27 Sep to 9 Oct 2026 (session, time, each close question's gap, bands and escape line), 26 of them followed by a separation prompt. The week-one reading compares against its 26-of-82. | `source-of-truth` | Direct | — |
| `docs/data/close-rounds-2026-10-09/separation-prompts.json` | #1091's separation-prompt baseline: the 31 founder messages from 27 Sep to 9 Oct 2026 telling a session to check or research more before he picks, each with its text, session and whether it is his stock prompt (23) or not (8). #1091's week-one reporter is to test its stock-prompt regex against it. | `source-of-truth` | Direct | — |
| `docs/data/concision-reader-wall-2026-12-01/base.csv` | #6230's base for #6231 (the concision-reader verifying reading): one row per concision fresh-reader dispatch launched 17 Nov to 1 Dec 2026, UTC — repo, launch timestamp and the subagent's wall seconds. A row is a `general-purpose` Haiku Agent dispatch whose prompt names a `tmp/concision-` artefact (#6197's class rule). | `source-of-truth` | Direct | — |
| `docs/data/cut-verify-base-2026-12-14/commit-calls.tsv` | #8099's pre-cut base (#8103): one row per commit-path call (commit-paths.js, git commit, land) in workflow-core and the three adopters, 16 Nov to 14 Dec 2026, with its wall, outcome, ticket, pin and the live working sessions. `scripts/measure_cut_verify.py compare 8099` reads its 7–13 Dec rows as the base of the standardised commit-path seconds per ticket (#8100 F9). | `generated-only` | `python3 -I scripts/measure_cut_verify.py calls --rows <#8100 scratch calls2 rows> --since 2026-11-16 --until 2026-12-15 --out <path>` froze it from #8100's transcript read; `calls --since --until` re-reads the same rows while the transcripts last (to about 21 Dec 2026); never edited | — |
| `docs/data/cut-verify-base-2026-12-14/stale-prose-episodes.jsonl` | #8098's pre-cut base (#8103): one row per STALE-PROSE refusal episode in `stale-prose-windows.jsonl`'s windows — the refusals before one landed commit — with its tool and wall seconds, fault count and whether a commit landed. | `generated-only` | Copied from #8100's transcript read by #8103; `python3 -I scripts/measure_cut_verify.py windows --since <claim> --until <end> ...` re-reads the same rows while the transcripts last (to about 21 Dec 2026); never edited | — |
| `docs/data/cut-verify-base-2026-12-14/stale-prose-windows.jsonl` | #8098's pre-cut base (#8103): one row per claim-to-close window in the four repos, claims 9 Nov to 15 Dec 2026, with its STALE-PROSE refusals, refusal episodes and their seconds, `--review` runs and landed commits. `scripts/measure_cut_verify.py compare 8098` reads its workflow-core W47–W50 rows as the base rate. | `generated-only` | Copied from #8100's transcript read by #8103; `python3 -I scripts/measure_cut_verify.py windows --since <claim> --until <end> ...` re-reads the same rows while the transcripts last (to about 21 Dec 2026); never edited | — |
| `docs/data/cuts.json` | The gates cut for speed under the loss budget (R7947-1), one object each: `id`, `ticket`, `cutAt`, `shadowLog` (the JSONL whose rows' `sha` the cut gate would have acted on; `~/` or repo-relative), `predictedPer100`, `adopterRows` (what the shadow log misses) and `restoredAt` once put back (#8064, #8136). measure-lapse-check.mts joins escapes to it. | `source-of-truth` | A cut's own ticket adds its entry in the commit that cuts the gate; the put-back sets `restoredAt` | — |
| `docs/data/fix-or-file-labels-2026-11-28/fresh.jsonl` | #5833's fresh sample: 2,500 end-of-turn replies, one per transcript, from 35 days of seven repos' transcripts, seed 5833. pA scores #5814's question and pB #5833's sharper one, both on jev. `drawn` names each candidate whose random 60 fires took the row; of those 106 rows, 105 are blind-judged and one was left undecidable. No row carries text; the score script fills it in memory from the local transcript its hash matches. | `source-of-truth` | Direct | — |
| `docs/data/fix-or-file-labels-2026-11-28/labels.jsonl` | #5827's labelled set for the fix-or-file classifier: 48 replies that name a problem and leave it unfixed and unrecorded, 48 that do not, from #5814's look-back. Rows from private repos keep their label, transcript and text hash but no text. `p` is the measuring run's score; `node scripts/score-fix-or-file.js --recorded` reports from it; without the flag the script re-scores every row, filling a private row's text in memory from the local transcript its hash matches. | `source-of-truth` | Direct | — |
| `docs/data/fix-or-file-labels-2026-11-28/natural.jsonl` | #5827's natural sample: 133 random end-of-turn replies from 14 days of five repos' transcripts, each with the measuring run's score `p`. Hand-judged: 19 of the 20 fires at 0.5, and three non-fires within 0.04 of it; the rest are unjudged. It gives the classifier's effective false-positive rate in use. #5833 added `pB`, `pC` and `pD`, its sharper question's scores on jev, Haiku and Sonnet; `drawn`, as in `fresh.jsonl`; and `blindLabel`, its blind judge on two fires #5827 left unjudged. Private-repo rows carry no text. | `source-of-truth` | Direct | — |
| `docs/data/issue-title-search-2026-09-27/queries.json` | #500's similar-title sample: the 30 query titles, each with its known overlap and the issues the measured ranking showed, which `scripts/lib/file-issue-core.test.ts` asserts `file-issue --check` reproduces. | `source-of-truth` | Direct | — |
| `docs/data/issue-title-search-2026-09-27/titles.json` | #500's similar-title sample: the 520 issue titles and their states, the frequencies and candidates `scripts/lib/file-issue-core.test.ts` re-runs `file-issue --check` against, holding the threshold 6 and the top-3 cut in `scripts/lib/similar-titles.js`. | `source-of-truth` | Direct | — |
| `docs/data/lapse-check.jsonl` | One JSON line per weekly lapse check, oldest first (#8064, ruled at #7952): the 4-week window, closed tickets, filter candidates and their verdicts, escapes per 100 against the baseline and budget the newest seed or quarter line of `docs/data/machinery-rescore.jsonl` sets, founder-reaching count, each escape's traced cuts and the put-back readings. The morning review reads the newest line; the next run carries its verdicts forward. | `source-of-truth` | `node scripts/measure-lapse-check.mts --classified <file> --write`, run by retro-sweep §6c and committed with its run line | — |
| `docs/data/lost-deny-census-2026-09-05/rates.md` | The lost-deny census's true deny rate per deny-capable guard, 5 Sep 2026 (mantahostels#3261): the table `scripts/lib/guard-deny-rates.js`'s RATES copies, kept so its test can diff the copy. | `source-of-truth` | Replaced whole when the census is re-run | `scripts/lib/guard-deny-rates.test.ts` (the test that reads it) |
| `docs/data/machinery-rescore.jsonl` | One JSON line per machinery re-score, oldest first (#8065, ruled at #7948): a seed line, then a quarter line per quarterly run with the re-set lapse baseline and loss budget and each unit's verdict and route, and a unit line per one-unit re-score. measure-lapse-check.mts reads its newest seed or quarter line for the baseline and budget; the due reporter reads its seed line's date. | `source-of-truth` | `node scripts/rescore-machinery.mts --write --issue <n>`, run by machinery-rescore §5 and committed in that session | — |
| `docs/data/machinery-units.json` | The machinery units the quarterly re-score judges (#8065), one object each: id, name, the ticket that scored it, scoring, stated seconds per ticket and true catches per 100 tickets, severity, the binding rulings it enforces, its ruled verdict, the open ticket it is pending on, and a new unit's review date and success test. Seeded from #7955's cut list. | `source-of-truth` | machinery-rescore §1 adds units, clears pending, sets a landed cut's verdict and drops a unit removed at sunset | — |
| `docs/data/outcome-signatures.jsonl` | One JSON line per fault signature declared at filing, oldest first (#4796). | `source-of-truth` | Appended by scripts/file-issue.js --fault-signature, and by retro-sweep's late-signature backstop and its restore of a lost line; `log-late-signature.js --resign` rewrites a line in place where its fix reworded the text it matched (#7812); committed by the filing session. Each line's ticket carries the `fault-signature` label and the line in its `## Fault signature` body section (#4861). | — |
| `docs/data/retro-runs.jsonl` | One JSON line per retro-sweep run, oldest first: mode, week, each pick with its signals, class counts and token cost, the low-value findings recorded unfiled (#964, spec #948; #4796). The weekly due reporter reads the newest weekly line's date; measure-outcome-review.js and measure-ticket-mix.js read the prior lines; the fourth weekly line triggers the flip check. | `source-of-truth` | Appended by the retro-sweep run that produced it, committed by pathspec in that session | `.claude/skills/retro-sweep/SKILL.md` (§7: which writes it) |
| `docs/data/round-check-reading-2026-11-02/classes.json` | #3978's classes for the round-check reading's 83 listed replies, keyed `<session>@<reply time>`, as the founder ruled on them; `scripts/report-round-check-reading.js` starts every reading from them, `--classes` winning. | `source-of-truth` | Direct | — |
| `docs/data/round-sendbacks-2026-10-14/rounds.json` | #1691's baseline for the under-researched-round refusal: #1682's 851 hand-classed round–reply pairs from 30 Sep to 14 Oct 2026, text-free, each with its tool calls since the founder's previous message. | `source-of-truth` | Direct | — |
| `docs/data/session-memory-2026-09-21/procs.csv.gz` | #333's session-memory sample — recompute with `python3 scripts/sample_session_memory.py analyse docs/data/session-memory-2026-09-21` | `source-of-truth` | Direct | — |
| `docs/data/session-memory-2026-09-21/samples.csv.gz` | #333's session-memory sample — recompute with `python3 scripts/sample_session_memory.py analyse docs/data/session-memory-2026-09-21` | `source-of-truth` | Direct | — |
| `docs/data/session-memory-2026-09-21/sessions.csv.gz` | #333's session-memory sample — recompute with `python3 scripts/sample_session_memory.py analyse docs/data/session-memory-2026-09-21` | `source-of-truth` | Direct | — |
| `docs/data/session-memory-2026-11-29/w1/procs.csv.gz` | #5950's session-memory sample, its own session left out — recompute with `python3 scripts/sample_session_memory.py analyse docs/data/session-memory-2026-11-29/w1` | `source-of-truth` | Direct | — |
| `docs/data/session-memory-2026-11-29/w1/samples.csv.gz` | #5950's session-memory sample, its own session left out — recompute with `python3 scripts/sample_session_memory.py analyse docs/data/session-memory-2026-11-29/w1` | `source-of-truth` | Direct | — |
| `docs/data/session-memory-2026-11-29/w1/sessions.csv.gz` | #5950's session-memory sample, its own session left out — recompute with `python3 scripts/sample_session_memory.py analyse docs/data/session-memory-2026-11-29/w1` | `source-of-truth` | Direct | — |
| `docs/data/session-memory-2026-11-29/w2/procs.csv.gz` | #5962's session-memory sample, its own session left out — recompute with `python3 scripts/sample_session_memory.py analyse docs/data/session-memory-2026-11-29/w2` | `source-of-truth` | Direct | — |
| `docs/data/session-memory-2026-11-29/w2/samples.csv.gz` | #5962's session-memory sample, its own session left out — recompute with `python3 scripts/sample_session_memory.py analyse docs/data/session-memory-2026-11-29/w2` | `source-of-truth` | Direct | — |
| `docs/data/session-memory-2026-11-29/w2/sessions.csv.gz` | #5962's session-memory sample, its own session left out — recompute with `python3 scripts/sample_session_memory.py analyse docs/data/session-memory-2026-11-29/w2` | `source-of-truth` | Direct | — |
| `docs/data/suite-file-timings-2026-10-24.csv` | The guard port programme's baseline suite timings (#2733, #2783): per-file seconds of one full suite run in 4 shards, read before and after the programme by `node scripts/suite-timings.js shares`. | `source-of-truth` | Never edited; a re-measure lands its own dated file | — |
| `docs/data/test-loss-baseline-2026-10-24/daily.csv` | #2821's test-loss base (#2823): per UTC day 10-19 Oct 2026, WFC main sessions' blocked and active hours and their share (median 19.9%). | `generated-only` | `python3 -I scripts/measure-test-loss/report.py --start 2026-10-10T04:10:00Z --end 2026-10-20T00:00:00Z --csv <path>`; never hand-edited, a re-measure lands its own dated file | — |
| `docs/data/ticket-kinds.json` | The kept list of ticket kinds the on-demand ticket-mix step assigns titles to (#4796). scripts/measure-ticket-mix.js reads it. | `source-of-truth` | Appended by retro-sweep's ticket-mix step, a new kind in the same commit as its run line. | — |

## Section B — load-bearing figure registry

Every entry: **Owner** (the one document allowed to change it) · **Inputs** (what it is derived from — change one and the figure is re-derived) · **Restated in** (every file carrying it) · **Supersedes** (the value it replaced, so a stale copy is recognisable on sight) · **Settled at** (the ticket that decided it). `Settled at` is never merely absent: `**Settled at #<n>**`, or `**Settled at:** none — <why>` where nothing decided it (assertion 10).

**An entry is a map, not a record.** It carries the live value, what a reader does with it, and what invalidates it. Derivation, measurement narrative, build history and prose another file owns go to the settling ticket. Enacted statutory text quoted as the operative test a claim turns on *is* the claim, and stays (mantahostels#1935).

- **What earns an entry: a load-bearing fact about the project's world** — product, business, catalogue, the law binding it. **A ruling about the repo's own machinery earns none**: it goes to its owner document, or to the settling ticket where that owner is always-loaded. **Ties default to no** (mantahostels#1728): unable to tell which subject a fact is, write no entry and record it on the issue you are working.
- **The write is not unilateral** (mantahostels#1728). Record the fact on the issue you are working and report that you did; it enters §B when the founder confirms it belongs.
- **The confirmation is written down before the entry is** (mantahostels#2884, mantahostels#3225). Post it on the settling issue first: that GitHub comment carries his words verbatim, or the bare option letter where he answered a lettered round, never a paraphrase of what he meant. The commit adding a `### B<n>` id absent from HEAD adds a row to `docs/doc-map-admissions.json` — settling issue, what he confirmed (the option letter, or his intent in one line; his words stay in the comment), that comment's permalink — or assertion 29 FAILs it. The checker reads the row's shape offline and never fetches the URL. A cap split is not an admission: its row carries `capSplit` and the id it came from.
- **The writer verifies; the handover does not.** An entry is written only by a session that has re-derived the value against the files and searched **closed** tracker issues for prior rulings on it. Re-read every entry a drafted entry cites at pasting time, not drafting time (mantahostels#767). <!-- citation-exempt: #805 -->

**An entry carries at most 300 words of prose** (mantahostels#891) — the entry minus its skeleton bullets (`Owner`, `Inputs`, `Restated in`, `Supersedes`, `Settled at`). Over cap, cut or split; split only where the figures differ in provenance. A new entry over cap is refused at the commit that adds it (assertion 14).

**The cap binds on touch:** a session editing an over-cap entry brings it under 300 in that same edit, and the currency of a cut is surplus wording, never a claim (mantahostels#1935). An entry that cannot reach 300 without dropping a claim stays over cap and says so in a top-level bullet of exactly this shape — the ticket that ruled it over cap in the parentheses, no date and no count:

```
- **Over cap by ruling (#<n>):** every claim here is load-bearing — never cut one to reach 300; read the count from `overCapEntries()`.
```

**A marked entry may not grow** (mantahostels#2050): pay for an addition by cutting surplus wording in the same entry, and where it holds none the addition stands. `check-doc-map.js` FAILs a marker on an entry now at or under the cap (assertion 21), and WARNs on a marked entry that grew (assertion 22), a line reaching for the marker's shape and missing it (assertion 23), and a marker dropped while its entry is still over cap (assertion 24). **An entry carrying no marker is one nobody has touched** — its silence asserts nothing about whether its claims are cuttable.

**An id is never reused or renumbered.** Take one from `node scripts/session-arbiter.js alloc-entry docs/doc-map.md`, which allocates it and claims the append slot in one step (mantahostels#970); a duplicate is uncorrectable once written (assertion 6). A commit removing an entry raises `highWaterMark` in `docs/doc-map-high-water.json` to its id where the mark is lower, and a new id sits above the mark (assertions 12 and 13); the issue removing it says where its substance went.

**A claim on this file is one region** — one `### B<n>` entry, §Capture and placement §5's shed ledger, or one top-level section. `node scripts/session-arbiter.js release docs/doc-map.md` drops every region you hold.

**Anchor a scripted edit inside its entry.** §B's bullets repeat verbatim across entries, so a replacement anchored on one can edit the wrong entry and commit green (mantahostels#641). Find the `### B<n>` heading, search only below it, assert one hit, then `grep -n` the new string and confirm the nearest `### B` above it is the entry you meant. No checker catches a miss.

**The machine-parsed lists live in data files keyed by `B<n>`, not in the entry** (mantahostels#590): restatement paths in `docs/doc-map-restatements.json`, retired phrases and their legitimate-hits allowlist in `docs/doc-map-retired-vocabulary.json`, superseded values and their allowlist in `docs/doc-map-superseded.json`. The entry keeps a pointer bullet in one of three forms; assertion 11 FAILs any other shape, and a count disagreeing with its key:

```
- **Restated in:** <n> paths, in `docs/doc-map-restatements.json`.
- **Restated in:** none — <one clause saying why>.
- **Supersedes:** see `docs/doc-map-superseded.json`.
```

Either `Restated in` form may end with the warning sign, then `**Restated-in is known incomplete**.` A date, where the marker names specific outstanding work, goes in the sidecar's `knownIncomplete`, never in the bullet.

- **A locator pins a sentence by its `§` section, a verbatim `"quoted phrase"`, or both — never a line number**, which drifts on every edit above it (mantahostels#3151). Assertion 27 FAILs an `L<n>` token or a `<file>:<n>` citation in a `locator`, `gloss`, `note` or entry prose; assertion 28 FAILs a quoted phrase the file no longer holds byte for byte. A restatement inside a roadmap card is the path `docs/reference-roadmap.html` with the bare card id as its `locator`, one path object per card. Which part of a file holds the copy is that path's `gloss`; prose about the entry as a whole is the entry-level `note`.
- **A restatement in §A is a path on `docs/doc-map-classes.json`**, one path object per key, its `locator` naming the field (`role`, `route`, `consumes`, `classQualifier`) and the key (mantahostels#2461). <!-- citation-exempt: #805 -->
- **A claim entry carries no number, so it carries a retired vocabulary** — the phrases a stale copy will use, the claim's own words appearing nowhere in its dependents — with the hits that are legitimate and a `Replacement:` line stating the surviving wording or naming its owner (mantahostels#204). Each phrase is stored as its `stem` beside the `literal` it retires; stems widen the match. In JSON, `\b` is a backspace: a word boundary is written `\\b`.
- **A claim entry is created when the claim is settled, not when it is applied**, marked known-incomplete for the propagating session to complete (mantahostels#26).
- **A superseded entry's needle is the whole phrase a value is named by, never the bare number** (mantahostels#2444), and a value no distinctive literal carries is listed `scanned: false`. A permanently-correct hit goes on the entry's allowlist, anchored by content and scoped to its needle: `{ "anchor": "…", "needle": "~22%" }`.
- **Writing about the warning sign raises one**: `scripts/check-doc-map-markers.js` reads the sign followed by a space and a word as a marker wherever it appears, so write it hyphenated or say "the sign". A date the marker states rather than confirms is tagged `(standing)`, and nothing ages it (mantahostels#1357).

None registered.

## Section C — question routes

### C1 · How do I start a new repo from workflow-core?
- **Read:** `docs/new-repo.md`.

### C2 · How do I start a session by hand?
- **Run:** `scripts/start-session.sh [<session-name>] [<claude args>...]` from inside the repo; its header gives the plan and exit codes.

### C3 · What does an adopter get, write itself, or lack?
- **Read:** `docs/adopter-boundary.md`.

### C4 · What does a key in `.claude/workflow-core.json` mean, and what happens where it is absent or wrong?
- **Read:** `docs/agents/config-keys.md`, then `KNOWN_KEYS` in `scripts/lib/workflow-core-config.js` for the full key list.

## The propagation pass

Run this whenever a settled, load-bearing fact has to reach the corpus (mantahostels#25). <!-- citation-exempt: #805 -->

**Not a skill, and not an aid.** Proposing a `doc-sync` skill (mantahostels#168) or a tool that identifies the affected documents for you (mantahostels#169 — no aid that reads §B can fix §B being wrong) reopens two settled rulings.

### 0. The door test — is the fact pinned? (mantahostels#168)

A session **never discovers mid-flight that it has to settle something**.

- **Pinned** — value final, basis checked against the files, every prior ruling found → run the pass, whatever its reach.
- **Not pinned** → hand back to `/wayfinder`.
- **Pinned but too large for one context** → `/to-tickets`, batched by blast radius. Never `/wayfinder`: there is nothing to decide.

**Which route applies is a judgement, and no count decides it** (mantahostels#218).

A session that finds its input wrong mid-pass stops and hands back. The **one exception is mechanical recomputation** — inputs unchanged and agreed, one answer, no choice. The moment a choice appears (which of two bases is right, whether a superseded figure should have moved at all, what a claim now means), it hands back. Post the recomputation on the settling ticket, which the entry cites.

### Scope (mantahostels#27)

Section A's register **plus the generator behind every `derived` entry**.

**Out:** vendored skill bodies under `.agents/skills/` — local edits are lost on re-vendor.

### 1. Walk §B to fixpoint

Identify the entries the fact touches — including entries whose **inputs** it changes, not only those quoting it. For each, walk **owner → inputs → restated-in**, in that order: update the owner first, because a consumer edited before its owner is a fork.

**The owner leg is a full read of the owner document, every pass** — not the section the entry's citation points at, and not only the paths `Restated in` names (mantahostels#2736). A stale copy found inside the owner is corrected in the same pass, by step 3's route for its class.

**Re-derive dependent figures rather than substituting strings** — a figure computed from another carries no textual link to it. Record the supersession in the entry, so the old value stays recognisable on sight.

Then re-run over the entries that round changed, until a round adds none.

### 2. Search, keyed to the figures the previous round newly implicated

Registry walk and search have complementary blind spots, so run both (mantahostels#87, mantahostels#171).

- **Literal leg.** Grep the figure and every value it supersedes. **For an entry with no number, grep its retired vocabulary, not the claim.** Check each hit against that entry's legitimate-hits list before touching it. Grep the **stem**, not the phrase: a writer paraphrases.
- **Residue leg.** Read for the claim as *stated*, not as worded.
- **Cost ceiling:** a round searches only the figures the previous round newly pulled in. A figure already searched is not searched again.

### 3. Dismiss §A group-wise, by subsection and class

Every group gets an explicit touch/no-touch verdict **with a stated reason** — "all vendored-skill symlinks, no business content, no-touch" is one line. "Does this file mention X" is step 2's question, not this one's.

| Class | Pass behaviour |
|---|---|
| `derived` | Edit the generator named in §A's update route, then regenerate. Never hand-edit the artefact |
| `generated-only` | Never a hand edit — through the skill §A's route names, and for the operating manual, below |
| `free-edit` / `source-of-truth` | Direct edit; bump the version where §A's route says so |
| `source-of-truth` via `roadmap-edit` (the roadmap HTML, where the `roadmap` module is on) | Invoke the skill in-session |
| `binary-asset` | Carries no claims — never a target |

**The operating manual, where the repo has one, is never ignored and never hand-edited.** Check `manual-sync`'s targeted-correction rules (`.claude/skills/manual-sync/SKILL.md`): a cited source, no edit to §8 (Current), and no narrowed confidence band. All pass → run targeted-correction mode in-session; the §B entry is the cited source. Any fails → file a GitHub issue citing the entry, labelled `takes:implement`: an `/implement` session lands it by running `manual-sync` in full.

### 4. Write back into §B — mandatory, before the pass closes

Any restatement the search leg found that §B did not list is added to the entry. **A coverage table reporting found-but-unlisted restatements with no §B edit in the same commit is a failed pass.**

### 5. One adversarial subagent, accusing in both directions

It never edits; it accuses. It names **un-made edits *and* edits that reached past the fact** — over-reach counts against the result.

**It may reopen the loop exactly once. A second reopen is a handback, not a third round** — the work goes back to `/wayfinder` or `/to-tickets`.

### 6. Audit trail

- A **coverage table** — one row per §B entry with a touch/no-touch verdict and reason; one row per §A group dismissed by class; the write-back list.
- **The adversary's accusations in full, including the ones the pass rejected and why.**

A sealed expected-hits list is **not** a per-pass requirement: it tests the mechanism rather than the run, it would make the founder the bottleneck on every document update, and it cannot cover a fact whose blast radius is not yet known.

## Capture and placement — where a settled fact goes

A durable fact has **two properties, bought separately** — durability (a versioned repo home) and retrieval (whatever makes a session read it at the moment it matters).

### 1. File it in the same session — there is no holding step (mantahostels#2748)

The fact goes straight into the document steps 2 and 3 select, written by the session that settles it.

The test for writing anything at all is **whether a future session would act differently for knowing it**.

**Where the destination is the ticket itself** — the fact's subject is the repo's own machinery and its owner document is always-loaded, so `CLAUDE.md` §Ground truth sends it to the settling ticket — the record is a comment on the issue you are working, opening with the marker line and stating the fact in plain prose:

```
**Captured fact:** <the fact, in plain prose>
```

Nothing else — no type, no frontmatter, no `Why:` / `How to apply:` pair. That comment **is** the filing, so the session marks it consumed in the same breath — `node scripts/capture-drain.js mark <comment-id>`, which owns the reaction's spelling. **Unenforced** (mantahostels#2748): `scripts/check-capture-drain.js`'s age line on `npm run status` is the only thing that catches a miss.

**Every other fact goes to a document, and there is no third place.** No existing document owns it → create one under step 2, with its trigger line. No ticket open to comment on → open the issue the fact belongs to rather than leaving it in a comment nobody will route.

A **load-bearing** fact about the project's world keeps its own route, `CLAUDE.md` §Ground truth's §B rule.

**Check the destination for an existing statement of the fact as you file it** (mantahostels#637).

**The drain is the residue loop, not the routing loop** (`.claude/skills/capture-drain/SKILL.md`): it finds captures that escaped this rule by their marker and routes each under steps 2 and 3.

### 2. The body goes to the document that owns its subject (mantahostels#639)

Existing documents first. A **new** document is allowed where no existing one owns a coherent cluster — but only ever created together with its trigger line, never on its own.

### 3. Retrieval is bought separately, by the cheapest trigger that reaches the sessions that need it (mantahostels#639)

**Run the placement test in order; the destinations below are what it selects among** (mantahostels#1720). **Letters are frozen** — cited by letter across the repo — so a destination is added as a new letter, never renumbered (mantahostels#1245). <!-- citation-exempt: #803 -->

**Step 1 — is it a rule?** A rule constrains an action a session might otherwise take wrongly. A value to look up is not: that is (d).

**Step 2 — name the trigger.** The *nearest* observable event preceding the decision the rule binds — a tool call, or class of calls, expressible as a hook matcher plus a command test (mantahostels#3421). **Session start or prompt time — routes (a), (b), (c) — satisfies this step only where it is that nearest event**, as for a rule binding before the first tool call (mantahostels#2501 measured the miss otherwise). **No nameable trigger → (c), the always-loaded pool, whatever the arithmetic says** (mantahostels#1639). That is the pool's only entrance. `docs/working-contract.md`'s rules pass it: they bind before a reply is written, a moment no matcher reaches. **A pool rule whose decision is visible in the finished reply also takes a `Stop` check** — `scripts/guard-priced-options.js`'s shape. **Answering this step is gated wherever the answer lands bytes in the pool** — §5's trigger verdict (mantahostels#1788).

**Step 2 is answered per rule as the admission test (#1942).** Every top-level list item and bold-led paragraph an always-loaded file carries, outside fences and HTML comments, has an entry in `docs/pool-admission-ledger.json` (#2033, #2056): its removal claim, the wrong act a session takes without the rule, and its route — `no-trigger`, `trigger` with the `/implement` ticket whose guard will print it, or `pre-first-tool-call`. A rule a guard already prints at the moment it bites leaves the pool whole, its marker and citations going to `docs/agents/guard-registry.md`. A rule with a trigger but no guard printing it stays until one does. A rule that stays keeps one marker and the one path or issue `scripts/check-guard-registry.js` needs, and a residual clause only where it names an act. Where `.claude/workflow-core.json` sets `admissionGate`, `scripts/check-context-budget.js --against HEAD`, in land's range run, refuses a ticket's range adding a pool rule with no ledger entry.

**Step 3 — to choose, or only to be stopped?** Needed to choose correctly → (f). Needed only to refuse the wrong choice → (e). Both → both, from the same hook. **(f) misses the first occurrence**: injected `additionalContext` lands with the triggering call's result, after that call has run. **Where a first breach cannot be undone, take (e) and (f) from the same hook** (mantahostels#3421). **Behavioural, never topical** (mantahostels#886): read the mechanism's real output first.

**Step 4 — reach.** A trigger reaching only subagents puts the rule in the dispatch prompt. A skill body takes procedure alone (mantahostels#1757).

**Fail-open is disqualifying.** A surface that can silently reach nobody carries no binding rule — which bars `.claude/rules/` `paths:` frontmatter (mantahostels#1717: no hook in the path, documented silent fail-open) and skill bodies, and demotes (g).

**The test binds prospectively** — every new rule, every relocation (mantahostels#1787).

Destinations, in preference order:

- **a. The skill file that runs when the fact bites** (`.claude/skills/<skill>/SKILL.md`). Preferred wherever a fact only bites inside one skill's loop.
- **b. Text pasted into the tracker injector's header, in `scripts/lib/tracker-inject-text.js`**, reaching its seven commands — `/wayfinder`, `/to-spec`, `/to-tickets`, `/implement`, `/triage`, `/card-close`, `/code-review`. For a fact that bites only in tracker work: a fact biting any session under-reaches here. `/code-review` takes the header's per-command block alone, so a rule meant for it goes in that arm. **Binding rules are placed here** (mantahostels#1916). **The budget is per command, not one number**: only the per-command blocks vary, so a rule placed in one arm spends none of another's margin. Read all seven live from `node scripts/check-injector-margin.js`, against the harness's 10,000-character persistence threshold; the pre-commit dispatcher's range run at land runs it on any ticket whose range changes the injector or a rule fragment it reads, and refuses at the threshold (mantahostels#1915). §4's union cap binds every placement on top of that. <!-- citation-exempt: #803 -->
- **c. A pointer line in an always-loaded file** — a member of §4's pool. For a fact whose relevance a session cannot predict from the work in front of it. The line names the trap and points at the body; it never restates it.
- **d. Nothing at all.** For reference material a session finds when it goes looking — the §B class, and research linked from its issue. Legitimate where the fact is a value to look up rather than a trap to avoid.
- **e. A guard that reprints the text when it fires.** Bytes whose operative instruction a guard reproduces verbatim at the moment it bites are already retrieved, so the rule owes no shed for them. **The test is behavioural, not topical:** a session meeting only the guard's output must be able to act correctly without the cut bytes, so the session claiming this route reads the guard's actual output before cutting (mantahostels#886). **That test is a prediction, and §5 carries its verdict**: a tranche shedding on this route writes the claim into its ledger entry, and the tranche after it records whether the guard has since fired (mantahostels#1719). <!-- citation-exempt: #803 -->
- **f. A guard that injects the rule on the call it governs**, read with that call's result (step 3). The same `PreToolUse` hooks as (e), emitting `additionalContext` on the clean branch rather than a denial on the wrong one, through a core's `injectRules` decision, which `scripts/lib/guard-entry.js` latches and caps; rule bodies live in `docs/agents/rules/` (mantahostels#1717). **The billed unit is the SESSION, not the event** (mantahostels#2046). The kit latches per (rule, agent, session), so an id is delivered once in a top-level session's life however many events could carry it, and once again in each subagent it dispatches; what a session can be made to pay through one tool is the sum of the **distinct ids** every guard that tool wires can reach. The harness persists **10,000 characters per hook entry** ([docs/research/hook-payload-persistence.md](https://github.com/lucmoseley/workflow-core-tracker/blob/0a69e0d4be03/docs/research/hook-payload-persistence.md)), and `self-plugin/hooks/hooks.json` gives each guard one, so `RULE_CAP` (4,000 B, enforced inside `guard-entry.js`) is the whole of the truncation guarantee.
- **g. A pointer, in (b)'s header, to a named section of `docs/agents/issue-tracker.md` or `docs/agents/triage-labels.md`.** Neither document is pasted, so the bytes reach only the session that opens the section. ⚠ **Demoted: no new binding rule here** (mantahostels#1916). Its follow-through is the fail-open the test above disqualifies (mantahostels#1869). What belongs here is reference material, and rules whose miss a guard turns into a denial. **It does not reopen on a re-measurement**: only a mechanism that makes a session read the section rather than choose to puts it back in contention. <!-- citation-exempt: #803 -->

**Route (f) takes two caps, on independent axes** (mantahostels#1720). **Both are priced at the spelling an adopter's install receives** (`scripts/lib/install-probe.js`, #5447). The first is **34,000 B per session per `PreToolUse` tool** — a **context-cost ceiling, never a truncation guarantee** — the largest live group, `Bash` at 33,577 B across 41 ids in a linked worktree, rounded up past a 423 B slack band (#5447). `scripts/check-context-budget.js`'s **OVER-SESSION** assertion holds it (mantahostels#2004): it reads the live wiring, prints the per-tool figures on `npm run check:context`, and refuses, in land's range run, a ticket's range that raises an already-over-cap group.

The second is **a shared ratchet across all triggers** — the union of every reachable id across every tool, one fragment counted once however many guards or tools reach it — at **57,000 B**: 56,878 B across 70 ids measured on the session unit, rounded up past a 122 B slack band (#5447). **Neither cap's live headroom is stated here** (mantahostels#2272) — read both off `npm run check:context`. **The seed is never set below the measurement**, which would be §4's downward-only ratchet. **It is not retired**: the per-tool cap would permit its whole figure on each wired tool, and the union is what a session actually pays.

**Rule text a hook hands over after its call has run — on `PostToolUse`, `PostToolUseFailure` or `PostToolBatch` — is measured and uncapped** (#2144). `npm run check:context` prices it as it prices route (f), a latched id once a session and an unlatched one on every firing, and puts it on neither cap: both were seated on `PreToolUse` measurements, and no figure has been seated for this surface.

### 4. The always-loaded budget binds trigger lines, not facts (mantahostels#639, mantahostels#666)

No fact's *body* sits in an always-loaded file unless it must be read before *any* tool call; everything else takes a pointer to an on-demand body, and a new always-loaded body is priced in §5.

That residual is capped at **22,113 B** — **a shared pool, not a per-member budget** — and **a tranche leaving the pool at or over that cap names the shed that pays for its bytes, in the same commit. Under cap no shed is owed; the tranche prices itself instead**, its §5 entry carrying the bytes added and the headroom it opened and closed (mantahostels#2036). **Headroom is spendable**: a shed owed below cap would make every addition net-zero-or-below — a downward-only ratchet (mantahostels#1220). The pool is not first-come, parallel sessions being the default here, and takes no per-file caps, which would freeze an arbitrary split between the members. <!-- citation-exempt: #803 -->

**What the pool covers is a test, not a list (mantahostels#1235, narrowed at mantahostels#1503): bytes in *every top-level* session's context before any work, that *this repo can delete*.** A subagent is not top-level; its own dispatch is priced where it is made. Three members pass it:

- **The files `.claude/workflow-core.json`'s `alwaysLoaded` declares** — here `CLAUDE.md`, `docs/working-contract.md` and `.claude/output-styles/core-voice.md` — in **delivered bytes**, read by `scripts/lib/pooled-size.mts`: an HTML comment alone on its line outside a code block counts 0 B, the harness dropping it from `CLAUDE.md` and its `@`-imports, while a trailing or multi-line comment, and every comment in the output style, counts (#8208). <!-- ruling:R8222-1 --> The voice contract is **counted once**, as the active output style; it counts twice only while an always-loaded file also `@`-imports it (mantahostels#1503). A subagent therefore gets no voice, accepted at #1942 because it reports to its parent, never to the founder. **A background job is a top-level session, not a subagent.**
- **Own skill and command frontmatter `description` values**, **except where the startup listing never delivers the description**. A skill carrying `disable-model-invocation: true` is absent from the listing (mantahostels#1757); a `"name-only"`, `"user-invocable-only"` or `"off"` entry in `.claude/settings.json`'s `skillOverrides` drops the description alone (mantahostels#1786) — and being a settings key it reaches vendored skills too, whose frontmatter edits the next pull reverts. An unsilenced file with no `description` key is listed under its body's first non-blank line, heading marker stripped and cut at 100 characters, and is charged that line (#2054). **The surface grows by skill count, never by inflating an existing description**, so a pool contribution is the instrument and a per-description length limit is not (mantahostels#1235).
- **Agent definitions** (`.claude/agents/*.md`) — their **`name` and `description` only**, never their body.

**Three adjacent surfaces are measured and uncapped — excluded from the cap, never from governance** (mantahostels#1235).

- **Vendored skill descriptions**, in **delivered bytes**: a silenced description counts 0 B. They fail the *deletable* limb at byte granularity — symlinked from `.agents/skills/`, so one can be dropped whole while an edit to one is reverted by the next pull unless declared in `.agents/vendored-skill-edits.json` (mantahostels#1826). No cap exists because **no candidate number exists**: the set is an outside vendor's, and today's total is a snapshot of it (mantahostels#1260). **Adopting a new vendored skill names its description bytes — delivered, so 0 B where it lands silenced — in the adopting commit's message.** **Unenforced** (mantahostels#1260): nothing prompts an adopting session to look. <!-- citation-exempt: #803 -->
- **Plugins** — `claude plugin details <name>`'s Always-on token figure, quoted in the enabling commit message, read by `check-context-budget.js` from `.claude/plugin-context-cost.json`, which WARNs on an enabled plugin with no row rather than pricing it at zero (mantahostels#3116). No commit is refused on this surface: the plugin bytes live outside the repo.
- **An adopter's machine-mirrored rules** — the sections of `.claude/workflow-core.md` that `scripts/lib/machine-mirrored-rules.js` names (#5683). Their text is governed upstream, in workflow-core's `docs/working-contract.md`, where workflow-core's own pool meters it.

**The vendor / wrap / write-locally ladder governs what adds to either** (mantahostels#1172, extended to plugins at mantahostels#2971). Reach for the cheapest primitive that can carry a repo-specific rule: (1) a script or hook; (2) a rule line in the document that already owns the surface; (3) a local skill, whose description enters the pool; (4) a wrap of a vendored skill, only where the upstream body is worth more than the wrapper costs; (5) vendoring, only where the skill needs no repo-specific rule in its body. **A plugin is rung 5 with one more condition**: the repo needs none of it edited and pays its whole always-on cost, a subset being a fork. <!-- citation-exempt: #803 -->

**The injected tracker docs** fail the *every session* limb — `scripts/inject-tracker-docs.js` fires on seven commands, in ~41% of sessions ([docs/research/tracker-injection-frequency.md](https://github.com/lucmoseley/workflow-core-tracker/blob/0a69e0d4be03/docs/research/tracker-injection-frequency.md)) — and take **their own cap, 10,500 B**, over the union of every payload string the script can emit, whichever command takes it (mantahostels#1284, mantahostels#1817), priced at the spelling an adopter's install receives, its citations qualified (#6052). The priced-options shape enters the union as its Core voice pointer; a host whose style is not Core voice gets the whole shape, bounded by the per-command assertion below (#2039). **This cap is not the limit that binds** (mantahostels#1901): the harness persists an injected payload inline only under 10,000 characters per command, which `scripts/inject-tracker-docs.test.ts` asserts and §3 route (b)'s margin script prints. The cap watches aggregate drift across strings several commands share, which no per-command assertion sees. **A span relocated out of `docs/agents/issue-tracker.md` or `docs/agents/triage-labels.md` into the header is not a shed**: the same bytes reach the same payload.

**Both values are ratchets against drift, not reopened on price alone (mantahostels#1220, mantahostels#1235).** The pool's **22,113 B** is 22,500 B less the 387 B of own-line comments the scope trigger folded out when the pool began counting delivered bytes (#8223). That 22,500 B is the pool as measured on 18 October 2026, 20,334 B (#2034), rounded up past a band sized on the largest upward move between adjacent daily samples of its three files since 25 August, +1,813 B on 28 August — the gate being per-commit, the band has to survive the largest ordinary day (mantahostels#1662's method). The +9,941 B of 18 September is left out of the band: core-voice joining the pool was a scope change, which the scope trigger prices. The injection's **10,500 B** is the union as measured on 18 October 2026, 9,637 B (#2039), rounded up past the same method's band: +515 B on 6 September, the largest upward move between adjacent daily samples of the injector and its rule fragments from 29 August, the first day whose own tree the checker reads. **A KB in the pool is priced, and neither threshold is derived from the price**: a price is linear in bytes, so it has no knee. The currency in which a threshold *would* be coherent is **dilution** — what a KB costs is compliance with the rest — and it has no instrument (mantahostels#1159).

**Three things move the pool's value; a fourth reason is a new question, not a reopening.** **Cite a trigger by name, never by ordinal: striking one renumbers the rest** (mantahostels#1245). **(i) the scope trigger** — the pool's scope changing bumps or cuts the value by exactly the bytes folded in or out, so the change is always scope-neutral (mantahostels#1235, mantahostels#1284); **(ii) the price trigger** — the price moving by more than ~2×; **(iii) the unpayable-correction trigger** — a correction to a false rule that can name no shed (mantahostels#1221, below). <!-- citation-exempt: #803 -->

**Restated in:** `scripts/check-context-budget.js`'s `CAP_BYTES`, `INJECTION_CAP_BYTES`, `SESSION_CAP_BYTES` and `RATCHET_CAP_BYTES` and its header; `scripts/lib/context-budget-tree-testkit.ts` (for the `check-context-budget` test files) and the gate in `.husky/pre-commit` read them live. Re-measure at the time of use rather than trusting any figure written here — `node scripts/check-context-budget.js` prints every surface.

The cheapest shed is a rule whose **full body already exists** behind a live trigger, so relocating it to a pointer rewrites nothing and creates no document. The accepted cost is that a session reaching that rule by another route meets the guard's denial without the escape route in front of it.

**The ratchet fires on net bytes, so subtraction is the first move on a false rule.** A tranche measuring net zero or below adds no always-loaded bytes and owes nothing. Rewriting a false sentence true is usually cheaper than appending a qualification to it (mantahostels#1046). <!-- citation-exempt: #803 -->

**The ratchet gates `.husky/pre-commit`, on direction rather than level (mantahostels#1224).** A commit is refused when its staged bytes leave either capped surface at or over its cap **and** larger than at HEAD; an over-cap total the commit did not increase stays a WARN. Both totals are read from git, HEAD against the index, never off disk. **Two routes past a refusal and no third, there being no escape variable:** shed the bytes in the same commit, or move the cap by editing this section, which is the unpayable-correction trigger firing. Shed candidates: `docs/research/always-loaded-shed-candidates.md` for the pool, `docs/research/injected-tracker-docs-shed-candidates.md` for the injected docs.

**A correction to a currently-false rule owes a shed like any addition (mantahostels#1221).** **A falsity correction takes first claim on the standing shed candidates**, ahead of any tranche adding a new rule, and **a correction that can name no shed escalates** — the unpayable-correction trigger — rather than landing unpaid.

### 5. Sheds paid — the ledger

**A tranche reconciles its opening figure against the entry below it and says where the two differ** — parallel sessions move the pool between any two measurements (mantahostels#1008, mantahostels#1297). <!-- citation-exempt: #803 -->

**A tranche is written in full only while it is the newest. The tranche that lands next compacts the entry it displaces** to its issue number, its date, its net byte figure, **what it did** in one clause, and its **named residual** — the conclusion about a shed candidate that stops a later session re-proposing it — plus, where the displaced entry carried a **prediction**, its **verdict**, a sixth element beside the residual and never inside it (mantahostels#1864). `scripts/check-doc-map.js`'s assertion 15 caps every entry but the newest at 440 B.

**A tranche that adds pool bytes carries a trigger verdict** — §3's step 2, answered on its own line in the newest entry (mantahostels#1788):

```
**Trigger:** <the nearest observable event — a tool call, or class of calls — before the decision the rule binds>
```

or, where step 2 names none, `**Trigger:** none nameable — <one clause saying why>`, with at least three words after the marker. Assertion 16 refuses a commit whose staged bytes grow §4's whole-file members while the ledger's newest entry carries no verdict or is the entry HEAD already held.

**Every relocation or addition writes a prediction; the tranche after it writes the verdict (mantahostels#1719).** A prediction is a falsifiable claim about how a session will behave once the tranche has landed; a cut justified purely as a duplicate carries none. Verification is a retrieval check — `node scripts/count-guard-fires.js`, with `--since <date>` — and **a fire proves the text was printed, never that it was read** (mantahostels#1264). The prediction ripens the first time its subject fires at or after its date (mantahostels#1886); until then **not yet ripe** is a recorded verdict, never a skip, and the unripe prediction is carried into the displacing entry (mantahostels#1888). **Falsification obliges an act**: where the falsified prediction was the shed's own justification — a route (e) cut whose guard never fired — the bytes are restored, priced as any addition.

- **Sheds paid, most recent first:**
  - **#8175, 16 Dec 2026, net +240 B**, from 20,908 B as `check-context-budget.js` read it at HEAD to 21,148 B, under cap, headroom 1,592 B before and 1,352 B after. Added to §Working patterns that a session searches the rulings register by key and governed path before stating, changing or excepting a standard, since filing no longer reads the whole register (R8117-2). **Trigger:** none nameable — a session states a standard in prose, an edit or a commit, and no one class of call precedes the decision. **Prediction:** of the first 10 closed tickets after it lands whose diff changes a line a binding entry governs, at least 8 cite that entry on their `Rulings:` line or in their close; fewer falsifies it.
  - **#8141, 15 Dec 2026, net +294 B**: added to core-voice that each option opens with one sentence standing alone as its ruling (#8133 Q1 (B)). **Residual:** the `Stop` hook cannot judge a sentence whole. **Prediction:** at least 16 of the first 20 `accepted-option` entries read whole without their question. **Verdict:** pending — fewer than 20 recorded by 16 Dec 2026.
  - **#6223, 2 Dec 2026, net +395 B**: added the batch-calls rule to §Working patterns and the adopter session rules. **Residual:** no hook can tell which calls were independent. **Verdict:** falsified — #6224 read batch share +0.42 pts against the +2 needed (p = 0.059); #7465 owns the lever's next step.
  - **#5827, 28 Nov 2026, net +377 B**: added the fix-or-file rule to §Working patterns and the adopter session rules. **Residual:** no `Stop` check shipped, at 25-58% effective false positives (#5833). **Prediction:** a look-back like #5814's over 14 days after 28 Nov finds under 5% of reply-named defects lost; at or above 5% falsifies it. **Verdict: not yet ripe** — four of the 14 days elapsed; claim carried.
  - **#5384, 17 Nov 2026, net +3,353 B**: wrote three working rules once in the working contract. **Residual:** a session reads them twice until the machine copy is the plugin's alone. **Prediction:** no close after 17 Nov writes a tracked file without a `**Practice:**` line once the practice guard has refused it. **Verdict: unchecked** — this tranche ran no retrieval check; the claim carries.
  - **#4172, 4 Nov 2026, net +253 B**: made a past ruling evidence weighed on its reasons, not a constraint to re-rule. **Prediction:** no session after 4 Nov treats a closed ruling as needing a re-rule before a merit choice; one such round falsifies it. **Verdict: unchecked** — this tranche ran no retrieval check; the claim carries.
  - **#4058, 3 Nov 2026, net +98 B**: the founder hand-over rule says every step sits in the final message, never behind a pointer. **Prediction:** no founder correction of a session sending him to an issue for steps after 3 Nov. **Verdict: not yet ripe** — one day elapsed; claim carried.
  - **#2478, 22 Oct 2026, net +288 B**: restored core voice's report-a-session-by-name rule and added naming a non-session process by its role. **Prediction:** no founder correction of a pid or session id quoted as a name after 22 Oct. **Verdict: not yet ripe** — no reading taken at #4058; claim carried.
  - **#2285, 22 Oct 2026, net +236 B**: restored the Biome-by-path line and the status-marker sentence #2282 found breached more once cut. **Prediction:** fewer `npx biome` refusals per session than #2282's arm B (35 in 50). **Verdict:** unread — `guard-npm-install.sh` fired 10 times since 22 Oct, not split by `npx biome`; carried.
  - **#2034, 18 Oct 2026, net −25,210 B**: applied #1946's admission verdicts, moving 50 guard-printed rules from `CLAUDE.md` to `docs/agents/guard-registry.md` and re-seating the cap at 22,500 B. Residual: rows 80, 95 and 119 stayed, their guards not printing the rule. **Verdict:** falsified for the Biome rule — `guard-npm-install.sh` refused `npx biome` in 34 of 50 arm-B runs with no prior print (#2282); restored by #2285.
