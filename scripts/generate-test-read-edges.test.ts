// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { coreFile } from "./lib/core-path-testkit";
import { defineTemplate } from "./lib/git-fixture";
import { gitIn, writeIn } from "./lib/repo-tree-testkit";
import { runInProcess } from "./lib/run-in-process";
import { shellQuote } from "./lib/sh-quote.js";

const SCRIPT = path.resolve(__dirname, "generate-test-read-edges.js");
const OUT = ["docs", "test-read-edges.json"].join("/");
const DOC = ["docs", "thing.md"].join("/");
const DOC2 = ["docs", "other.md"].join("/");

let dir: string;

const write = (file: string, body: string) => writeIn(dir, file, body);

const git = (...args: string[]) => gitIn(dir, ...args);

const runResult = (...args: string[]) =>
	runInProcess(SCRIPT, ["--root", dir, ...args], { cwd: dir });

const run = (...args: string[]) => {
	const r = runResult(...args);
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

	it("renders byte-identically twice, so the gate never fires on order alone", () => {
		run();
		const first = fs.readFileSync(path.join(dir, OUT), "utf8");
		run();
		expect(fs.readFileSync(path.join(dir, OUT), "utf8")).toBe(first);
	});

	it("--check passes on a fresh manifest", () => {
		run();
		git("add", "-A");
		expect(runResult("--check").status).toBe(0);
	});

	it("--check fails, naming the document, once a new test reads it", () => {
		run();
		write("scripts/late.test.ts", `process.cwd(); read("${DOC}");`);
		git("add", "-A");
		const { status, stderr } = runResult("--check");
		expect(status).toBe(1);
		expect(stderr).toContain(`${DOC}: 1 -> 2 reader(s)`);
		expect(stderr).toContain("npm run gen:test-read-edges");
	});

	it("--check fails when a reader stops reading, so a stale edge is caught too, naming the document and its reader count", () => {
		run();
		write("scripts/reader.test.ts", "process.cwd(); // reads nothing now\n");
		git("add", "-A");
		const { status, stderr } = runResult("--check");
		expect(status).toBe(1);
		expect(stderr).toContain(`${DOC}: 1 -> 0 reader(s)`);
	});

	it("--check passes where the repo has no manifest, as base §0's gate row states (#4117)", () => {
		const r = runResult("--check");
		expect(r.status).toBe(0);
		expect(r.stderr).toBe("");
	});

	it("--check passes under --only where neither HEAD nor the paths hold a manifest", () => {
		expect(
			runResult("--check", "--only", "scripts/reader.test.ts").status,
		).toBe(0);
	});

	it("--check refuses a commit deleting the manifest HEAD holds", () => {
		run();
		git("add", "-A");
		git("commit", "-qm", "manifest");
		git("rm", "-q", OUT);
		const { status, stderr } = runResult("--check");
		expect(status).toBe(1);
		expect(stderr).toContain(`${DOC}: 0 -> 1 reader(s)`);
		expect(stderr).toContain("Regenerate it:");
	});

	it("--check refuses a manifest staged for the first time that is stale", () => {
		write(OUT, JSON.stringify({ edges: {} }));
		git("add", "-A");
		const { status, stderr } = runResult("--check");
		expect(status).toBe(1);
		expect(stderr).toContain(`${DOC}: 0 -> 1 reader(s)`);
		expect(stderr).toContain("Regenerate it:");
	});

	it("--check counts a staged manifest row that is no reader list as no readers", () => {
		write(OUT, JSON.stringify({ edges: { [DOC]: "scripts/reader.test.ts" } }));
		git("add", "-A");
		const { status, stderr } = runResult("--check");
		expect(status).toBe(1);
		expect(stderr).toContain(`${DOC}: 0 -> 1 reader(s)`);
	});

	it("--check leaves the manifest alone, so the gate is never a writer", () => {
		run();
		write("scripts/late.test.ts", `process.cwd(); read("${DOC}");`);
		git("add", "-A");
		const before = fs.readFileSync(path.join(dir, OUT), "utf8");
		runResult("--check");
		expect(fs.readFileSync(path.join(dir, OUT), "utf8")).toBe(before);
	});

	it("ignores an untracked test file, matching what a commit can carry", () => {
		write("scripts/untracked.test.ts", `process.cwd(); read("${DOC}");`);
		run();
		expect(readManifest()[DOC]).toEqual(["scripts/reader.test.ts"]);
	});

	const spawn = () => runInProcess(SCRIPT, ["--root", dir], { cwd: dir });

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

	describe("the pre-commit --check on a pathspec commit", () => {
		beforeEach(() => {
			write(
				".hooks/pre-commit",
				`#!/bin/sh\nexec node ${shellQuote(SCRIPT)} --check\n`,
			);
			fs.chmodSync(path.join(dir, ".hooks/pre-commit"), 0o755);
			git("config", "core.hooksPath", ".hooks");
			git("rm", "-q", goneTest);
		});

		const commit = (...paths: string[]) =>
			spawnSync("git", ["commit", "-q", "-m", "x", "--", ...paths], {
				cwd: dir,
				encoding: "utf8",
			});

		it("passes where the commit changes no reader set", () => {
			write("scripts/fixture.test.ts", `tmpdir(); write("${DOC}"); // edited`);
			const r = commit("scripts/fixture.test.ts");
			expect(r.stderr).not.toContain("ENOENT");
			expect(r.status).toBe(0);
		});

		it("fails on staleness, never ENOENT, where the commit adds a reader, naming the document and its reader counts", () => {
			write("scripts/late.test.ts", `process.cwd(); read("${DOC}");`);
			git("add", "scripts/late.test.ts");
			const r = commit("scripts/late.test.ts");
			expect(r.stderr).not.toContain("ENOENT");
			expect(r.status).not.toBe(0);
			expect(r.stderr).toContain(`${DOC}: 1 -> 2 reader(s)`);
		});

		it("names a regenerate that converges, and the commit then lands", () => {
			write("scripts/late.test.ts", `process.cwd(); read("${DOC}");`);
			git("add", "scripts/late.test.ts");
			run();
			const refused = commit("scripts/late.test.ts", OUT);
			expect(refused.status).not.toBe(0);
			const named = /--only (.+)\n/.exec(refused.stderr)?.[1].split(" ");
			expect(named).toEqual(["scripts/late.test.ts", OUT]);
			run("--only", ...(named ?? []));
			expect(commit("scripts/late.test.ts", OUT).status).toBe(0);
			expect(readManifest()[DOC2]).toEqual([goneTest]);
		});

		it("names the plain regenerate where the disk renders as the commit does", () => {
			write("scripts/late.test.ts", `process.cwd(); read("${DOC}");`);
			git("add", "scripts/late.test.ts");
			git(
				"commit",
				"-q",
				"--no-verify",
				"-m",
				"neighbour lands",
				"--",
				goneTest,
			);
			const r = commit("scripts/late.test.ts");
			expect(r.stderr).toContain("npm run gen:test-read-edges\n");
			expect(r.stderr).not.toContain("--only");
		});
	});
});

describe("--check reads the index, the tree the commit carries (#557)", () => {
	it("passes over an unstaged edit on disk that would stale the manifest", () => {
		run();
		git("add", "-A");
		write("scripts/reader.test.ts", "process.cwd(); // reads nothing now\n");
		expect(runResult("--check").status).toBe(0);
	});

	it("fails where the regenerated manifest sits on disk unstaged, naming the document and its reader count", () => {
		run();
		git("add", "-A");
		write("scripts/late.test.ts", `process.cwd(); read("${DOC}");`);
		git("add", "scripts/late.test.ts");
		run();
		const { status, stderr } = runResult("--check");
		expect(status).toBe(1);
		expect(stderr).toContain(`${DOC}: 1 -> 2 reader(s)`);
	});

	it("lands a bare commit beside a neighbour's intent-to-add file a test reads, which no commit carries (#3243)", () => {
		write("scripts/reader.test.ts", `process.cwd(); read("${DOC2}");`);
		git("add", "-A");
		run();
		git("add", "-A");
		git("commit", "-q", "-m", "initial");
		write(
			".hooks/pre-commit",
			`#!/bin/sh\nexec node ${shellQuote(SCRIPT)} --check\n`,
		);
		fs.chmodSync(path.join(dir, ".hooks/pre-commit"), 0o755);
		git("config", "core.hooksPath", ".hooks");
		write(DOC2, "a neighbour's new document\n");
		git("add", "-N", DOC2);
		write("scripts/fixture.test.ts", `tmpdir(); write("${DOC}"); // edited`);
		git("add", "scripts/fixture.test.ts");
		const r = spawnSync("git", ["commit", "-q", "-m", "x"], {
			cwd: dir,
			encoding: "utf8",
		});
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	});

	it("passes over an intent-to-add file before the first commit, with no HEAD to read", () => {
		write("scripts/reader.test.ts", `process.cwd(); read("${DOC2}");`);
		git("add", "-A");
		run();
		git("add", "-A");
		write(DOC2, "a neighbour's new document\n");
		git("add", "-N", DOC2);
		expect(runResult("--check").status).toBe(0);
	});

	it("drops an intent-to-add entry re-added over a tracked path, as the commit does", () => {
		write("scripts/reader.test.ts", `process.cwd(); read("${DOC2}");`);
		write(DOC2, "a tracked document\n");
		git("add", "-A");
		git("commit", "-q", "-m", "initial");
		git("rm", "-q", "--cached", DOC2);
		git("add", "-N", DOC2);
		run();
		git("add", OUT);
		expect(readManifest()[DOC2]).toEqual(["scripts/reader.test.ts"]);
		const { status, stderr } = runResult("--check");
		expect(status).toBe(1);
		expect(stderr).toContain(`${DOC2}: 1 -> 0 reader(s)`);
	});

	it("converges on the regenerate a refused --check names over an intent-to-add entry re-added on a tracked path (#3419)", () => {
		write("scripts/reader.test.ts", `process.cwd(); read("${DOC2}");`);
		write(DOC2, "a tracked document\n");
		git("add", "-A");
		run();
		git("add", "-A");
		git("commit", "-q", "-m", "initial");
		git("rm", "-q", "--cached", DOC2);
		git("add", "-N", DOC2);
		const { stderr } = runResult("--check");
		const named = /-- --only (.+)\n/.exec(stderr)?.[1];
		expect(named).toBe(`${DOC2} ${OUT}`);
		run("--only", ...(named ?? "").split(" "));
		git("add", OUT);
		expect(runResult("--check").status).toBe(0);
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

	it("reads a run's edge to a new intent-to-add file as drift once the manifest is staged, naming a regenerate that converges (#5887)", () => {
		write("scripts/reader.test.ts", 'process.cwd(); git(["log", "-1"]);');
		run();
		git("add", "-A");
		git("commit", "-q", "-m", "initial");
		write("log", "a stray file\n");
		git("add", "-N", "log");
		run();
		git("add", OUT);
		const { status, stderr } = runResult("--check");
		expect(status).toBe(1);
		expect(stderr).toContain("log: 1 -> 0 reader(s)");
		const named = /-- --only (.+)\n/.exec(stderr)?.[1];
		expect(named).toBe(OUT);
		run("--only", ...(named ?? "").split(" "));
		git("add", OUT);
		expect(runResult("--check").status).toBe(0);
	});

	it("keeps a named new intent-to-add path's edges under --only, as the commit carries its disk bytes", () => {
		git("commit", "-q", "-m", "initial");
		write(DOC2, "a new document\n");
		git("add", "-N", DOC2);
		write("scripts/late.test.ts", `process.cwd(); read("${DOC2}");`);
		git("add", "scripts/late.test.ts");
		run("--only", DOC2, "scripts/late.test.ts", OUT);
		expect(readManifest()[DOC2]).toEqual(["scripts/late.test.ts"]);
	});

	it("still reads a named path from disk under --only where it is un-tracked but not intent-added", () => {
		write("scripts/reader.test.ts", `process.cwd(); read("${DOC2}");`);
		write(DOC2, "a tracked document\n");
		git("add", "-A");
		git("commit", "-q", "-m", "initial");
		git("rm", "-q", "--cached", DOC2);
		run("--only", DOC2, OUT);
		expect(readManifest()[DOC2]).toEqual(["scripts/reader.test.ts"]);
	});
});

describe("the unseen-read warning and listing (#1881)", () => {
	const unseenTest = "scripts/unseen.test.ts";
	const body =
		'const ROOT = process.cwd();\nfs.readFileSync(path.join(ROOT, "docs", name));\n';
	const site = `${unseenTest}:2: a path segment held in \`name\``;
	const usage = `usage: node ${coreFile("scripts/generate-test-read-edges.js")}`;

	const check = () =>
		runInProcess(SCRIPT, ["--root", dir, "--check"], { cwd: dir });
	const list = () =>
		runInProcess(SCRIPT, ["--root", dir, "--unseen"], { cwd: dir });

	const stageOver = (file: string, text: string) => {
		run();
		git("add", "-A");
		git("commit", "-q", "-m", "initial");
		write(file, text);
		run();
		git("add", "-A");
	};

	it("warns at --check about a test the commit adds, naming file, line, shape and both ways out, and passes", () => {
		write(unseenTest, body);
		run();
		git("add", "-A");
		const r = check();
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(site);
		expect(r.stderr).toContain("Name the path as a literal");
		expect(r.stderr).toContain("full-sweep-only:");
	});

	it("warns at --check about a test the commit changes", () => {
		write(unseenTest, "process.cwd();\n");
		stageOver(unseenTest, body);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(site);
	});

	it("stays silent at --check on an unseen read in a test the commit leaves untouched", () => {
		write(unseenTest, body);
		stageOver("scripts/other.test.ts", "process.cwd();\n");
		const r = check();
		expect(r.status).toBe(0);
		expect(r.stderr).not.toContain(unseenTest);
	});

	it("refuses on staleness alone, the warning riding beside it", () => {
		run();
		git("add", "-A");
		write(unseenTest, `${body}read("${DOC}");\n`);
		git("add", unseenTest);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(site);
		expect(r.stderr).toContain(`${DOC}: 1 -> 2 reader(s)`);
	});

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

	it("--unseen refuses --check beside it, rather than silently dropping one", () => {
		const r = runInProcess(SCRIPT, ["--root", dir, "--unseen", "--check"], {
			cwd: dir,
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			"--unseen lists the working tree and takes neither --check nor --only",
		);
		expect(r.stderr).toContain(usage);
		expect(r.stdout).toBe("");
	});

	it("exits 1, never cli-args' 2, on an unknown flag and on a path without --only (base §N3)", () => {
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
		expect(bare.stderr).toContain("paths need --only");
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
