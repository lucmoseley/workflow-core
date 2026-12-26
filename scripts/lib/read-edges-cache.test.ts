// @vitest-environment node

import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineTemplate } from "./git-fixture.ts";
import { loadedSources } from "./loaded-graph.mts";
import { buildManifest } from "./read-edges-manifest.mts";
import { buildManifestText, render } from "./read-edges-render.js";
import { readWorkingTree } from "./read-edges-tree.mts";
import { gitIn, writeIn } from "./repo-tree-testkit.ts";

// #7925
const require = createRequire(import.meta.url);

const HELPER = "scripts/reader-testkit.ts";
const ONE = "scripts/one.test.ts";
const TWO = "scripts/two.test.ts";
const THREE = "scripts/three.test.ts";
const LISTER = "scripts/lister.test.ts";
const ALL = [LISTER, ONE, HELPER, THREE, TWO];

const tree = defineTemplate((root) => {
	gitIn(root, "init", "-q");
	writeIn(root, "docs/a.md", "a\n");
	writeIn(root, "docs/b.md", "b\n");
	writeIn(root, "docs/list/x.md", "x\n");
	writeIn(root, HELPER, 'process.cwd(); read("docs/a.md");\n');
	const importer = 'import { r } from "./reader-testkit.ts";\n';
	writeIn(root, ONE, importer);
	writeIn(root, TWO, importer);
	writeIn(root, THREE, 'process.cwd(); read("docs/b.md");\n');
	writeIn(
		root,
		LISTER,
		'fs.readdirSync(path.join(process.cwd(), "docs/list"));\n',
	);
	gitIn(root, "add", "-A");
});

interface Spoilt {
	row: unknown[];
	strings: string[];
}

let dir: string;
let said: string[];

const rendered = () => render(dir, { say: (line) => said.push(line) });

const uncached = () => {
	const { tracked, read } = readWorkingTree(dir);
	return buildManifestText(buildManifest(tracked, read).edges);
};

const cacheFiles = () => {
	const at = path.join(dir, ".git", "workflow-core", "read-edges");
	return fs
		.readdirSync(at, { recursive: true, encoding: "utf8" })
		.filter((f) => f.endsWith(".json"))
		.map((f) => path.join(at, f));
};

beforeEach(() => {
	dir = tree.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "read-edges-cache-")),
	);
	said = [];
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the read-edges render's derive cache (#6740)", () => {
	it("parses every file on its first render, saying so once, and none on a second of the same tree", () => {
		const first = rendered();
		expect(first.parsed).toEqual(ALL);
		expect(said).toHaveLength(1);
		expect(said[0]).toMatch(
			/no derive cache at .* yet, so this render parses every file/,
		);
		const second = rendered();
		expect(second.parsed).toEqual([]);
		expect(second.text).toBe(first.text);
		expect(said).toHaveLength(1);
	});

	it("notes each render's time and cache outcome for the run's ledger row (#7925)", () => {
		const {
			takePrep,
		}: typeof import("./run-prep.mts") = require("./run-prep.mts");
		const { render: renderNative }: typeof import("./read-edges-render.js") =
			require("./read-edges-render.js");
		const renderedNative = () =>
			renderNative(dir, { say: (line) => said.push(line) });
		takePrep();
		renderedNative();
		expect(takePrep()).toEqual({
			renderS: expect.any(Number),
			renders: 1,
			deriveCache: "miss",
			filesParsed: 5,
		});
		renderedNative();
		expect(takePrep()).toMatchObject({ deriveCache: "hit", filesParsed: 0 });
		writeIn(dir, HELPER, 'process.cwd(); read("docs/b.md");\n');
		renderedNative();
		expect(takePrep()).toMatchObject({
			deriveCache: "partial",
			filesParsed: 1,
		});
		expect(takePrep()).toBeNull();
	});

	it("writes the manifest an uncached render writes, the helper's read attributed through the cache", () => {
		rendered();
		const again = rendered();
		expect(again.text).toBe(uncached());
		expect(again.edges["docs/a.md"]).toEqual([ONE, TWO]);
		expect(again.edges["docs/list/x.md"]).toEqual([LISTER]);
	});

	it("parses an edited helper alone, and moves the edges of every test that loads it (#8317)", () => {
		rendered();
		writeIn(dir, HELPER, 'process.cwd(); read("docs/b.md");\n');
		const after = rendered();
		expect(after.parsed).toEqual([HELPER]);
		expect(after.text).toBe(uncached());
		expect(after.edges["docs/b.md"]).toEqual([ONE, THREE, TWO]);
	});

	describe("a module whose path constant two tests import", () => {
		const consts = "scripts/consts.js";
		const importer =
			'import { DOC } from "./consts.js";\nconst root = path.resolve(import.meta.dirname, "..");\nfs.readFileSync(path.join(root, DOC));\n';
		beforeEach(() => {
			writeIn(dir, consts, 'export const DOC = "docs/a.md";\n');
			writeIn(dir, ONE, importer);
			writeIn(dir, TWO, importer);
			gitIn(dir, "add", "-A");
			rendered();
		});

		it("parses both tests again once the constant's value changes (#7928)", () => {
			writeIn(dir, consts, 'export const DOC = "docs/b.md";\n');
			const after = rendered();
			expect(after.parsed).toEqual([consts, ONE, TWO]);
			expect(after.edges["docs/b.md"]).toEqual([ONE, THREE, TWO]);
			expect(after.text).toBe(uncached());
		});

		it("keeps both tests' parses where the module changes and the constant does not (#8317)", () => {
			const edited = 'export const DOC = "docs/a.md";\nexport const N = 1;\n';
			writeIn(dir, consts, edited);
			const after = rendered();
			expect(after.parsed).toEqual([consts]);
			expect(after.text).toBe(uncached());
			writeIn(dir, consts, edited.replace("a.md", "b.md"));
			expect(rendered().parsed).toEqual([consts, ONE, TWO]);
		});

		it("parses both tests again once the module is gone", () => {
			gitIn(dir, "rm", "-qf", consts);
			const after = rendered();
			expect(after.parsed).toEqual([ONE, TWO]);
			expect(after.text).toBe(uncached());
		});
	});

	it("parses nothing for an edited document no test's parse reads", () => {
		const before = rendered();
		writeIn(dir, "docs/a.md", "edited\n");
		const after = rendered();
		expect(after.parsed).toEqual([]);
		expect(after.text).toBe(before.text);
	});

	it("drops a removed test's parses from the store", () => {
		rendered();
		gitIn(dir, "rm", "-qf", ONE);
		const after = rendered();
		expect(after.parsed).toEqual([]);
		expect(after.text).toBe(uncached());
		for (const file of cacheFiles())
			expect(fs.readFileSync(file, "utf8")).not.toContain(ONE);
	});

	it("repeats a stored parse's warning on a warm render", () => {
		writeIn(dir, THREE, "// code-edges loads: ./gone.js\n");
		const cold = rendered();
		const warm = rendered();
		expect(cold.warnings).toEqual([
			`${THREE}: code-edges loads: scripts/gone.js names no tracked file`,
		]);
		expect(warm.parsed).toEqual([]);
		expect(warm.warnings).toEqual(cold.warnings);
	});

	it("parses again the tests that list a directory once an entry is added to it", () => {
		rendered();
		writeIn(dir, "docs/list/y.md", "y\n");
		gitIn(dir, "add", "docs/list/y.md");
		const after = rendered();
		expect(after.parsed).toEqual([LISTER]);
		expect(after.edges["docs/list/y.md"]).toEqual([LISTER]);
		expect(after.text).toBe(uncached());
	});

	it.each([
		["removed", () => gitIn(dir, "rm", "-qf", "docs/list/x.md")],
		["renamed", () => gitIn(dir, "mv", "docs/list/x.md", "docs/list/z.md")],
	])(
		"parses again the tests that list a directory once an entry is %s",
		(_, change) => {
			rendered();
			change();
			const after = rendered();
			expect(after.parsed).toEqual([LISTER]);
			expect(after.text).toBe(uncached());
		},
	);

	it("parses a test again once a path it found missing is added", () => {
		writeIn(dir, THREE, 'process.cwd(); read("docs/late.md");\n');
		rendered();
		writeIn(dir, "docs/late.md", "late\n");
		gitIn(dir, "add", "docs/late.md");
		const after = rendered();
		expect(after.parsed).toEqual([THREE]);
		expect(after.edges["docs/late.md"]).toEqual([THREE]);
		expect(after.text).toBe(uncached());
	});

	it("finds a test's own module once it is added, with nothing parsed again", () => {
		rendered();
		writeIn(dir, "scripts/one.ts", "export {};\n");
		gitIn(dir, "add", "scripts/one.ts");
		const after = rendered();
		expect(after.parsed).toEqual([]);
		expect(after.edges["scripts/one.ts"]).toEqual([ONE]);
		expect(after.text).toBe(uncached());
	});

	it("falls back to a full render on a corrupt cache, saying so once", () => {
		rendered();
		for (const f of cacheFiles()) fs.writeFileSync(f, "{not json");
		said = [];
		const after = rendered();
		expect(after.parsed).toEqual(ALL);
		expect(after.text).toBe(uncached());
		expect(said).toHaveLength(1);
		expect(said[0]).toMatch(
			/would not read .*, so this render parses every file/,
		);
		expect(rendered().parsed).toEqual([]);
	});

	it.each([
		[
			"a listing key that is no listing",
			({ row, strings }: Spoilt) => {
				strings.push("{}");
				row[4] = [[strings.length - 1, "0"]];
			},
		],
		[
			"a listing key that is no JSON",
			({ row, strings }: Spoilt) => {
				strings.push("{bad");
				row[4] = [[strings.length - 1, "0"]];
			},
		],
		[
			"a string id past its table",
			({ row, strings }: Spoilt) => {
				row[1] = [strings.length];
			},
		],
	])("falls back to a full render on a cache holding %s", (_, spoil) => {
		rendered();
		for (const f of cacheFiles()) {
			const stored = JSON.parse(fs.readFileSync(f, "utf8"));
			const row = stored.parses.test?.[LISTER];
			if (row === undefined) continue;
			spoil({ row, strings: stored.strings });
			stored.states = stored.strings.map(() => 0);
			fs.writeFileSync(f, JSON.stringify(stored));
		}
		said = [];
		const after = rendered();
		expect(after.text).toBe(uncached());
		expect(said).toHaveLength(1);
		expect(said[0]).toMatch(
			/would not read .*, so this render parses every file/,
		);
	});

	it("falls back to a full render once the cache is deleted", () => {
		rendered();
		for (const f of cacheFiles()) fs.rmSync(f);
		said = [];
		expect(rendered().parsed).toEqual(ALL);
		expect(said).toHaveLength(1);
	});

	it("parses only launches again once the launches' own store is gone, saying so once", () => {
		writeIn(dir, "scripts/tool.js", 'require("./x.js");\n');
		writeIn(dir, "scripts/run.sh", "node scripts/tool.js\n");
		writeIn(dir, THREE, 'run("bash", [path.join(ROOT, "scripts/run.sh")]);\n');
		gitIn(dir, "add", "-A");
		const first = rendered();
		expect(first.edges["scripts/tool.js"]).toEqual([THREE]);
		for (const f of cacheFiles())
			if (path.basename(path.dirname(f)) === "launches") fs.rmSync(f);
		said = [];
		const after = rendered();
		expect(after.parsed).toEqual(["scripts/run.sh"]);
		expect(after.text).toBe(first.text);
		expect(said).toHaveLength(1);
		expect(said[0]).toMatch(/so this render parses every launch/);
		expect(rendered().parsed).toEqual([]);
	});

	it("files the steps under a graph that holds neither the guards nor what they load", () => {
		const root = path.resolve(import.meta.dirname, "../..");
		const graph = loadedSources(
			[path.join(import.meta.dirname, "test-read-edges.js")],
			root,
		);
		for (const heavy of ["guard-reach.js", "guard-cores.js", "git.js"])
			expect([...graph.keys()]).not.toContain(`scripts/lib/${heavy}`);
	});

	it("still renders where the cache cannot be written, saying so", () => {
		fs.mkdirSync(path.join(dir, ".git", "workflow-core"), { recursive: true });
		fs.writeFileSync(path.join(dir, ".git", "workflow-core", "read-edges"), "");
		const first = rendered();
		expect(first.text).toBe(uncached());
		expect(said.at(-1)).toMatch(
			/could not be written .*, so the next render parses every file again/,
		);
		expect(rendered().parsed).toEqual(ALL);
	});

	it("leaves a render listing unseen sites uncached", () => {
		const sites = render(dir, { sites: true, say: (l) => said.push(l) });
		expect(sites.parsed).toEqual(ALL);
		expect(said).toEqual([]);
	});
});
