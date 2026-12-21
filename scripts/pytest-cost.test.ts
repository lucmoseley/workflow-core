// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineTemplate } from "./lib/git-fixture.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { pytestRunsWith } from "./lib/pytest-testkit.ts";
import { waitUntil } from "./lib/wait-for.ts";

const SCRIPT = path.join(__dirname, "pytest-cost.mts");
const HAS_PYTEST = pytestRunsWith();

const adopterRepo = defineTemplate((at) => {
	for (const args of [
		["init", "-q"],
		["config", "user.email", "t@example.com"],
		["config", "user.name", "t"],
		["commit", "-q", "--allow-empty", "-m", "root"],
	])
		execFileSync("git", args, { cwd: at, stdio: "ignore" });
	fs.mkdirSync(path.join(at, "tests"));
	fs.writeFileSync(
		path.join(at, "tests", "test_new.py"),
		"def test_it():\n    assert True\n",
	);
	fs.writeFileSync(
		path.join(at, "test.sh"),
		"python3 -m pytest -q -p no:cacheprovider tests\n",
	);
});

let dir = "";

beforeEach(() => {
	dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pycost-")));
	adopterRepo.instantiate(dir);
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

function run(command: string[], extraEnv: NodeJS.ProcessEnv = {}) {
	const { WFC_PYTEST_SCOPE_OUT: _, PYTEST_ADDOPTS: __, ...env } = process.env;
	return keptSpawn("boundary").spawnSync(
		process.execPath,
		[SCRIPT, ...command],
		{
			cwd: dir,
			encoding: "utf8",
			env: { ...env, CI: "", CLAUDE_PROJECT_DIR: dir, ...extraEnv },
		},
	);
}

describe("a pytest run its adopter's own script starts", () => {
	it.skipIf(!HAS_PYTEST)(
		"loads the plugin and prints the per-file report for the files it timed",
		() => {
			const out = run(["sh", "test.sh"]);
			expect(out.status).toBe(0);
			expect(out.stdout).toMatch(
				/^RUN COST: 0 of 1 new or changed test file\(s\) over the 10 s budget/m,
			);
		},
	);

	it.skipIf(!HAS_PYTEST)("exits as a failing command did", () => {
		fs.writeFileSync(
			path.join(dir, "tests", "test_new.py"),
			"def test_it():\n    assert False\n",
		);
		expect(run(["sh", "test.sh"]).status).toBe(1);
	});

	it("exits 128 plus the signal's number where a signal ended the command", () => {
		expect(run(["sh", "-c", "kill -TERM $$"]).status).toBe(143);
	});

	it("prints no report where no pytest ran", () => {
		const out = run(["true"]);
		expect(out.status).toBe(0);
		expect(out.stdout).toBe("");
		expect(out.stderr).toBe("");
	});
});

describe("a signal sent to its process group", () => {
	it("reaches the command once, as a terminal's Ctrl-C would", async () => {
		const seen = path.join(dir, "seen");
		const ready = path.join(dir, "ready");
		const script = [
			"import signal, time",
			`signal.signal(signal.SIGINT, lambda *_: open(${JSON.stringify(seen)}, "a").write("INT\\n"))`,
			`open(${JSON.stringify(ready)}, "w").close()`,
			"time.sleep(1)",
		].join("\n");
		const { WFC_PYTEST_SCOPE_OUT: _, ...env } = process.env;
		const wrapper = keptSpawn("signal").spawn(
			process.execPath,
			[SCRIPT, "python3", "-c", script],
			{
				cwd: dir,
				detached: true,
				stdio: "ignore",
				env: { ...env, CLAUDE_PROJECT_DIR: dir },
			},
		);
		const exited = new Promise<number | null>((resolve) =>
			wrapper.on("close", (code) => resolve(code)),
		);
		await waitUntil("the command to trap SIGINT", () => fs.existsSync(ready));
		process.kill(-(wrapper.pid as number), "SIGINT");
		expect(await exited).toBe(0);
		expect(fs.readFileSync(seen, "utf8")).toBe("INT\n");
	});
});

describe("the environment it hands the command", () => {
	it("adds the plugin to the caller's own PYTEST_ADDOPTS and its directory to PYTHONPATH", () => {
		const out = run(
			["sh", "-c", 'printf "%s\\n%s\\n" "$PYTEST_ADDOPTS" "$PYTHONPATH"'],
			{ PYTEST_ADDOPTS: "-x", PYTHONPATH: "/theirs" },
		);
		expect(out.stdout.split("\n").slice(0, 2)).toEqual([
			"-x -p pytest_pass_plugin",
			[__dirname, "/theirs"].join(path.delimiter),
		]);
	});
});

describe("where it cannot run or report", () => {
	it("exits 2 with its usage where no command is given", () => {
		const out = run([]);
		expect(out.status).toBe(2);
		expect(out.stderr).toMatch(
			/^usage: node .*\/scripts\/pytest-cost\.mts'? <command>/,
		);
	});

	it("exits 127, naming the command, where the command does not start", () => {
		const out = run(["no-such-command-8388"]);
		expect(out.status).toBe(127);
		expect(out.stderr).toMatch(/no-such-command-8388 did not start/);
	});

	it("says so on stderr where the timings it was handed are unreadable", () => {
		const out = run(["sh", "-c", 'echo nope > "$WFC_PYTEST_SCOPE_OUT"']);
		expect(out.status).toBe(0);
		expect(out.stdout).toBe("");
		expect(out.stderr).toMatch(
			/the timings at .* are unreadable, so no report/,
		);
	});
});
