// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { coreFile } from "./lib/core-path-testkit.ts";
import { initGitRepo } from "./lib/git-fixture.ts";
import { SHIM_MARK } from "./lib/hook-shim.js";
import { keptSpawn } from "./lib/kept-spawn.js";
import { runInProcess } from "./lib/run-in-process.js";

const ROOT = path.resolve(__dirname, "..");
const SCRIPT = path.join(__dirname, "check-husky-shim.js");
const HUSKY = path.join(ROOT, "node_modules", "husky", "bin.js");
const INSTALL = path.join(__dirname, "install-hooks.js");

let tmp: string;
let shared: string;
let wt: string;

const env = () => {
	const e: NodeJS.ProcessEnv = { ...process.env };
	delete e.HUSKY;
	return e;
};
const husky = () =>
	keptSpawn("boundary").execFileSync(process.execPath, [HUSKY], {
		cwd: shared,
		env: env(),
	});
const install = () => {
	const r = runInProcess(INSTALL, [], { cwd: wt, env: env() });
	if (r.status !== 0) throw new Error(`install-hooks.js: ${r.stderr}`);
};
const check = () => runInProcess(SCRIPT, [], { cwd: wt, env: env() });
const shim = () => path.join(shared, ".husky", "_", "h");

beforeEach(() => {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), "check-husky-shim-"));
	shared = path.join(tmp, "shared");
	wt = path.join(tmp, "wt");
	initGitRepo(shared, "/dev/null");
	execFileSync("git", ["worktree", "add", "-q", "--detach", wt], {
		cwd: shared,
	});
});

afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("check-husky-shim.js (#3172)", () => {
	it("passes a shim install-hooks.js patched", () => {
		husky();
		install();
		const r = check();
		expect(r.stderr).toContain("OK:");
		expect(r.status).toBe(0);
	});

	it("fails a shim husky put back to stock, naming install-hooks.js, and passes once it reruns", () => {
		husky();
		install();
		husky();
		const r = check();
		expect(r.stderr).toContain("STOCK-SHIM");
		expect(r.stderr).toContain(shim());
		expect(r.stderr).toContain("husky's stock shim");
		expect(r.stderr).toContain(`node ${coreFile("scripts/install-hooks.js")}`);
		expect(r.status).toBe(1);

		install();
		expect(check().status).toBe(0);
	});

	it("fails the relative core.hooksPath a bare husky writes, naming install-hooks.js, and passes once it reruns (#3819)", () => {
		husky();
		install();
		execFileSync("git", ["config", "core.hooksPath", ".husky/_"], {
			cwd: shared,
		});
		const r = check();
		expect(r.stderr).toContain("UNPINNED-HOOKS-PATH");
		expect(r.stderr).toContain('core.hooksPath reads ".husky/_"');
		expect(r.stderr).toContain(`node ${coreFile("scripts/install-hooks.js")}`);
		expect(r.status).toBe(1);

		install();
		expect(check().status).toBe(0);
	});

	it("fails a shim carrying neither lookup, naming the constant to update", () => {
		husky();
		fs.rmSync(shim());
		fs.writeFileSync(shim(), '#!/usr/bin/env sh\nsh -e "$0.hook"\n');
		const r = check();
		expect(r.stderr).toContain("UNKNOWN-SHIM");
		expect(r.stderr).toContain(shim());
		expect(r.stderr).toContain("HUSKY_LOOKUP");
		expect(r.status).toBe(1);
	});

	it("skips an adopter pinned to .husky, and fails it once the path moves to husky's own (#8561)", () => {
		husky();
		fs.writeFileSync(
			path.join(shared, ".husky", "pre-commit"),
			`#!/usr/bin/env sh\n${SHIM_MARK}\n`,
		);
		execFileSync("git", ["config", "core.hooksPath", ".husky"], {
			cwd: shared,
		});
		const r = check();
		expect(r.stderr).toContain("SKIP:");
		expect(r.status).toBe(0);

		execFileSync("git", ["config", "core.hooksPath", ".husky/_"], {
			cwd: shared,
		});
		expect(check().stderr).toContain("UNPINNED-HOOKS-PATH");
	});

	it("fails a .husky path in a repository with no hook shim", () => {
		husky();
		execFileSync("git", ["config", "core.hooksPath", ".husky"], {
			cwd: shared,
		});
		expect(check().stderr).toContain("UNPINNED-HOOKS-PATH");
	});

	it("skips where husky wrote no shim", () => {
		const r = check();
		expect(r.stderr).toContain("SKIP:");
		expect(r.status).toBe(0);
	});
});
