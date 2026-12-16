// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	ADMISSIONS,
	BASELINE_ENTRY,
	bareGenerator,
	baselineRows,
	CLASSES,
	check,
	commit,
	git,
	HIGH_WATER,
	MAP,
	RESTATEMENTS,
	RETIRED_VOCABULARY,
	repo,
	repoPerCase,
	row,
	SCRIPT,
	SETTLED_BULLET,
	SUPERSEDED,
	track,
	words,
	write,
	writeClasses,
	writeHighWater,
	writeMap,
	writeRestatements,
	writeSuperseded,
} from "./lib/check-doc-map-testkit.ts";
import {
	cutWorktree,
	defineTemplate,
	mkScratchDir,
	scratchBase,
} from "./lib/git-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";

repoPerCase();

describe("Section A render agreement", () => {
	const header = "| Path | Role | Class | Update route | Consumes |";
	const sep = "|---|---|---|---|---|";

	const buildSidecarEntry = (over: Record<string, unknown> = {}) => ({
		section: "Docs",
		class: "source-of-truth",
		classQualifier: null,
		role: null,
		route: null,
		consumes: null,
		reader: "agent",
		...over,
	});

	const renderedMap = (rows: string[]) =>
		[
			"# Doc map",
			"",
			"v1.0 · 5 August 2026",
			"",
			"## Section A — document register",
			"",
			"### Docs",
			"",
			header,
			sep,
			...rows,
			"",
			"## Section B — figure registry",
			"",
			BASELINE_ENTRY,
			SETTLED_BULLET,
			"",
		].join("\n");

	const rendered = [
		"| `CLAUDE.md` | CLAUDE.md | `source-of-truth` | Direct | — |",
		"| `docs/doc-map.md` | Doc map | `source-of-truth` | Direct | — |",
		"| `docs/notes.md` | Notes | `source-of-truth` | Direct | — |",
	];

	const buildSidecar = (over: Record<string, unknown> = {}) => ({
		"CLAUDE.md": buildSidecarEntry(),
		"docs/doc-map.md": buildSidecarEntry(),
		"docs/notes.md": buildSidecarEntry(),
		...over,
	});

	const setUp = (
		rows: string[],
		data: Record<string, unknown> = buildSidecar(),
	) => {
		track(MAP, renderedMap(rows));
		writeClasses(data);
		writeRestatements({ B1: { paths: [{ path: "docs/notes.md" }] } });
		writeSuperseded({});
		writeHighWater();
	};

	it("passes when §A's bytes are what the generator renders", () => {
		setUp(rendered);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("§A matches the generator against 3 sidecar rows");
	});

	const sourceCore = defineTemplate((dir) => {
		fs.writeFileSync(path.join(dir, "package.json"), "{}\n");
		execFileSync("git", ["init", "-q"], { cwd: dir });
	});

	const handEdited = [
		rendered[0],
		"| `docs/doc-map.md` | hand-written prose | `source-of-truth` | Direct | — |",
		rendered[2],
	];

	it("fails on a hand-edited row, naming the path and the regeneration command", () => {
		setUp(handEdited);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("§A does not match what the generator renders");
		expect(r.out).toContain("docs/doc-map.md — row differs");
		expect(r.out).toContain(bareGenerator);
	});

	it("names the generator by its absolute path where the core is a source checkout outside the adopter (#5584)", () => {
		const core = sourceCore.instantiate(mkScratchDir("checkout-core-"));
		setUp(handEdited);
		const r = check({ WFC_SCRIPT_ROOT: core });
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			`  node ${core}/scripts/generate-doc-map-section-a.js\n`,
		);
		expect(r.out).not.toContain("npm run");
	});

	it("names the npm script where the core is the checked repo's own worktree (#5584)", () => {
		setUp(handEdited);
		commit("base");
		const core = cutWorktree(repo);
		fs.writeFileSync(path.join(core, "package.json"), "{}\n");
		const r = check({ WFC_SCRIPT_ROOT: core });
		expect(r.status).toBe(1);
		expect(r.out).toContain("  npm run gen:doc-map-section-a\n");
	});

	it("names the plugin's own generator and register-doc.js in an install, and the generator runs from the adopter (#2066)", () => {
		const plugin = fs.mkdtempSync(path.join(scratchBase(), "plugin-"));
		try {
			fs.symlinkSync(path.dirname(SCRIPT), path.join(plugin, "scripts"));
			setUp([
				rendered[0],
				"| `docs/doc-map.md` | hand-written prose | `source-of-truth` | Direct | — |",
				rendered[2],
			]);
			const r = check({ WFC_SCRIPT_ROOT: plugin });
			expect(r.status).toBe(1);
			expect(r.out).toContain(
				`  node ${plugin}/scripts/generate-doc-map-section-a.js\n`,
			);
			expect(r.out).toContain(`\`node ${plugin}/scripts/register-doc.js `);
			expect(r.out).not.toContain("npm run");
			const config = path.join(plugin, "config");
			fs.mkdirSync(config);
			const generate = runInProcess(
				path.join(plugin, "scripts", "generate-doc-map-section-a.js"),
				[],
				{
					cwd: repo,
					env: {
						...process.env,
						CLAUDE_PROJECT_DIR: repo,
						CLAUDE_CONFIG_DIR: config,
					},
				},
			);
			expect(generate.status, generate.stderr).toBe(0);
			expect(check({ WFC_SCRIPT_ROOT: plugin }).status).toBe(0);
		} finally {
			fs.rmSync(plugin, { recursive: true, force: true });
		}
	});

	it("names a plugin generator by its real extension where it is .mts", () => {
		const plugin = fs.mkdtempSync(path.join(scratchBase(), "plugin-"));
		try {
			fs.mkdirSync(path.join(plugin, "scripts"));
			fs.writeFileSync(
				path.join(plugin, "scripts", "generate-doc-map-section-a.mts"),
				"",
			);
			setUp([
				rendered[0],
				"| `docs/doc-map.md` | hand-written prose | `source-of-truth` | Direct | — |",
				rendered[2],
			]);
			const r = check({ WFC_SCRIPT_ROOT: plugin });
			expect(r.out).toContain(
				`  node ${plugin}/scripts/generate-doc-map-section-a.mts\n`,
			);
		} finally {
			fs.rmSync(plugin, { recursive: true, force: true });
		}
	});

	it("names a row §A carries and the sidecar does not", () => {
		track("docs/extra.md");
		setUp([
			...rendered,
			"| `docs/extra.md` | x | `source-of-truth` | Direct | — |",
		]);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("docs/extra.md — row has no sidecar key");
	});

	it("names a sidecar key §A has no row for", () => {
		track("docs/extra.md");
		setUp(rendered, buildSidecar({ "docs/extra.md": buildSidecarEntry() }));
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("docs/extra.md — row missing");
	});

	it("names a listed path §A has no line for", () => {
		track("docs/research/a.md");
		track("docs/research/b.md");
		const listed = (over: Record<string, unknown> = {}) =>
			buildSidecarEntry({
				section: "Research runs",
				class: "free-edit",
				...over,
			});
		track(
			MAP,
			[
				"# Doc map",
				"",
				"v1.0 · 5 August 2026",
				"",
				"## Section A — document register",
				"",
				"### Docs",
				"",
				header,
				sep,
				...rendered,
				"",
				"### Research runs",
				"",
				"<!-- register-list: free-edit -->",
				"- `docs/research/a.md`",
				"<!-- /register-list -->",
				"",
				"## Section B — figure registry",
				"",
				BASELINE_ENTRY,
				SETTLED_BULLET,
				"",
			].join("\n"),
		);
		writeClasses(
			buildSidecar({
				"docs/research/a.md": listed(),
				"docs/research/b.md": listed(),
			}),
		);
		writeRestatements({ B1: { paths: [{ path: "docs/notes.md" }] } });
		writeSuperseded({});
		writeHighWater();
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("docs/research/b.md — row missing");
	});

	it("reports a reordering, which changes no row's own text", () => {
		setUp([rendered[2], rendered[1], rendered[0]]);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("row order or subsection placement differs");
	});

	it("is BROKEN where no sidecar sits beside the map, saying no coverage conclusion was drawn", () => {
		track(MAP, renderedMap(rendered));
		writeRestatements({ B1: { paths: [{ path: "docs/notes.md" }] } });
		writeSuperseded({});
		writeHighWater();
		const r = check();
		expect(r.status).toBe(2);
		expect(r.out).toContain("cannot read the class sidecar");
		expect(r.out).toContain("no coverage conclusion was drawn");
	});

	it("is BROKEN by a sidecar that exists and does not load, naming the field at fault", () => {
		setUp(rendered);
		write(
			CLASSES,
			JSON.stringify({ "CLAUDE.md": buildSidecarEntry({ section: 7 }) }),
		);
		const r = check();
		expect(r.status).toBe(2);
		expect(r.out).toContain("section is not a non-empty string");
	});

	describe("the `role` word cap", () => {
		it("fails an override over the cap, naming the path and the excess", () => {
			const over = words(305);
			setUp(
				[
					`| \`CLAUDE.md\` | ${over} | \`source-of-truth\` | Direct | — |`,
					rendered[1],
					rendered[2],
				],
				buildSidecar({ "CLAUDE.md": buildSidecarEntry({ role: over }) }),
			);
			const r = check();
			expect(r.status).toBe(1);
			expect(r.out).toContain("`role` override(s) exceed the 300-word cap");
			expect(r.out).toContain("CLAUDE.md — 305 words, 5 over the 300-word cap");
		});

		it("passes an override at the cap", () => {
			const at = words(300);
			setUp(
				[
					`| \`CLAUDE.md\` | ${at} | \`source-of-truth\` | Direct | — |`,
					rendered[1],
					rendered[2],
				],
				buildSidecar({ "CLAUDE.md": buildSidecarEntry({ role: at }) }),
			);
			expect(check().status).toBe(0);
		});
	});
});

describe("--root", () => {
	let roots: string[] = [];

	const extract = () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doc-map-root-"));
		execFileSync("git", ["checkout-index", "-a", `--prefix=${dir}/`], {
			cwd: repo,
		});
		roots.push(dir);
		return dir;
	};

	beforeEach(() => {
		roots = [];
	});
	afterEach(() => {
		for (const d of roots) fs.rmSync(d, { recursive: true, force: true });
	});

	const rootRows = [
		...baselineRows,
		row(RESTATEMENTS),
		row(SUPERSEDED),
		row(HIGH_WATER),
		row(CLASSES),
		row(RETIRED_VOCABULARY),
		row(ADMISSIONS),
	];
	const stageSidecars = () =>
		git(
			"add",
			"--",
			RESTATEMENTS,
			SUPERSEDED,
			HIGH_WATER,
			CLASSES,
			RETIRED_VOCABULARY,
			ADMISSIONS,
		);

	const readStagedMap = () => fs.readFileSync(path.join(repo, MAP), "utf8");

	const route = (id: string, read: string) =>
		[`### ${id} · A question?`, `- **Read:** ${read}`, "- **Not:** "].join(
			"\n",
		);

	it("reads the map from the root, not from the working directory", () => {
		writeMap(rootRows);
		stageSidecars();
		const root = extract();
		write(
			MAP,
			readStagedMap()
				.replace("v1.0", "v9.9")
				.replace(row(CLASSES), `${row(CLASSES)}\n${row("docs/phantom.md")}`),
		);

		const r = check({}, "--root", root);
		expect(r.status).toBe(0);
		expect(r.out).toContain("v1.0");
		expect(r.out).not.toContain("v9.9");
		expect(r.out).not.toContain("docs/phantom.md");
		const bare = check();
		expect(bare.status).toBe(1);
		expect(bare.out).toContain("docs/phantom.md");
	});

	it("ignores a Section C route only the working copy of the map carries", () => {
		writeMap(rootRows);
		stageSidecars();
		const root = extract();
		write(
			MAP,
			`${readStagedMap()}\n${route("C9", "`docs/renamed-away.md` for this")}`,
		);

		expect(check({}, "--root", root).status).toBe(0);
		const bare = check();
		expect(bare.status).toBe(1);
		expect(bare.out).toContain("C9 \u2192 docs/renamed-away.md");
	});

	it("refuses a Section C route the commit itself carries", () => {
		writeMap(rootRows, route("C9", "`docs/renamed-away.md` for this"));
		stageSidecars();
		const root = extract();

		const r = check({}, "--root", root);
		expect(r.status).toBe(1);
		expect(r.out).toContain("C9 \u2192 docs/renamed-away.md");
	});

	it("enumerates the tracked set by walking the root", () => {
		writeMap(rootRows);
		stageSidecars();
		const root = extract();
		track("docs/added-after.md");

		expect(check({}, "--root", root).status).toBe(0);
		const bare = check();
		expect(bare.status).toBe(1);
		expect(bare.out).toContain("docs/added-after.md");
	});

	it("still refuses a dead entry the commit itself carries", () => {
		track("docs/registered.md");
		writeMap([...rootRows, row("docs/registered.md")]);
		stageSidecars();
		git("rm", "-q", "-f", "--", "docs/registered.md");
		const root = extract();

		const r = check({}, "--root", root);
		expect(r.status).toBe(1);
		expect(r.out).toContain("docs/registered.md");
	});

	it("softens a row for an untracked file, reading the live tree for it", () => {
		writeMap([...rootRows, row("docs/pending.md")]);
		stageSidecars();
		const root = extract();
		write("docs/pending.md", "x\n");

		const r = check({}, "--root", root);
		expect(r.status).toBe(0);
		expect(r.out).toContain("present on disk but not yet tracked by git");
		expect(r.out).toContain("docs/pending.md");
	});

	it("is BROKEN when the root holds no map, naming the rooted path", () => {
		writeMap(rootRows);
		const absent = path.join(os.tmpdir(), "no-such-root-1922");
		const r = check({}, "--root", absent);
		expect(r.status).toBe(2);
		expect(r.out).toContain(path.join(absent, MAP));
	});

	it("is BROKEN when the tree will not walk, and says which read failed", () => {
		track("side/thing.md");
		writeMap([...rootRows, row("side/thing.md")]);
		stageSidecars();
		const root = extract();
		const shut = path.join(root, "side");
		fs.chmodSync(shut, 0o000);
		try {
			const r = check({}, "--root", root);
			expect(r.status).toBe(2);
			expect(r.out).toContain("could not walk the materialised tree");
			expect(r.out).toContain("No coverage conclusion drawn");
		} finally {
			fs.chmodSync(shut, 0o755);
		}
	});
});

describe("the high-water mark", () => {
	const entry = (id: string) => `### ${id} · Figure ${id}\n\nx`;
	const rows = [...baselineRows, row(HIGH_WATER)];
	const stageMap = (ids: string[], mark: number) => {
		writeMap(rows, ids.map(entry).join("\n\n"));
		track(HIGH_WATER, JSON.stringify({ highWaterMark: mark }));
	};
	const commitMap = (ids: string[], mark: number) => {
		stageMap(ids, mark);
		git("commit", "-qm", "base");
	};

	it("passes a new id above the mark", () => {
		commitMap(["B1"], 3);
		stageMap(["B1", "B4"], 3);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"no id at or below the high-water mark reused, and none removed above it",
		);
	});

	it("refuses a new id at or below the mark, naming it and offering alloc-entry", () => {
		commitMap(["B1"], 3);
		stageMap(["B1", "B3"], 3);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"1 §B id(s) new since HEAD sit at or below the high-water mark, B3:",
		);
		expect(r.out).toContain("alloc-entry");
	});

	it("still refuses a reused id under --map-dirty", () => {
		commitMap(["B1"], 3);
		stageMap(["B1", "B2"], 3);
		const r = check({}, MAP, "--map-dirty");
		expect(r.status).toBe(1);
		expect(r.out).toContain("1 §B id(s) new since HEAD sit at or below");
	});

	it("compares ids as numbers, so B10 sits above a mark of 9", () => {
		commitMap(["B1"], 9);
		stageMap(["B1", "B10"], 9);
		expect(check().status).toBe(0);
	});

	it("refuses a removal the mark is not raised to, naming the mark to set", () => {
		commitMap(["B1", "B2"], 0);
		stageMap(["B1"], 0);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("B2 leaves the map, above the mark B0");
		expect(r.out).toContain(`Set \`highWaterMark\` in ${HIGH_WATER} to 2`);
	});

	it("passes a removal that raises the mark to its id", () => {
		commitMap(["B1", "B2"], 0);
		stageMap(["B1"], 2);
		expect(check().status).toBe(0);
	});

	it("refuses a lowered mark", () => {
		commitMap(["B1"], 3);
		stageMap(["B1"], 2);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("the mark falls from HEAD's B3 to B2");
	});

	it("says the mark went unchecked where HEAD holds no copy of the map", () => {
		stageMap(["B1"], 0);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("the high-water mark was not checked against it");
	});

	it("is BROKEN where the mark file is absent, saying how to write it", () => {
		writeMap(baselineRows, entry("B1"));
		fs.rmSync(path.join(repo, HIGH_WATER));
		const r = check();
		expect(r.status).toBe(2);
		expect(r.out).toContain(`${HIGH_WATER} is missing`);
		expect(r.out).toContain('{ "highWaterMark": <n> }');
	});

	it("is BROKEN where the mark is not a non-negative integer", () => {
		writeMap(baselineRows, entry("B1"));
		write(HIGH_WATER, JSON.stringify({ highWaterMark: "B3" }));
		const r = check();
		expect(r.status).toBe(2);
		expect(r.out).toContain("holds no `highWaterMark`");
	});

	it("carries the REUSED-ENTRY-ID tag and its ids in --json", () => {
		commitMap(["B1"], 3);
		stageMap(["B1", "B2", "B3"], 3);
		const r = check({}, "--json");
		const finding = JSON.parse(r.stdout).findings.find(
			(f: { tag: string }) => f.tag === "REUSED-ENTRY-ID",
		);
		expect(finding.ids).toEqual(["B2", "B3"]);
	});
});
