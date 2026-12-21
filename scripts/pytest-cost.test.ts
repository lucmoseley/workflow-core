// @vitest-environment node

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pluginEnv } from "./pytest-cost.js";

const SCRIPT = path.join(__dirname, "pytest-cost.js");

const dirs: string[] = [];

afterEach(() => {
	while (dirs.length > 0)
		fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});

function adopter(): string {
	const dir = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "pycost-")),
	);
	dirs.push(dir);
	for (const args of [
		["init", "-q"],
		["config", "user.email", "t@example.com"],
		["config", "user.name", "t"],
		["commit", "-q", "--allow-empty", "-m", "root"],
	])
		execFileSync("git", args, { cwd: dir, stdio: "ignore" });
	fs.mkdirSync(path.join(dir, "tests"));
	fs.writeFileSync(
		path.join(dir, "tests", "test_new.py"),
		"def test_it():\n    assert True\n",
	);
	// the adopter's own script, which starts pytest itself (#8388)
	fs.writeFileSync(
		path.join(dir, "test.sh"),
		"python3 -m pytest -q -p no:cacheprovider tests\n",
	);
	return dir;
}

function run(dir: string, command: string[]) {
	const { WFC_PYTEST_SCOPE_OUT: _, ...env } = process.env;
	return spawnSync("node", [SCRIPT, ...command], {
		cwd: dir,
		encoding: "utf8",
		env: { ...env, CI: "", CLAUDE_PROJECT_DIR: dir },
	});
}

describe("a pytest run its adopter's own script starts", () => {
	it("loads the plugin and prints the per-file report for the files it timed", () => {
		const dir = adopter();
		const out = run(dir, ["sh", "test.sh"]);
		expect(out.status).toBe(0);
		expect(out.stdout).toMatch(
			/^RUN COST: 0 of 1 new or changed test file\(s\) over the 10 s budget/m,
		);
	});

	it("exits as the command did", () => {
		const dir = adopter();
		fs.writeFileSync(
			path.join(dir, "tests", "test_new.py"),
			"def test_it():\n    assert False\n",
		);
		expect(run(dir, ["sh", "test.sh"]).status).toBe(1);
	});

	it("prints no report where no pytest ran", () => {
		const out = run(adopter(), ["true"]);
		expect(out.status).toBe(0);
		expect(out.stdout).toBe("");
	});
});

describe("the environment it hands the command", () => {
	it("adds the plugin to the caller's own PYTEST_ADDOPTS and its directory to PYTHONPATH", () => {
		const env = pluginEnv(
			{ PYTEST_ADDOPTS: "-x", PYTHONPATH: "/theirs" },
			"/tmp/scope.json",
		);
		expect(env.PYTEST_ADDOPTS).toBe("-x -p pytest_pass_plugin");
		expect(env.PYTHONPATH?.split(path.delimiter)).toEqual([
			__dirname,
			"/theirs",
		]);
		expect(env.WFC_PYTEST_SCOPE_OUT).toBe("/tmp/scope.json");
	});
});
