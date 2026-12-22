// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { keptSpawn } from "./lib/kept-spawn.js";
import { hasPytestWith } from "./lib/pytest-testkit.ts";
import { pythonSpawnRemedy } from "./lib/python-bin.js";
import {
	buildScope,
	fakePytest,
	repo,
	runPytestSandbox,
	SCRIPT,
	wrap,
} from "./lib/run-pytest-testkit.ts";
import { readMarkers } from "./lib/test-pass-marker.js";

// code-edges loads: lib/pytest-child.js
// code-edges loads: lib/suite-launch.js

runPytestSandbox();

describe("what it says out loud", () => {
	it("names a pytest it could not run at all", async () => {
		const root = repo();
		const r = await wrap(path.join(root, "no-such-python"), root);
		expect(r.stderr).toContain("pytest could not be run");
		expect(r.stderr).toContain("ENOENT");
		expect(r.stderr).toContain("no-such-python");
		expect(r.stderr).toContain("WFC_PYTHON");
		expect(r.stderr).toContain("requirements-dev.txt");
		expect(r.status).toBe(1);
	});

	it("tells a python it may not execute from a missing one", async () => {
		const root = repo();
		const python = path.join(root, "unexecutable-python");
		fs.writeFileSync(python, "#!/bin/sh\n", { mode: 0o644 });
		const r = await wrap(python, root);
		expect(r.stderr).toContain("EACCES");
		expect(r.stderr).toContain("not executable by you");
		expect(r.stderr).not.toContain("Install python3");
		expect(r.status).toBe(1);
	});

	const Remedies = [
		["ENOENT", "Install python3"],
		["EACCES", "not executable by you"],
		["EAGAIN", "retry once other runs have ended"],
	];
	it.each(Remedies)(
		"advises on %s with its own remedy alone (#3120)",
		(code, remedy) => {
			const said = pythonSpawnRemedy(
				Object.assign(new Error(`spawn python3 ${code}`), { code }),
			);
			expect(said).toContain(remedy);
			for (const [, other] of Remedies)
				if (other !== remedy) expect(said).not.toContain(other);
		},
	);

	it("offers no remedy for a spawn failure none fits", () => {
		expect(
			pythonSpawnRemedy(
				Object.assign(new Error("spawn python3 EMFILE"), { code: "EMFILE" }),
			),
		).toBe("");
	});

	it("prints what a narrowed run covered, at the terminal", async () => {
		const [python] = fakePytest(
			{
				passed: true,
				scope: buildScope({ modulesRun: 1, nameFilter: "-k corpus" }),
			},
			0,
		);
		const said = (await wrap(python, repo())).stdout;
		expect(said).toContain("FILTERED RUN");
		expect(said).toContain("1 of 20 files");
		expect(said).toContain("-k corpus");
		expect(said).not.toContain("-t -k");
	});

	it.skipIf(!hasPytestWith("-n", "0"))(
		"runs as a script, passing its arguments through to a real pytest",
		() => {
			const checkout = path.join(__dirname, "..");
			const r = keptSpawn("fd").spawnSync(
				process.execPath,
				[SCRIPT, "--collect-only", "-q"],
				{
					encoding: "utf8",
					cwd: checkout,
					env: { ...process.env, CLAUDE_PROJECT_DIR: checkout },
				},
			);
			expect(r.status, r.stderr).toBe(0);
			expect(r.stdout).toContain("test_pytest_pass_plugin.py");
		},
		60_000,
	);
});

describe("the run-cost report (#1884)", () => {
	function changedRepo() {
		const root = repo();
		const scripts = path.join(root, "scripts");
		fs.mkdirSync(scripts);
		for (const name of ["test_old.py", "test_same.py"])
			fs.writeFileSync(path.join(scripts, name), "");
		spawnSync("git", ["add", "."], { cwd: root });
		spawnSync("git", ["commit", "-qm", "base"], { cwd: root });
		fs.writeFileSync(path.join(scripts, "test_old.py"), "# edited");
		for (const name of ["test_new.py", "test_quick.py"])
			fs.writeFileSync(path.join(scripts, name), "");
		return root;
	}

	const timed = (root: string) =>
		Object.fromEntries(
			Object.entries({
				"test_new.py": 42.25,
				"test_old.py": 12,
				"test_quick.py": 0.5,
				"test_same.py": 99,
			}).map(([file, s]) => [path.join(root, "scripts", file), s]),
		);
	const buildHandOff = (fileSeconds: unknown, passed = true) => ({
		passed,
		scope: buildScope(),
		fileSeconds,
	});
	const noCi = { CI: "" };
	const parseCostLines = (stdout: string) =>
		stdout.split("\n").filter((l) => l.startsWith("RUN COST:"));

	it("names a new file over budget in worker-seconds, marks a pre-existing one, and skips an unchanged file", async () => {
		const root = changedRepo();
		const [python] = fakePytest(buildHandOff(timed(root)), 0);
		const r = await wrap(python, root, ["--full"], noCi);

		expect(r.status).toBe(0);
		const lines = parseCostLines(r.stdout);
		expect(lines).toHaveLength(3);
		expect(lines[0]).toMatch(
			/^RUN COST: scripts\/test_new\.py took 42\.3 worker-seconds, over the 10 s budget — new since HEAD/,
		);
		expect(lines[1]).toMatch(
			/^RUN COST: scripts\/test_old\.py took 12\.0 worker-seconds, .* pre-existing at HEAD/,
		);
		expect(lines[2]).toMatch(/^RUN COST: 2 of 3 new or changed test file/);
		expect(r.stdout).not.toContain("test_same.py");
	});

	it("prints after a red run too, and the exit code stays red", async () => {
		const root = changedRepo();
		const [python] = fakePytest(buildHandOff(timed(root), false), 1);
		const r = await wrap(python, root, ["--full"], noCi);

		expect(r.status).toBe(1);
		expect(parseCostLines(r.stdout)[0]).toContain(
			"scripts/test_new.py took 42.3",
		);
	});

	it("turns timings it cannot read into one fail-open line, and the suite's green stands", async () => {
		const root = changedRepo();
		const [python] = fakePytest(buildHandOff(null), 0);
		const r = await wrap(python, root, ["--full"], noCi);

		expect(r.status).toBe(0);
		expect(parseCostLines(r.stdout)).toEqual([
			expect.stringMatching(
				/^RUN COST: the report failed and printed nothing else; the suite's verdict stands/,
			),
		]);
		expect(readMarkers({ root })).toHaveLength(1);
	});

	it("prints nothing where the plugin handed over no timings", async () => {
		const root = changedRepo();
		const [python] = fakePytest({ passed: true, scope: buildScope() }, 0);
		expect(
			parseCostLines((await wrap(python, root, ["--full"], noCi)).stdout),
		).toEqual([]);
	});
});

describe("the hand-off file", () => {
	it("is deleted whether or not it parsed, and an unreadable one records nothing", async () => {
		const root = repo();
		const [python, readCalls] = fakePytest("{not json", 0);
		expect((await wrap(python, root)).status).toBe(0);

		const handOff = readCalls()[0]?.env.WFC_PYTEST_SCOPE_OUT ?? "";
		expect(handOff).not.toBe("");
		expect(fs.existsSync(path.dirname(handOff))).toBe(false);
		expect(readMarkers({ root })).toEqual([]);
	});

	it("is deleted after a verdict is read from it", async () => {
		const [python, readCalls] = fakePytest(
			{ passed: true, scope: buildScope() },
			0,
		);
		await wrap(python, repo());
		const handOff = readCalls()[0]?.env.WFC_PYTEST_SCOPE_OUT ?? "";
		expect(handOff).not.toBe("");
		expect(fs.existsSync(path.dirname(handOff))).toBe(false);
	});
});
