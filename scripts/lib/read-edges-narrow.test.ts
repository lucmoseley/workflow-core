// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineTemplate } from "./git-fixture";
import { narrowedRender } from "./read-edges-narrow.js";
import { render } from "./read-edges-render.js";
import { gitIn, writeIn } from "./repo-tree-testkit";
import { runInProcess } from "./run-in-process";

const SCRIPT = path.resolve(__dirname, "..", "generate-test-read-edges.js");
const OUT = ["docs", "test-read-edges.json"].join("/");
const DOC = ["docs", "thing.md"].join("/");
const DOC2 = ["docs", "other.md"].join("/");
const SOLO = ["docs", "solo.md"].join("/");
const TOOL = ["scripts", "tool.js"].join("/");
const DEEP = ["scripts", "lib", "deep.js"].join("/");
const OUTER = ["scripts", "outer.js"].join("/");
const A = "scripts/a.test.ts";
const B = "scripts/b.test.ts";
const C = "scripts/c.test.ts";
const D = "scripts/d.test.ts";
const E = "scripts/e.test.ts";
const reads = (...files: string[]) =>
	`process.cwd();\n${files.map((f) => `load("${f}");\n`).join("")}`;

const committed = defineTemplate((root) => {
	gitIn(root, "init", "-q");
	gitIn(root, "config", "user.email", "test@example.com");
	gitIn(root, "config", "user.name", "test");
	writeIn(root, DOC, "a tracked document\n");
	writeIn(root, DOC2, "another\n");
	writeIn(root, SOLO, "read by one test\n");
	writeIn(root, "notes.txt", "read by no test\n");
	writeIn(root, TOOL, 'require("./lib/deep.js");\n');
	writeIn(root, DEEP, "");
	writeIn(root, OUTER, 'require("./tool.js");\n');
	writeIn(root, "scripts/lib/helper.js", "");
	writeIn(root, "scripts/tool.test.ts", "");
	writeIn(root, A, reads(DOC));
	writeIn(root, B, reads(DOC, SOLO));
	writeIn(root, C, reads(TOOL));
	writeIn(root, D, 'import { h } from "./lib/helper.js";\n');
	gitIn(root, "add", "-A");
	const r = runInProcess(SCRIPT, ["--root", root], { cwd: root });
	if (r.status !== 0) throw new Error(r.stderr);
	gitIn(root, "add", "-A");
	gitIn(root, "commit", "-qm", "initial");
});

let dir: string;

beforeEach(() => {
	dir = committed.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "read-edges-narrow-")),
	);
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const stage = (file: string, body: string) => {
	writeIn(dir, file, body);
	gitIn(dir, "add", file);
};

const commitRendered = (files: Record<string, string>) => {
	for (const [file, body] of Object.entries(files)) writeIn(dir, file, body);
	gitIn(dir, "add", "-A");
	const r = runInProcess(SCRIPT, ["--root", dir], { cwd: dir });
	if (r.status !== 0) throw new Error(r.stderr);
	gitIn(dir, "add", "-A");
	gitIn(dir, "commit", "-qm", "rendered");
};

const narrowed = () => narrowedRender(dir, { sites: true });

const why = () => {
	const r = narrowed();
	return "why" in r ? r.why : "";
};

const check = () =>
	runInProcess(SCRIPT, ["--root", dir, "--check"], { cwd: dir });

describe("narrowedRender over a commit that only modifies tests (#5954)", () => {
	it("gives the committed manifest where the edit moves no read", () => {
		stage(A, `${reads(DOC)}// a comment\n`);
		const r = narrowed();
		expect("why" in r).toBe(false);
		expect("text" in r && r.text).toBe(
			fs.readFileSync(path.join(dir, OUT), "utf8"),
		);
	});

	it.each([
		["a new document", A, reads(DOC, DOC2)],
		["a document other tests read", C, reads(TOOL, DOC)],
		["a script, gaining its closure", A, reads(DOC, TOOL)],
		["one of two readers dropping a read", A, reads()],
		["a closure file gaining a direct reader", A, reads(DOC, DEEP)],
		["a closure file through a farther path", A, reads(DOC, OUTER)],
	])("renders as the full render does on %s", (_, file, body) => {
		stage(file, body);
		const r = narrowed();
		expect("why" in r ? r.why : "").toBe("");
		const full = render(dir, { index: true, sites: true });
		expect("text" in r && r.text).toBe(full.text);
		expect("edges" in r && r.edges).toEqual(full.edges);
	});

	it.each([
		[
			"an equal depth, joining the nearest readers",
			{},
			["scripts/c.test.ts", E],
		],
		[
			"a nearer depth, replacing the nearest readers",
			{ [C]: reads(), "scripts/f.test.ts": reads(OUTER) },
			[E],
		],
	])(
		"renders as the full render does on a closure file reached at %s",
		(_, before, nearest) => {
			commitRendered({ ...before, [E]: reads(OUTER) });
			stage(E, reads(OUTER, TOOL));
			const r = narrowed();
			expect("why" in r ? r.why : "").toBe("");
			expect("edges" in r && r.edges[DEEP]).toEqual(nearest);
			expect("text" in r && r.text).toBe(render(dir, { index: true }).text);
		},
	);

	it.each([
		[
			"both adding a document",
			[
				[A, reads(DOC, DOC2)],
				[C, reads(TOOL, DOC2)],
			],
		],
		[
			"both reaching one closure file",
			[
				[A, reads(DOC, TOOL)],
				[C, reads(TOOL, DOC)],
			],
		],
		[
			"the first joining an entry only the second, unapplied, holds",
			[
				[A, reads(DOC, SOLO)],
				[B, reads(DOC, SOLO, DOC2)],
			],
		],
	])("renders as the full render does on two staged tests %s", (_, edits) => {
		for (const [file, body] of edits) stage(file, body);
		const r = narrowed();
		expect("why" in r ? r.why : "").toBe("");
		expect("text" in r && r.text).toBe(render(dir, { index: true }).text);
	});

	it("fails --check on a moved read set with the message the full render gives", () => {
		stage(A, reads(DOC, DOC2));
		const narrow = check();
		writeIn(
			dir,
			"notes.txt",
			"a staged non-test file forces the full render\n",
		);
		gitIn(dir, "add", "notes.txt");
		expect(why()).toContain("notes.txt is staged and is no test");
		const full = check();
		expect(narrow.status).toBe(1);
		expect(narrow.stderr).toContain(`${DOC2}: 0 -> 1 reader(s)`);
		expect(narrow.stderr).toBe(full.stderr);
	});

	it("keeps the staged test's unseen-read warning", () => {
		stage(
			A,
			`${reads(DOC)}const ROOT = process.cwd();\nfs.readFileSync(path.join(ROOT, "docs", name));\n`,
		);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(`${A}:4: a path segment held in \`name\``);
	});
});

describe("narrowedRender hands the commit to the full render (#5954)", () => {
	it("where an entry loses its last direct reader", () => {
		stage(B, reads(DOC));
		expect(why()).toBe(`${SOLO} loses its last direct reader, ${B}`);
	});

	it("where an entry loses its last nearest reader", () => {
		stage(C, reads());
		expect(why()).toBe(`${DEEP} loses its last nearest reader, ${C}`);
	});

	it("where the test's import reach shrinks", () => {
		stage(D, "");
		expect(why()).toBe(`${D}'s import reach loses scripts/lib/helper.js`);
	});

	it("where the tracked set changes", () => {
		stage("docs/new.md", "added\n");
		expect(why()).toBe("docs/new.md is staged A, so the tracked set changes");
	});

	it("where a non-test file is staged", () => {
		stage(A, reads(DOC, DOC2));
		stage("notes.txt", "changed\n");
		expect(why()).toBe("notes.txt is staged and is no test");
	});

	it("where something imports the test", () => {
		stage("scripts/lib/runner.js", 'require("../a.test");\n');
		gitIn(dir, "commit", "-qm", "an importer");
		stage(A, reads(DOC, DOC2));
		expect(why()).toBe(`scripts/lib/runner.js names ${A}`);
	});

	it("where the generator or its libraries change", () => {
		stage("scripts/lib/test-read-edges.js", "// the generator's library\n");
		expect(why()).toBe(
			"scripts/lib/test-read-edges.js is staged A, so the tracked set changes",
		);
		gitIn(dir, "commit", "-qm", "the library");
		stage("scripts/lib/test-read-edges.js", "// changed\n");
		expect(why()).toBe(
			"scripts/lib/test-read-edges.js is staged and is no test",
		);
	});

	it("where nothing is staged", () => {
		expect(why()).toBe("nothing is staged");
	});

	it("where a test reads the staged test and its closure walks it", () => {
		commitRendered({
			"scripts/g.test.js": "",
			"scripts/h.test.ts": `process.cwd();\nload("scripts/g.test.js");\n`,
		});
		stage("scripts/g.test.js", 'require("./tool.js");\n');
		expect(why()).toBe(
			"a test reads scripts/g.test.js, and its closure walks it",
		);
	});

	it("where no manifest is committed", () => {
		gitIn(dir, "rm", "-q", "--cached", OUT);
		gitIn(dir, "commit", "-qm", "no manifest");
		stage(A, reads(DOC, DOC2));
		expect(why()).toBe("no manifest is committed");
	});

	it("where the test reaches a file no entry holds, which another test may import", () => {
		stage("scripts/tool2.js", 'require("./lib/lonely.js");\n');
		stage("scripts/lib/lonely.js", "");
		gitIn(dir, "commit", "-qm", "a script no test reads");
		stage(A, reads(DOC, "scripts/tool2.js"));
		expect(why()).toBe(
			`${A} reaches scripts/lib/lonely.js, which no entry holds, so whether another test imports it is unknown`,
		);
	});

	it("where the committed manifest is not the generator's render", () => {
		fs.writeFileSync(path.join(dir, OUT), "{}\n");
		gitIn(dir, "commit", "-qam", "hand-edited manifest");
		stage(A, reads(DOC, DOC2));
		expect(why()).toBe("the committed manifest is not the generator's render");
	});

	it("and --check then renders in full", () => {
		stage("notes.txt", "changed\n");
		expect(check().status).toBe(0);
		stage(B, reads(DOC));
		const r = check();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(`${SOLO}: 1 -> 0 reader(s)`);
	});
});
