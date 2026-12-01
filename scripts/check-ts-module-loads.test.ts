// #6160
// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
} from "vitest";
import { defineTemplate, identityRepoTemplate } from "./lib/git-fixture";
import { buildTree } from "./lib/plugin-tree.js";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "check-ts-module-loads.js");

let root: string;
let hooks: string;

const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: root, stdio: "pipe" });

const track = (rel: string, body: string) => {
	fs.mkdirSync(path.join(root, path.dirname(rel)), { recursive: true });
	fs.writeFileSync(path.join(root, rel), body);
	git("add", "--", rel);
};

const seed = (files: Record<string, string>) => {
	fs.writeFileSync(path.join(root, "seed"), "x");
	git("add", "seed");
	for (const [rel, body] of Object.entries(files)) track(rel, body);
	git("commit", "-qm", "seed");
};

const run = (...args: string[]) => {
	const r = runInProcess(SCRIPT, args, {
		cwd: root,
		env: { ...process.env, GITHUB_ACTIONS: "", CLAUDE_PROJECT_DIR: root },
	});
	return { status: r.status ?? -1, out: `${r.stdout}${r.stderr}` };
};

const gate = () => run("--against", "HEAD");

const TEST = "scripts/a.test.ts";
const CLEAN = 'import { describe } from "vitest";\n';

const repoTemplate = defineTemplate(identityRepoTemplate);

beforeEach(() => {
	root = repoTemplate.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "ts-module-loads-")),
	);
	hooks = fs.mkdtempSync(path.join(os.tmpdir(), "ts-module-loads-hooks-"));
	git("config", "core.hooksPath", hooks);
});
afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
	fs.rmSync(hooks, { recursive: true, force: true });
});

describe("the gate, on a load added to a clean file", () => {
	it("refuses an untyped require, naming file, line, load and both remedies", () => {
		seed({ [TEST]: CLEAN });
		track(TEST, `${CLEAN}const a = require("./a.js");\n`);

		const r = gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain(
			`${TEST}:2 untyped: \`const a = require("./a.js")\` loads it untyped, so tsc checks no call into it. Fix: write a named \`import { … } from "./a.js"\`, or \`const x: typeof import("./a.js") = require("./a.js")\` only where the file needs Node's CommonJS instance: it patches an export another CommonJS file reads, shares module state with a CommonJS file that requires the same module, or clears or reads \`require.cache\`.`,
		);
	});

	it("passes a named import", () => {
		seed({ [TEST]: CLEAN });
		track(TEST, `${CLEAN}import { f } from "./a.js";\n`);

		expect(gate()).toMatchObject({ status: 0 });
	});

	it("passes an .mts file, which the rule does not govern", () => {
		seed({ "scripts/a.test.mts": CLEAN });
		track("scripts/a.test.mts", `${CLEAN}const a = require("./a.js");\n`);

		expect(gate()).toMatchObject({ status: 0 });
	});
});

describe("the gate, on a file that already holds loads", () => {
	const held = `${CLEAN}const a = require("./a.js");\n`;

	it("passes an edit that adds none", () => {
		seed({ [TEST]: held });
		track(TEST, `${held}describe("x", () => {});\n`);

		expect(gate()).toMatchObject({ status: 0 });
	});

	it("passes a moved load", () => {
		seed({ [TEST]: `${held}const b = 1;\n` });
		track(TEST, `${CLEAN}const b = 1;\n\nconst a = require("./a.js");\n`);

		expect(gate()).toMatchObject({ status: 0 });
	});

	it("passes a reworded load that keeps the count", () => {
		seed({ [TEST]: held });
		track(TEST, `${CLEAN}const { f } = require("./a.js");\n`);

		expect(gate()).toMatchObject({ status: 0 });
	});

	it("refuses a reworded load that raises the count, naming the new one", () => {
		seed({ [TEST]: `${CLEAN}const { f, g } = require("./a.js");\n` });
		track(
			TEST,
			`${CLEAN}const { f } = require("./a.js");\nconst { g } = require("./a.js");\n`,
		);

		const r = gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain('untyped: `const { g } = require("./a.js")`');
		expect(r.out).toContain(
			"### §X12 · A `.ts` file loads a module by a named `import`",
		);
	});

	it("refuses a second copy of a load the file already holds", () => {
		seed({ [TEST]: held });
		track(TEST, `${held}const a2 = 0;\nconst a = require("./a.js");\n`);

		expect(gate().status).toBe(1);
	});

	it("passes a renamed file that carries its loads unchanged", () => {
		seed({ [TEST]: held });
		git("mv", TEST, "scripts/b.test.ts");

		expect(gate()).toMatchObject({ status: 0 });
	});
});

describe("--list", () => {
	it("prints every load grouped by the module loaded, with a total", () => {
		track(
			"scripts/a.test.ts",
			'const a = require("./lib/a.js");\nconst b = require("./lib/b.js");\n',
		);
		track("scripts/lib/c.test.ts", 'const a = require("./a.js");\n');

		const r = run("--list");

		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"scripts/lib/a.js — 2 load(s) in 2 file(s)\n  scripts/a.test.ts:1\n  scripts/lib/c.test.ts:1\n",
		);
		expect(r.out).toContain(
			"scripts/lib/b.js — 1 load(s) in 1 file(s)\n  scripts/a.test.ts:2\n",
		);
		expect(r.out).toContain("Total: 3 load(s) across 2 module(s).");
	});

	it("prints the total alone under --count", () => {
		track(TEST, 'const a = require("./a.js");\nconst b = require("./b.js");\n');

		const r = run("--count", "--warn");

		expect(r).toEqual({
			status: 0,
			out: "WARN: 2 untyped or hand-shaped module load(s)\n",
		});
	});

	it("reports a clean tree as OK", () => {
		track(TEST, CLEAN);

		const r = run("--list");

		expect(r.status).toBe(0);
		expect(r.out).toContain("Total: 0 load(s) across 0 module(s).");
		expect(r.out).toContain("OK: 1 .ts file(s) read");
	});
});

describe("the shipped copy, in an adopter with no typescript", () => {
	let cache: string;
	let plugin: string;
	beforeAll(() => {
		cache = fs.mkdtempSync(path.join(os.tmpdir(), "ts-module-loads-plugin-"));
		plugin = path.join(cache, "plugin");
		buildTree(path.resolve(__dirname, ".."), plugin);
	});
	afterAll(() => fs.rmSync(cache, { recursive: true, force: true }));

	it("prints at WARN that it did not run and why, and exits 0", () => {
		track(TEST, 'const a = require("./a.js");\n');

		const r = runInProcess(
			path.join(plugin, "scripts", "check-ts-module-loads.js"),
			[],
			{ cwd: root, env: { ...process.env, CLAUDE_PROJECT_DIR: root } },
		);

		expect(r.status).toBe(0);
		const out = `${r.stdout}${r.stderr}`;
		expect(out).toContain("WARN");
		expect(out).toContain(
			`did not run: typescript is not installed in ${root}, so this check cannot run.`,
		);
		expect(out).toContain("No .ts module load was judged.");
	});
});
