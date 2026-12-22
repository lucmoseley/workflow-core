// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildScope,
	fakePytest,
	repo,
	runPytestSandbox,
	wrap,
} from "./lib/run-pytest-testkit.ts";
import { readMarkers } from "./lib/test-pass-marker.js";

// code-edges loads: lib/pytest-child.js
// code-edges loads: lib/suite-launch.js

runPytestSandbox();

describe("what it hands pytest", () => {
	it("passes the worker count and the plugin, then the caller's own arguments", async () => {
		const [python, readCalls] = fakePytest(undefined, 0);
		await wrap(python, repo(), ["-k", "corpus"]);

		expect(readCalls()[0]?.args).toEqual([
			"-m",
			"pytest",
			"-n",
			"2",
			"-p",
			"pytest_pass_plugin",
			"-k",
			"corpus",
		]);
	});

	it("puts the host's scripts/ then the wrapper's own directory on PYTHONPATH, since conftest has not run yet when the plugin loads", async () => {
		const [python, readCalls] = fakePytest(undefined, 0);
		const root = repo();
		await wrap(python, root);

		const [call] = readCalls();
		const entries = call?.env.PYTHONPATH.split(path.delimiter) ?? [];
		const host = entries.indexOf(path.join(root, "scripts"));
		const own = entries.indexOf(__dirname);
		expect(host).toBeGreaterThanOrEqual(0);
		expect(own).toBeGreaterThan(host);
		expect(call?.env.WFC_PYTEST_SCOPE_OUT).toBeTruthy();
	});

	it("gives the child the terminal, so pytest's output is unchanged", async () => {
		const [python, readCalls] = fakePytest(undefined, 0);
		await wrap(python, repo());
		const { dev, ino } = fs.fstatSync(1);
		expect(readCalls()[0]?.stdout).toEqual({ dev, ino });
	});
});

describe("the exit code", () => {
	it.each([1, 5])(
		"is 1 where pytest exits %i, so a red run is red on one listed code (#4779)",
		async (code) => {
			const [python] = fakePytest({ passed: false, scope: null }, code);
			expect((await wrap(python, repo())).status).toBe(1);
		},
	);

	it("is zero on a green run", async () => {
		const [python] = fakePytest({ passed: true, scope: buildScope() }, 0);
		expect((await wrap(python, repo())).status).toBe(0);
	});

	it("is 1 where the child was killed by a signal and has no status", async () => {
		const [python] = fakePytest(undefined, null);
		expect((await wrap(python, repo())).status).toBe(1);
	});
});

describe("the marker it records", () => {
	it("stamps HEAD, the scope and the suite on a green run", async () => {
		const root = repo();
		const [python] = fakePytest({ passed: true, scope: buildScope() }, 0);
		await wrap(python, root);

		const markers = readMarkers({ root });
		expect(markers).toHaveLength(1);
		expect(markers[0].suite).toBe("pytest");
		expect(markers[0].scope?.modulesTotal).toBe(20);
		expect(markers[0].sha).toMatch(/^[0-9a-f]{40}$/);
		expect(markers[0].dirtyAtStart).toBe(false);
		expect(markers[0].isolated).toBe(false);
		expect(markers[0].treeAtEnd).toMatch(/^[0-9a-f]{40}$/);
	});

	it("records nothing on a red run", async () => {
		const root = repo();
		const [python] = fakePytest({ passed: false, scope: buildScope() }, 1);
		await wrap(python, root);
		expect(readMarkers({ root })).toEqual([]);
	});

	it("records nothing where pytest exited non-zero, however green the plugin said it was", async () => {
		const root = repo();
		const [python] = fakePytest({ passed: true, scope: buildScope() }, 3);
		expect((await wrap(python, root)).status).toBe(1);
		expect(readMarkers({ root })).toEqual([]);
	});

	it("records nothing where the plugin never wrote a verdict", async () => {
		const root = repo();
		const [python] = fakePytest(undefined, 0);
		await wrap(python, root);
		expect(readMarkers({ root })).toEqual([]);
	});

	it("records a certificate whose scope the plugin could not read, as unknown", async () => {
		const root = repo();
		const [python] = fakePytest({ passed: true, scope: null }, 0);
		await wrap(python, root);

		const [marker] = readMarkers({ root });
		expect(marker.suite).toBe("pytest");
		expect(marker.scope).toBeUndefined();
	});

	it("notices the tree was dirty when the run began", async () => {
		const root = repo();
		fs.writeFileSync(path.join(root, "tracked.txt"), "x");
		spawnSync("git", ["add", "tracked.txt"], { cwd: root });
		const [python] = fakePytest({ passed: true, scope: buildScope() }, 0);
		await wrap(python, root);

		const [marker] = readMarkers({ root });
		expect(marker.dirtyAtStart).toBe(true);
		expect(marker.dirtyCount).toBe(1);
	});
});
