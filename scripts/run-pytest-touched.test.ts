// @vitest-environment node

import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { tmpRootWithMarkers } from "./lib/admission-testkit.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import {
	BARE,
	buildScope,
	CEILING_ENV,
	dirs,
	fakePytest,
	pyRepo,
	runPytestSandbox,
	wrap,
} from "./lib/run-pytest-testkit.ts";
import { DEADLINE_ENV } from "./lib/suite-ceiling.js";
import { readFailures, readMarkers } from "./lib/test-pass-marker.js";

// code-edges loads: lib/pytest-child.js
// code-edges loads: lib/suite-launch.js

runPytestSandbox();

describe("a bare run", () => {
	const readLedger = (root: string) => {
		const file = path.join(root, ".claude/tmp/markers/.test-runs.jsonl");
		return fs.existsSync(file)
			? fs
					.readFileSync(file, "utf8")
					.split("\n")
					.filter(Boolean)
					.map((l) => JSON.parse(l))
			: [];
	};

	it("hands pytest exactly the touched test files", async () => {
		const root = pyRepo();
		fs.appendFileSync(path.join(root, "scripts/scan.py"), "Y = 2\n");
		const [python, readCalls] = fakePytest(
			{ passed: true, scope: buildScope() },
			0,
		);
		const r = await wrap(python, root, [], BARE);

		expect(readCalls()[0]?.args).toEqual([
			"-m",
			"pytest",
			"-n",
			"2",
			"-p",
			"pytest_pass_plugin",
			"scripts/test_scan.py",
		]);
		expect(r.stdout).toContain("TOUCHED TESTS ONLY");
		expect(r.status).toBe(0);
	});

	it("spawns nothing, exits 0 with the lander line and records no marker where nothing is touched", async () => {
		const root = pyRepo();
		fs.appendFileSync(path.join(root, "README.md"), "more\n");
		const [python, readCalls] = fakePytest(
			{ passed: true, scope: buildScope() },
			0,
		);
		const r = await wrap(python, root, [], BARE);

		expect(readCalls()).toEqual([]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("NO TOUCHED TESTS");
		expect(r.stdout).toContain("The lander runs the full suite");
		expect(readMarkers({ root })).toEqual([]);
		expect(readLedger(root)).toMatchObject([
			{
				kind: "touched",
				suite: "pytest",
				resolvedFiles: 0,
				touchedBase: "merge-base",
			},
		]);
	});

	it("writes a touched ledger line carrying its file count on a touched run", async () => {
		const root = pyRepo();
		fs.appendFileSync(path.join(root, "scripts/scan.py"), "Y = 2\n");
		const [python] = fakePytest({ passed: true, scope: buildScope() }, 0);
		await wrap(python, root, [], BARE);

		expect(readLedger(root)).toMatchObject([
			{ kind: "touched", suite: "pytest", resolvedFiles: 1 },
		]);
	});

	describe("selects from HEAD only inside a live commit-gate seat (#5320, #5273)", () => {
		function branch() {
			const root = pyRepo();
			spawnSync("git", ["update-ref", "refs/remotes/origin/main", "HEAD"], {
				cwd: root,
			});
			fs.appendFileSync(path.join(root, "scripts/scan.py"), "Y = 2\n");
			spawnSync("git", ["commit", "-qam", "own"], { cwd: root });
			fs.appendFileSync(path.join(root, "scripts/test_other.py"), "# edit\n");
			return root;
		}
		function tempRoot(holder: number) {
			const dir = fs.realpathSync(
				fs.mkdtempSync(path.join(os.tmpdir(), "runpy-tmp-")),
			);
			dirs.push(dir);
			return tmpRootWithMarkers(dir, {
				gates: [{ pid: holder, spawned: true }],
			});
		}

		it("takes `head` inside a fixture gate seat, and its certificate's scope names it", async () => {
			const root = branch();
			const [python, readCalls] = fakePytest(
				{ passed: true, scope: buildScope() },
				0,
			);
			const r = await wrap(python, root, [], {
				...BARE,
				TMPDIR: tempRoot(process.pid),
			});
			expect(readCalls()[0]?.args.slice(-1)).toEqual(["scripts/test_other.py"]);
			expect(r.stdout).toContain("this commit's changes over HEAD");
			expect(readMarkers({ root })[0].scope).toMatchObject({
				touched: true,
				touchedBase: "head",
			});
		});

		it("records `head` and the file count on a gate run's ceiling kill and its ledger line, as a finished run's certificate names it (#5900)", async () => {
			const root = branch();
			const [python] = fakePytest({ passed: true, scope: buildScope() }, 0, {});
			await wrap(python, root, [], {
				...BARE,
				TMPDIR: tempRoot(process.pid),
				[CEILING_ENV]: "1000",
				[DEADLINE_ENV]: path.join(root, "deadline"),
			});
			expect(readFailures({ root })).toEqual([
				expect.objectContaining({
					ceilingKill: true,
					scope: {
						touched: true,
						resolvedFiles: 1,
						leftOut: [],
						touchedBase: "head",
					},
				}),
			]);
			expect(readLedger(root)).toMatchObject([
				{
					kind: "touched",
					suite: "pytest",
					verdict: "killed",
					touchedBase: "head",
					resolvedFiles: 1,
					leftOut: [],
				},
			]);
		});

		it("takes `merge-base` with only the seat's variable set and a live seat outside its ancestry", async () => {
			const root = branch();
			const stranger = spawn("sleep", ["30"], { stdio: "ignore" });
			onTestFinished(() => {
				stranger.kill();
			});
			const tmp = tempRoot(stranger.pid as number);
			const [python, readCalls] = fakePytest(
				{ passed: true, scope: buildScope() },
				0,
			);
			const r = await wrap(python, root, [], {
				...BARE,
				TMPDIR: tmp,
				WFC_GATE_SEAT: path.join(tmp, "inherited.json"),
			});
			expect(readCalls()[0]?.args.slice(-2)).toEqual([
				"scripts/test_other.py",
				"scripts/test_scan.py",
			]);
			expect(r.stdout).toContain("your own work since");
			expect(readMarkers({ root })[0].scope).toMatchObject({
				touched: true,
				touchedBase: "merge-base",
			});
		});
	});

	describe("with a checker-only file in the session's diff (#4967)", () => {
		const Anchors = "scripts/instruction-surface-anchors.json";
		const Reader = "scripts/test_anchors.py";
		const anchorsTemplate = defineTemplate((dir) => {
			pyRepo(dir);
			fs.mkdirSync(path.join(dir, "docs"));
			for (const [f, text] of Object.entries({
				"docs/test-read-edges.json": '{ "edges": {} }\n',
				[Anchors]: "{}\n",
				"scripts/check-instruction-surface.test.ts": "export {};\n",
				[Reader]: 'ANCHORS = HERE / "instruction-surface-anchors.json"\n',
			}))
				fs.writeFileSync(path.join(dir, f), text);
			for (const args of [
				["add", "."],
				["commit", "-qm", "anchors"],
			])
				execFileSync("git", args, { cwd: dir, stdio: "ignore" });
		});
		function regenerated() {
			const root = fs.realpathSync(
				fs.mkdtempSync(path.join(os.tmpdir(), "runpy-")),
			);
			dirs.push(root);
			anchorsTemplate.instantiate(root);
			fs.appendFileSync(path.join(root, Anchors), "\n");
			return root;
		}

		it("spawns nothing where only the anchors file changed, and its ledger line lists the reader left out", async () => {
			const root = regenerated();
			const [python, readCalls] = fakePytest(
				{ passed: true, scope: buildScope() },
				0,
			);
			const r = await wrap(python, root, [], BARE);

			expect(readCalls()).toEqual([]);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain("LEFT TO THE LANDER — 1 test file(s)");
			expect(r.stdout).toMatch(/NO TOUCHED TESTS.*left to the lander above/);
			expect(readLedger(root)).toMatchObject([
				{
					kind: "touched",
					suite: "pytest",
					resolvedFiles: 0,
					leftOut: [Reader],
				},
			]);
		});

		it("lists the reader left out on the record of a run that ran another test", async () => {
			const root = regenerated();
			fs.appendFileSync(path.join(root, "scripts/scan.py"), "Y = 2\n");
			const [python, readCalls] = fakePytest(
				{ passed: true, scope: buildScope() },
				0,
			);
			await wrap(python, root, [], BARE);

			expect(readCalls()[0]?.args.at(-1)).toBe("scripts/test_scan.py");
			expect(readCalls()[0]?.args).not.toContain(Reader);
			expect(readMarkers({ root })).toMatchObject([
				{ scope: { touched: true, leftOut: [Reader] } },
			]);
			expect(readLedger(root)).toMatchObject([
				{ kind: "touched", resolvedFiles: 1, leftOut: [Reader] },
			]);
		});
	});

	describe("with a selection over the touched run's bound (#5878)", () => {
		const reader = (i: number) =>
			`scripts/test_b${String(i).padStart(3, "0")}.py`;
		const readers = Array.from({ length: 121 }, (_, i) => reader(i));
		const boundTemplate = defineTemplate((dir) => {
			pyRepo(dir);
			for (const f of readers)
				fs.writeFileSync(path.join(dir, f), "import scan\n");
			for (const args of [
				["add", "."],
				["commit", "-qm", "readers"],
			])
				execFileSync("git", args, { cwd: dir, stdio: "ignore" });
		});

		it("runs the 120 nearest, and its ledger line carries boundedFrom and every file left out", async () => {
			const root = fs.realpathSync(
				fs.mkdtempSync(path.join(os.tmpdir(), "runpy-")),
			);
			dirs.push(root);
			boundTemplate.instantiate(root);
			fs.appendFileSync(path.join(root, "scripts/scan.py"), "Y = 2\n");
			const [python, readCalls] = fakePytest(
				{ passed: true, scope: buildScope() },
				0,
			);
			const r = await wrap(python, root, [], BARE);

			const ran = readCalls()[0]?.args ?? [];
			expect(ran).toContain("scripts/test_scan.py");
			expect(ran).not.toContain(reader(119));
			expect(r.stdout).toContain(
				"this work selects 122 test files, over the touched run's bound of 120",
			);
			expect(readLedger(root)).toMatchObject([
				{
					kind: "touched",
					resolvedFiles: 120,
					boundedFrom: 122,
					leftOut: [reader(119), reader(120)],
				},
			]);
		});
	});

	it("refuses, spawning nothing, where the changed paths cannot be read", async () => {
		const root = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "runpy-nogit-")),
		);
		dirs.push(root);
		const [python, readCalls] = fakePytest(
			{ passed: true, scope: buildScope() },
			0,
		);
		const r = await wrap(python, root, [], BARE);

		expect(readCalls()).toEqual([]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("NARROWING FAILED, SO NOTHING RAN");
	});

	it("refuses, spawning nothing, where the session's own work cannot be read", async () => {
		const root = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "runpy-nogit-")),
		);
		dirs.push(root);
		const [python, readCalls] = fakePytest(
			{ passed: true, scope: buildScope() },
			0,
		);
		const r = await wrap(python, root, [], {
			...BARE,
			CLAUDE_CODE_SESSION_ID: "me",
		});

		expect(readCalls()).toEqual([]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("this session's own work could not be read");
	});

	it("runs the whole suite on `--full`, handing pytest no `--full` (#3508)", async () => {
		const root = pyRepo();
		const [python, readCalls] = fakePytest(undefined, 0);
		const r = await wrap(python, root, ["--full"], BARE);

		expect(readCalls()[0]?.args.slice(6)).toEqual([]);
		expect(r.stdout).not.toContain("TOUCHED TESTS");
	});

	it("hands pytest a `--full` that has other words beside it", async () => {
		const root = pyRepo();
		const [python, readCalls] = fakePytest(undefined, 0);
		await wrap(python, root, ["--full", "-k", "corpus"], BARE);

		expect(readCalls()[0]?.args.slice(6)).toEqual(["--full", "-k", "corpus"]);
	});

	it("passes typed arguments through unchanged", async () => {
		const root = pyRepo();
		fs.appendFileSync(path.join(root, "scripts/scan.py"), "Y = 2\n");
		const [python, readCalls] = fakePytest(undefined, 0);
		await wrap(python, root, ["-k", "corpus"], BARE);

		expect(readCalls()[0]?.args.slice(6)).toEqual(["-k", "corpus"]);
	});
});
