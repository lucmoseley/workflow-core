// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ignoreFailure } from "./caught.js";
import {
	type AllowlistRow,
	badClassEntries,
	buildFileAgeReader,
	CLASSES_FILE,
	citationMatcher,
	compileAllowlist,
	coverageMatchers,
	DATA_FILES,
	DOC_CLASSES,
	type DocClassEntry,
	droppedExemptionMarkers,
	duplicateSidecarKeys,
	grownExemptEntries,
	loadDocClasses,
	loadRestatements,
	loadRetiredVocabulary,
	loadSupersededNeedles,
	malformedExemptionMarkers,
	mapSkipLine,
	needlePattern,
	newOverCapEntries,
	overCapEntries,
	overCapRoles,
	PAIRING_GRACE_MS,
	PROSE_CAP_WORDS,
	pairingHalfAgeMs,
	pairScopeFaults,
	parseEntries,
	parseRetiredVocabularyText,
	parseSupersedesText,
	primeHeadReads,
	REGISTER_HEADER,
	ROLE_CAP_WORDS,
	readConflictedPaths,
	readHeadHighWaterMark,
	readMapTextAt,
	readPluginFiles,
	readSectionBBirths,
	readTextLines,
	readTrackedFiles,
	registerListPath,
	registerPaths,
	registerRowPath,
	renderSectionA,
	repoRelative,
	resolveAllowlist,
	scanScope,
	sectionAMatcher,
	sectionBEntryCount,
	sectionBEntryRate,
	staleExemptionMarkers,
	unresolvedSectionRefs,
} from "./doc-map.js";
import {
	REGISTER_SEP,
	syntheticPaths,
	syntheticSidecar,
	writeSidecar,
} from "./doc-map-testkit.ts";
import { execGit } from "./git.js";
import { writeFaultyGit } from "./git-fault-fake.ts";
import { defineKeyedTemplate, defineTemplate } from "./git-fixture.ts";
import { shellQuote } from "./sh-quote.mts";

const {
	withGitReadMemo,
}: typeof import("./git-read-memo.js") = require("./git-read-memo.js");

const gitAt = (at: string, ...args: string[]) =>
	execFileSync("git", args, { cwd: at, encoding: "utf8" });

const configureRepo = (at: string) => {
	gitAt(at, "init", "-q", "-b", "main", ".");
	gitAt(at, "config", "user.email", "test@example.com");
	gitAt(at, "config", "user.name", "test");
};

const commitAt = (at: string, file: string, body: string) => {
	fs.mkdirSync(path.join(at, path.dirname(file)), { recursive: true });
	fs.writeFileSync(path.join(at, file), body);
	gitAt(at, "add", "--", file);
	gitAt(at, "commit", "-qm", file);
};

const PRIMED_MAP = "docs/doc-map.md";
const PRIMED_MARK = "docs/doc-map-high-water.json";

const docRepo = defineTemplate({
	main: (at) => {
		gitAt(at, "init", "-q", "-b", "main", ".");
	},
	configured: configureRepo,
	mapped: (at) => {
		configureRepo(at);
		commitAt(at, PRIMED_MAP, "# Doc map\n");
	},
	marked: (at) => {
		configureRepo(at);
		commitAt(at, PRIMED_MAP, "# Doc map\n");
		commitAt(at, PRIMED_MARK, '{ "highWaterMark": 3 }\n');
	},
	conflicted: (at) => {
		configureRepo(at);
		fs.writeFileSync(path.join(at, "clean.md"), "untouched\n");
		fs.writeFileSync(path.join(at, "contested.md"), "base\n");
		gitAt(at, "add", "--", "clean.md", "contested.md");
		gitAt(at, "commit", "-qm", "base");

		gitAt(at, "checkout", "-qb", "other");
		fs.writeFileSync(path.join(at, "contested.md"), "theirs\n");
		gitAt(at, "commit", "-qm", "theirs", "--", "contested.md");

		gitAt(at, "checkout", "-q", "main");
		fs.writeFileSync(path.join(at, "contested.md"), "ours\n");
		gitAt(at, "commit", "-qm", "ours", "--", "contested.md");

		ignoreFailure(() => gitAt(at, "merge", "other"));
	},
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("the two matchers are not interchangeable", () => {
	it("exempts only the Section A path itself, never a file ending in it", () => {
		expect(sectionAMatcher("CLAUDE.md")("CLAUDE.md")).toBe(true);
		expect(sectionAMatcher("CLAUDE.md")("vendor/x/CLAUDE.md")).toBe(false);
	});

	it("matches an allowlist path written as a bare filename", () => {
		expect(citationMatcher("brand-sheet.md")("docs/notes/brand-sheet.md")).toBe(
			true,
		);
	});

	it("answers opposite ways on the same token", () => {
		const token = "notes.md";
		const file = "docs/notes.md";
		expect(sectionAMatcher(token)(file)).toBe(false);
		expect(citationMatcher(token)(file)).toBe(true);
	});
});

describe("sectionAMatcher", () => {
	it("covers a directory from a trailing /* or /** entry", () => {
		expect(sectionAMatcher("docs/research/*")("docs/research/a.md")).toBe(true);
		expect(sectionAMatcher("docs/research/**")("docs/research/n/b.md")).toBe(
			true,
		);
		expect(sectionAMatcher("docs/research/*")("docs/other.md")).toBe(false);
	});

	it("covers a filename prefix from a bare * entry", () => {
		expect(sectionAMatcher("docs/adr-*")("docs/adr-0001.md")).toBe(true);
		expect(sectionAMatcher("docs/adr-*")("docs/notes.md")).toBe(false);
	});

	it("does not let a literal entry cover a longer path sharing its prefix", () => {
		expect(sectionAMatcher("docs/notes.md")("docs/notes.md.bak")).toBe(false);
	});
});

describe("citationMatcher", () => {
	it("matches on a segment boundary, not mid-segment", () => {
		expect(citationMatcher("notes.md")("docs/release-notes.md")).toBe(false);
		expect(citationMatcher("notes.md")("docs/notes.md")).toBe(true);
	});

	it("matches everything under a directory token", () => {
		expect(citationMatcher("docs/adr/")("docs/adr/0001.md")).toBe(true);
		expect(citationMatcher("adr/")("docs/adr/0001.md")).toBe(true);
	});

	it("treats a trailing * as a directory token", () => {
		expect(citationMatcher("docs/research/*")("docs/research/a.md")).toBe(true);
	});

	it("without a pin, a root-level filename also matches its subdirectory namesake", () => {
		expect(citationMatcher("vitest.config.ts")("vitest.config.ts")).toBe(true);
		expect(
			citationMatcher("vitest.config.ts")("scripts/census/vitest.config.ts"),
		).toBe(true);
	});

	it("a leading ./ pins the token to that exact path only (mantahostels#2699)", () => {
		expect(citationMatcher("./vitest.config.ts")("vitest.config.ts")).toBe(
			true,
		);
		expect(
			citationMatcher("./vitest.config.ts")("scripts/census/vitest.config.ts"),
		).toBe(false);
	});
});

describe("the register's rows", () => {
	const map = [
		"# Doc map",
		"",
		"## Authority classes",
		"",
		"| Class | Meaning |",
		"| `source-of-truth` | owns facts |",
		"",
		"## Section A — document register",
		"",
		"| Path | Role | Class | Update route |",
		"|---|---|---|---|",
		"| `docs/a.md` | a doc | `free-edit` | Direct |",
		"| `docs/b.md`, `docs/c.md` | docs | `binary-asset` | Replace |",
		"| `generated-only` | a class, not a path | `n/a` | — |",
		"| `docs/d.md` | derived from `docs/a.md` | `derived` | Regenerate |",
		"",
		"## Section B — figure registry",
		"",
		"| `docs/phantom.md` | quoted in prose | `free-edit` | Direct |",
	].join("\n");

	it("reads each row's paths and its class cell", () => {
		const paths = ["docs/a.md", "docs/b.md", "docs/c.md", "docs/d.md"];
		expect(registerPaths(map)).toEqual(paths);
		expect(exemptSet(map, paths)).toEqual(new Set(["docs/b.md", "docs/c.md"]));
	});

	it("ignores tables outside Section A", () => {
		expect(registerPaths(map)).not.toContain("docs/phantom.md");
		expect(registerPaths(map)).not.toContain("source-of-truth");
	});

	it("reads only the first cell of a row", () => {
		expect(
			registerPaths(map).filter((p: string) => p === "docs/a.md"),
		).toHaveLength(1);
	});

	it("ignores a row quoted inside a fence, as the region parser does", () => {
		const fenced = [
			"## Section A — document register",
			"",
			"A row looks like this:",
			"",
			"```",
			"| `docs/example.md` | Role | `source-of-truth` | Direct |",
			"```",
			"",
			"| `docs/real.md` | Role | `source-of-truth` | Direct |",
			"",
		].join("\n");
		expect(registerPaths(fenced)).toEqual(["docs/real.md"]);
	});

	it("returns no rows where there is no Section A heading", () => {
		expect(registerPaths("# Doc map\n\n| `docs/a.md` | x | `y` |\n")).toEqual(
			[],
		);
	});
});

describe("registerRowPath", () => {
	const registered = new Set(["docs/a.md", "AGENTS.md"]);

	it("takes the path from the first cell", () => {
		expect(
			registerRowPath(
				"| `docs/a.md` | a doc | `derived` | Direct | `AGENTS.md` |",
				registered,
			),
		).toBe("docs/a.md");
	});

	it("is null on a line that is not a table row", () => {
		expect(registerRowPath("Prose citing `docs/a.md`.", registered)).toBeNull();
	});

	it("is null where the first cell names nothing registered", () => {
		expect(
			registerRowPath("| `docs/gone.md` | a doc |", registered),
		).toBeNull();
	});

	it("ignores a registered path cited in a later cell", () => {
		expect(
			registerRowPath(
				"| `derived` | a class, not a doc | `docs/a.md` |",
				registered,
			),
		).toBeNull();
	});

	it("is null on prose that merely contains a pipe", () => {
		expect(
			registerRowPath("Prose with a | pipe, citing `docs/a.md`.", registered),
		).toBeNull();
	});

	it("does not read the section it sits in — that is the caller's gate", () => {
		expect(registerRowPath("| `AGENTS.md` | anywhere |", registered)).toBe(
			"AGENTS.md",
		);
	});
});

const buildSectionAText = (rows: string[]) =>
	["## Section A — document register", "", ...rows, "", "## Section B"].join(
		"\n",
	);

const scopeIn = (opts: {
	text: string;
	files: string[];
	sidecar?: Record<string, unknown>;
	mapPath?: string;
	checker?: string;
}) => {
	const dir = docRepo.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "scan-scope-")),
		"main",
	);
	const cwd = process.cwd();
	try {
		for (const rel of opts.files) {
			fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
			fs.writeFileSync(path.join(dir, rel), "{}\n");
		}
		gitAt(dir, "add", "-A");
		if (opts.sidecar) {
			fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
			writeSidecar(path.join(dir, "docs", CLASSES_FILE), opts.sidecar);
		}
		process.chdir(dir);
		return scanScope(
			{
				broken: (m: string) => {
					throw new Error(m);
				},
			},
			{
				text: opts.text,
				mapPath: opts.mapPath ?? "docs/doc-map.md",
				checker: opts.checker ?? "none",
			},
		);
	} finally {
		process.chdir(cwd);
		fs.rmSync(dir, { recursive: true, force: true });
	}
};

const exemptSet = (
	text: string,
	files: string[],
	sidecar?: Record<string, unknown>,
) => {
	const scanned = new Set(scopeIn({ text, files, sidecar }).files);
	return new Set(files.filter((f) => !scanned.has(f)));
};

describe("scanScope's class exemptions", () => {
	it("exempts the binary class and nothing else", () => {
		const { files, exemptCount } = scopeIn({
			text: buildSectionAText([
				"| `docs/notes.md` | notes | `free-edit` | Direct |",
				"| `docs/logo.svg` | a logo | `binary-asset` | Replace |",
				"| `docs/live.md` | a doc | `source-of-truth` | Direct |",
			]),
			files: ["docs/notes.md", "docs/logo.svg", "docs/live.md"],
		});
		expect(files).toEqual(["docs/live.md", "docs/notes.md"]);
		expect(exemptCount).toBe(1);
	});

	it("exempts by exact path, not by suffix", () => {
		const { files } = scopeIn({
			text: buildSectionAText([
				"| `CLAUDE.md` | a contract | `binary-asset` | Replace |",
			]),
			files: ["CLAUDE.md", "v/CLAUDE.md"],
		});
		expect(files).toEqual(["v/CLAUDE.md"]);
	});
});

describe("the class sidecar as the register's class source", () => {
	it("names the same file the repo-relative SIDECAR_PATH does", () => {
		const regions = fs.readFileSync("scripts/lib/doc-map-regions.js", "utf8");
		expect(regions).toContain(`SIDECAR_PATH = "docs/${CLASSES_FILE}"`);
	});

	it("takes a row's class from the key its first path holds", () => {
		const map = [
			"## Section A",
			"",
			"| `docs/a.md` | a doc | `free-edit` | Direct |",
			"",
			"## Section B",
		].join("\n");
		const files = ["docs/a.md"];
		expect(
			exemptSet(map, files, {
				"docs/a.md": { class: "binary-asset", classQualifier: null },
			}),
		).toEqual(new Set(files));
		expect(exemptSet(map, files)).toEqual(new Set());
	});

	it("keeps a row's own cell where the sidecar does not key it", () => {
		const map = [
			"## Section A",
			"",
			"| `docs/a.md` | a doc | `binary-asset` | Direct |",
			"",
			"## Section B",
		].join("\n");
		expect(
			exemptSet(map, ["docs/a.md"], {
				"docs/b.md": { class: "free-edit", classQualifier: null },
			}),
		).toEqual(new Set(["docs/a.md"]));
	});

	it("carries a qualifier through, so `includes` still answers the same", () => {
		const map = buildSectionAText([
			"| `docs/a.md` | a doc | `free-edit` | Direct |",
		]);
		expect(
			exemptSet(map, ["docs/a.md"], {
				"docs/a.md": {
					class: "binary-asset",
					classQualifier: "\u00b7 consumer",
				},
			}),
		).toEqual(new Set(["docs/a.md"]));
	});

	it("exempts every file the markdown route did", () => {
		const [exemptByMarkdown, widenedBySidecar] = syntheticPaths(2);
		const map = [
			"## Section A",
			"",
			`| \`${exemptByMarkdown}\` | notes | \`binary-asset\` | Direct |`,
			`| \`${widenedBySidecar}\` | notes | \`free-edit\` | Direct |`,
			"",
			"## Section B",
		].join("\n");
		const sidecar = {
			[widenedBySidecar]: {
				class: "binary-asset",
				classQualifier: null,
			},
		};
		const files = [exemptByMarkdown, widenedBySidecar];
		const fromMarkdown = exemptSet(map, files);
		const fromSidecar = exemptSet(map, files, sidecar);
		expect(fromMarkdown.has(exemptByMarkdown)).toBe(true);
		expect(fromSidecar.has(widenedBySidecar)).toBe(true);
		for (const f of fromMarkdown) expect(fromSidecar.has(f)).toBe(true);
	});

	it("misreads the Class cell of a row whose Role prose holds an escaped `\\|`", () => {
		const map = [
			"## Section A",
			"",
			"| `docs/a.md` | Role text with an escaped \\| pipe | `binary-asset` | Direct |",
			"",
			"## Section B",
		].join("\n");
		expect(exemptSet(map, ["docs/a.md"])).toEqual(new Set());
	});

	it("falls back to the tracked sidecar where none sits beside the map", () => {
		const paths = syntheticPaths(3);
		const text = buildSectionAText([
			"| `docs/logo.svg` | a logo | `binary-asset` | Replace |",
			...paths.map((p) => `| \`${p}\` | notes | \`free-edit\` | Direct |`),
		]);
		const sidecar = syntheticSidecar(paths, () => ({
			class: "binary-asset",
			classQualifier: null,
		}));
		const mapPath = "elsewhere/doc-map.md";
		expect(scopeIn({ text, files: paths, mapPath }).files).toEqual(paths);
		const { files, exemptCount } = scopeIn({
			text,
			files: paths,
			sidecar,
			mapPath,
		});
		expect(files).toEqual([]);
		expect(exemptCount).toBe(paths.length);
	});
});

describe("loadDocClasses's key vocabulary", () => {
	const made: string[] = [];
	afterEach(() => {
		for (const dir of made.splice(0))
			fs.rmSync(dir, { recursive: true, force: true });
	});
	const write = (data: unknown) => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doc-classes-"));
		made.push(dir);
		const file = path.join(dir, "doc-map-classes.json");
		fs.writeFileSync(file, JSON.stringify(data));
		return file;
	};
	const entry = { section: "Docs", class: "source-of-truth" };

	it("takes a path git can track, spaces and accents included", () => {
		expect(
			Object.keys(loadDocClasses(write({ "docs/caf\u00e9 notes.md": entry }))),
		).toEqual(["docs/caf\u00e9 notes.md"]);
	});

	it("refuses a reader outside the three tokens, quoting it and listing them (mantahostels#3412)", () => {
		expect(() =>
			loadDocClasses(write({ "docs/a.md": { ...entry, reader: "humans" } })),
		).toThrow(/reader is "humans" — not one of agent, human, both/);
	});

	it("takes one trailing `*` as a wildcard", () => {
		expect(Object.keys(loadDocClasses(write({ "docs/adr/*": entry })))) //
			.toEqual(["docs/adr/*"]);
	});

	it("refuses a key that is a wildcard and nothing else", () => {
		for (const key of ["*", "**"])
			expect(() => loadDocClasses(write({ [key]: entry }))).toThrow(
				/not a repo-relative path/,
			);
	});

	it("refuses an interior `*`, which is no wildcard here", () => {
		expect(() => loadDocClasses(write({ "docs/*/notes.md": entry }))).toThrow();
	});

	it("refuses a key padded with whitespace at either end", () => {
		for (const key of [" docs/a.md", "docs/a.md ", ""])
			expect(() => loadDocClasses(write({ [key]: entry }))).toThrow();
	});
});

describe("duplicateSidecarKeys", () => {
	it("names a key the bytes carry twice, which JSON.parse hides", () => {
		expect(duplicateSidecarKeys('{"a": 1, "b": 2, "a": 3}')).toEqual(["a"]);
	});

	it("says nothing about a nested key, or one quoted inside a value", () => {
		expect(
			duplicateSidecarKeys('{"a": {"b": 1, "c": 2}, "d": "{\\"a\\": 9}"}'),
		).toEqual([]);
	});

	it("counts a key repeated three times once", () => {
		expect(duplicateSidecarKeys('{"a":1,"a":2,"a":3}')).toEqual(["a"]);
	});

	it("finds none in a well-formed sidecar", () => {
		expect(duplicateSidecarKeys(JSON.stringify(oneOfEachClass()))).toEqual([]);
	});
});

const oneOfEachClass = () =>
	syntheticSidecar(syntheticPaths(DOC_CLASSES.length), (_, i) => ({
		class: DOC_CLASSES[i],
	}));

describe("badClassEntries", () => {
	it("names an entry whose class is outside the five tokens", () => {
		expect(
			badClassEntries({
				"docs/a.md": { class: "stable" },
				"docs/b.md": { class: "derived" },
			}),
		).toEqual([{ path: "docs/a.md", cls: "stable" }]);
	});

	it("names an entry that is not an object at all", () => {
		expect(badClassEntries({ "docs/a.md": null })).toEqual([
			{ path: "docs/a.md", cls: "no object" },
		]);
	});

	it("accepts every one of the five, together as well as alone", () => {
		for (const cls of DOC_CLASSES)
			expect(badClassEntries({ "docs/a.md": { class: cls } })).toEqual([]);
		expect(badClassEntries(oneOfEachClass())).toEqual([]);
	});
});

describe("parseEntries", () => {
	const doc = [
		"### B1 · the take rate",
		"- **Owner:** `docs/a.md`",
		"",
		"### B2 · the AOV",
		"- **Supersedes:** **an earlier figure**",
		"#### a sub-heading ends the entry",
		"stray prose",
		"### C1 · a route",
		"- **Read:** `docs/a.md`",
	].join("\n");

	it("reads id, heading line and body, in document order", () => {
		const figures = parseEntries(doc, /^### (B\d+)/);
		expect(figures.map((f: { id: string }) => f.id)).toEqual(["B1", "B2"]);
		expect(figures[0].heading).toBe("### B1 · the take rate");
		expect(figures[0].lines).toEqual(["- **Owner:** `docs/a.md`", ""]);
	});

	it("stops an entry at the next heading of any depth", () => {
		const [, b2] = parseEntries(doc, /^### (B\d+)/);
		expect(b2.lines).toEqual(["- **Supersedes:** **an earlier figure**"]);
	});

	it("selects a registry by its id prefix", () => {
		expect(parseEntries(doc, /^### (C\d+)/).map((r: { id: string }) => r.id)) //
			.toEqual(["C1"]);
	});
});

const words = (n: number) =>
	Array.from({ length: n }, (_, i) => `w${i}`).join(" ");

describe("an entry's prose count, as overCapEntries reads it", () => {
	const proseWords = (lines: string[]) => {
		const pad = PROSE_CAP_WORDS + 1;
		const [entry] = overCapEntries(
			[
				"## Section B",
				"",
				"### B1 · probe",
				"",
				words(pad),
				...lines,
				"",
				"## Section C",
			].join("\n"),
		);
		return entry.words - pad;
	};

	it("counts a skeleton-only entry as zero prose", () => {
		const lines = [
			"- **Owner:** `docs/a.md`",
			"- **Inputs:** x plus y",
			"- **Restated in:** 2 paths, in `docs/doc-map-restatements.json`.",
			"- **Supersedes:** an earlier figure of three words",
			"- **Settled at #55**",
		];
		expect(proseWords(lines)).toBe(0);
	});

	it("drops a skeleton bullet's indented continuation lines too", () => {
		const lines = [
			"- **Owner:** `docs/a.md` — a long owner line that wraps onto",
			"  a continuation the entry indents under the bullet",
			words(4),
		];
		expect(proseWords(lines)).toBe(4);
	});

	it("counts a plain, unbolded skeleton leader the same as a bold one", () => {
		expect(proseWords(["- Owner: `docs/a.md` plain not bold"])).toBe(0);
	});

	it("counts a non-skeleton bullet — Downstream, a warning marker — as prose", () => {
		const lines = ["- **Downstream (must re-derive):**", words(3)];
		expect(proseWords(lines)).toBe(7);
	});

	it("resumes counting once a skeleton bullet's continuation ends", () => {
		const lines = [
			"- **Settled at #55**, with a continuation line",
			"  still indented under the settled-at bullet",
			"- prose bullet right after, three words",
		];
		expect(proseWords(lines)).toBe(7);
	});

	it("keeps a skeleton bullet's own indented sub-bullets out of prose (mantahostels#1317)", () => {
		const lines = [
			"- **Restated in — 7 paths, in `docs/doc-map-restatements.json`.**",
			"  - `partner-pipeline` (#88) restates the predicate and the gaps",
			"  - a second nested sub-bullet, also skeleton continuation",
		];
		expect(proseWords(lines)).toBe(0);
	});

	it("still counts an indented sub-bullet nested under a prose bullet", () => {
		const lines = [
			"- **Downstream (must re-derive):**",
			"  - a nested sub-bullet under prose, three words",
		];
		expect(proseWords(lines)).toBe(12);
	});

	it("counts an indented sub-bullet opening on a skeleton field word as prose", () => {
		const lines = [
			"- **Downstream (must re-derive):**",
			"  - Owner of the partner fee re-derives from this figure",
			"    a continuation of that prose sub-bullet",
		];
		expect(proseWords(lines)).toBe(20);
	});

	it("keeps a skeleton bullet's continuation across a blank line out of prose", () => {
		const lines = [
			"- **Restated in:** 3 paths, in `docs/doc-map-restatements.json`.",
			"",
			"  - `partner-pipeline` (#88), still this bullet's own value",
			"",
			words(6),
		];
		expect(proseWords(lines)).toBe(6);
	});

	it("ends a skeleton bullet at a top-level line following a blank", () => {
		const lines = ["- **Settled at #55**", "", words(5)];
		expect(proseWords(lines)).toBe(5);
	});
});

describe("overCapEntries", () => {
	const doc = (b1Words: number, b2Words: number) =>
		[
			"## Section B",
			"",
			"### B1 · small",
			"",
			"- **Owner:** x",
			words(b1Words),
			"",
			"### B2 · big",
			"",
			"- **Owner:** x",
			words(b2Words),
			"",
			"## Section C",
		].join("\n");

	it("returns nothing over cap when every entry is under it", () => {
		expect(overCapEntries(doc(3, 5))).toEqual([]);
	});

	it("lists only the entries over cap, largest excess first", () => {
		const text = doc(PROSE_CAP_WORDS + 10, PROSE_CAP_WORDS + 200);
		expect(overCapEntries(text)).toEqual([
			{
				id: "B2",
				words: PROSE_CAP_WORDS + 200,
				excess: 200,
				exemptedAt: null,
			},
			{ id: "B1", words: PROSE_CAP_WORDS + 10, excess: 10, exemptedAt: null },
		]);
	});

	it("treats exactly the cap as not over it", () => {
		expect(overCapEntries(doc(PROSE_CAP_WORDS, 1))).toEqual([]);
	});
});

describe("overCapEntries / staleExemptionMarkers reading the exemption marker", () => {
	const marker = (n: number) =>
		`- **Over cap by ruling (#${n}):** every claim here is load-bearing — never cut one to reach 300; read the count from \`overCapEntries()\`.`;

	const wc = (s: string) => (s.match(/\S+/g) || []).length;

	const docWithMarker = (
		b1BodyWords: number,
		b1Marker: string | null,
		b2Words: number,
	) =>
		[
			"## Section B",
			"",
			"### B1 · small",
			"",
			"- **Owner:** x",
			words(b1BodyWords),
			...(b1Marker === null ? [] : [b1Marker]),
			"",
			"### B2 · big",
			"",
			"- **Owner:** x",
			words(b2Words),
			"",
			"## Section C",
		].join("\n");

	const bodyWordsFor = (target: number, markerLine: string | null) =>
		target - (markerLine === null ? 0 : wc(markerLine));

	const staleRulings = (text: string) =>
		staleExemptionMarkers(text).map(
			(e: { exemptedAt: number }) => e.exemptedAt,
		);

	it("reads exemptedAt off a marked entry's own lines", () => {
		expect(staleRulings(docWithMarker(3, marker(1911), 5))).toEqual([1911]);
	});

	it("reads no marker off an entry that carries none", () => {
		expect(staleRulings(docWithMarker(3, "- **Settled at #1**", 5))).toEqual(
			[],
		);
	});

	it("carries exemptedAt through overCapEntries for a marked over-cap entry", () => {
		const target = PROSE_CAP_WORDS + 10;
		const text = docWithMarker(
			bodyWordsFor(target, marker(1911)),
			marker(1911),
			3,
		);
		expect(overCapEntries(text)).toEqual([
			{ id: "B1", words: target, excess: 10, exemptedAt: 1911 },
		]);
	});

	it("leaves exemptedAt null for an over-cap entry with no marker", () => {
		const target = PROSE_CAP_WORDS + 10;
		const text = docWithMarker(bodyWordsFor(target, null), null, 3);
		expect(overCapEntries(text)).toEqual([
			{ id: "B1", words: target, excess: 10, exemptedAt: null },
		]);
	});

	it("does not count a marker on an indented sub-bullet", () => {
		const subBullet = `  ${marker(1911)}`;
		const target = PROSE_CAP_WORDS + 10;
		const text = docWithMarker(bodyWordsFor(target, subBullet), subBullet, 3);
		expect(overCapEntries(text)).toEqual([
			{ id: "B1", words: target, excess: 10, exemptedAt: null },
		]);
		const underCapText = docWithMarker(
			bodyWordsFor(1, subBullet),
			subBullet,
			3,
		);
		expect(staleExemptionMarkers(underCapText)).toEqual([]);
	});

	it("does not count a marker with an absent or malformed ticket number", () => {
		const noNumber =
			"- **Over cap by ruling (#):** every claim here is load-bearing.";
		const noHash =
			"- **Over cap by ruling (1911):** every claim here is load-bearing.";
		expect(staleRulings(docWithMarker(3, noNumber, 5))).toEqual([]);
		expect(staleRulings(docWithMarker(3, noHash, 5))).toEqual([]);
	});

	it("takes the first marker where an entry carries two", () => {
		const two = `${marker(1911)}\n${marker(1350)}`;
		expect(staleRulings(docWithMarker(3, two, 5))).toEqual([1911]);
	});

	describe("staleExemptionMarkers", () => {
		it("lists a marked entry that has fallen at or under the cap, though overCapEntries no longer sees it", () => {
			const text = docWithMarker(
				bodyWordsFor(PROSE_CAP_WORDS, marker(1911)),
				marker(1911),
				3,
			);
			expect(overCapEntries(text)).toEqual([]);
			expect(staleExemptionMarkers(text)).toEqual([
				{ id: "B1", words: PROSE_CAP_WORDS, exemptedAt: 1911 },
			]);
		});

		it("is empty where a marked entry is still over cap", () => {
			const target = PROSE_CAP_WORDS + 10;
			const text = docWithMarker(
				bodyWordsFor(target, marker(1911)),
				marker(1911),
				3,
			);
			expect(staleExemptionMarkers(text)).toEqual([]);
		});

		it("is empty where no entry carries a marker", () => {
			expect(staleExemptionMarkers(docWithMarker(3, null, 5))).toEqual([]);
		});

		it("ignores a marker outside any §B entry, such as the preamble's own example", () => {
			const text = [
				"## Section B",
				"",
				marker(1911),
				"",
				"### B1 · small",
				"",
				"- **Owner:** x",
				words(3),
				"",
				"## Section C",
			].join("\n");
			expect(staleExemptionMarkers(text)).toEqual([]);
		});
	});

	describe("malformedExemptionMarkers", () => {
		const nearMisses = {
			"colon outside the bold":
				"- **Over cap by ruling (#1911)**: every claim here is load-bearing.",
			"no bold at all":
				"- Over cap by ruling (#1911): every claim here is load-bearing.",
			"an indented sub-bullet":
				"  - **Over cap by ruling (#1911):** every claim here is load-bearing.",
			"no hash before the number":
				"- **Over cap by ruling (1911):** every claim here is load-bearing.",
			"no ticket number":
				"- **Over cap by ruling (#):** every claim here is load-bearing.",
			"a hyphenated adjective":
				"- **Over-cap by ruling (#1911):** every claim here is load-bearing.",
			"lower case": "- **over cap by ruling (#1911):** it is load-bearing.",
			"a bold-italic leader":
				"- ***Over cap by ruling (#1911):*** every claim is load-bearing.",
			"no space after the bullet":
				"-**Over cap by ruling (#1911):** every claim is load-bearing.",
			"a plus-sign bullet":
				"+ **Over cap by ruling (#1911):** every claim is load-bearing.",
		};

		for (const [name, line] of Object.entries(nearMisses))
			it(`reports ${name}, which reads as unexempted`, () => {
				const text = docWithMarker(3, line, 5);
				expect(staleRulings(text)).toEqual([]);
				expect(malformedExemptionMarkers(text)).toEqual([
					{ id: "B1", line: line.trim() },
				]);
			});

		it("is empty on the marker's own correct spelling", () => {
			expect(
				malformedExemptionMarkers(docWithMarker(3, marker(1911), 5)),
			).toEqual([]);
		});

		it("is empty where no entry mentions the marker at all", () => {
			expect(malformedExemptionMarkers(docWithMarker(3, null, 5))).toEqual([]);
		});

		it("stays silent on an echo inside an entry that carries a valid marker", () => {
			const text = [
				"## Section B",
				"",
				"### B1 · small",
				"",
				"- **Owner:** x",
				marker(1911),
				`  ${marker(1911)}`,
				"",
				"## Section C",
			].join("\n");
			expect(staleRulings(text)).toEqual([1911]);
			expect(malformedExemptionMarkers(text)).toEqual([]);
		});

		it("ignores a mid-sentence mention, which nobody could mistake for a bullet", () => {
			const prose =
				"An entry may carry an Over cap by ruling (#1911) marker instead.";
			expect(malformedExemptionMarkers(docWithMarker(3, prose, 5))).toEqual([]);
		});

		it("names every entry where more than one carries a near miss", () => {
			const near = "- Over cap by ruling (#1911): load-bearing.";
			const text = [
				"## Section B",
				"",
				"### B1 · small",
				"",
				"- **Owner:** x",
				near,
				"",
				"### B2 · big",
				"",
				"- **Owner:** x",
				near,
				"",
				"## Section C",
			].join("\n");
			expect(malformedExemptionMarkers(text)).toEqual([
				{ id: "B1", line: near },
				{ id: "B2", line: near },
			]);
		});

		it("ignores a near miss outside any §B entry, such as the preamble's own example", () => {
			const text = [
				"## Section B",
				"",
				"- Over cap by ruling (#1911): the preamble's own gloss.",
				"",
				"### B1 · small",
				"",
				"- **Owner:** x",
				words(3),
				"",
				"## Section C",
			].join("\n");
			expect(malformedExemptionMarkers(text)).toEqual([]);
		});
	});
});

describe("parseSupersedesText", () => {
	it("takes the bullet and its indented continuation, stopping at the next", () => {
		const lines = [
			"- **Supersedes:** the old **$18** AOV,",
			"  measured on retail only.",
			"- **Restated in:** `docs/a.md`",
			"  and its **$45** successor.",
		];
		const text = parseSupersedesText(lines);
		expect(text).toContain("$18");
		expect(text).toContain("retail only");
		expect(text).not.toContain("$45");
	});

	it("answers empty where no bullet supersedes anything", () => {
		expect(parseSupersedesText(["- **Owner:** `docs/a.md`"]).trim()).toBe("");
	});
});

describe("parseRetiredVocabularyText", () => {
	it("takes a line-initial bullet and its indented continuation", () => {
		const lines = [
			"- **Retired vocabulary — grep these:** 3 phrases, in `x.json`.",
			"  **Legitimate hits:** this entry.",
			"- **Owner:** `docs/a.md`",
			"  and its **4 phrases**.",
		];
		const text = parseRetiredVocabularyText(lines);
		expect(text).toContain("3 phrases");
		expect(text).toContain("this entry");
		expect(text).not.toContain("4 phrases");
	});

	it("takes a bullet written with no list marker at all (B15's spelling)", () => {
		expect(
			parseRetiredVocabularyText([
				"**Retired vocabulary — grep these:** 5 phrases, in `x.json`.",
			]),
		).toContain("5 phrases");
	});

	it("takes a mid-line bullet, dropping the run before it (B122's spelling)", () => {
		const text = parseRetiredVocabularyText([
			"- **Rejected at #415:** a hard gate (**7%**). **Retired vocabulary:** 3 phrases, in `x.json`.",
		]);
		expect(text).toContain("3 phrases");
		expect(text).not.toContain("hard gate");
	});

	it("answers null where the entry carries no such bullet", () => {
		expect(parseRetiredVocabularyText(["- **Owner:** `docs/a.md`"])).toBeNull();
	});

	it("answers empty, not null, for a bullet written bare", () => {
		expect(parseRetiredVocabularyText(["- **Retired vocabulary:**"])).toBe("");
	});
});

describe("readTextLines", () => {
	it("reads a text file as lines", () => {
		expect(readTextLines("package.json")?.[0]).toBe("{");
	});

	it("returns null for a path that will not read", () => {
		expect(readTextLines("docs/does-not-exist-here.md")).toBeNull();
	});

	it("returns null for a binary file", () => {
		expect(readTextLines("docs/brand_assets/NunitoSans.ttf")).toBeNull();
	});

	it("returns null when the decode throws, rather than propagating", () => {
		// #6239
		const enormous = Buffer.from("text");
		vi.spyOn(enormous, "toString").mockImplementation(() => {
			throw new Error("Cannot create a string longer than 0x1fffffe8");
		});
		vi.spyOn(fs, "readFileSync").mockReturnValue(enormous);
		expect(readTextLines("docs/enormous.md")).toBeNull();
	});
});

describe("repoRelative", () => {
	it("normalises the spellings of one path to what git states", () => {
		expect(repoRelative("./docs/doc-map.md")).toBe("docs/doc-map.md");
		expect(repoRelative("docs/doc-map.md")).toBe("docs/doc-map.md");
		expect(repoRelative("docs/../docs/doc-map.md")).toBe("docs/doc-map.md");
	});
});

describe("mapSkipLine", () => {
	const docMapPath = "docs/doc-map.md";
	const lines = [
		"# Doc map",
		"",
		"## Section A — document register",
		"The preamble is hand-written.",
		"| `docs/x.md` | a doc | `free-edit` | Direct | — |",
		"| Brand sheet version | `docs/brand-sheet.md` | `DESIGN.md` |",
		"",
		"## Section B — load-bearing figure registry",
		"### B1 · a figure",
	];

	it("scans every other file whole", () => {
		expect(mapSkipLine("docs/x.md", lines, docMapPath)).toBeNull();
	});

	it("skips the map's generated §A register rows and not its prose", () => {
		const skip = mapSkipLine(docMapPath, lines, docMapPath);
		expect(skip?.(4)).toBe(true);
		expect(skip?.(3)).toBe(false);
	});

	it("scans a hand-written §A table row, which registers no path", () => {
		expect(mapSkipLine(docMapPath, lines, docMapPath)?.(5)).toBe(false);
	});

	it("skips §B only for a caller that asks", () => {
		expect(mapSkipLine(docMapPath, lines, docMapPath)?.(8)).toBe(false);
		expect(
			mapSkipLine(docMapPath, lines, docMapPath, { sectionB: true })?.(8),
		).toBe(true);
	});

	it("skips nothing where the map has neither section", () => {
		const bare = ["# Doc map", "| a | row |"];
		expect(
			mapSkipLine(docMapPath, bare, docMapPath, { sectionB: true })?.(1),
		).toBe(false);
	});
});

describe("needlePattern", () => {
	it("matches a sentence-initial copy of a letter-and-digit needle", () => {
		const pattern = needlePattern("call list 23-25");
		expect("Call list 23-25 goes out Monday.").toMatch(pattern);
	});

	it("still stops a letter-and-digit needle matching inside a longer number", () => {
		const pattern = needlePattern("call list 23-25");
		expect("call list 23-25.5 rooms").not.toMatch(pattern);
	});

	it("still stops a pure-number needle matching inside a longer number", () => {
		const pattern = needlePattern("$18");
		expect("$180 and $18.50").not.toMatch(pattern);
		expect("$18 flat").toMatch(pattern);
	});

	it("stops a needle ending in a letter matching inside a longer word", () => {
		expect("400 busy jiffies").not.toMatch(needlePattern("400 B"));
		expect("6 hours").not.toMatch(needlePattern("6 h"));
		expect("a 400 B cap").toMatch(needlePattern("400 B"));
	});

	it("still matches a needle ending in a digit against a figure with its unit attached", () => {
		expect("a 512MB heap").toMatch(needlePattern("512"));
	});

	it("does not match an issue citation carrying the needle's digits (#1875)", () => {
		expect("the stamp (#4821) gate").not.toMatch(needlePattern("4821"));
		expect("see acme/widgets#4821").not.toMatch(needlePattern("4821"));
		expect("a 4821 s run").toMatch(needlePattern("4821"));
	});

	it("does not match the head of a longer comma-grouped number (#1875)", () => {
		expect("38,000,000 characters").not.toMatch(needlePattern("38,000"));
		expect("a 38,000 B cap").toMatch(needlePattern("38,000"));
	});
});

describe("scanScope", () => {
	const map = [
		"## Section A — document register",
		"",
		"| `docs/live.md` | a doc | `free-edit` | Direct |",
		"| `docs/logo.svg` | a logo | `binary-asset` | Replace |",
		"",
		"## Section B",
	].join("\n");

	const stubCtx = () => {
		const broken: string[] = [];
		return {
			broken: (m: string) => {
				broken.push(m);
				throw new Error("broken");
			},
			messages: broken,
		};
	};

	it("drops the class-exempt files and the checker's own two", () => {
		const ctx = stubCtx();
		const { files, exemptCount } = scanScope(ctx, {
			text: map,
			mapPath: "docs/doc-map.md",
			checker: "check-superseded-values",
		});
		expect(files).not.toContain("scripts/check-superseded-values.js");
		expect(files).not.toContain("scripts/check-superseded-values.test.ts");
		expect(files).toContain("package.json");
		expect(exemptCount).toBe(0);
	});

	it("drops the checker's own two and nothing else", () => {
		const { files } = scopeIn({
			text: map,
			checker: "check-superseded-values",
			files: [
				"scripts/check-superseded-values.js",
				"scripts/check-superseded-values.test.ts",
				"scripts/check-retired-vocabulary.js",
				"docs/check-superseded-values.js",
			],
		});
		expect(files.sort()).toEqual([
			"docs/check-superseded-values.js",
			"scripts/check-retired-vocabulary.js",
		]);
	});

	it("drops the dependency lockfiles from a scope that otherwise holds them", () => {
		const ctx = stubCtx();
		expect(readTrackedFiles()).toContain("package-lock.json");
		expect(readTrackedFiles()).toContain("skills-lock.json");
		const { files } = scanScope(ctx, {
			text: map,
			mapPath: "docs/doc-map.md",
			checker: "check-superseded-values",
		});
		expect(files).not.toContain("package-lock.json");
		expect(files).not.toContain("skills-lock.json");
		expect(files).toContain("package.json");
	});

	it("reads a lockfile by basename, at any depth and not by resemblance", () => {
		const { files } = scopeIn({
			text: map,
			files: [
				"vendor/x/package-lock.json",
				"package-lock.json",
				"docs/my-package-lock.json",
				"package.json",
			],
		});
		expect(files).toEqual(["docs/my-package-lock.json", "package.json"]);
	});

	it("drops the recorded session transcripts from a scope that otherwise holds them", () => {
		const recording = "scripts/fixtures/arm-secondary/recorded-69f9fc0f.jsonl";
		expect(readTrackedFiles()).toContain(recording);
		const { files } = scanScope(stubCtx(), {
			text: map,
			mapPath: "docs/doc-map.md",
			checker: "check-machinery-superseded",
		});
		expect(files).not.toContain(recording);
		expect(files).toContain("scripts/lib/arm-secondary.test.ts");
	});

	it("recognises a recording by a recorded-*.jsonl basename under scripts/fixtures/, at any depth", () => {
		const { files } = scopeIn({
			text: map,
			files: [
				"scripts/fixtures/recorded-a.jsonl",
				"scripts/fixtures/x/y/recorded-b.jsonl",
				"scripts/fixtures/x/recorded-c.json",
				"scripts/fixtures/x/not-recorded-d.jsonl",
				"docs/data/recorded-e.jsonl",
			],
		});
		expect(files.sort()).toEqual([
			"docs/data/recorded-e.jsonl",
			"scripts/fixtures/x/not-recorded-d.jsonl",
			"scripts/fixtures/x/recorded-c.json",
		]);
	});

	it("drops the gate judge's labelled cases and the arm tasks' patches, and nothing beside them (#5358)", () => {
		const { files } = scopeIn({
			text: map,
			files: [
				"scripts/fixtures/gate-judge-cases.json",
				"scripts/fixtures/gate-judge-reply.json",
				"scripts/arm-tasks/tasks.json",
				"scripts/arm-tasks/x.fix.patch",
				"scripts/arm-tasks.js",
			],
		});
		expect(files.sort()).toEqual([
			"scripts/arm-tasks.js",
			"scripts/arm-tasks/tasks.json",
			"scripts/fixtures/gate-judge-reply.json",
		]);
	});

	it("drops a dated docs/data snapshot's recorded data and keeps its prose and undated data (#6238)", () => {
		const { files } = scopeIn({
			text: map,
			files: [
				"docs/data/x-baseline-2030-01-02/windows.jsonl",
				"docs/data/x-rounds-2030-01-02/rounds.json",
				"docs/data/x-memory-2030-01-02/w1/base.csv",
				"docs/data/x-census-2030-01-02/rates.md",
				"docs/data/x-runs.jsonl",
			],
		});
		expect(files.sort()).toEqual([
			"docs/data/x-census-2030-01-02/rates.md",
			"docs/data/x-runs.jsonl",
		]);
	});

	it("exempts a file the sidecar classes binary-asset and §A's cell does not", () => {
		const target = "scripts/lib/doc-map.js";
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scanscope-sidecar-"));
		const scratchMap = path.join(dir, "doc-map.md");
		writeSidecar(path.join(dir, CLASSES_FILE), {
			[target]: { class: "binary-asset", classQualifier: null },
		});
		try {
			const ctx = stubCtx();
			const { files } = scanScope(ctx, {
				text: [
					"## Section A — document register",
					"",
					`| \`${target}\` | a doc | \`free-edit\` | Direct |`,
					"",
					"## Section B",
				].join("\n"),
				mapPath: scratchMap,
				checker: "check-superseded-values",
			});
			expect(files).not.toContain(target);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("is BROKEN where Section A parses no row", () => {
		const ctx = stubCtx();
		expect(() =>
			scanScope(ctx, {
				text: "## Section A\n\nNo register yet.\n\n## Section B",
				mapPath: "docs/doc-map.md",
				checker: "check-superseded-values",
			}),
		).toThrow();
		expect(ctx.messages[0]).toContain("no Section A row parsed");
	});
});

describe("coverageMatchers — the core classes", () => {
	const covered = (f: string) =>
		coverageMatchers([]).some((t: (f: string) => boolean) => t(f));

	it("covers the context-cost table an upgrade may seed after init (#679)", () => {
		expect(covered(".claude/plugin-context-cost.json")).toBe(true);
	});

	it("covers the session cost table an upgrade may build after init (#1734)", () => {
		expect(covered("docs/data/session-cost-table.json")).toBe(true);
	});
});

describe("readTrackedFiles", () => {
	it("lists the tracked tree", () => {
		expect(readTrackedFiles()).toContain("package.json");
	});
});

describe("sectionBEntryCount", () => {
	it("counts non-stray ### B<n> headings only", () => {
		const text = [
			"## Section B",
			"",
			"### B1 · Alpha",
			"body",
			"",
			"### B2 · Beta",
			"body",
			"",
			"## Section C",
			"",
			"### B3 · Stray, below Section B",
		].join("\n");
		expect(sectionBEntryCount(text)).toBe(2);
	});
});

describe("sectionBEntryRate", () => {
	let repo: string;
	let cwd: string;
	const mapPath = "docs/doc-map.md";

	const git = (args: string[], env?: Record<string, string>) =>
		execFileSync("git", args, {
			cwd: repo,
			encoding: "utf8",
			env: { ...process.env, ...env },
		});

	const entryDoc = (n: number) => {
		const lines = ["## Section B", ""];
		for (let i = 1; i <= n; i++)
			lines.push(`### B${i} · E${i}`, "", "body", "");
		return lines.join("\n");
	};

	const commitMap = (n: number, daysAgo: number) => {
		fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
		fs.writeFileSync(path.join(repo, mapPath), entryDoc(n));
		const date = new Date(
			Date.now() - daysAgo * 24 * 60 * 60 * 1000,
		).toISOString();
		git(["add", "--", mapPath]);
		git(["commit", "-qm", `map at ${daysAgo}d, ${n} entries`, "--", mapPath], {
			GIT_AUTHOR_DATE: date,
			GIT_COMMITTER_DATE: date,
		});
	};

	beforeEach(() => {
		repo = docRepo.instantiate(
			fs.mkdtempSync(path.join(os.tmpdir(), "doc-map-rate-")),
			"configured",
		);
		cwd = process.cwd();
		process.chdir(repo);
	});

	afterEach(() => {
		process.chdir(cwd);
		fs.rmSync(repo, { recursive: true, force: true });
	});

	it("returns null outside a git repo", () => {
		process.chdir(cwd);
		const outside = fs.mkdtempSync(path.join(os.tmpdir(), "doc-map-norate-"));
		process.chdir(outside);
		try {
			expect(sectionBEntryRate(mapPath, 5)).toBeNull();
		} finally {
			process.chdir(cwd);
			fs.rmSync(outside, { recursive: true, force: true });
		}
	});

	it("divides the delta since 7 days ago by 7", () => {
		commitMap(3, 10);
		commitMap(5, 7);
		commitMap(12, 0);

		const result = sectionBEntryRate(mapPath, 12);
		expect(result).not.toBeNull();
		expect(result?.days).toBeCloseTo(7, 1);
		expect(result?.rate).toBeCloseTo((12 - 5) / 7, 1);
	});

	it("falls back to the oldest commit, and its actual span, when history is under 7 days", () => {
		commitMap(2, 3);
		commitMap(9, 0);

		const result = sectionBEntryRate(mapPath, 9);
		expect(result).not.toBeNull();
		expect(result?.days).toBeCloseTo(3, 1);
		expect(result?.rate).toBeCloseTo((9 - 2) / 3, 1);
	});

	it("returns null with under a day of history — too little span to divide by", () => {
		commitMap(4, 0);
		expect(sectionBEntryRate(mapPath, 4)).toBeNull();
	});

	it("divides by the actual elapsed span, not a capped 7, when the baseline is far older than 7 days", () => {
		commitMap(1, 20);
		commitMap(15, 0);

		const result = sectionBEntryRate(mapPath, 15);
		expect(result).not.toBeNull();
		expect(result?.days).toBeCloseTo(20, 1);
		expect(result?.rate).toBeCloseTo((15 - 1) / 20, 1);
	});

	it("returns null when the baseline commit predates the file's current name", () => {
		const oldPath = "docs/doc-map-old.md";
		fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
		fs.writeFileSync(path.join(repo, oldPath), entryDoc(1));
		const oldDate = new Date(
			Date.now() - 10 * 24 * 60 * 60 * 1000,
		).toISOString();
		git(["add", "--", oldPath]);
		git(["commit", "-qm", "map at 10d under its old name", "--", oldPath], {
			GIT_AUTHOR_DATE: oldDate,
			GIT_COMMITTER_DATE: oldDate,
		});
		git(["mv", oldPath, mapPath]);
		git(["commit", "-qm", "renamed to its current name"]);
		commitMap(9, 0);

		expect(sectionBEntryRate(mapPath, 9)).toBeNull();
	});
});

describe("the pairing faults' datings", () => {
	let repo: string;
	let cwd: string;
	const mapPath = "docs/doc-map.md";

	const git = (args: string[], env?: Record<string, string>) =>
		execFileSync("git", args, {
			cwd: repo,
			encoding: "utf8",
			env: { ...process.env, ...env },
		});

	const commitDated = (
		hoursAgo: number,
		msg: string,
		pathArgs: string[] = [],
	) => {
		const date = new Date(Date.now() - hoursAgo * 60 * 60 * 1000).toISOString();
		git(["commit", "-qm", msg, ...pathArgs], {
			GIT_AUTHOR_DATE: date,
			GIT_COMMITTER_DATE: date,
		});
	};

	const commitFile = (rel: string, hoursAgo: number, msg = `add ${rel}`) => {
		git(["add", "--", rel]);
		commitDated(hoursAgo, msg, ["--", rel]);
	};

	const hours = (ms: number | null) => (ms as number) / (60 * 60 * 1000);

	beforeEach(() => {
		repo = docRepo.instantiate(
			fs.mkdtempSync(path.join(os.tmpdir(), "doc-map-pairing-")),
			"configured",
		);
		cwd = process.cwd();
		process.chdir(repo);
	});

	afterEach(() => {
		process.chdir(cwd);
		fs.rmSync(repo, { recursive: true, force: true });
	});

	it("dates a tracked file (no mapPath) by the oldest commit touching it", () => {
		fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
		fs.writeFileSync(path.join(repo, "docs", "notes.md"), "x\n");
		commitFile("docs/notes.md", 3);

		const now = Date.now();
		const ageMs = buildFileAgeReader(now)("docs/notes.md");
		expect(ageMs).not.toBeNull();
		expect((ageMs as number) / (60 * 60 * 1000)).toBeCloseTo(3, 1);
	});

	const sectionA = (...rows: string[]) =>
		[
			"v1.0 · x",
			"",
			"## Section A",
			"",
			"| Path | Role | Authority |",
			"| --- | --- | --- |",
			...rows,
			"",
			"## Section B",
			"",
		].join("\n");

	it("dates a Section A path string by the oldest commit whose map diff introduces it", () => {
		fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
		fs.writeFileSync(path.join(repo, mapPath), sectionA());
		commitFile(mapPath, 5, "base map");
		fs.writeFileSync(
			path.join(repo, mapPath),
			sectionA("| `docs/ghost.md` | a doc | `stable` |"),
		);
		commitFile(mapPath, 2, "add ghost row");

		const now = Date.now();
		const ageMs = pairingHalfAgeMs("docs/ghost.md", mapPath, now);
		expect(ageMs).not.toBeNull();
		expect((ageMs as number) / (60 * 60 * 1000)).toBeCloseTo(2, 1);
	});

	it("is not misdated by an older §B prose mention of the same path", () => {
		fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
		fs.writeFileSync(
			path.join(repo, mapPath),
			`${sectionA()}\n§B1 — see \`docs/ghost.md\`.\n`,
		);
		commitFile(mapPath, 10, "mention it in §B prose");
		fs.writeFileSync(
			path.join(repo, mapPath),
			`${sectionA("| `docs/ghost.md` | a doc | `stable` |")}\n§B1 — see \`docs/ghost.md\`.\n`,
		);
		commitFile(mapPath, 1, "add the actual §A row");

		const now = Date.now();
		const ageMs = pairingHalfAgeMs("docs/ghost.md", mapPath, now) as number;
		expect(ageMs).not.toBeNull();
		expect(ageMs / (60 * 60 * 1000)).toBeCloseTo(1, 1);
	});

	it("returns null when no commit ever touches the path", () => {
		expect(buildFileAgeReader()("docs/never-committed.md")).toBeNull();
	});

	it("returns null outside a git repo", () => {
		process.chdir(cwd);
		const outside = fs.mkdtempSync(path.join(os.tmpdir(), "doc-map-nogit-"));
		process.chdir(outside);
		try {
			expect(buildFileAgeReader()("docs/whatever.md")).toBeNull();
		} finally {
			process.chdir(cwd);
			fs.rmSync(outside, { recursive: true, force: true });
		}
	});

	it("falls back to the tracked docs/doc-map.md when mapPath has no git identity", () => {
		fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
		fs.writeFileSync(
			path.join(repo, mapPath),
			sectionA("| `docs/ghost.md` | a doc | `stable` |"),
		);
		commitFile(mapPath, 1, "add ghost row");

		const tempCopy = path.join(
			fs.mkdtempSync(path.join(os.tmpdir(), "doc-map-tmpcopy-")),
			"doc-map.md",
		);
		fs.writeFileSync(
			tempCopy,
			fs.readFileSync(path.join(repo, mapPath), "utf8"),
		);
		try {
			const now = Date.now();
			const ageMs = pairingHalfAgeMs("docs/ghost.md", tempCopy, now);
			expect(ageMs).not.toBeNull();
			expect((ageMs as number) / (60 * 60 * 1000)).toBeCloseTo(1, 1);
		} finally {
			fs.rmSync(path.dirname(tempCopy), { recursive: true, force: true });
		}
	});

	it("honours an injected `now` rather than the live clock", () => {
		fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
		fs.writeFileSync(path.join(repo, "docs", "notes.md"), "x\n");
		commitFile("docs/notes.md", 3);

		const frozen = Date.now() + 4 * 60 * 60 * 1000;
		const ageMs = buildFileAgeReader(frozen)("docs/notes.md") as number;
		expect(ageMs / (60 * 60 * 1000)).toBeCloseTo(7, 0);
	});

	it("dates every file from one history walk, its oldest commit each (#3794)", () => {
		fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
		for (const [name, hoursAgo] of [
			["a.md", 9],
			["b.md", 3],
		] as const) {
			fs.writeFileSync(path.join(repo, "docs", name), "x\n");
			commitFile(`docs/${name}`, hoursAgo);
		}
		fs.writeFileSync(path.join(repo, "docs", "a.md"), "y\n");
		commitFile("docs/a.md", 1);

		const now = Date.now();
		const ageOf = buildFileAgeReader(now);
		expect(hours(ageOf("docs/a.md"))).toBeCloseTo(9, 1);

		fs.rmSync(path.join(repo, ".git"), { recursive: true, force: true });
		expect(hours(ageOf("docs/b.md"))).toBeCloseTo(3, 1);
		expect(ageOf("docs/never-committed.md")).toBeNull();
	});

	it("dates a renamed file's new path by the rename, its old path by its first commit", () => {
		fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
		fs.writeFileSync(path.join(repo, "docs", "old.md"), "x\n");
		commitFile("docs/old.md", 9);
		git(["mv", "docs/old.md", "docs/new.md"]);
		commitDated(2, "rename");

		const ageOf = buildFileAgeReader();
		expect(hours(ageOf("docs/new.md"))).toBeCloseTo(2, 1);
		expect(hours(ageOf("docs/old.md"))).toBeCloseTo(9, 1);
	});

	it("dates a file only a merge's resolution added, by that merge", () => {
		fs.writeFileSync(path.join(repo, "base.md"), "x\n");
		commitFile("base.md", 9);
		git(["checkout", "-qb", "side"]);
		fs.writeFileSync(path.join(repo, "side.md"), "x\n");
		commitFile("side.md", 8);
		git(["checkout", "-q", "main"]);
		fs.writeFileSync(path.join(repo, "main.md"), "x\n");
		commitFile("main.md", 7);
		git(["merge", "-q", "--no-commit", "--no-ff", "side"]);
		fs.writeFileSync(path.join(repo, "merged.md"), "x\n");
		git(["add", "merged.md"]);
		commitDated(5, "merge");

		expect(hours(buildFileAgeReader()("merged.md"))).toBeCloseTo(5, 1);
	});

	it("counts a commit on a merged side branch whose merge left the file as main had it", () => {
		fs.writeFileSync(path.join(repo, "base.md"), "x\n");
		commitFile("base.md", 20);
		git(["checkout", "-qb", "side"]);
		fs.writeFileSync(path.join(repo, "both.md"), "same\n");
		commitFile("both.md", 9);
		git(["checkout", "-q", "main"]);
		fs.writeFileSync(path.join(repo, "both.md"), "same\n");
		commitFile("both.md", 3);
		git(["merge", "-q", "--no-edit", "side"]);

		expect(hours(buildFileAgeReader()("both.md"))).toBeCloseTo(9, 1);
	});

	it("reads paths relative to the cwd, as ls-files lists them", () => {
		fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
		fs.writeFileSync(path.join(repo, "docs", "notes.md"), "x\n");
		commitFile("docs/notes.md", 3);
		fs.writeFileSync(path.join(repo, "above.md"), "x\n");
		commitFile("above.md", 3);

		process.chdir(path.join(repo, "docs"));
		const ageOf = buildFileAgeReader();
		expect(hours(ageOf("notes.md"))).toBeCloseTo(3, 1);
		expect(ageOf("above.md")).toBeNull();
	});

	it("reads a path git would quote, byte for byte", () => {
		fs.writeFileSync(path.join(repo, "caf\u00e9 b.md"), "x\n");
		commitFile("caf\u00e9 b.md", 3);

		expect(hours(buildFileAgeReader()("caf\u00e9 b.md"))).toBeCloseTo(3, 1);
	});

	it("PAIRING_GRACE_MS is 6 hours", () => {
		expect(PAIRING_GRACE_MS).toBe(6 * 60 * 60 * 1000);
	});

	it("returns null, not a negative age, for a commit dated in the future", () => {
		fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
		fs.writeFileSync(path.join(repo, "docs", "notes.md"), "x\n");
		commitFile("docs/notes.md", -3);

		expect(buildFileAgeReader()("docs/notes.md")).toBeNull();
	});
});

describe("a conflicted index", () => {
	let repo: string;
	let cwd: string;
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: repo, encoding: "utf8" });

	beforeEach(() => {
		repo = docRepo.instantiate(
			fs.mkdtempSync(path.join(os.tmpdir(), "doc-map-conflict-")),
			"conflicted",
		);
		expect(git("ls-files", "--unmerged")).not.toBe("");

		cwd = process.cwd();
		process.chdir(repo);
	});

	afterEach(() => {
		process.chdir(cwd);
		fs.rmSync(repo, { recursive: true, force: true });
	});

	it("counts a conflicted file once, not once per stage", () => {
		const files: string[] = readTrackedFiles();
		expect(files.filter((f: string) => f === "contested.md")).toHaveLength(1);
		expect(files).toEqual(["clean.md", "contested.md"]);
	});

	it("names the conflicted paths, and only those", () => {
		expect(readConflictedPaths()).toEqual(["contested.md"]);
	});

	it("returns a path holding a tab unescaped", () => {
		const odd = "sp ace\ttab.md";
		fs.writeFileSync(path.join(repo, odd), "ours\n");
		git("add", "--", odd);
		expect(readConflictedPaths()).toEqual(["contested.md"]);
		expect(readTrackedFiles()).toContain(odd);
	});

	it("reports no conflict once the merge is committed", () => {
		fs.writeFileSync(path.join(repo, "contested.md"), "resolved\n");
		git("add", "--", "contested.md");
		git("commit", "-qm", "resolved");
		expect(readConflictedPaths()).toEqual([]);
		expect(readTrackedFiles()).toEqual(["clean.md", "contested.md"]);
	});
});

describe("primeHeadReads", () => {
	let repo: string;
	let cwd: string;
	let calls: string;
	const mapFile = PRIMED_MAP;
	const markFile = PRIMED_MARK;
	const spawned = (sub: string) =>
		fs.existsSync(calls)
			? fs
					.readFileSync(calls, "utf8")
					.split("\n")
					.filter((c) => c.startsWith(sub))
			: [];

	const logGit = (fail = "") => {
		const { git } = writeFaultyGit(
			{ all: true },
			{
				script: `echo "$*" >>${shellQuote(calls)}\n${fail}exec "$REAL_GIT" "$@"`,
			},
			{ under: repo },
		);
		vi.stubEnv("WFC_GIT", git);
	};

	const enter = (variant: "mapped" | "marked") => {
		repo = docRepo.instantiate(
			fs.mkdtempSync(path.join(os.tmpdir(), "doc-map-prime-")),
			variant,
		);
		calls = path.join(repo, ".git", "calls");
		logGit();
		cwd = process.cwd();
		process.chdir(repo);
	};

	afterEach(() => {
		process.chdir(cwd);
		vi.unstubAllEnvs();
		fs.rmSync(repo, { recursive: true, force: true });
	});

	describe("with HEAD holding the map alone", () => {
		beforeEach(() => enter("mapped"));

		it("serves HEAD's map, and an absent mark as absent, from one cat-file", () => {
			const [map, mark] = withGitReadMemo(() => {
				primeHeadReads(mapFile, markFile);
				return [
					readMapTextAt("HEAD", mapFile),
					readHeadHighWaterMark(markFile),
				];
			});
			expect(map).toBe("# Doc map\n");
			expect(mark).toBeNull();
			expect(spawned("cat-file")).toHaveLength(1);
			expect(spawned("show")).toEqual([]);
		});
	});

	describe("with HEAD holding the map and its mark", () => {
		beforeEach(() => enter("marked"));

		it("reads HEAD afresh once a git write drops what it primed", () => {
			const marks = withGitReadMemo(() => {
				primeHeadReads(mapFile, markFile);
				const before = readHeadHighWaterMark(markFile);
				fs.writeFileSync(path.join(repo, markFile), '{ "highWaterMark": 4 }\n');
				execGit(["commit", "-qam", "raise"]);
				return [before, readHeadHighWaterMark(markFile)];
			});
			expect(marks).toEqual([3, 4]);
			expect(spawned("show")).toHaveLength(1);
		});

		it("reads by show where the batch fails, as before it was primed", () => {
			logGit('[ "$1" = cat-file ] && exit 128\n');
			const read = withGitReadMemo(() => {
				primeHeadReads(mapFile, markFile);
				return [
					readMapTextAt("HEAD", mapFile),
					readHeadHighWaterMark(markFile),
				];
			});
			expect(read).toEqual(["# Doc map\n", 3]);
			expect(spawned("cat-file")).toHaveLength(1);
			expect(spawned("show")).toHaveLength(2);
		});
	});
});

describe("the data-file loaders", () => {
	let dir: string;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "doc-map-data-"));
	});
	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});
	const fixture = (data: unknown) => {
		const file = path.join(dir, "data.json");
		fs.writeFileSync(
			file,
			typeof data === "string" ? data : JSON.stringify(data),
		);
		return file;
	};

	const loaders = [
		{
			name: "loadRestatements",
			load: loadRestatements,
			good: { B1: { paths: [{ path: "docs/a.md", locator: "§2" }] } },
		},
		{
			name: "loadSupersededNeedles",
			load: loadSupersededNeedles,
			emptyOk: true,
			good: {
				B1: { needles: [{ needle: "$18", scanned: true }] },
			},
		},
		{
			name: "loadRetiredVocabulary",
			load: loadRetiredVocabulary,
			good: { B1: { phrases: [{ literal: "the call list" }] } },
		},
	] as const;

	describe.each(loaders)("$name", ({ load, good, ...rest }) => {
		it("returns the parsed entries keyed by id", () => {
			expect(load(fixture(good))).toEqual(good);
		});

		it("propagates a missing file with its code, so a caller can tell absence from corruption", () => {
			expect(() => load(path.join(dir, "absent.json"))).toThrow(
				expect.objectContaining({ code: "ENOENT" }),
			);
		});

		it("errors on malformed JSON, naming the file", () => {
			expect(() => load(fixture("{ not json"))).toThrow(/data\.json.*not JSON/);
		});

		it("errors on an empty file", () => {
			expect(() => load(fixture(""))).toThrow(/not JSON/);
		});

		it("errors on a file holding no entries, unless empty is a real state for it", () => {
			if ("emptyOk" in rest) expect(load(fixture({}))).toEqual({});
			else expect(() => load(fixture({}))).toThrow(/holds no entries/);
		});

		it("errors where the top level is not a keyed object", () => {
			expect(() => load(fixture([good.B1]))).toThrow(/keyed by B<n>/);
			expect(() => load(fixture(null))).toThrow(/keyed by B<n>/);
		});

		it("errors on a key that is not a B<n> entry id, naming the key", () => {
			expect(() => load(fixture({ C1: good.B1 }))).toThrow(
				/"C1" is not a B<n>/,
			);
			expect(() => load(fixture({ b1: good.B1 }))).toThrow(
				/"b1" is not a B<n>/,
			);
		});
	});

	describe("loadRestatements", () => {
		it("errors on an entry holding no paths, naming the entry", () => {
			expect(() => loadRestatements(fixture({ B1: { paths: [] } }))).toThrow(
				/B1: paths/,
			);
			expect(() => loadRestatements(fixture({ B1: {} }))).toThrow(/B1: paths/);
		});

		it("rejects the superseded array-per-entry shape outright, naming the entry", () => {
			expect(() =>
				loadRestatements(fixture({ B1: [{ path: "docs/a.md" }] })),
			).toThrow(/B1 holds a non-object item/);
		});

		it("accepts a path stating no locator and no gloss", () => {
			const data = { B1: { paths: [{ path: "docs/a.md" }] } };
			expect(loadRestatements(fixture(data))).toEqual(data);
		});

		it("carries a gloss, an entry note and a known-incomplete date through", () => {
			const data = {
				B1: {
					paths: [
						{ path: "docs/a.md", locator: "§2", gloss: "the launch-gate para" },
					],
					note: "Not a restatement: `docs/b.md` — it carries no figure.",
					knownIncomplete: "2026-08-19",
				},
			};
			expect(loadRestatements(fixture(data))).toEqual(data);
		});

		it("errors on a path still carrying its locator", () => {
			expect(() =>
				loadRestatements(
					fixture({ B1: { paths: [{ path: "docs/a.md L91" }] } }),
				),
			).toThrow(/holds whitespace/);
		});

		it("errors on an empty path, locator or gloss, naming the field", () => {
			expect(() =>
				loadRestatements(fixture({ B1: { paths: [{ path: " " }] } })),
			).toThrow(/B1: path/);
			expect(() =>
				loadRestatements(
					fixture({ B1: { paths: [{ path: "docs/a.md", locator: "" }] } }),
				),
			).toThrow(/locator/);
			expect(() =>
				loadRestatements(
					fixture({ B1: { paths: [{ path: "docs/a.md", gloss: "" }] } }),
				),
			).toThrow(/gloss/);
		});

		it("errors on an empty entry note, naming the entry", () => {
			expect(() =>
				loadRestatements(
					fixture({ B1: { paths: [{ path: "docs/a.md" }], note: "" } }),
				),
			).toThrow(/B1: note/);
		});

		it("errors on a known-incomplete value that is not an ISO date", () => {
			expect(() =>
				loadRestatements(
					fixture({
						B1: {
							paths: [{ path: "docs/a.md" }],
							knownIncomplete: "19 August 2026",
						},
					}),
				),
			).toThrow(/not an ISO YYYY-MM-DD date/);
		});

		it("errors on an unknown field, on the entry and on a path, naming the field", () => {
			expect(() =>
				loadRestatements(
					fixture({ B1: { paths: [{ path: "docs/a.md", line: 91 }] } }),
				),
			).toThrow(/unknown field\(s\) line/);
			expect(() =>
				loadRestatements(
					fixture({ B1: { paths: [{ path: "docs/a.md" }], notes: "x" } }),
				),
			).toThrow(/B1 carries unknown field\(s\) notes/);
		});

		it("errors on a null path item, still naming its entry", () => {
			expect(() =>
				loadRestatements(fixture({ B1: { paths: [null] } })),
			).toThrow(/B1: paths holds a non-object item/);
		});
	});

	describe("loadSupersededNeedles", () => {
		it("keeps the unscanned flag on a multi-value span", () => {
			const data = {
				B9: {
					needles: [
						{ needle: "~4–6% direct all-in vs 12% vendor", scanned: false },
					],
				},
			};
			expect(loadSupersededNeedles(fixture(data))).toEqual(data);
		});

		it("accepts an entry carrying an allowlist", () => {
			const data = {
				B1: {
					needles: [{ needle: "$18", scanned: true }],
					allowlist: [
						{ path: "scripts/lib/doc-map.test.ts", lines: [432, 534] },
						{ path: "docs/compliance/a.md", lines: [] },
					],
				},
			};
			expect(loadSupersededNeedles(fixture(data))).toEqual(data);
		});

		it("errors where the scanned flag is absent or not boolean", () => {
			expect(() =>
				loadSupersededNeedles(
					fixture({ B1: { needles: [{ needle: "$18" }] } }),
				),
			).toThrow(/no boolean scanned flag/);
			expect(() =>
				loadSupersededNeedles(
					fixture({
						B1: { needles: [{ needle: "$18", scanned: "yes" }] },
					}),
				),
			).toThrow(/no boolean scanned flag/);
		});

		it("errors on an empty needle, naming the entry", () => {
			expect(() =>
				loadSupersededNeedles(
					fixture({
						B1: { needles: [{ needle: "", scanned: true }] },
					}),
				),
			).toThrow(/B1: needle/);
		});

		it("errors on an unknown field, naming it", () => {
			expect(() =>
				loadSupersededNeedles(
					fixture({
						B1: {
							needles: [{ needle: "$18", scanned: true, note: "old AOV" }],
						},
					}),
				),
			).toThrow(/unknown field\(s\) note/);
			expect(() =>
				loadSupersededNeedles(
					fixture({
						B1: {
							text: "**$18**.",
							needles: [{ needle: "$18", scanned: true }],
						},
					}),
				),
			).toThrow(/unknown field\(s\) text/);
		});

		it("errors on an entry with no needles, naming the entry", () => {
			expect(() =>
				loadSupersededNeedles(fixture({ B1: { needles: [] } })),
			).toThrow(/B1: needles/);
			expect(() => loadSupersededNeedles(fixture({ B1: [] }))).toThrow(
				/does not hold an object/,
			);
		});

		it("errors on a malformed allowlist, saying what is wrong with it", () => {
			const buildEntry = (allowlist: unknown) => ({
				B1: {
					needles: [{ needle: "$18", scanned: true }],
					allowlist,
				},
			});
			expect(() =>
				loadSupersededNeedles(fixture(buildEntry([{ path: "docs/a.md" }]))),
			).toThrow(/states neither lines nor anchors/);
			expect(() =>
				loadSupersededNeedles(
					fixture(buildEntry([{ path: "docs/a.md", lines: ["L91"] }])),
				),
			).toThrow(/lines is not an array/);
			expect(() =>
				loadSupersededNeedles(fixture(buildEntry([{ path: "", lines: [] }]))),
			).toThrow(/allowlist path/);
			expect(() =>
				loadSupersededNeedles(
					fixture(buildEntry([{ path: "docs/a.md", lines: [0] }])),
				),
			).toThrow(/lines is not an array/);
			expect(() =>
				loadSupersededNeedles(
					fixture(buildEntry([{ path: "docs/a.md", lines: [], note: "x" }])),
				),
			).toThrow(/unknown field\(s\) note/);
		});
	});

	describe("allowlist content anchors", () => {
		const load = (allowlist: unknown) =>
			loadSupersededNeedles(
				fixture({
					B1: {
						needles: [{ needle: "$18", scanned: true }],
						allowlist,
					},
				}),
			);

		it("accepts anchors alone, and beside line pins", () => {
			const data = [
				{ path: "docs/a.md", anchors: ["| v1.2 |"] },
				{ path: "docs/b.md", lines: [7], anchors: ["Desk kill-test"] },
			];
			expect(load(data).B1.allowlist).toEqual(data);
		});

		it("errors on an empty or non-string anchor list", () => {
			expect(() => load([{ path: "docs/a.md", anchors: [] }])).toThrow(
				/anchors is not a non-empty array/,
			);
			expect(() => load([{ path: "docs/a.md", anchors: "v1.2" }])).toThrow(
				/anchors is not a non-empty array/,
			);
			expect(() => load([{ path: "docs/a.md", anchors: [""] }])).toThrow(
				/anchor/,
			);
		});

		it("accepts an anchor scoped to a needle the entry declares", () => {
			const data = [
				{ path: "docs/a.md", anchors: [{ anchor: "| v1.2 |", needle: "$18" }] },
			];
			expect(load(data).B1.allowlist).toEqual(data);
		});

		it("errors on a scoped anchor naming a needle the entry does not declare", () => {
			expect(() =>
				load([
					{
						path: "docs/a.md",
						anchors: [{ anchor: "| v1.2 |", needle: "$40" }],
					},
				]),
			).toThrow(/does not declare as a needle/);
		});

		it("errors on a scoped anchor naming a needle the entry does not scan", () => {
			expect(() =>
				loadSupersededNeedles(
					fixture({
						B1: {
							needles: [
								{ needle: "$18", scanned: true },
								{ needle: "Ruritanian LLC", scanned: false },
							],
							allowlist: [
								{
									path: "docs/a.md",
									anchors: [{ anchor: "| v1.2 |", needle: "Ruritanian LLC" }],
								},
							],
						},
					}),
				),
			).toThrow(/does not declare as a needle/);
		});

		it("errors on a scoped anchor missing either half, naming the missing half", () => {
			expect(() =>
				load([{ path: "docs/a.md", anchors: [{ anchor: "| v1.2 |" }] }]),
			).toThrow(/needle/);
			expect(() =>
				load([{ path: "docs/a.md", anchors: [{ needle: "$18" }] }]),
			).toThrow(/anchor/);
		});

		it("errors on a scoped anchor carrying an unknown field", () => {
			expect(() =>
				load([
					{
						path: "docs/a.md",
						anchors: [{ anchor: "| v1.2 |", needle: "$18", why: "x" }],
					},
				]),
			).toThrow(/why/);
		});

		it("refuses a scoped anchor in the retired-vocabulary data file, saying no needle is in hand", () => {
			expect(() =>
				loadRetiredVocabulary(
					fixture({
						B1: {
							phrases: [{ literal: "the call list" }],
							allowlist: [
								{
									path: "docs/a.md",
									anchors: [{ anchor: "| v1.2 |", needle: "the call list" }],
								},
							],
						},
					}),
				),
			).toThrow(/no needle in hand/);
		});
	});

	describe("resolveAllowlist", () => {
		const lines = ["a stale $18", "| v1.2 | $18 |", "a stale $18"];
		const resolve = (allowlist: AllowlistRow[]) =>
			resolveAllowlist(compileAllowlist(allowlist), "docs/a.md", lines);

		it("allows the line an anchor sits on, and nothing else", () => {
			const { allows, notes } = resolve([
				{ path: "docs/a.md", anchors: ["| v1.2 |"] },
			]);
			expect([1, 2, 3].filter((n) => allows(n))).toEqual([2]);
			expect(notes).toEqual([]);
		});

		it("suppresses only the needle a scoped anchor names", () => {
			const { allows, notes } = resolve([
				{
					path: "docs/a.md",
					anchors: [{ anchor: "| v1.2 |", needle: "$18" }],
				},
			]);
			expect(allows(2, "$18")).toBe(true);
			expect(allows(2, "$40")).toBe(false);
			expect(allows(1, "$18")).toBe(false);
			expect(allows(2)).toBe(false);
			expect(notes).toEqual([]);
		});

		it("keeps a bare anchor suppressing every needle on its line", () => {
			const { allows } = resolve([
				{ path: "docs/a.md", anchors: ["| v1.2 |"] },
			]);
			expect(allows(2, "$40")).toBe(true);
			expect(allows(2)).toBe(true);
		});

		it("carries the needle into the note when a scoped anchor matches no line", () => {
			const { notes } = resolve([
				{ path: "docs/a.md", anchors: [{ anchor: "gone", needle: "$18" }] },
			]);
			expect(notes).toEqual([
				{
					path: "docs/a.md",
					file: "docs/a.md",
					anchor: "gone",
					needle: "$18",
					lines: [],
				},
			]);
		});

		it("ignores a row whose path does not match the file", () => {
			const { allows } = resolve([
				{ path: "docs/other.md", anchors: ["| v1.2 |"] },
			]);
			expect([1, 2, 3].filter((n) => allows(n))).toEqual([]);
		});

		it("allows every line only where a row names neither lines nor anchors", () => {
			expect(
				[1, 2, 3].filter((n) =>
					resolve([{ path: "docs/a.md", lines: [] }]).allows(n),
				),
			).toEqual([1, 2, 3]);
			expect(
				[1, 2, 3].filter((n) =>
					resolve([
						{ path: "docs/a.md", lines: [], anchors: ["| v1.2 |"] },
					]).allows(n),
				),
			).toEqual([2]);
		});

		it("names an anchor that matches no line, or several", () => {
			expect(resolve([{ path: "docs/a.md", anchors: ["gone"] }]).notes).toEqual(
				[
					{
						path: "docs/a.md",
						file: "docs/a.md",
						anchor: "gone",
						needle: null,
						lines: [],
					},
				],
			);
			const spread = resolve([{ path: "docs/a.md", anchors: ["a stale"] }]);
			expect(spread.notes[0].lines).toEqual([1, 3]);
			expect([1, 2, 3].filter((n) => spread.allows(n))).toEqual([]);
		});

		describe("line pins", () => {
			const pinned = (
				allowlist: AllowlistRow[],
				matches?: (t: string) => boolean,
			) =>
				resolveAllowlist(
					compileAllowlist(allowlist),
					"docs/a.md",
					lines,
					matches,
				);
			const holds = (t: string) => t.includes("$18");

			it("says nothing about a pin whose line still carries a phrase", () => {
				const r = pinned([{ path: "docs/a.md", lines: [2] }], holds);
				expect(r.pins).toEqual([]);
				expect([1, 2, 3].filter((n) => r.allows(n))).toEqual([2]);
			});

			it("names a pin whose line matches nothing, quoting the line", () => {
				const r = pinned([{ path: "docs/a.md", lines: [2] }], (t) =>
					t.includes("gone"),
				);
				expect(r.pins).toEqual([
					{
						path: "docs/a.md",
						file: "docs/a.md",
						line: 2,
						text: "| v1.2 | $18 |",
					},
				]);
				expect([1, 2, 3].filter((n) => r.allows(n))).toEqual([2]);
			});

			it("names a pin past the end of the file, and its length", () => {
				const r = pinned([{ path: "docs/a.md", lines: [9] }], holds);
				expect(r.pins).toEqual([
					{ path: "docs/a.md", file: "docs/a.md", line: 9, fileLines: 3 },
				]);
			});

			it("reports no pin at all where the caller passes no predicate", () => {
				expect(pinned([{ path: "docs/a.md", lines: [1, 9] }]).pins).toEqual([]);
			});

			it("ignores a pin on a row whose path is a different file", () => {
				expect(
					pinned([{ path: "docs/other.md", lines: [9] }], holds).pins,
				).toEqual([]);
			});
		});

		describe("whole-file coverage", () => {
			const wholeFile = (
				allowlist: AllowlistRow[],
				matches?: (t: string) => boolean,
			) =>
				resolveAllowlist(
					compileAllowlist(allowlist),
					"docs/a.md",
					lines,
					matches,
				);
			const holds = (t: string) => t.includes("$18");

			it("names a whole-file row whose file matches none of the entry's phrases", () => {
				const r = wholeFile([{ path: "docs/a.md", lines: [] }], (t) =>
					t.includes("gone"),
				);
				expect(r.wholeFileNotes).toEqual([
					{ path: "docs/a.md", file: "docs/a.md" },
				]);
				expect([1, 2, 3].filter((n) => r.allows(n))).toEqual([1, 2, 3]);
			});

			it("says nothing about a whole-file row whose file matches something", () => {
				expect(
					wholeFile([{ path: "docs/a.md", lines: [] }], holds).wholeFileNotes,
				).toEqual([]);
			});

			it("reports nothing where the caller passes no predicate", () => {
				expect(
					wholeFile([{ path: "docs/a.md", lines: [] }]).wholeFileNotes,
				).toEqual([]);
			});

			it("ignores a whole-file row on a different file", () => {
				expect(
					wholeFile([{ path: "docs/other.md", lines: [] }], (t) =>
						t.includes("gone"),
					).wholeFileNotes,
				).toEqual([]);
			});
		});
	});

	describe("loadRetiredVocabulary", () => {
		it("accepts a stem-and-literal phrase with an allowlist", () => {
			const data = {
				B25: {
					phrases: [{ literal: "hand-edit", stem: "hand.edits?" }],
					allowlist: [
						{ path: "docs/a.md", lines: [91, 96] },
						{ path: "docs/b.md", lines: [] },
					],
				},
			};
			expect(loadRetiredVocabulary(fixture(data))).toEqual(data);
		});

		it("errors on an uncompilable stem, naming its entry", () => {
			expect(() =>
				loadRetiredVocabulary(
					fixture({
						B49: { phrases: [{ stem: "(?i)hooksPath.{0,40}relative" }] },
					}),
				),
			).toThrow(/B49: stem .*will not compile/);
		});

		it("errors on a stem holding a literal backspace, naming its entry", () => {
			expect(() =>
				loadRetiredVocabulary(
					fixture({ B38: { phrases: [{ stem: "\bGUARDED\\s*=" }] } }),
				),
			).toThrow(/B38: stem .*literal backspace/);
		});

		it("errors on an empty stem, naming the entry", () => {
			expect(() =>
				loadRetiredVocabulary(fixture({ B30: { phrases: [{ stem: "" }] } })),
			).toThrow(/B30: stem/);
		});

		it("errors on a phrase stating neither literal nor stem", () => {
			expect(() =>
				loadRetiredVocabulary(fixture({ B1: { phrases: [{}] } })),
			).toThrow(/neither literal nor stem/);
		});

		it("errors on a typo'd phrase field, naming it", () => {
			expect(() =>
				loadRetiredVocabulary(
					fixture({ B1: { phrases: [{ literal: "x y", sem: "x.y" }] } }),
				),
			).toThrow(/unknown field\(s\) sem/);
		});

		it("errors on a catastrophic-backtracking stem, naming its entry", () => {
			expect(() =>
				loadRetiredVocabulary(
					fixture({ B1: { phrases: [{ stem: "(word\\s+)+other" }] } }),
				),
			).toThrow(/B1: stem .*backtrack/);
		});

		it("errors on an entry with no phrases, naming the entry", () => {
			expect(() =>
				loadRetiredVocabulary(fixture({ B1: { phrases: [] } })),
			).toThrow(/B1: phrases/);
			expect(() => loadRetiredVocabulary(fixture({ B1: [] }))).toThrow(
				/does not hold an object/,
			);
		});

		it("errors on a malformed allowlist, saying what is wrong with it", () => {
			const buildEntry = (allowlist: unknown) => ({
				B1: { phrases: [{ literal: "x y" }], allowlist },
			});
			expect(() =>
				loadRetiredVocabulary(fixture(buildEntry([{ path: "docs/a.md" }]))),
			).toThrow(/states neither lines nor anchors/);
			expect(() =>
				loadRetiredVocabulary(
					fixture(buildEntry([{ path: "docs/a.md", lines: ["L91"] }])),
				),
			).toThrow(/lines is not an array/);
			expect(() =>
				loadRetiredVocabulary(fixture(buildEntry([{ path: "", lines: [] }]))),
			).toThrow(/allowlist path/);
			expect(() =>
				loadRetiredVocabulary(
					fixture(buildEntry([{ path: "docs/a.md", lines: [0] }])),
				),
			).toThrow(/lines is not an array/);
			expect(() =>
				loadRetiredVocabulary(
					fixture(buildEntry([{ path: "docs/a.md", lines: [], note: "x" }])),
				),
			).toThrow(/unknown field\(s\) note/);
		});
	});
});

describe("readConflictedPaths outside a repo", () => {
	it("answers empty rather than throwing", () => {
		const outside = fs.mkdtempSync(path.join(os.tmpdir(), "doc-map-norepo-"));
		const cwd = process.cwd();
		try {
			process.chdir(outside);
			expect(readConflictedPaths()).toEqual([]);
		} finally {
			process.chdir(cwd);
			fs.rmSync(outside, { recursive: true, force: true });
		}
	});
});

describe("DATA_FILES", () => {
	it("states the six canonical file names", () => {
		expect(DATA_FILES).toEqual({
			restatements: "doc-map-restatements.json",
			supersededNeedles: "doc-map-superseded.json",
			retiredVocabulary: "doc-map-retired-vocabulary.json",
			restatementAllowlist: "doc-map-restatement-allowlist.json",
			highWater: "doc-map-high-water.json",
			admissions: "doc-map-admissions.json",
		});
	});
});

describe("the new-entry cap's git readers", () => {
	let repo: string;
	let cwd: string;
	const mapPath = "docs/doc-map.md";

	const git = (args: string[], env?: Record<string, string>) =>
		execFileSync("git", args, {
			cwd: repo,
			encoding: "utf8",
			env: { ...process.env, ...env },
		});

	const prose = (n: number) =>
		Array.from({ length: n }, (_, i) => `w${i}`).join(" ");

	const doc = (entries: [string, number][]) =>
		[
			"## Section B",
			"",
			...entries.flatMap(([id, n]) => [
				`### ${id} · Figure ${id}`,
				"",
				"- **Owner:** x",
				"",
				prose(n),
				"",
			]),
		].join("\n");

	const commitAtDate = (at: string, text: string, daysAgo: number | null) => {
		fs.mkdirSync(path.join(at, "docs"), { recursive: true });
		fs.writeFileSync(path.join(at, mapPath), text);
		const date =
			daysAgo === null
				? null
				: new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString();
		execFileSync("git", ["add", "--", mapPath], { cwd: at });
		execFileSync(
			"git",
			["commit", "-qm", `map at ${daysAgo ?? 0}d`, "--", mapPath],
			{
				cwd: at,
				env: date
					? { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }
					: process.env,
			},
		);
	};

	const commit = (entries: [string, number][], daysAgo: number) =>
		commitAtDate(repo, doc(entries), daysAgo);

	const seededMap = defineKeyedTemplate(
		(key: { text: string; daysAgo: string }) => (at) => {
			docRepo.instantiate(at, "configured");
			commitAtDate(at, key.text, key.daysAgo ? Number(key.daysAgo) : null);
		},
	);

	const enter = (seeded?: { text: string; daysAgo: number | null }) => {
		if (seeded)
			seededMap.instantiate(repo, {
				text: seeded.text,
				daysAgo: seeded.daysAgo === null ? "" : String(seeded.daysAgo),
			});
		else docRepo.instantiate(repo, "configured");
		process.chdir(repo);
	};

	const seed = (entries: [string, number][], daysAgo: number) =>
		enter({ text: doc(entries), daysAgo });

	beforeEach(() => {
		repo = fs.mkdtempSync(path.join(os.tmpdir(), "doc-map-births-"));
		cwd = process.cwd();
	});

	afterEach(() => {
		process.chdir(cwd);
		fs.rmSync(repo, { recursive: true, force: true });
	});

	describe("the HEAD baseline", () => {
		it("reads HEAD's copy, not the working tree's", () => {
			seed([["B1", 10]], 1);
			const staged = doc([
				["B1", 10],
				["B2", 400],
			]);
			fs.writeFileSync(path.join(repo, mapPath), staged);
			expect(newOverCapEntries(staged, mapPath)).toEqual([
				{ id: "B2", words: 400, excess: 100 },
			]);
		});

		it("falls back to the tracked path for a copy git has never seen", () => {
			seed([["B1", 10]], 1);
			const copy = path.join(repo, "scratch-map.md");
			fs.writeFileSync(copy, doc([["B1", 900]]));
			expect(newOverCapEntries(doc([["B1", 900]]), copy)).toEqual([]);
		});
	});

	describe("newOverCapEntries", () => {
		it("is null where HEAD holds no copy, never an empty list", () => {
			enter();
			expect(newOverCapEntries(doc([["B1", 900]]), mapPath)).toBeNull();
		});

		it("names an added entry over the cap, with its excess", () => {
			seed([["B1", 10]], 1);
			const result = newOverCapEntries(
				doc([
					["B1", 10],
					["B2", 400],
				]),
				mapPath,
			);
			expect(result).toEqual([{ id: "B2", words: 400, excess: 100 }]);
		});

		it("ignores an entry HEAD already holds, however far over the cap", () => {
			seed([["B1", 900]], 1);
			expect(newOverCapEntries(doc([["B1", 950]]), mapPath)).toEqual([]);
		});

		it("ignores an added entry at the cap exactly", () => {
			seed([["B1", 10]], 1);
			expect(
				newOverCapEntries(
					doc([
						["B1", 10],
						["B2", 300],
					]),
					mapPath,
				),
			).toEqual([]);
		});

		it("does not read the other parent's entries as new, mid-merge", () => {
			seed([["B1", 10]], 1);
			git(["checkout", "-qb", "other"]);
			fs.writeFileSync(
				path.join(repo, mapPath),
				doc([
					["B1", 10],
					["B2", 900],
				]),
			);
			git(["add", "--", mapPath]);
			git(["commit", "-qm", "theirs adds a fat B2", "--", mapPath]);
			git(["checkout", "-q", "main"]);
			fs.writeFileSync(path.join(repo, "docs", "other.md"), "ours\n");
			git(["add", "--", "docs/other.md"]);
			git(["commit", "-qm", "ours", "--", "docs/other.md"]);
			git(["merge", "-q", "--no-commit", "--no-ff", "other"]);

			const merged = fs.readFileSync(path.join(repo, mapPath), "utf8");
			expect(newOverCapEntries(merged, mapPath)).toEqual([]);
		});

		it("orders by excess, heaviest first", () => {
			seed([["B1", 10]], 1);
			const result = newOverCapEntries(
				doc([
					["B1", 10],
					["B2", 400],
					["B3", 700],
				]),
				mapPath,
			);
			expect(result?.map((e: { id: string }) => e.id)).toEqual(["B3", "B2"]);
		});
	});

	describe("grownExemptEntries / droppedExemptionMarkers", () => {
		const exemptMarker =
			"- **Over cap by ruling (#1911):** every claim here is load-bearing — never cut one to reach 300; read the count from `overCapEntries()`.";
		const markerWords = (exemptMarker.match(/\S+/g) || []).length;

		const markedDoc = (entries: [string, number, boolean][]) =>
			[
				"## Section B",
				"",
				...entries.flatMap(([id, n, marked]) => [
					`### ${id} · Figure ${id}`,
					"",
					"- **Owner:** x",
					"",
					...(marked ? [exemptMarker] : []),
					prose(marked ? n - markerWords : n),
					"",
				]),
			].join("\n");

		const commitMarked = (entries: [string, number, boolean][]) =>
			commitAtDate(repo, markedDoc(entries), null);

		const seedMarked = (entries: [string, number, boolean][]) =>
			enter({ text: markedDoc(entries), daysAgo: null });

		it("is null where HEAD holds no copy, never an empty list", () => {
			enter();
			expect(
				grownExemptEntries(markedDoc([["B1", 400, true]]), mapPath),
			).toBeNull();
		});

		it("names a marked entry that grew, with what it was and by how much", () => {
			seedMarked([["B1", 400, true]]);
			expect(
				grownExemptEntries(markedDoc([["B1", 420, true]]), mapPath),
			).toEqual([
				{ id: "B1", words: 420, was: 400, growth: 20, exemptedAt: 1911 },
			]);
		});

		it("ignores growth in an over-cap entry carrying no marker", () => {
			seedMarked([["B1", 400, false]]);
			expect(
				grownExemptEntries(markedDoc([["B1", 420, false]]), mapPath),
			).toEqual([]);
		});

		it("ignores a marked entry that shrank", () => {
			seedMarked([["B1", 420, true]]);
			expect(
				grownExemptEntries(markedDoc([["B1", 400, true]]), mapPath),
			).toEqual([]);
		});

		it("ignores a marked entry that held steady", () => {
			seedMarked([["B1", 400, true]]);
			expect(
				grownExemptEntries(markedDoc([["B1", 400, true]]), mapPath),
			).toEqual([]);
		});

		it("ignores a marked entry no committed rev holds", () => {
			seedMarked([["B1", 400, true]]);
			expect(
				grownExemptEntries(
					markedDoc([
						["B1", 400, true],
						["B2", 500, true],
					]),
					mapPath,
				),
			).toEqual([]);
		});

		it("ignores a marked entry that grew but is still under the cap", () => {
			seedMarked([["B1", 200, true]]);
			expect(
				grownExemptEntries(markedDoc([["B1", 250, true]]), mapPath),
			).toEqual([]);
		});

		it("does not read the other parent's growth as this commit's, mid-merge", () => {
			seedMarked([["B1", 400, true]]);
			git(["checkout", "-qb", "other"]);
			fs.writeFileSync(
				path.join(repo, mapPath),
				markedDoc([["B1", 450, true]]),
			);
			git(["add", "--", mapPath]);
			git(["commit", "-qm", "theirs grows B1", "--", mapPath]);
			git(["checkout", "-q", "main"]);
			fs.writeFileSync(path.join(repo, "docs", "other.md"), "ours\n");
			git(["add", "--", "docs/other.md"]);
			git(["commit", "-qm", "ours", "--", "docs/other.md"]);
			git(["merge", "-q", "--no-commit", "--no-ff", "other"]);

			const merged = fs.readFileSync(path.join(repo, mapPath), "utf8");
			expect(grownExemptEntries(merged, mapPath)).toEqual([]);
		});

		it("reads growth a cherry-pick brings in, never taking its source as baseline", () => {
			seedMarked([["B1", 400, true]]);
			git(["checkout", "-qb", "other"]);
			commitMarked([["B1", 450, true]]);
			const sha = git(["rev-parse", "HEAD"]).trim();
			git(["checkout", "-q", "main"]);
			commitMarked([["B1", 410, true]]);
			ignoreFailure(() => git(["cherry-pick", sha]));
			expect(
				git(["rev-parse", "--verify", "--quiet", "CHERRY_PICK_HEAD"]).trim(),
			).toBe(sha);
			expect(
				grownExemptEntries(markedDoc([["B1", 450, true]]), mapPath),
			).toEqual([
				{ id: "B1", words: 450, was: 410, growth: 40, exemptedAt: 1911 },
			]);
		});

		it("ignores the commit that first marks an unmarked over-cap entry", () => {
			seedMarked([["B1", 400, false]]);
			expect(
				grownExemptEntries(markedDoc([["B1", 400, true]]), mapPath),
			).toEqual([]);
		});

		it("still ignores a first marking that also grew the entry", () => {
			seedMarked([["B1", 400, false]]);
			expect(
				grownExemptEntries(markedDoc([["B1", 450, true]]), mapPath),
			).toEqual([]);
		});

		it("orders by growth, largest first", () => {
			seedMarked([
				["B1", 400, true],
				["B2", 400, true],
			]);
			const result = grownExemptEntries(
				markedDoc([
					["B1", 410, true],
					["B2", 450, true],
				]),
				mapPath,
			);
			expect(result?.map((e: { id: string }) => e.id)).toEqual(["B2", "B1"]);
		});

		describe("droppedExemptionMarkers", () => {
			it("is null where HEAD holds no copy, never an empty list", () => {
				enter();
				expect(
					droppedExemptionMarkers(markedDoc([["B1", 400, false]]), mapPath),
				).toBeNull();
			});

			it("names an over-cap entry whose marker went, and the ruling it cited", () => {
				seedMarked([["B1", 400, true]]);
				expect(
					droppedExemptionMarkers(markedDoc([["B1", 400, false]]), mapPath),
				).toEqual([{ id: "B1", words: 400, exemptedAt: 1911 }]);
			});

			it("names it even where the entry did not grow or shrink", () => {
				seedMarked([["B1", 400, true]]);
				expect(
					droppedExemptionMarkers(markedDoc([["B1", 380, false]]), mapPath),
				).toEqual([{ id: "B1", words: 380, exemptedAt: 1911 }]);
			});

			it("ignores an entry drained under the cap in the same commit", () => {
				seedMarked([["B1", 400, true]]);
				expect(
					droppedExemptionMarkers(markedDoc([["B1", 250, false]]), mapPath),
				).toEqual([]);
			});

			it("ignores an over-cap entry no baseline rev marked", () => {
				seedMarked([["B1", 400, false]]);
				expect(
					droppedExemptionMarkers(markedDoc([["B1", 420, false]]), mapPath),
				).toEqual([]);
			});

			it("ignores an entry that still carries its marker", () => {
				seedMarked([["B1", 400, true]]);
				expect(
					droppedExemptionMarkers(markedDoc([["B1", 420, true]]), mapPath),
				).toEqual([]);
			});

			it("reads an indented marker as dropped", () => {
				seedMarked([["B1", 400, true]]);
				const indented = markedDoc([["B1", 400, true]]).replace(
					exemptMarker,
					` ${exemptMarker}`,
				);
				expect(droppedExemptionMarkers(indented, mapPath)).toEqual([
					{ id: "B1", words: 400 - markerWords, exemptedAt: 1911 },
				]);
			});

			it("ignores a marker only the other parent carried, mid-merge", () => {
				seedMarked([["B1", 400, false]]);
				git(["checkout", "-qb", "other"]);
				fs.writeFileSync(
					path.join(repo, mapPath),
					markedDoc([["B1", 400, true]]),
				);
				git(["add", "--", mapPath]);
				git(["commit", "-qm", "theirs marks B1", "--", mapPath]);
				git(["checkout", "-q", "main"]);
				fs.writeFileSync(path.join(repo, "docs", "other.md"), "ours\n");
				git(["add", "--", "docs/other.md"]);
				git(["commit", "-qm", "ours", "--", "docs/other.md"]);
				git(["merge", "-q", "--no-commit", "--no-ff", "other"]);

				expect(
					droppedExemptionMarkers(markedDoc([["B1", 400, false]]), mapPath),
				).toEqual([]);
			});

			it("ignores an entry drained to exactly the cap", () => {
				seedMarked([["B1", 400, true]]);
				expect(
					droppedExemptionMarkers(
						markedDoc([["B1", PROSE_CAP_WORDS, false]]),
						mapPath,
					),
				).toEqual([]);
			});

			it("names an entry one word over the cap", () => {
				seedMarked([["B1", 400, true]]);
				expect(
					droppedExemptionMarkers(
						markedDoc([["B1", PROSE_CAP_WORDS + 1, false]]),
						mapPath,
					),
				).toEqual([{ id: "B1", words: PROSE_CAP_WORDS + 1, exemptedAt: 1911 }]);
			});

			it("ignores a marked entry the working text no longer holds", () => {
				seedMarked([
					["B1", 400, true],
					["B2", 400, true],
				]);
				expect(
					droppedExemptionMarkers(markedDoc([["B2", 400, true]]), mapPath),
				).toEqual([]);
			});

			it("warns on the drop alone across the drop / grow / re-mark sequence", () => {
				seedMarked([["B1", 400, true]]);
				expect(
					droppedExemptionMarkers(markedDoc([["B1", 400, false]]), mapPath),
				).toHaveLength(1);

				commitMarked([["B1", 400, false]]);
				const grown = markedDoc([["B1", 600, false]]);
				expect(droppedExemptionMarkers(grown, mapPath)).toEqual([]);
				expect(grownExemptEntries(grown, mapPath)).toEqual([]);

				commitMarked([["B1", 600, false]]);
				const reMarked = markedDoc([["B1", 600, true]]);
				expect(droppedExemptionMarkers(reMarked, mapPath)).toEqual([]);
				expect(grownExemptEntries(reMarked, mapPath)).toEqual([]);
			});

			it("orders by size, largest first", () => {
				seedMarked([
					["B1", 400, true],
					["B2", 500, true],
				]);
				const result = droppedExemptionMarkers(
					markedDoc([
						["B1", 400, false],
						["B2", 500, false],
					]),
					mapPath,
				);
				expect(result?.map((e: { id: string }) => e.id)).toEqual(["B2", "B1"]);
			});
		});
	});

	describe("readSectionBBirths", () => {
		it("is null outside a git repo", () => {
			process.chdir(cwd);
			const outside = fs.mkdtempSync(path.join(os.tmpdir(), "no-births-"));
			process.chdir(outside);
			try {
				expect(readSectionBBirths(mapPath)).toBeNull();
			} finally {
				process.chdir(cwd);
				fs.rmSync(outside, { recursive: true, force: true });
			}
		});

		it("measures each entry at its BIRTH commit, not at HEAD", () => {
			seed([["B1", 900]], 3);
			commit([["B1", 20]], 1);

			const result = readSectionBBirths(mapPath);
			expect(result?.born).toEqual([
				{ id: "B1", words: 900, sha: expect.any(String) },
			]);
		});

		it("ignores a birth older than the window", () => {
			seed([["B1", 900]], 30);
			commit(
				[
					["B1", 900],
					["B2", 400],
				],
				1,
			);

			expect(
				readSectionBBirths(mapPath)?.born.map((b: { id: string }) => b.id),
			).toEqual(["B2"]);
		});

		it("does not read a MOVED entry as a birth", () => {
			seed(
				[
					["B1", 10],
					["B2", 400],
				],
				30,
			);
			commit(
				[
					["B2", 400],
					["B1", 10],
				],
				1,
			);

			expect(readSectionBBirths(mapPath)?.born).toEqual([]);
		});

		it("reports the window it measured over", () => {
			seed([["B1", 10]], 1);
			expect(readSectionBBirths(mapPath)?.days).toBe(7);
		});

		it("honours a window the caller narrows", () => {
			seed([["B1", 10]], 5);
			commit(
				[
					["B1", 10],
					["B2", 20],
				],
				1,
			);

			const day2 = readSectionBBirths(mapPath, 2 * 24 * 60 * 60 * 1000);
			expect(day2?.days).toBe(2);
			expect(day2?.born.map((b: { id: string }) => b.id)).toEqual(["B2"]);
		});
	});
});

describe("Section A rendering", () => {
	const buildEntry = (over: Partial<DocClassEntry> = {}): DocClassEntry => ({
		section: "Research runs",
		class: "free-edit",
		classQualifier: null,
		role: null,
		route: null,
		consumes: null,
		...over,
	});

	const map = (rows: string[], section = "Research runs") =>
		[
			"# Doc map",
			"",
			"v1.0 · 5 August 2026",
			"",
			"## Section A — document register",
			"",
			"Preamble prose that the generator must not touch.",
			"",
			`### ${section}`,
			"",
			"Subsection prose, also untouched.",
			"",
			REGISTER_HEADER,
			REGISTER_SEP,
			...rows,
			"",
			"## Section B — figure registry",
			"",
		].join("\n");

	const renderedRow = (p: string, e: DocClassEntry): string =>
		renderSectionA(map([], "Book notes"), {
			[p]: { ...e, section: "Book notes" },
		})
			.split("\n")
			.find((l: string) => l.startsWith(`| \`${p}\` |`)) ??
		expect.fail(`no rendered row for ${p}`);

	const defaultRole = (p: string) =>
		renderedRow(p, buildEntry()).split(" | ")[1];

	describe("the default Role", () => {
		it("names a research note by its stem and its directory's kind", () => {
			expect(defaultRole("docs/research/foo-bar.md")).toBe(
				"Foo bar — research run",
			);
		});

		it("takes a SKILL.md's title from its directory, not its filename", () => {
			expect(defaultRole(".claude/skills/tdd/SKILL.md")).toBe("Tdd — skill");
		});

		it("leaves an acronym-named root contract spelled as its filename", () => {
			expect(defaultRole("CLAUDE.md")).toBe("CLAUDE.md");
		});

		it("says what a wildcard covers", () => {
			expect(defaultRole("docs/adr/*")).toBe(
				"Every file under `docs/adr/` — architecture decision records",
			);
		});

		it("falls back to the extension where no directory places the file", () => {
			expect(defaultRole("docs/x/thing.csv")).toBe("Thing — data table");
		});

		it("gives a .md outside every known directory no kind clause at all", () => {
			expect(defaultRole("docs/lean-canvas.md")).toBe("Lean canvas");
		});
	});

	describe("a rendered row", () => {
		it("defaults Role, Update route and Consumes from the class", () => {
			expect(renderedRow("docs/research/foo.md", buildEntry())).toBe(
				"| `docs/research/foo.md` | Foo — research run | " +
					"`free-edit` | Direct | — |",
			);
		});

		it("prefers every override the sidecar sets", () => {
			expect(
				renderedRow(
					"docs/research/foo.md",
					buildEntry({
						role: "⚠ superseded by bar.md",
						route: "Never edit — it predates the result",
						consumes: [
							{ kind: "issue", ref: "1" },
							{ kind: "issue", ref: "2" },
						],
					}),
				),
			).toBe(
				"| `docs/research/foo.md` | ⚠ superseded by bar.md | " +
					"`free-edit` | Never edit — it predates the result | " +
					"#1 · #2 |",
			);
		});

		it("names an adopter's own folder only through its sidecar role (#446)", () => {
			expect(defaultRole("docs/brand-assets/*")).toBe(
				"Every file under `docs/brand-assets/`",
			);
			expect(defaultRole("docs/brand_assets/*")).toBe(
				"Every file under `docs/brand_assets/`",
			);
			const role = "Every file under `docs/brand-assets/` — brand assets";
			expect(
				renderedRow(
					"docs/brand-assets/*",
					buildEntry({ class: "binary-asset", role }),
				),
			).toBe(
				`| \`docs/brand-assets/*\` | ${role} | \`binary-asset\` | Replace the file | — |`,
			);
		});

		it("gives mantahostels' compliance and notes folders no core noun (#454)", () => {
			expect(defaultRole("docs/compliance/adequacy-singapore.md")).toBe(
				"Adequacy singapore",
			);
			expect(defaultRole("docs/notes/momtest.md")).toBe("Momtest");
			expect(defaultRole("docs/compliance/*")).toBe(
				"Every file under `docs/compliance/`",
			);
		});

		it("renders a dual-class judgement's qualifier beside its class", () => {
			expect(
				renderedRow(
					"AGENTS.md",
					buildEntry({
						class: "source-of-truth",
						classQualifier: "(for code rules) · consumer (for invariants)",
					}),
				),
			).toContain(
				"| `source-of-truth` (for code rules) · consumer (for invariants) |",
			);
		});

		it("escapes a `|` inside a class qualifier, which §A invites (mantahostels#2507)", () => {
			const line = renderedRow(
				"docs/research/foo.md",
				buildEntry({ classQualifier: "· restates `a | b`" }),
			);
			expect(line).toContain("`a \\| b`");
			expect(line.split(/(?<!\\)\|/)).toHaveLength(7);
		});

		it("escapes a `|` inside a cell, which would otherwise split the row (mantahostels#1863)", () => {
			const line = renderedRow(
				"docs/research/foo.md",
				buildEntry({ role: "it split pipelines on a bare `|`" }),
			);
			expect(line).toContain("bare `\\|`");
			expect(line.split(/(?<!\\)\|/)).toHaveLength(7);
		});

		it("escapes a `\\` before a `|`, which would otherwise unescape the break (#3364)", () => {
			const line = renderedRow(
				"docs/research/foo.md",
				buildEntry({ role: "quotes `a \\| b`" }),
			);
			expect(line).toContain("`a \\\\\\| b`");
			expect(line.match(/(?<!\\)(?:\\\\)*\|/g)).toHaveLength(6);
		});

		it("renders each kind in the form §A prints it, joined ` · `", () => {
			expect(
				renderedRow(
					"docs/research/foo.md",
					buildEntry({
						consumes: [
							{ kind: "path", ref: "scripts/toggle-mode.sh" },
							{ kind: "glob", ref: "docs/research/*" },
							{ kind: "figure", ref: "B68" },
							{ kind: "issue", ref: "457" },
							{ kind: "external", ref: "~/.claude/statusline.sh" },
							{ kind: "note", ref: "process.execPath" },
						],
					}),
				),
			).toContain(
				"| `scripts/toggle-mode.sh` · `docs/research/*` · §B68 · #457 · " +
					"`~/.claude/statusline.sh` · `process.execPath` |",
			);
		});

		it("suffixes a reference's gloss, which is why the edge exists", () => {
			expect(
				renderedRow(
					"docs/research/foo.md",
					buildEntry({
						consumes: [
							{ kind: "path", ref: "a.md", gloss: "the loop it delegates to" },
							{ kind: "figure", ref: "B7" },
						],
					}),
				),
			).toContain("| `a.md` (the loop it delegates to) · §B7 |");
		});

		it("escapes a `|` inside a composed Consumes cell (mantahostels#1863)", () => {
			const line = renderedRow(
				"docs/research/foo.md",
				buildEntry({
					consumes: [{ kind: "note", ref: "a | b", gloss: "split | here" }],
				}),
			);
			expect(line).toContain("`a \\| b` (split \\| here)");
			expect(line.split(/(?<!\\)\|/)).toHaveLength(7);
		});

		it("renders a null Consumes as the em dash, as 63 rows rely on", () => {
			expect(
				renderedRow("docs/research/foo.md", buildEntry({ consumes: null })),
			).toMatch(/ \| — \|$/);
		});
	});

	describe("pair-scope prefixes (mantahostels#2647)", () => {
		const buildCell = (consumes: unknown[]) => ({
			"docs/research/foo.md": { class: "hand-written", consumes },
		});

		it("accepts a prefix naming the reference immediately before it", () => {
			expect(
				pairScopeFaults(
					buildCell([
						{ kind: "figure", ref: "B243" },
						{
							kind: "issue",
							ref: "1564",
							gloss: "with §B243: the pair this covers",
						},
					]),
				),
			).toEqual([]);
		});

		it("reports a prefix naming a reference that is not the one before it", () => {
			const faults = pairScopeFaults(
				buildCell([
					{ kind: "figure", ref: "B243" },
					{ kind: "issue", ref: "99" },
					{
						kind: "issue",
						ref: "1564",
						gloss: "with §B243: the pair this covers",
					},
				]),
			);
			expect(faults).toHaveLength(1);
			expect(faults[0].ref).toBe("#1564");
			expect(faults[0].why).toContain("the reference before it is #99");
		});

		it("reports a prefix on the cell's first reference, which has no neighbour", () => {
			const faults = pairScopeFaults(
				buildCell([
					{ kind: "issue", ref: "1564", gloss: "with §B243: nothing precedes" },
				]),
			);
			expect(faults).toHaveLength(1);
			expect(faults[0].why).toContain("nothing precedes it");
		});

		it("compares against the printed form, so a path prefix takes its backticks", () => {
			expect(
				pairScopeFaults(
					buildCell([
						{ kind: "path", ref: "a.md" },
						{ kind: "path", ref: "b.md", gloss: "with `a.md`: the pair" },
					]),
				),
			).toEqual([]);
			expect(
				pairScopeFaults(
					buildCell([
						{ kind: "figure", ref: "B1" },
						{ kind: "path", ref: "b.md", gloss: "with `B1`: the pair" },
					]),
				),
			).toHaveLength(1);
		});

		it("reads prose opening `with ` as prose, not a malformed prefix", () => {
			expect(
				pairScopeFaults(
					buildCell([
						{ kind: "figure", ref: "B1" },
						{
							kind: "path",
							ref: "b.md",
							gloss: "with care: the caveat it carries",
						},
					]),
				),
			).toEqual([]);
		});

		it("leaves an element of an unknown kind to the shape assertion", () => {
			expect(
				pairScopeFaults(
					buildCell([
						{ kind: "figure", ref: "B1" },
						{ kind: "card", ref: "x", gloss: "with §B9: the pair" },
					]),
				),
			).toEqual([]);
		});

		it("leaves a plural-worded gloss alone — it carries its own scope", () => {
			expect(
				pairScopeFaults(
					buildCell([
						{ kind: "issue", ref: "467" },
						{ kind: "issue", ref: "557", gloss: "the severance rulings" },
					]),
				),
			).toEqual([]);
		});

		it("reads the prefix only at the gloss's head, never mid-sentence", () => {
			const firstFaults = (gloss?: unknown) =>
				pairScopeFaults(buildCell([{ kind: "issue", ref: "1564", gloss }]));
			expect(firstFaults("the rule it works with §B243: not a prefix")).toEqual(
				[],
			);
			expect(firstFaults("with §B243: a prefix")[0].why).toMatch(
				/^scopes back to §B243,/,
			);
			expect(firstFaults(undefined)).toEqual([]);
		});

		it("skips a cell whose consumes is not a list, which assertion 25 owns", () => {
			expect(
				pairScopeFaults({
					"docs/research/foo.md": { class: "hand-written", consumes: "legacy" },
				}),
			).toEqual([]);
		});
	});

	describe("rendering §A into the map", () => {
		const tableSection = "Book notes";
		const tableMap = (rows: string[]) => map(rows, tableSection);
		const tableEntry = (over: Record<string, unknown> = {}) =>
			buildEntry({ section: tableSection, ...over });

		it("replaces the table's rows and leaves every other byte alone", () => {
			const before = tableMap([
				"| `docs/notes/old.md` | hand-written | x | y | z |",
			]);
			const after = renderSectionA(before, {
				"docs/notes/foo.md": tableEntry(),
			});
			expect(after).toContain(
				"Preamble prose that the generator must not touch.",
			);
			expect(after).toContain("Subsection prose, also untouched.");
			expect(after).toContain("| `docs/notes/foo.md` |");
			expect(after).not.toContain("hand-written");
		});

		it("is idempotent", () => {
			const sidecar = {
				"docs/notes/b.md": tableEntry(),
				"docs/notes/a.md": tableEntry(),
			};
			const once = renderSectionA(tableMap([]), sidecar);
			expect(renderSectionA(once, sidecar)).toBe(once);
		});

		it("sorts rows by path, so two sessions' registrations diff readably", () => {
			const out = renderSectionA(tableMap([]), {
				"docs/notes/z.md": tableEntry(),
				"docs/notes/a.md": tableEntry(),
			});
			expect(out.indexOf("`docs/notes/a.md`")).toBeLessThan(
				out.indexOf("`docs/notes/z.md`"),
			);
		});

		it("swallows a blank line a row run is broken by, which ends the table in GFM", () => {
			const broken = tableMap([
				"| `docs/notes/a.md` | x | y | z | w |",
				"",
				"| `docs/notes/b.md` | x | y | z | w |",
			]);
			const out = renderSectionA(broken, {
				"docs/notes/a.md": tableEntry(),
				"docs/notes/b.md": tableEntry(),
			});
			const rows = out.split("\n").filter((l: string) => l.startsWith("| `"));
			expect(rows).toHaveLength(2);
		});

		it("gives a section §A has no heading for one, after the last table", () => {
			const out = renderSectionA(tableMap([]), {
				"docs/notes/a.md": tableEntry(),
				"docs/other/b.md": tableEntry({ section: "Sync artefacts" }),
			});
			expect(out).toContain("### Sync artefacts");
			expect(out.indexOf("### Sync artefacts")).toBeLessThan(
				out.indexOf("## Section B"),
			);
		});

		it("leaves a §A carrying no register table untouched", () => {
			const noTable =
				"# Doc map\n\n## Section A\n\nprose only\n\n## Section B\n";
			expect(
				renderSectionA(noTable, { "docs/research/a.md": buildEntry() }),
			).toBe(noTable);
		});
	});

	describe("rendering a LIST_SECTIONS subsection", () => {
		it("renders paths as a marked list carrying the class once", () => {
			const out = renderSectionA(
				map(["| `docs/research/old.md` | long role prose | x | y | z |"]),
				{
					"docs/research/a.md": buildEntry(),
					"docs/research/b.md": buildEntry(),
				},
			);
			expect(out).toContain("<!-- register-list: free-edit -->");
			expect(out).toContain("- `docs/research/a.md`");
			expect(out).toContain("- `docs/research/b.md`");
			expect(out).toContain("<!-- /register-list -->");
			expect(out).not.toContain(REGISTER_HEADER);
			expect(out).not.toContain("long role prose");
		});

		it("drops the role, route and consumes a table row would have carried", () => {
			const out = renderSectionA(map([]), {
				"docs/research/a.md": buildEntry({
					role: "an abstract nobody looks up",
					route: "Edit through the research skill",
					consumes: [{ kind: "issue", ref: "2743" }],
				}),
			});
			expect(out).not.toContain("an abstract nobody looks up");
			expect(out).not.toContain("Edit through the research skill");
		});

		it("is idempotent, so a second generator run makes no diff", () => {
			const sidecar = {
				"docs/research/b.md": buildEntry(),
				"docs/research/a.md": buildEntry(),
			};
			const once = renderSectionA(map([]), sidecar);
			expect(renderSectionA(once, sidecar)).toBe(once);
		});

		it("re-renders an already-listed subsection, picking up a new path", () => {
			const sidecar = { "docs/research/a.md": buildEntry() };
			const once = renderSectionA(map([]), sidecar);
			const twice = renderSectionA(once, {
				...sidecar,
				"docs/research/b.md": buildEntry(),
			});
			expect(twice).toContain("- `docs/research/b.md`");
			expect(twice.match(/<!-- register-list:/g)).toHaveLength(1);
			expect(twice).toContain("Subsection prose, also untouched.");
		});

		it("falls back to the table where the rows disagree on a class", () => {
			const out = renderSectionA(map([]), {
				"docs/research/a.md": buildEntry(),
				"docs/research/b.md": buildEntry({ class: "hand-written" }),
			});
			expect(out).toContain(REGISTER_HEADER);
			expect(out).not.toContain("<!-- register-list:");
		});

		it("keeps every listed path readable to the parser", () => {
			const out = renderSectionA(map([]), {
				"docs/research/a.md": buildEntry(),
				"docs/research/b.md": buildEntry(),
			});
			expect(registerPaths(out)).toEqual([
				"docs/research/a.md",
				"docs/research/b.md",
			]);
		});

		it("keeps a listed binary-asset file exempt from the wording scans", () => {
			const out = renderSectionA(map([]), {
				"docs/research/a.md": buildEntry({ class: "binary-asset" }),
			});
			const { files, exemptCount } = scopeIn({
				text: out,
				files: ["docs/research/a.md"],
			});
			expect(files).toEqual([]);
			expect(exemptCount).toBe(1);
		});

		it("reads a path only between the markers, never a bullet in prose", () => {
			const stray = [
				"# Doc map",
				"",
				"## Section A",
				"",
				"- `docs/research/loose.md`",
				"",
				"## Section B",
				"",
			].join("\n");
			expect(registerPaths(stray)).toEqual([]);
		});

		describe("an unclosed register-list marker", () => {
			const unclosed = [
				"# Doc map",
				"",
				"## Section A — document register",
				"",
				"### Research runs",
				"",
				"<!-- register-list: free-edit -->",
				"- `docs/research/a.md`",
				"",
				"### Book notes",
				"",
				"Book notes prose that must survive.",
				"",
				REGISTER_HEADER,
				REGISTER_SEP,
				"| `docs/notes/b.md` | r | `hand-written` | Direct | — |",
				"",
				"## Section B — figure registry",
				"",
			].join("\n");

			it("leaves the later subsection's prose, heading and rows standing", () => {
				const out = renderSectionA(unclosed, {
					"docs/research/a.md": buildEntry(),
					"docs/notes/b.md": buildEntry({
						section: "Book notes",
						class: "hand-written",
					}),
				});
				expect(out).toContain("### Book notes");
				expect(out).toContain("Book notes prose that must survive.");
				expect(out).toContain("| `docs/notes/b.md` |");
			});

			it("does not drop the later subsection's rows from the register", () => {
				expect(registerPaths(unclosed)).toEqual([
					"docs/research/a.md",
					"docs/notes/b.md",
				]);
			});
		});

		it("swallows a second list under one heading, its paths having moved up", () => {
			const twoLists = map([]).replace(
				`${REGISTER_HEADER}\n${REGISTER_SEP}`,
				[
					"<!-- register-list: free-edit -->",
					"- `docs/research/a.md`",
					"<!-- /register-list -->",
					"",
					"<!-- register-list: free-edit -->",
					"- `docs/research/b.md`",
					"<!-- /register-list -->",
				].join("\n"),
			);
			const out = renderSectionA(twoLists, {
				"docs/research/a.md": buildEntry(),
				"docs/research/b.md": buildEntry(),
			});
			expect(out.match(/<!-- register-list:/g)).toHaveLength(1);
			expect(out).toContain("- `docs/research/a.md`");
			expect(out).toContain("- `docs/research/b.md`");
		});

		it("re-renders a list under a heading no longer in LIST_SECTIONS as a table", () => {
			const listed = renderSectionA(map([]), {
				"docs/research/a.md": buildEntry(),
			});
			const moved = listed.replace("### Research runs", "### Book notes");
			const out = renderSectionA(moved, {
				"docs/research/a.md": buildEntry({ section: "Book notes" }),
			});
			expect(out).toContain(REGISTER_HEADER);
			expect(out).not.toContain("<!-- register-list:");
		});

		it("is idempotent on the mixed-class fallback too", () => {
			const sidecar = {
				"docs/research/a.md": buildEntry(),
				"docs/research/b.md": buildEntry({ class: "hand-written" }),
			};
			const once = renderSectionA(map([]), sidecar);
			expect(renderSectionA(once, sidecar)).toBe(once);
		});

		it("falls back to the table on an empty class, which no marker can carry", () => {
			const out = renderSectionA(map([]), {
				"docs/research/a.md": buildEntry({ class: "" }),
			});
			expect(out).toContain(REGISTER_HEADER);
			expect(out).not.toContain("<!-- register-list:");
		});

		it("names the path a list line registers, and nothing else", () => {
			expect(registerListPath("- `docs/research/a.md`")).toBe(
				"docs/research/a.md",
			);
			expect(registerListPath("- `not-a-path`")).toBe(null);
			expect(registerListPath("- some prose")).toBe(null);
			expect(registerListPath("| `docs/research/a.md` | x |")).toBe(null);
		});
	});

	describe("the role word cap", () => {
		it("names an override over the cap, with its excess", () => {
			const over = Array.from(
				{ length: ROLE_CAP_WORDS + 5 },
				(_, i) => `w${i}`,
			).join(" ");
			expect(
				overCapRoles({ "docs/research/a.md": buildEntry({ role: over }) }),
			).toEqual([
				{ path: "docs/research/a.md", words: ROLE_CAP_WORDS + 5, excess: 5 },
			]);
		});

		it("passes an override at exactly the cap, and a null one", () => {
			const at = Array.from({ length: ROLE_CAP_WORDS }, (_, i) => `w${i}`).join(
				" ",
			);
			expect(
				overCapRoles({
					"docs/research/a.md": buildEntry({ role: at }),
					"docs/research/b.md": buildEntry(),
				}),
			).toEqual([]);
		});
	});

	describe("the sidecar loader", () => {
		let dir: string;
		beforeEach(() => {
			dir = fs.mkdtempSync(path.join(os.tmpdir(), "doc-classes-"));
		});
		afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

		const writeRawSidecar = (data: unknown) => {
			const f = path.join(dir, "doc-map-classes.json");
			fs.writeFileSync(f, JSON.stringify(data));
			return f;
		};

		it("loads a well-formed sidecar", () => {
			const f = writeRawSidecar({ "docs/research/a.md": buildEntry() });
			expect(Object.keys(loadDocClasses(f))).toEqual(["docs/research/a.md"]);
		});

		it("refuses a class outside the six documented tokens", () => {
			const f = writeRawSidecar({
				"docs/research/a.md": buildEntry({ class: "stable" }),
			});
			expect(() => loadDocClasses(f)).toThrow(/not one of/);
		});

		it("refuses an entry with a key nothing renders", () => {
			const f = writeRawSidecar({
				"docs/research/a.md": { ...buildEntry(), authority: "x" },
			});
			expect(() => loadDocClasses(f)).toThrow(/authority/);
		});

		it("refuses an empty section, which would render a headingless row", () => {
			const f = writeRawSidecar({
				"docs/research/a.md": buildEntry({ section: "" }),
			});
			expect(() => loadDocClasses(f)).toThrow(/section/);
		});

		it("takes a typed reference list and a null, and nothing else", () => {
			expect(() =>
				loadDocClasses(
					writeRawSidecar({
						"docs/research/b.md": buildEntry({
							consumes: [{ kind: "path", ref: "a.md", gloss: "why" }],
						}),
						"docs/research/c.md": buildEntry({ consumes: null }),
					}),
				),
			).not.toThrow();
		});

		it("refuses a string, naming the reference list shape it takes", () => {
			const f = writeRawSidecar({
				"docs/research/a.md": { ...buildEntry(), consumes: "`b.md` (a gloss)" },
			});
			expect(() => loadDocClasses(f)).toThrow(
				/takes a list of \{ kind, ref, gloss\? \} references/,
			);
		});

		it("refuses a kind outside the six", () => {
			const f = writeRawSidecar({
				"docs/research/a.md": buildEntry({
					consumes: [{ kind: "card", ref: "a.md" }],
				}),
			});
			expect(() => loadDocClasses(f)).toThrow(/not one of/);
		});

		it("refuses a reference carrying a key nothing renders", () => {
			const f = writeRawSidecar({
				"docs/research/a.md": {
					...buildEntry(),
					consumes: [{ kind: "path", ref: "a.md", why: "x" }],
				},
			});
			expect(() => loadDocClasses(f)).toThrow(/why/);
		});

		it("refuses a reference with no `ref`, and one with an empty gloss", () => {
			expect(() =>
				loadDocClasses(
					writeRawSidecar({
						"docs/research/a.md": {
							...buildEntry(),
							consumes: [{ kind: "path" }],
						},
					}),
				),
			).toThrow(/ref/);
			expect(() =>
				loadDocClasses(
					writeRawSidecar({
						"docs/research/a.md": buildEntry({
							consumes: [{ kind: "path", ref: "a.md", gloss: "" }],
						}),
					}),
				),
			).toThrow(/gloss/);
		});

		it("refuses a `consumes` present but empty", () => {
			const f = writeRawSidecar({
				"docs/research/a.md": buildEntry({ consumes: [] }),
			});
			expect(() => loadDocClasses(f)).toThrow(/non-empty array/);
		});
	});
});

describe("unresolvedSectionRefs (#805)", () => {
	const mapText = [
		"# Map",
		"",
		"## Section A — register",
		"",
		"Rows are generated.",
		"",
		"### Repo-root contracts",
		"",
		"## Section B — registry",
		"",
		"None registered.",
		"",
		"### B71 · A figure",
		"",
		"## Capture and placement — where a fact goes",
		"",
		"### 5. Sheds paid",
		"",
		"## The propagation pass",
		"",
		"### 5. One adversarial subagent",
		"",
		"### 6. Audit trail",
		"",
		"```",
		"## Fenced heading",
		"```",
	].join("\n");
	const refs = (text: string) =>
		unresolvedSectionRefs(mapText, [{ file: "f.md", text }]).map(
			(r: { ref: string }) => r.ref,
		);

	it("names a section by letter, number, short title or entry id", () => {
		expect(
			refs(
				[
					"`docs/doc-map.md` §A to confirm",
					"docs/doc-map.md §B entry",
					"doc-map.md §B's word budget",
					"docs/doc-map.md §Capture and placement §5's ripeness test",
					"docs/doc-map.md §6 audit trail",
					"docs/doc-map.md §Capture and placement states it",
					"docs/doc-map.md §B71 holds it",
				].join("\n"),
			),
		).toEqual([]);
	});

	it("refuses a name no heading carries, and a fenced heading", () => {
		expect(
			refs(
				"docs/doc-map.md §The handover pass in full\ndocs/doc-map.md §Fenced heading\ndocs/doc-map.md §B72 too",
			),
		).toEqual(["§The handover pass in full", "§Fenced heading", "§B72 too"]);
	});

	it("refuses a bare number two headings share, and a number its section lacks", () => {
		expect(
			refs(
				"docs/doc-map.md §5's ripeness test\ndocs/doc-map.md §Capture and placement §6 too",
			),
		).toEqual(["§5's ripeness test", "§Capture and placement §6 too"]);
	});

	it("requires prose under the heading for a preamble reference", () => {
		expect(
			refs(
				"docs/doc-map.md §A's preamble\ndocs/doc-map.md §B preamble, which owns it",
			),
		).toEqual(["§B preamble, which owns it"]);
	});

	it("passes a placeholder and a name wrapped at its line's end", () => {
		expect(
			refs(
				[
					"(`docs/doc-map.md` §B<n> …)",
					"see docs/doc-map.md §Capture and",
					"placement for it",
					'"Move it in docs/doc-map.md §Capture and\\n" +',
				].join("\n"),
			),
		).toEqual([]);
	});

	it("reads no other repo's or template's doc-map", () => {
		expect(
			refs(
				"scripts/templates/adopter/doc-map.md §Nope\nmantahostels:docs/doc-map.md §Nope",
			),
		).toEqual([]);
	});

	it("reports a repeated reference once per file", () => {
		expect(refs("docs/doc-map.md §Nope\ndocs/doc-map.md §Nope")).toEqual([
			"§Nope",
		]);
	});
});

describe("readPluginFiles (#5818)", () => {
	const roots: string[] = [];
	afterEach(() => {
		for (const r of roots.splice(0))
			fs.rmSync(r, { recursive: true, force: true });
	});

	const plant = (root: string, files: string[]) => {
		for (const f of files) {
			fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
			fs.writeFileSync(path.join(root, f), "x\n");
		}
	};

	const stagedCheckout = defineTemplate((root) => {
		gitAt(root, "init", "-q", ".");
		plant(root, ["package.json", "scripts/a.js"]);
		fs.writeFileSync(path.join(root, ".gitignore"), ".claude/tmp/\n");
		gitAt(root, "add", "--", ".gitignore", "package.json", "scripts/a.js");
	});

	const checkout = () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "plugin-files-"));
		roots.push(root);
		stagedCheckout.instantiate(root);
		plant(root, [".claude/tmp/git-fixture/other-run/x.txt", "skills/new.md"]);
		return root;
	};

	it("lists a checkout's files, never the ignored scratch beside them", () => {
		expect(readPluginFiles(checkout())).toEqual([
			".gitignore",
			"package.json",
			"scripts/a.js",
			"skills/new.md",
		]);
	});

	it("reads the checkout's own index under a hook's GIT_INDEX_FILE", () => {
		const root = checkout();
		vi.stubEnv("GIT_INDEX_FILE", path.join(root, "no-such-index"));
		expect(readPluginFiles(root)).toContain("scripts/a.js");
	});

	it("walks an installed copy, which no repository's index holds", () => {
		const outer = checkout();
		const copy = path.join(outer, "cache", "plugin");
		plant(copy, ["package.json", "scripts/b.js"]);
		expect(readPluginFiles(copy)).toEqual(["package.json", "scripts/b.js"]);
	});
});
