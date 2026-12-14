// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coreFile } from "./lib/core-path-testkit.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import { noop } from "./lib/noop.js";
import {
	buildCostLine,
	isCostOver,
	LEXED_PER_READ_MAX,
	render,
} from "./lib/read-edges-render.js";
import { gitIn, writeIn } from "./lib/repo-tree-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "generate-test-read-edges.js");
const OUT = ["docs", "test-read-edges.json"].join("/");
const DOC = ["docs", "thing.md"].join("/");
const DOC2 = ["docs", "other.md"].join("/");

let dir: string;

const write = (file: string, body: string) => writeIn(dir, file, body);

const git = (...args: string[]) => gitIn(dir, ...args);

const spawn = () => runInProcess(SCRIPT, ["--root", dir], { cwd: dir });

const run = () => {
	const r = spawn();
	if (r.status !== 0) throw new Error(r.stderr);
	return r.stdout;
};

const readManifest = () =>
	JSON.parse(fs.readFileSync(path.join(dir, OUT), "utf8")).edges;

const staged = defineTemplate((root) => {
	gitIn(root, "init", "-q");
	gitIn(root, "config", "user.email", "test@example.com");
	gitIn(root, "config", "user.name", "test");
	writeIn(root, DOC, "a tracked document\n");
	writeIn(root, "scripts/reader.test.ts", `process.cwd(); read("${DOC}");`);
	writeIn(root, "scripts/fixture.test.ts", `tmpdir(); write("${DOC}");`);
	gitIn(root, "add", "-A");
});

beforeEach(() => {
	dir = staged.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "read-edges-")),
	);
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("generate-test-read-edges.js", () => {
	it("writes the manifest, listing the anchored reader and not the fixture", () => {
		run();
		expect(readManifest()[DOC]).toEqual(["scripts/reader.test.ts"]);
	});

	it("reports the counts it rendered, so a silent empty render is visible", () => {
		expect(run()).toMatch(/1 file\(s\) read by 1 of 2 test file\(s\)/);
	});

	it("prints a cold render's lexed/read ratio under the threshold, unwarned, and a warm one's as unmeasured (#7929)", () => {
		const cold = run();
		expect(cold).toMatch(
			/lexed\/read \d+\.\d\d \(\d+ characters lexed of \d+ read\)\n/,
		);
		expect(cold).not.toContain("warning");
		expect(run()).toContain("lexed/read unmeasured");
	});

	it("names the threshold once a cold ratio passes it, and never judges a warm one (#7929)", () => {
		const over = {
			lexed: 2 * LEXED_PER_READ_MAX * 100,
			read: 100,
			derived: 2,
			tests: 2,
		};
		expect(isCostOver(over)).toBe(true);
		expect(buildCostLine(over)).toContain(`above ${LEXED_PER_READ_MAX}`);
		expect(isCostOver({ ...over, derived: 1 })).toBe(false);
	});

	it("keeps a render's derive cache in the directory it is given, so a cold render leaves the shared one alone (#7929)", () => {
		const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "edges-cache-"));
		try {
			const { cost } = render(dir, { cacheDir, say: noop });
			expect(cost.read).toBeGreaterThan(0);
			expect(fs.readdirSync(cacheDir)).toHaveLength(1);
		} finally {
			fs.rmSync(cacheDir, { recursive: true, force: true });
		}
	});

	it("defaults --root to the git top-level of its cwd from a subdirectory, though CLAUDE_PROJECT_DIR names another repo (#6141, #6260) — the pair of 'writes the manifest, listing the anchored reader'", () => {
		const host = staged.instantiate(
			fs.mkdtempSync(path.join(os.tmpdir(), "read-edges-host-")),
		);
		try {
			vi.stubEnv("CLAUDE_PROJECT_DIR", host);
			const r = runInProcess(SCRIPT, [], { cwd: path.join(dir, "scripts") });
			expect(r.status, r.stderr).toBe(0);
			expect(readManifest()[DOC]).toEqual(["scripts/reader.test.ts"]);
			expect(fs.existsSync(path.join(dir, "scripts", OUT))).toBe(false);
			expect(fs.existsSync(path.join(host, OUT))).toBe(false);
		} finally {
			fs.rmSync(host, { recursive: true, force: true });
		}
	});

	it("names --root as the way out when run outside any git work tree, never a stack trace (#6141)", () => {
		const bare = fs.mkdtempSync(path.join(os.tmpdir(), "read-edges-bare-"));
		try {
			const r = runInProcess(SCRIPT, [], { cwd: bare });
			expect(r.status).toBe(1);
			expect(r.stderr).toMatch(/in no git work tree; pass --root <dir>/);
			expect(r.stderr).not.toMatch(/\n\s+at /);
		} finally {
			fs.rmSync(bare, { recursive: true, force: true });
		}
	});

	it("renders byte-identically twice, so a regenerate never churns on order alone", () => {
		run();
		const first = fs.readFileSync(path.join(dir, OUT), "utf8");
		run();
		expect(fs.readFileSync(path.join(dir, OUT), "utf8")).toBe(first);
	});

	it("lists a testkit's untraceable read at the testkit's line, naming the test that imports it (#6829)", () => {
		write(
			"scripts/read-testkit.ts",
			"const ROOT = process.cwd();\nfs.readFileSync(path.join(ROOT, pick()));",
		);
		write("scripts/kit.test.ts", `import { f } from "./read-testkit";`);
		git("add", "-A");
		const r = runInProcess(SCRIPT, ["--root", dir, "--unseen"], { cwd: dir });
		expect(r.stdout).toContain(
			"scripts/read-testkit.ts:2: a computed path argument, in a module scripts/kit.test.ts imports\n",
		);
	});

	it("ignores an untracked test file, matching what a commit can carry", () => {
		write("scripts/untracked.test.ts", `process.cwd(); read("${DOC}");`);
		run();
		expect(readManifest()[DOC]).toEqual(["scripts/reader.test.ts"]);
	});

	it("warns on stderr, naming the uncommitted file, but still writes, when an over-populating edit is uncommitted (mantahostels#2270)", () => {
		write(DOC2, "a second tracked document\n");
		run();
		git("add", "-A");
		git("commit", "-q", "-m", "initial");
		write(
			"scripts/reader.test.ts",
			`process.cwd(); read("${DOC}"); read("${DOC2}"); // now reads a second document\n`,
		);
		const result = spawn();
		expect(result.status).toBe(0);
		expect(result.stderr).toContain("uncommitted");
		expect(result.stderr).toContain("scripts/reader.test.ts");
		expect(readManifest()[DOC2]).toEqual(["scripts/reader.test.ts"]);
	});

	it("warns when a dirty edit removes a read literal, naming the file, and still writes the manifest without the edge", () => {
		run();
		git("add", "-A");
		git("commit", "-q", "-m", "initial");
		write("scripts/reader.test.ts", "process.cwd(); // reads nothing now\n");
		const result = spawn();
		expect(result.status).toBe(0);
		expect(result.stderr).toContain("uncommitted");
		expect(result.stderr).toContain("scripts/reader.test.ts");
		expect(readManifest()[DOC]).toBeUndefined();
	});

	it("warns when a dirty one-hop helper is what a test actually read, naming the helper", () => {
		write("scripts/lib/helper.ts", `process.cwd(); read("${DOC}");`);
		write(
			"scripts/reader.test.ts",
			`process.cwd(); require("./lib/helper.ts");`,
		);
		run();
		git("add", "-A");
		git("commit", "-q", "-m", "initial");
		write(
			"scripts/lib/helper.ts",
			`process.cwd(); read("${DOC}"); // edited\n`,
		);
		const result = spawn();
		expect(result.status).toBe(0);
		expect(result.stderr).toContain("scripts/lib/helper.ts");
	});

	it("stays silent when nothing this render read is uncommitted", () => {
		run();
		git("add", "-A");
		git("commit", "-q", "-m", "initial");
		write("docs/unrelated.md", "not read by anything");
		git("add", "-A");
		git("commit", "-q", "-m", "unrelated, committed");
		write("docs/unrelated.md", "edited, but never read by any test");
		const result = spawn();
		expect(result.status).toBe(0);
		expect(result.stderr).toBe("");
	});

	it("attributes no edge to an untracked file a test's literal names, and one once it is intent-added (#5887)", () => {
		write("scripts/reader.test.ts", 'process.cwd(); git(["log", "-1"]);');
		run();
		git("add", "-A");
		git("commit", "-q", "-m", "initial");
		write("log", "a stray file\n");
		run();
		expect(readManifest().log).toBeUndefined();
		git("add", "-N", "log");
		run();
		expect(readManifest().log).toEqual(["scripts/reader.test.ts"]);
	});
});

describe("a tracked test file missing from disk (#557)", () => {
	const goneTest = "scripts/gone.test.ts";

	beforeEach(() => {
		write(goneTest, `process.cwd(); read("${DOC2}");`);
		write(DOC2, "a second tracked document\n");
		git("add", "-A");
		run();
		git("add", "-A");
		git("commit", "-q", "-m", "initial");
	});

	it("renders from the working tree without it, carrying none of its edges", () => {
		expect(readManifest()[DOC2]).toEqual([goneTest]);
		fs.rmSync(path.join(dir, goneTest));
		expect(run()).toMatch(/read by 1 of 2 test file\(s\)/);
		expect(readManifest()[DOC2]).toBeUndefined();
		expect(readManifest()[DOC]).toEqual(["scripts/reader.test.ts"]);
	});
});

describe("the unseen-read listing (#1881)", () => {
	const unseenTest = "scripts/unseen.test.ts";
	const body =
		'const ROOT = process.cwd();\nfs.readFileSync(path.join(ROOT, "docs", name));\n';
	const site = `${unseenTest}:2: a path segment held in \`name\``;
	const usage = `usage: node ${coreFile("scripts/generate-test-read-edges.js")}`;

	const list = () =>
		runInProcess(SCRIPT, ["--root", dir, "--unseen"], { cwd: dir });

	it("--unseen lists every site in the tree, a committed untouched test's included, writing nothing and exiting 0", () => {
		write(unseenTest, body);
		git("add", "-A");
		git("commit", "-q", "-m", "initial");
		const r = list();
		expect(r.status).toBe(0);
		const out = r.stdout;
		expect(out).toContain(site);
		expect(out).toContain("1 read(s) the diff selector cannot attribute.");
		expect(fs.existsSync(path.join(dir, OUT))).toBe(false);
	});

	it("exits 1, never cli-args' 2, on an unknown flag and on a stray path (base §N3)", () => {
		const unknown = runInProcess(SCRIPT, ["--root", dir, "--bogus"], {
			cwd: dir,
		});
		expect(unknown.status).toBe(1);
		expect(unknown.stderr).toContain("--bogus");
		expect(unknown.stderr).toContain(usage);
		const bare = runInProcess(SCRIPT, ["--root", dir, "a.test.ts"], {
			cwd: dir,
		});
		expect(bare.status).toBe(1);
		expect(bare.stderr).toContain("a.test.ts");
		expect(bare.stderr).toContain(usage);
	});

	it("--unseen lists nothing once the test's header says full-sweep-only", () => {
		write(unseenTest, `// full-sweep-only: #5492\n${body}`);
		git("add", "-A");
		const r = list();
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("0 read(s) the diff selector cannot attribute.\n");
	});
});
