// @vitest-environment node

import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineTemplate } from "./git-fixture.ts";
import { buildManifestText, render } from "./read-edges-render.js";
import { gitIn, writeIn } from "./repo-tree-testkit.ts";
import { buildManifest, readWorkingTree } from "./test-read-edges.js";

// #7925
const require = createRequire(import.meta.url);

const HELPER = "scripts/reader-testkit.ts";
const ONE = "scripts/one.test.ts";
const TWO = "scripts/two.test.ts";
const THREE = "scripts/three.test.ts";
const LISTER = "scripts/lister.test.ts";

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

let dir: string;
let said: string[];

const rendered = () => render(dir, { say: (line) => said.push(line) });

const uncached = () => {
	const { tracked, read } = readWorkingTree(dir);
	return buildManifestText(buildManifest(tracked, read).edges);
};

const cacheFiles = () => {
	const at = path.join(dir, ".git", "workflow-core", "read-edges");
	return fs.readdirSync(at).map((f) => path.join(at, f));
};

beforeEach(() => {
	dir = tree.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "read-edges-cache-")),
	);
	said = [];
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the read-edges render's derive cache (#6740)", () => {
	it("derives every test on its first render, saying so once, and none on a second of the same tree", () => {
		const first = rendered();
		expect(first.derived).toEqual([LISTER, ONE, THREE, TWO]);
		expect(said).toHaveLength(1);
		expect(said[0]).toMatch(
			/no derive cache at .* yet, so this render derives every test/,
		);
		const second = rendered();
		expect(second.derived).toEqual([]);
		expect(second.text).toBe(first.text);
		expect(said).toHaveLength(1);
	});

	it("notes each render's time and cache outcome for the run's ledger row (#7925)", () => {
		const {
			takePrep,
		}: typeof import("./run-prep.js") = require("./run-prep.js");
		const { render: renderNative }: typeof import("./read-edges-render.js") =
			require("./read-edges-render.js");
		const renderedNative = () =>
			renderNative(dir, { say: (line) => said.push(line) });
		takePrep();
		renderedNative();
		const cold = takePrep();
		expect(cold).toMatchObject({ deriveCache: "miss", rowsDerived: 4 });
		expect(cold?.renderS).toBeGreaterThanOrEqual(0);
		renderedNative();
		expect(takePrep()).toMatchObject({ deriveCache: "hit", rowsDerived: 0 });
		writeIn(dir, HELPER, 'process.cwd(); read("docs/b.md");\n');
		renderedNative();
		expect(takePrep()).toMatchObject({
			deriveCache: "partial",
			rowsDerived: 2,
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

	it("re-derives exactly the tests whose closure holds an edited helper", () => {
		rendered();
		writeIn(dir, HELPER, 'process.cwd(); read("docs/b.md");\n');
		const after = rendered();
		expect(after.derived).toEqual([ONE, TWO]);
		expect(after.text).toBe(uncached());
		expect(after.edges["docs/b.md"]).toEqual([ONE, THREE, TWO]);
	});

	it("re-derives every test importing a path constant once its module changes (#7928)", () => {
		const importer =
			'import { DOC } from "./consts.js";\nconst root = path.resolve(import.meta.dirname, "..");\nfs.readFileSync(path.join(root, DOC));\n';
		writeIn(dir, "scripts/consts.js", 'export const DOC = "docs/a.md";\n');
		writeIn(dir, ONE, importer);
		writeIn(dir, TWO, importer);
		gitIn(dir, "add", "-A");
		rendered();
		writeIn(dir, "scripts/consts.js", 'export const DOC = "docs/b.md";\n');
		const after = rendered();
		expect(after.derived).toEqual([ONE, TWO]);
		expect(after.edges["docs/b.md"]).toEqual([ONE, THREE, TWO]);
	});

	it("re-derives the tests that list a directory once an entry is added to it", () => {
		rendered();
		writeIn(dir, "docs/list/y.md", "y\n");
		gitIn(dir, "add", "docs/list/y.md");
		const after = rendered();
		expect(after.derived).toEqual([LISTER]);
		expect(after.edges["docs/list/y.md"]).toEqual([LISTER]);
		expect(after.text).toBe(uncached());
	});

	it.each([
		["removed", () => gitIn(dir, "rm", "-qf", "docs/list/x.md")],
		["renamed", () => gitIn(dir, "mv", "docs/list/x.md", "docs/list/z.md")],
	])(
		"re-derives the tests that list a directory once an entry is %s",
		(_, change) => {
			rendered();
			change();
			const after = rendered();
			expect(after.derived).toEqual([LISTER]);
			expect(after.text).toBe(uncached());
		},
	);

	it("re-derives a test once a path it found missing is added", () => {
		rendered();
		writeIn(dir, "scripts/one.ts", "export {};\n");
		gitIn(dir, "add", "scripts/one.ts");
		const after = rendered();
		expect(after.derived).toContain(ONE);
		expect(after.text).toBe(uncached());
	});

	it("falls back to a full render on a corrupt cache, saying so once", () => {
		rendered();
		for (const f of cacheFiles()) fs.writeFileSync(f, "{not json");
		said = [];
		const after = rendered();
		expect(after.derived).toEqual([LISTER, ONE, THREE, TWO]);
		expect(after.text).toBe(uncached());
		expect(said).toHaveLength(1);
		expect(said[0]).toMatch(
			/would not read .*, so this render derives every test/,
		);
		expect(rendered().derived).toEqual([]);
	});

	it.each([
		[
			"a listing key that is no listing",
			(row: unknown[]) => {
				row[6] = [["{}", "0"]];
			},
		],
		[
			"a listing key that is no JSON",
			(row: unknown[]) => {
				row[6] = [["{bad", "0"]];
			},
		],
		[
			"a depth that is no whole number",
			(row: unknown[]) => {
				row[2] = "x";
				row[1] = "0";
			},
		],
	])("falls back to a full render on a cache holding %s", (_, spoil) => {
		rendered();
		for (const f of cacheFiles()) {
			const stored = JSON.parse(fs.readFileSync(f, "utf8"));
			spoil(stored.tests[LISTER]);
			fs.writeFileSync(f, JSON.stringify(stored));
		}
		said = [];
		const after = rendered();
		expect(after.text).toBe(uncached());
		expect(said).toHaveLength(1);
		expect(said[0]).toMatch(
			/would not read .*, so this render derives every test/,
		);
	});

	it("falls back to a full render once the cache is deleted", () => {
		rendered();
		for (const f of cacheFiles()) fs.rmSync(f);
		said = [];
		expect(rendered().derived).toEqual([LISTER, ONE, THREE, TWO]);
		expect(said).toHaveLength(1);
	});

	it("still renders where the cache cannot be written, saying so", () => {
		fs.mkdirSync(path.join(dir, ".git", "workflow-core"), { recursive: true });
		fs.writeFileSync(path.join(dir, ".git", "workflow-core", "read-edges"), "");
		const first = rendered();
		expect(first.text).toBe(uncached());
		expect(said.at(-1)).toMatch(
			/could not be written .*, so the next render derives every test again/,
		);
		expect(rendered().derived).toEqual([LISTER, ONE, THREE, TWO]);
	});

	it("leaves a render listing unseen sites uncached", () => {
		const sites = render(dir, { sites: true, say: (l) => said.push(l) });
		expect(sites.derived).toEqual([LISTER, ONE, THREE, TWO]);
		expect(said).toEqual([]);
	});
});
