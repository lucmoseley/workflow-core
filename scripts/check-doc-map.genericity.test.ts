// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { bareCoreRoot } from "./lib/bare-core-fixture.ts";
import { orFallback } from "./lib/caught.js";
import { assertionOf } from "./lib/doc-map-assertions.js";
import { defineTemplate, mkScratchDir } from "./lib/git-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "check-doc-map.js");
const HOST_STRING = /manta|hostel|lucmo|mantahostels/i;

const MAP = "docs/doc-map.md";
const CLASSES = "docs/doc-map-classes.json";
const RESTATEMENTS = "docs/doc-map-restatements.json";
const SUPERSEDED = "docs/doc-map-superseded.json";
const VOCAB = "docs/doc-map-retired-vocabulary.json";
const HIGH_WATER = "docs/doc-map-high-water.json";
const ADMISSIONS = "docs/doc-map-admissions.json";

const commentUrl = (n: number) =>
	`https://github.com/example-org/example-repo/issues/${n}#issuecomment-${n}00`;

type Sidecar = Record<string, Record<string, unknown>>;
interface Ref {
	kind: string;
	ref: string;
	gloss?: string;
}

const ctxFor = (repo: string) => {
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: repo, encoding: "utf8" });
	const write = (file: string, body: string) => {
		fs.mkdirSync(path.join(repo, path.dirname(file)), { recursive: true });
		fs.writeFileSync(path.join(repo, file), body);
	};
	const read = (file: string) => fs.readFileSync(path.join(repo, file), "utf8");
	const track = (file: string, body: string) => {
		write(file, body);
		git("add", "--", file);
	};
	const commit = (message: string, hoursAgo: number) => {
		const date = new Date(Date.now() - hoursAgo * 3600 * 1000).toISOString();
		execFileSync("git", ["commit", "-qm", message], {
			cwd: repo,
			encoding: "utf8",
			env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
		});
	};
	const writeClasses = (data: Sidecar) => {
		const sorted: Sidecar = {};
		for (const k of Object.keys(data).sort()) sorted[k] = data[k];
		write(CLASSES, `${JSON.stringify(sorted, null, "\t")}\n`);
	};
	const writeJson = (file: string, data: unknown) =>
		write(file, `${JSON.stringify(data)}\n`);
	return { repo, git, write, read, track, commit, writeClasses, writeJson };
};
type Ctx = ReturnType<typeof ctxFor>;

const ROUTE: Record<string, string> = {
	"source-of-truth": "Direct",
	derived: "Regenerate only",
};
const KIND: Record<string, string> = {
	".json": "data file",
	".html": "HTML document",
};

const title = (p: string) => {
	const base = p.split("/").pop() || p;
	const opened = base.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ");
	return opened.charAt(0).toUpperCase() + opened.slice(1);
};

const buildRefText = (r: Ref) => {
	let ref: string;
	if (r.kind === "figure") ref = `§${r.ref}`;
	else if (r.kind === "issue") ref = `#${r.ref}`;
	else ref = `\`${r.ref}\``;
	return r.gloss ? `${ref} (${r.gloss})` : ref;
};

const rowFor = (p: string, e: Record<string, unknown>) => {
	const kind = KIND[p.match(/\.[^./]+$/)?.[0] || ""];
	const role =
		(e.role as string) || (kind ? `${title(p)} — ${kind}` : title(p));
	const consumes = Array.isArray(e.consumes)
		? (e.consumes as Ref[]).map(buildRefText).join(" · ")
		: "—";
	return `| \`${p}\` | ${role} | \`${e.class}\` | ${(e.route as string) || ROUTE[e.class as string]} | ${consumes} |`;
};

const sectionA = (sidecar: Sidecar) =>
	[
		"### Docs",
		"",
		"| Path | Role | Class | Update route | Consumes |",
		"|---|---|---|---|---|",
		...Object.keys(sidecar)
			.sort()
			.map((p) => rowFor(p, sidecar[p])),
	].join("\n");

const entry = (id: string, name: string, prose: string, bullets: string[]) =>
	[`### ${id} · ${name}`, "", prose, "", ...bullets].join("\n");

const B1 = entry("B1", "Widget count", "The count of widgets is 12.", [
	"- **Owner:** `docs/notes.md`",
	"- **Restated in:** 1 path, in `docs/doc-map-restatements.json`.",
	"- **Settled at #1**, 1 January 2026.",
]);
const B3 = entry("B3", "Gadget rate", "The gadget rate is 3 per hour.", [
	"- **Restated in:** none — nothing restates it.",
	"- **Settled at #3**, 3 January 2026.",
]);

const ledgerOf = (entries: string[]) =>
	["## Ledger", "", "Sheds paid, most recent first:", ...entries].join("\n");

const LEDGER = ledgerOf([
	"  - #2, 2 January 2026, -10 B, trimmed a sentence. **Residual:** none. **Prediction:** the sentence stays out. **Trigger:** none nameable — no rule moved.",
	"  - #1, 1 January 2026, -5 B, trimmed a word. **Residual:** none.",
]);

const ROUTES = [
	"### C1 · Where is the widget count?",
	"",
	"- **Read:** `docs/notes.md`",
	"- **Not:** `docs/guide.md`",
	"",
	"### C2 · How do I use the guide?",
	"",
	"- **Read:** `docs/guide.md`",
].join("\n");

interface MapOpts {
	sidecar: Sidecar;
	entries?: string[];
	ledger?: string;
}

const mapDoc = ({ sidecar, entries = [B1, B3], ledger = LEDGER }: MapOpts) =>
	[
		"# Doc map",
		"",
		"v1.0 · 1 January 2026",
		"",
		"The register of every document in this repository.",
		"",
		"## Authority classes",
		"",
		"Five tokens: `source-of-truth`, `derived`, `generated-only`, `free-edit`, `binary-asset`.",
		"",
		"## Section A — document register",
		"",
		sectionA(sidecar),
		"",
		"## Section B — figure registry",
		"",
		"Entries carry `Owner`, `Inputs`, `Restated in`, `Supersedes`, `Settled at`.",
		"",
		...entries.flatMap((e) => [e, ""]),
		"## Section C — question routes",
		"",
		ROUTES,
		"",
		ledger,
		"",
	].join("\n");

const buildDoc = (cls: string, extra: Record<string, unknown> = {}) => ({
	section: "Docs",
	class: cls,
	classQualifier: null,
	role: null,
	route: null,
	consumes: null,
	...extra,
});

const buildBaseSidecar = (): Sidecar => ({
	[ADMISSIONS]: buildDoc("derived"),
	[CLASSES]: buildDoc("source-of-truth"),
	[RESTATEMENTS]: buildDoc("source-of-truth"),
	[VOCAB]: buildDoc("source-of-truth"),
	[SUPERSEDED]: buildDoc("source-of-truth"),
	[HIGH_WATER]: buildDoc("source-of-truth"),
	[MAP]: buildDoc("source-of-truth", { reader: "agent" }),
	"docs/guide.html": buildDoc("derived", {
		reader: "both",
		consumes: [{ kind: "path", ref: "docs/guide.md" }],
	}),
	"docs/guide.md": buildDoc("source-of-truth", {
		reader: "both",
		consumes: [
			{ kind: "figure", ref: "B1" },
			{ kind: "path", ref: "docs/notes.md", gloss: "with §B1: its source" },
		],
	}),
	"docs/notes.md": buildDoc("source-of-truth", { reader: "agent" }),
});

const buildBaseRestatements = () => ({
	B1: {
		paths: [
			{ path: "docs/notes.md", locator: 'the line "widget count is 12"' },
		],
	},
});
const buildBaseHighWater = () => ({ highWaterMark: 2 });
const buildBaseAdmissions = () => ({
	B1: { settledAt: 1, confirmed: "A", commentUrl: commentUrl(1) },
	B3: { settledAt: 3, confirmed: "yes", commentUrl: commentUrl(3) },
});
const buildAdmission = (n: number) => ({
	settledAt: n,
	confirmed: "A",
	commentUrl: commentUrl(n),
});

const writeAll = (c: Ctx, opts: MapOpts) => {
	c.writeClasses(opts.sidecar);
	c.write(MAP, mapDoc(opts));
};

const PAST_GRACE_HOURS = 8;
const IN_GRACE_HOURS = 0;
const CAP_WORDS = 300;

const build = (dir: string) => {
	const c = ctxFor(dir);
	c.git("init", "-q", ".");
	c.git("config", "user.email", "fixture@example.com");
	c.git("config", "user.name", "fixture");
	c.write("docs/notes.md", "The widget count is 12.\n");
	c.write("docs/guide.md", "A guide to the widgets.\n");
	c.write("docs/guide.html", "<p>A guide to the widgets.</p>\n");
	writeAll(c, { sidecar: buildBaseSidecar() });
	c.writeJson(RESTATEMENTS, buildBaseRestatements());
	c.writeJson(SUPERSEDED, {});
	c.writeJson(VOCAB, {});
	c.writeJson(HIGH_WATER, buildBaseHighWater());
	c.writeJson(ADMISSIONS, buildBaseAdmissions());
	c.git("add", "-A");
	c.commit("base", PAST_GRACE_HOURS);
	return c;
};

const words = (n: number) =>
	Array.from({ length: n }, (_, i) => `w${i}`).join(" ");

const MARKED_B3 = entry("B3", "Gadget rate", words(CAP_WORDS + 20), [
	"- **Over cap by ruling (#9):** cannot be cut.",
	"- **Restated in:** none — nothing restates it.",
	"- **Settled at #3**, 3 January 2026.",
]);

const buildMarked = (dir: string) => {
	const c = build(dir);
	writeAll(c, { sidecar: buildBaseSidecar(), entries: [B1, MARKED_B3] });
	c.git("add", "-A");
	c.commit("mark B3", PAST_GRACE_HOURS);
	return c;
};

const template = defineTemplate((dir) => {
	build(dir);
});
const markedTemplate = defineTemplate((dir) => {
	buildMarked(dir);
});

interface Finding {
	severity: string;
	tag: string;
	assertion: number;
}

const check = (repo: string) => {
	const r = runInProcess(SCRIPT, ["--json"], {
		cwd: repo,
		env: { ...process.env, WFC_SCRIPT_ROOT: bareCoreRoot() },
	});
	const json: { outcome?: string; findings?: Finding[] } = orFallback(
		() => JSON.parse(r.stdout),
		{},
	);
	return {
		status: r.status,
		outcome: json.outcome,
		tags: (json.findings || []).map((f) => `${f.severity} ${f.tag}`),
		numbered: (json.findings || []).map((f) => `${f.tag} ${f.assertion}`),
		out: `${r.stdout}${r.stderr}`,
	};
};

const readTrackedText = (c: Ctx) =>
	c
		.git("ls-files")
		.split("\n")
		.filter(Boolean)
		.map((f) => `${f}\n${c.read(f)}`)
		.join("\n");

const buildGhostSidecar = () => ({
	...buildBaseSidecar(),
	"docs/ghost.md": buildDoc("source-of-truth", { reader: "agent" }),
});

const B4 = (prose: string) =>
	entry("B4", "New figure", prose, [
		"- **Restated in:** none — nothing restates it.",
		"- **Settled at #4**, 4 January 2026.",
	]);

interface Case {
	fault: (c: Ctx) => void;
	expected: string;
}

const cases: Record<string, Case> = {
	"UNCOVERED — a tracked in-scope file with no register key, past grace": {
		fault: (c) => {
			c.track("docs/extra.md", "extra\n");
			c.commit("add extra", PAST_GRACE_HOURS);
		},
		expected: "FAIL UNCOVERED",
	},
	"UNCOVERED-GRACE — the same file inside the grace window": {
		fault: (c) => {
			c.track("docs/extra.md", "extra\n");
			c.commit("add extra", IN_GRACE_HOURS);
		},
		expected: "WARN UNCOVERED-GRACE",
	},
	"DEAD-ENTRY — a register row naming no file, past grace": {
		fault: (c) => {
			writeAll(c, { sidecar: buildGhostSidecar() });
			c.git("add", "-A");
			c.commit("ghost row", PAST_GRACE_HOURS);
		},
		expected: "FAIL DEAD-ENTRY",
	},
	"DEAD-ENTRY-GRACE — the same row inside the grace window": {
		fault: (c) => {
			writeAll(c, { sidecar: buildGhostSidecar() });
			c.git("add", "-A");
			c.commit("ghost row", IN_GRACE_HOURS);
		},
		expected: "WARN DEAD-ENTRY-GRACE",
	},
	"UNTRACKED-ENTRY — the row's file is on disk but untracked": {
		fault: (c) => {
			writeAll(c, { sidecar: buildGhostSidecar() });
			c.git("add", "-A");
			c.commit("ghost row", PAST_GRACE_HOURS);
			c.write("docs/ghost.md", "here\n");
		},
		expected: "WARN UNTRACKED-ENTRY",
	},
	"DEAD-ROUTE — a §C route to a file that does not exist": {
		fault: (c) =>
			c.write(
				MAP,
				c
					.read(MAP)
					.replace("**Read:** `docs/guide.md`", "**Read:** `docs/missing.md`"),
			),
		expected: "FAIL DEAD-ROUTE",
	},
	"UNTRACKED-ROUTE — a §C route to a file on disk but untracked": {
		fault: (c) => {
			c.write(
				MAP,
				c
					.read(MAP)
					.replace("**Read:** `docs/guide.md`", "**Read:** `docs/pending.md`"),
			);
			c.write("docs/pending.md", "pending\n");
		},
		expected: "WARN UNTRACKED-ROUTE",
	},
	"DEAD-RESTATEMENT — a restatement path naming no file": {
		fault: (c) =>
			c.writeJson(RESTATEMENTS, { B1: { paths: [{ path: "docs/gone.md" }] } }),
		expected: "FAIL DEAD-RESTATEMENT",
	},
	"DUPLICATE-ENTRY-ID — two `### B1` headings": {
		fault: (c) =>
			c.write(
				MAP,
				c.read(MAP).replace("### B3 · Gadget rate", "### B1 · Gadget rate"),
			),
		expected: "FAIL DUPLICATE-ENTRY-ID",
	},
	"ROUTE-ID-GAP — §C ids C1, C3": {
		fault: (c) => c.write(MAP, c.read(MAP).replace("### C2 ·", "### C3 ·")),
		expected: "FAIL ROUTE-ID-GAP",
	},
	"DUPLICATE-REGISTER-KEY — a key repeated in the sidecar's bytes": {
		fault: (c) =>
			c.write(
				CLASSES,
				c
					.read(CLASSES)
					.replace(
						/\n}\n$/,
						',\n\t"docs/notes.md": {"section": "Docs", "class": "derived"}\n}\n',
					),
			),
		expected: "FAIL DUPLICATE-REGISTER-KEY",
	},
	"STRAY-ENTRY — a `### B4` below §C": {
		fault: (c) => {
			c.write(MAP, `${c.read(MAP)}\n${B4("A figure below §C.")}\n`);
			c.writeJson(ADMISSIONS, {
				...buildBaseAdmissions(),
				B4: buildAdmission(4),
			});
		},
		expected: "FAIL STRAY-ENTRY",
	},
	"SETTLED-AT-MISSING — an entry with no `Settled at` bullet": {
		fault: (c) =>
			c.write(
				MAP,
				c.read(MAP).replace("- **Settled at #3**, 3 January 2026.\n", ""),
			),
		expected: "FAIL SETTLED-AT-MISSING",
	},
	"POINTER-SHAPE — pointer says 1 path, sidecar holds 2, map clean": {
		fault: (c) =>
			c.writeJson(RESTATEMENTS, {
				B1: { paths: [{ path: "docs/notes.md" }, { path: "docs/guide.md" }] },
			}),
		expected: "FAIL POINTER-SHAPE",
	},
	"POINTER-SHAPE — the same fault on a dirty map, softened to WARN": {
		fault: (c) => {
			c.writeJson(RESTATEMENTS, {
				B1: { paths: [{ path: "docs/notes.md" }, { path: "docs/guide.md" }] },
			});
			c.write(MAP, `${c.read(MAP)}\n`);
		},
		expected: "WARN POINTER-SHAPE",
	},
	"REUSED-ENTRY-ID — a new B2, at the mark": {
		fault: (c) => {
			const B2 = entry("B2", "Gizmo size", "The gizmo size is 4 cm.", [
				"- **Restated in:** none — nothing restates it.",
				"- **Settled at #2**, 2 January 2026.",
			]);
			writeAll(c, { sidecar: buildBaseSidecar(), entries: [B1, B2, B3] });
			c.writeJson(ADMISSIONS, {
				...buildBaseAdmissions(),
				B2: buildAdmission(2),
			});
		},
		expected: "FAIL REUSED-ENTRY-ID",
	},
	"HIGH-WATER-MARK — the mark lowered below HEAD's": {
		fault: (c) => c.writeJson(HIGH_WATER, { highWaterMark: 1 }),
		expected: "FAIL HIGH-WATER-MARK",
	},
	"NEW-ENTRY-OVER-CAP — a new entry of 301 prose words": {
		fault: (c) => {
			writeAll(c, {
				sidecar: buildBaseSidecar(),
				entries: [B1, B3, B4(words(CAP_WORDS + 1))],
			});
			c.writeJson(ADMISSIONS, {
				...buildBaseAdmissions(),
				B4: buildAdmission(4),
			});
		},
		expected: "FAIL NEW-ENTRY-OVER-CAP",
	},
	"LEDGER-TRIGGER-VERDICT — bytes staged into the pool file docs/working-contract.md with no new ledger entry":
		{
			fault: (c) => {
				writeAll(c, {
					sidecar: {
						...buildBaseSidecar(),
						"docs/working-contract.md": buildDoc("source-of-truth", {
							reader: "agent",
						}),
					},
				});
				c.track("docs/working-contract.md", "How work is sequenced.\n");
			},
			expected: "FAIL LEDGER-TRIGGER-VERDICT",
		},
	"LEDGER-ENTRY-OVER-CAP — a non-newest ledger entry over 440 B": {
		fault: (c) =>
			c.write(
				MAP,
				c
					.read(MAP)
					.replace("trimmed a word.", `trimmed a word. ${words(120)}.`),
			),
		expected: "FAIL LEDGER-ENTRY-OVER-CAP",
	},
	"SECTION-A-DRIFT — a hand-edited §A row": {
		fault: (c) =>
			c.write(
				MAP,
				c
					.read(MAP)
					.replace(
						"| `docs/notes.md` | Notes |",
						"| `docs/notes.md` | Notes, edited |",
					),
			),
		expected: "FAIL SECTION-A-DRIFT",
	},
	"ROLE-OVER-CAP — a `role` override of 301 words": {
		fault: (c) => {
			const sidecar = buildBaseSidecar();
			sidecar["docs/notes.md"].role = words(CAP_WORDS + 1);
			writeAll(c, { sidecar });
		},
		expected: "FAIL ROLE-OVER-CAP",
	},
	"UNKNOWN-CLASS — a class token outside the six": {
		fault: (c) => {
			const sidecar = buildBaseSidecar();
			sidecar["docs/notes.md"].class = "bogus";
			writeAll(c, { sidecar });
		},
		expected: "FAIL UNKNOWN-CLASS",
	},
	"LEDGER-COMPACTION-VERDICT — HEAD's newest entry carried a prediction, its compaction no verdict":
		{
			fault: (c) =>
				writeAll(c, {
					sidecar: buildBaseSidecar(),
					ledger: ledgerOf([
						"  - #3, 3 January 2026, -20 B, trimmed a paragraph. **Residual:** none. **Trigger:** none nameable — no rule moved.",
						"  - #2, 2 January 2026, -10 B, trimmed a sentence. **Residual:** none.",
						"  - #1, 1 January 2026, -5 B, trimmed a word. **Residual:** none.",
					]),
				}),
			expected: "FAIL LEDGER-COMPACTION-VERDICT",
		},
	"STALE-OVER-CAP-MARKER — a marker on an entry under the cap": {
		fault: (c) =>
			c.write(
				MAP,
				c
					.read(MAP)
					.replace(
						"- **Settled at #3**",
						"- **Over cap by ruling (#9):** held.\n- **Settled at #3**",
					),
			),
		expected: "FAIL STALE-OVER-CAP-MARKER",
	},
	"MALFORMED-OVER-CAP-MARKER — the marker without its bold": {
		fault: (c) =>
			c.write(
				MAP,
				c
					.read(MAP)
					.replace(
						"- **Settled at #3**",
						"- Over cap by ruling (#9): held.\n- **Settled at #3**",
					),
			),
		expected: "WARN MALFORMED-OVER-CAP-MARKER",
	},
	"DEAD-CONSUMES — a `path` reference to no file, map clean": {
		fault: (c) => {
			const sidecar = buildBaseSidecar();
			sidecar["docs/guide.html"].consumes = [
				{ kind: "path", ref: "docs/nowhere.md" },
			];
			writeAll(c, { sidecar });
			c.git("add", "-A");
			c.commit("dead consumes", IN_GRACE_HOURS);
		},
		expected: "FAIL DEAD-CONSUMES",
	},
	"DEAD-CONSUMES — a `figure` reference to the removed B2": {
		fault: (c) => {
			const sidecar = buildBaseSidecar();
			sidecar["docs/guide.md"].consumes = [{ kind: "figure", ref: "B2" }];
			writeAll(c, { sidecar });
			c.git("add", "-A");
			c.commit("removed figure", IN_GRACE_HOURS);
		},
		expected: "FAIL DEAD-CONSUMES",
	},
	"MALFORMED-CONSUMES — an unknown `kind`": {
		fault: (c) => {
			const sidecar = buildBaseSidecar();
			sidecar["docs/guide.md"].consumes = [{ kind: "bogus", ref: "x" }];
			writeAll(c, { sidecar });
		},
		expected: "FAIL MALFORMED-CONSUMES",
	},
	"UNTRACKED-CONSUMES — a `path` reference to a file on disk but untracked": {
		fault: (c) => {
			const sidecar = buildBaseSidecar();
			sidecar["docs/guide.md"].consumes = [
				{ kind: "path", ref: "docs/pending.md" },
			];
			writeAll(c, { sidecar });
			c.git("add", "-A");
			c.commit("pending consumes", IN_GRACE_HOURS);
			c.write("docs/pending.md", "pending\n");
		},
		expected: "WARN UNTRACKED-CONSUMES",
	},
	"PAIR-SCOPE — a `with #9:` gloss naming the wrong neighbour": {
		fault: (c) => {
			const sidecar = buildBaseSidecar();
			(sidecar["docs/guide.md"].consumes as Ref[])[1].gloss =
				"with #9: its source";
			writeAll(c, { sidecar });
		},
		expected: "FAIL PAIR-SCOPE",
	},
	"LINE-LOCATOR — an `L1` token in a locator": {
		fault: (c) =>
			c.writeJson(RESTATEMENTS, {
				B1: { paths: [{ path: "docs/notes.md", locator: "L1" }] },
			}),
		expected: "FAIL LINE-LOCATOR",
	},
	"LINE-LOCATOR — a `file:line` citation in a gloss": {
		fault: (c) =>
			c.writeJson(RESTATEMENTS, {
				B1: {
					paths: [{ path: "docs/notes.md", gloss: "see docs/notes.md:1" }],
				},
			}),
		expected: "FAIL LINE-LOCATOR",
	},
	"DEAD-ANCHOR — a quoted phrase the file does not hold": {
		fault: (c) =>
			c.writeJson(RESTATEMENTS, {
				B1: {
					paths: [
						{ path: "docs/notes.md", locator: 'the line "no such phrase"' },
					],
				},
			}),
		expected: "FAIL DEAD-ANCHOR",
	},
	"UNRECORDED-ADMISSION — a new entry with no admission row": {
		fault: (c) =>
			writeAll(c, {
				sidecar: buildBaseSidecar(),
				entries: [B1, B3, B4("A new figure.")],
			}),
		expected: "FAIL UNRECORDED-ADMISSION",
	},
	"SIDECAR-NOT-CANONICAL — two-space indentation": {
		fault: (c) =>
			c.write(
				CLASSES,
				`${JSON.stringify(JSON.parse(c.read(CLASSES)), null, 2)}\n`,
			),
		expected: "FAIL SIDECAR-NOT-CANONICAL",
	},
	"MISSING-READER — a `.md` key with no reader": {
		fault: (c) => {
			const sidecar = buildBaseSidecar();
			delete sidecar["docs/notes.md"].reader;
			writeAll(c, { sidecar });
		},
		expected: "FAIL MISSING-READER",
	},
	"UNKNOWN-READER — a reader outside the three": {
		fault: (c) => {
			const sidecar = buildBaseSidecar();
			sidecar["docs/notes.md"].reader = "robot";
			writeAll(c, { sidecar });
		},
		expected: "FAIL UNKNOWN-READER",
	},
	"READER-ON-NON-PROSE — a reader on a `.json` key": {
		fault: (c) => {
			const sidecar = buildBaseSidecar();
			sidecar[HIGH_WATER].reader = "agent";
			writeAll(c, { sidecar });
		},
		expected: "FAIL READER-ON-NON-PROSE",
	},
	"PAGE-SOURCE — a page whose source is read by `agent` alone": {
		fault: (c) => {
			const sidecar = buildBaseSidecar();
			sidecar["docs/guide.md"].reader = "agent";
			writeAll(c, { sidecar });
		},
		expected: "FAIL PAGE-SOURCE",
	},
};

const markedCases: Record<string, Case> = {
	"OVER-CAP-ENTRY-GREW — a marked over-cap entry grows": {
		fault: (c) =>
			c.write(
				MAP,
				c.read(MAP).replace(words(CAP_WORDS + 20), words(CAP_WORDS + 30)),
			),
		expected: "WARN OVER-CAP-ENTRY-GREW",
	},
	"OVER-CAP-MARKER-DROPPED — a marked over-cap entry loses its marker": {
		fault: (c) =>
			c.write(
				MAP,
				c
					.read(MAP)
					.replace("- **Over cap by ruling (#9):** cannot be cut.\n", ""),
			),
		expected: "WARN OVER-CAP-MARKER-DROPPED",
	},
};

const withFresh = (
	t: typeof template,
	prefix: string,
	body: (c: Ctx) => void,
) => {
	const dir = mkScratchDir(prefix);
	t.instantiate(dir);
	const c = ctxFor(dir);
	try {
		body(c);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
};

describe("check-doc-map.js against a doc map holding no host string (mantahostels#3510)", () => {
	it("the fixture tree holds no host string", () =>
		withFresh(template, "doc-map-generic-", (c) => {
			expect(readTrackedText(c)).not.toMatch(HOST_STRING);
			expect(c.git("ls-files").split("\n").filter(Boolean)).toHaveLength(10);
		}));

	it("runs green — the passing form of every assertion below", () =>
		withFresh(template, "doc-map-generic-", (c) => {
			const r = check(c.repo);
			expect(r.out).toContain(
				"OK: doc map covers all 10 tracked files in scope",
			);
			expect(r.status).toBe(0);
			expect(r.tags).toEqual([]);
		}));

	it("the marked base (assertions 22 and 24) is itself green", () =>
		withFresh(markedTemplate, "doc-map-generic-marked-", (c) => {
			expect(readTrackedText(c)).not.toMatch(HOST_STRING);
			const r = check(c.repo);
			expect(r.status, r.out).toBe(0);
			expect(r.tags).toEqual([]);
		}));

	it("the compacted-with-verdict ledger stays green (assertion 20's pass form)", () =>
		withFresh(template, "doc-map-generic-", (c) => {
			writeAll(c, {
				sidecar: buildBaseSidecar(),
				ledger: ledgerOf([
					"  - #3, 3 January 2026, -20 B, trimmed a paragraph. **Residual:** none. **Trigger:** none nameable — no rule moved.",
					"  - #2, 2 January 2026, -10 B, trimmed a sentence. **Residual:** none. **Verdict: held** — the sentence stayed out for a year.",
					"  - #1, 1 January 2026, -5 B, trimmed a word. **Residual:** none.",
				]),
			});
			const r = check(c.repo);
			expect(r.status, r.out).toBe(0);
			expect(r.tags).toEqual([]);
		}));

	const exitFor = (expected: string) => (expected.startsWith("FAIL") ? 1 : 0);
	const run = (
		t: typeof template,
		prefix: string,
		table: Record<string, Case>,
	) => {
		for (const [name, { fault, expected }] of Object.entries(table)) {
			const tag = expected.split(" ")[1] as string;
			it(`reports ${expected} on ${name.split(" — ")[1]}, exiting ${exitFor(expected)} (assertion ${assertionOf(tag)})`, () =>
				withFresh(t, prefix, (c) => {
					fault(c);
					const r = check(c.repo);
					expect(r.tags, r.out).toContain(expected);
					expect(r.numbered).toContain(`${tag} ${assertionOf(tag)}`);
					expect(r.status).toBe(exitFor(expected));
				}));
		}
	};
	run(template, "doc-map-generic-", cases);
	run(markedTemplate, "doc-map-generic-marked-", markedCases);
});
