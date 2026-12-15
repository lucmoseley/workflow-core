// @vitest-environment node

import cp, { type ExecFileSyncOptions } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { stubGhScript } from "./lib/gh-stub.ts";
import {
	childEnv,
	dirs,
	fakeChild,
	fakeExec,
	fakeFs,
	isolateEach,
	qdir,
	repo,
	SHARED_FLAG,
	WHOLE,
	wholeRepo,
} from "./lib/run-vitest-testkit.ts";
import { readLaunch } from "./lib/suite-handoff.js";
import { TIMINGS_ENV } from "./lib/test-file-timings.js";
import { WHOLE_SLOT_BOUND } from "./lib/whole-slot-bound-fixture.ts";
import { main } from "./run-vitest.js";

isolateEach();

describe("the run-cost report after the suite's summary (#1883)", () => {
	const costPrefix = "RUN COST:";

	let tree: string;
	let ghDir: string;
	let ghStub: string;
	beforeAll(() => {
		ghDir = fs.mkdtempSync(path.join(os.tmpdir(), "run-cost-gh-"));
		ghStub = stubGhScript(ghDir, "#!/bin/sh\necho '[]'\n").gh;
		tree = repo();
		dirs.pop();
		const git = (...args: string[]) => cp.spawnSync("git", args, { cwd: tree });
		fs.writeFileSync(path.join(tree, "old.test.ts"), "// old\n");
		fs.writeFileSync(path.join(tree, "reader.test.ts"), "// reader\n");
		fs.writeFileSync(
			path.join(ghDir, "timings.csv"),
			"# run: 41\n# sha: a21957804bab\nfile,seconds,tests,status,notRun\nreader.test.ts,5.00,1,passed,\n",
		);
		git("add", ".");
		git("commit", "-q", "-m", "tests");
		fs.writeFileSync(path.join(tree, "old.test.ts"), "// old, edited\n");
		fs.writeFileSync(path.join(tree, "new.test.ts"), "// new\n");
	});
	afterAll(() => {
		fs.rmSync(tree, { recursive: true, force: true });
		fs.rmSync(ghDir, { recursive: true, force: true });
	});

	function spawnTiming(written: string | null, code: number) {
		return (
			_bin: string,
			_args: string[],
			opts: { env: Record<string, string> },
		) => {
			if (written !== null) fs.writeFileSync(opts.env[TIMINGS_ENV], written);
			return fakeChild({ stdoutChunks: ["Test Files  3 passed\n"], code });
		};
	}

	async function run(written: string | null, code = 0) {
		const io = fakeFs();
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		let result: number;
		let said: string;
		try {
			result = await main(WHOLE, {
				spawnFn: spawnTiming(written, code),
				root: tree,
				fs: io,
				timingsFile: path.join(qdir(), "timings.json"),
			});
			said = stdout.mock.calls.map((c) => String(c[0])).join("");
		} finally {
			stdout.mockRestore();
		}
		const log = Object.values(io.written)
			.map((chunks) => Buffer.concat(chunks).toString())
			.join("");
		const costLines = said
			.split("\n")
			.filter((line) => line.startsWith(costPrefix));
		return { result, said, log, costLines };
	}

	const timed = (seconds: Record<string, number>) =>
		JSON.stringify({
			seconds: Object.fromEntries(
				Object.entries(seconds).map(([f, s]) => [path.join(tree, f), s]),
			),
			notRun: {},
		});

	beforeEach(() => {
		vi.stubEnv("CI", "");
		vi.stubEnv("WFC_GH", ghStub);
		vi.stubEnv("WFC_SHARD_TIMINGS", path.join(ghDir, "timings.csv"));
	});

	it.each([0, 3])(
		"names a new file over budget and marks a pre-existing one, the exit staying the suite's %i",
		async (code) => {
			const { result, said, log, costLines } = await run(
				timed({ "new.test.ts": 12, "old.test.ts": 15, "reader.test.ts": 30 }),
				code,
			);
			expect(result).toBe(code);
			expect(costLines).toHaveLength(3);
			expect(costLines[0]).toMatch(
				/old\.test\.ts took 15\.0 s.*pre-existing.*open ticket: none/,
			);
			expect(costLines[1]).toMatch(
				/new\.test\.ts took 12\.0 s.*new since HEAD/,
			);
			expect(costLines[2]).toContain("2 of 2 new or changed test file(s)");
			expect(said.indexOf("Test Files")).toBeLessThan(said.indexOf(costPrefix));
			for (const line of costLines) expect(log).toContain(line);
		},
	);

	it("never names a file the run selected only as a reader", async () => {
		const { costLines } = await run(timed({ "reader.test.ts": 30 }));
		expect(costLines).toEqual([]);
	});

	it("prints nothing where the reporter left no timings", async () => {
		const { result, costLines } = await run(null);
		expect(result).toBe(0);
		expect(costLines).toEqual([]);
	});

	it("prints one fail-open line on timings it cannot read, the exit staying the suite's", async () => {
		const { result, costLines } = await run("not json", 0);
		expect(result).toBe(0);
		expect(costLines).toHaveLength(1);
		expect(costLines[0]).toContain("the suite's verdict stands");
	});

	it("under CI names a recorded file grown past its record, though the diff never touched it", async () => {
		vi.stubEnv("CI", "true");
		const { costLines } = await run(
			timed({ "new.test.ts": 12, "reader.test.ts": 30 }),
		);
		expect(costLines).toHaveLength(2);
		expect(costLines[0]).toMatch(
			/reader\.test\.ts took 30\.0 s, 6\.00x its 5\.0 s on CI run 41.*grown/,
		);
		expect(costLines[1]).toContain("1 of 1 test file(s)");
	});
});

describe("the launch record each route hands the child (#1596)", () => {
	it("hands the child every field an explicit --changed run sets, the plan's diff and base included", async () => {
		const buildPlan = () => ({
			argv: ["a.test.ts"],
			files: ["a.test.ts"],
			own: ["a.test.ts"],
			added: [],
			admissible: true,
			changed: ["lib/a.js"],
			base: "abc123",
			banner: "selection\n",
		});
		const argv = [SHARED_FLAG, "--changed", "HEAD~1"];
		expect(readLaunch(await childEnv(argv, { expand: buildPlan }))).toEqual({
			admissible: true,
			isolated: false,
			viaChanged: true,
			touched: false,
			leftOut: null,
			boundedFrom: null,
			touchedBase: null,
			full: false,
			fullCause: null,
			argv,
			narrowedFrom: null,
			resolvedFiles: 1,
			wholeSlot: false,
			changedPaths: ["lib/a.js"],
			base: "abc123",
			prep: null,
		});
	});

	it.each([
		["the merge-base where one resolved", true, "merge-base-sha"],
		["no base on the HEAD fallback", false, null],
	])(
		"hands a bare --changed %s, never its plan's HEAD (#3678)",
		async (_what, hasOrigin, base) => {
			const env = await childEnv([SHARED_FLAG, "--changed"], {
				execFn: fakeExec({ hasOrigin }),
				expand: () => ({
					argv: ["a.test.ts"],
					files: ["a.test.ts"],
					own: ["a.test.ts"],
					added: [],
					admissible: true,
					changed: ["lib/a.js"],
					base: "head-sha",
					banner: "selection\n",
				}),
			});
			expect(readLaunch(env)).toMatchObject({
				viaChanged: true,
				changedPaths: ["lib/a.js"],
				base,
			});
		},
	);

	it("hands the child the typed flag and its cause on a --full=<cause> run, isolated", async () => {
		const argv = ["--full=coverage"];
		expect(readLaunch(await childEnv(argv))).toEqual({
			admissible: false,
			isolated: true,
			viaChanged: false,
			touched: false,
			leftOut: null,
			boundedFrom: null,
			touchedBase: null,
			full: true,
			fullCause: "coverage",
			argv,
			narrowedFrom: null,
			resolvedFiles: 0,
			wholeSlot: false,
			changedPaths: null,
			base: null,
			prep: { snapshotS: expect.any(Number) },
		});
	});

	it("hands the child the resolved base on a typed --full (#3646)", async () => {
		const env = await childEnv([SHARED_FLAG, "--full=coverage"], {
			execFn: fakeExec({ hasOrigin: true }),
		});
		expect(readLaunch(env)).toMatchObject({
			full: true,
			changedPaths: null,
			base: "merge-base-sha",
		});
	});

	it.each([
		["a small repo's", repo, false],
		["a whole-slot repo's", wholeRepo, true],
	])(
		"hands the child %s whole-suite count and slot (#2931)",
		async (_what, make, wholeSlot) => {
			const root = make();
			const yieldCpu = vi.fn();
			const env = await childEnv([SHARED_FLAG, "--full=coverage"], {
				root,
				yieldCpu,
			});
			expect(readLaunch(env)).toMatchObject({
				resolvedFiles: wholeSlot ? WHOLE_SLOT_BOUND : 0,
				wholeSlot,
			});
			expect(yieldCpu).toHaveBeenCalledTimes(wholeSlot ? 0 : 1);
		},
	);

	it("weighs a run whole, saying so on err, where its suite will not list (#2931)", async () => {
		const err: string[] = [];
		const env = await childEnv([SHARED_FLAG, "--full=coverage"], {
			err: { write: (s: string) => err.push(s) },
			execFn: (file: string, args: string[], opts: ExecFileSyncOptions) => {
				if (args[0] === "ls-files") throw new Error("index locked");
				return cp.execFileSync(file, args, opts);
			},
		});
		expect(err.join("")).toContain(
			"run-vitest: the suite could not be listed (Error: index locked) — this run is weighed whole (#2931).",
		);
		expect(readLaunch(env)).toMatchObject({
			resolvedFiles: null,
			wholeSlot: true,
		});
	});

	it("weighs a run whole where vitest will not list its suite (#2960)", async () => {
		const root = wholeRepo();
		fs.writeFileSync(
			path.join(root, "vitest.config.mjs"),
			"export default {};\n",
		);
		const err: string[] = [];
		const env = await childEnv([SHARED_FLAG, "--full=coverage"], {
			root,
			err: { write: (s: string) => err.push(s) },
			execFn: (file: string, args: string[], opts: ExecFileSyncOptions) => {
				if (args[0] === "list") throw new Error("vitest list failed");
				return cp.execFileSync(file, args, opts);
			},
		});
		expect(err.join("")).toContain(
			"run-vitest: the suite could not be listed (Error: vitest list failed) — this run is weighed whole (#2931).",
		);
		expect(readLaunch(env)).toMatchObject({
			resolvedFiles: null,
			wholeSlot: true,
		});
	});

	it("hands the child the narrowed argv, the typed one as narrowedFrom, and announces it (#7974)", async () => {
		const typed = ["--isolated", "a.test.ts"];
		const narrowed = {
			argv: ["--isolated", "a.test.ts", "-t", "(?:x)$"],
			note: "FAILING ONLY (#7974)\n",
		};
		const out: string[] = [];
		const env = await childEnv(typed, {
			failingOnly: narrowed,
			out: { write: (s: string) => out.push(s) },
		});
		expect(readLaunch(env)).toMatchObject({
			argv: narrowed.argv,
			narrowedFrom: typed,
		});
		expect(out.join("")).toContain(narrowed.note);
	});

	it("hands the child isolated and nothing else set on an --isolated run", async () => {
		const argv = ["--isolated", "-t", "x"];
		expect(readLaunch(await childEnv(argv))).toEqual({
			admissible: false,
			isolated: true,
			viaChanged: false,
			touched: false,
			leftOut: null,
			boundedFrom: null,
			touchedBase: null,
			full: false,
			fullCause: null,
			argv,
			narrowedFrom: null,
			resolvedFiles: 0,
			wholeSlot: false,
			changedPaths: null,
			base: null,
			prep: { snapshotS: expect.any(Number) },
		});
	});
});
