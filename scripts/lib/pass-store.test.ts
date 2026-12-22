// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { repoRoot } from "./git.js";
import {
	isRowlessRun,
	lookup,
	readCachedHandoff,
	writeCachedHandoff,
} from "./pass-store.js";
import {
	A,
	B,
	cachedOf,
	DAY,
	git,
	nextAt,
	removeScratchDirsAfterEach,
	repo,
	run,
	scratchDir,
	shardOf,
	VALUES,
	write,
} from "./pass-store-repo-testkit.ts";
import { present } from "./present-testkit.ts";

removeScratchDirsAfterEach();

describe("a recorded pass on identical inputs", () => {
	it("caches the file, naming the run it came from and every input it read", () => {
		const dir = repo();
		expect(run(dir, [A, B])).toBe(2);
		const found = lookup([A, B], {
			root: dir,
			storeRoot: dir,
			values: VALUES,
			rowless: false,
		});
		expect(found.run).toEqual([]);
		expect(found.cached[0]).toMatchObject({
			file: A,
			source: { sha: git(dir, "rev-parse", "HEAD") },
		});
		expect(found.cached[0].reads).toEqual(
			expect.arrayContaining([
				A,
				"lib.js",
				"doc.md",
				"vitest.config.ts",
				"vitest.setup.ts",
				"package.json",
				"package-lock.json",
			]),
		);
		expect(found.notice).toBeNull();
	});

	it("caches across a commit that leaves every input unchanged", () => {
		const dir = repo();
		run(dir, [A]);
		write(dir, "other.md", "changed\n");
		git(dir, "commit", "-q", "-am", "unrelated");
		expect(cachedOf(dir, [A])).toEqual([A]);
	});

	it("reads the working tree, so an uncommitted edit to an input voids it", () => {
		const dir = repo();
		write(dir, "lib.js", "uncommitted\n");
		run(dir, [A]);
		expect(cachedOf(dir, [A])).toEqual([A]);
		git(dir, "stash", "-q");
		expect(cachedOf(dir, [A])).toEqual([]);
	});
});

describe("a long recording (#7658)", () => {
	it("beats before it starts, after each file and after each hashing call, so it is never silence", () => {
		const dir = repo();
		let beats = 0;

		const recorded = run(dir, [A, B], {
			pace: { beat: () => beats++, spent: () => false },
		});

		expect(recorded).toBe(2);
		expect(beats).toBe(4);
	});

	it("stops once its pace is spent, keeping a failure's voiding row and recording no pass", () => {
		const dir = repo();
		let beats = 0;
		const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const recorded = run(dir, [A, B], {
			failing: [B],
			pace: { beat: () => beats++, spent: () => beats > 1 },
		});
		const said = err.mock.calls.map(([c]) => String(c)).join("");
		err.mockRestore();

		expect(recorded).toBe(1);
		expect(said).toContain("recording outlasted the stall window");
		expect(cachedOf(dir, [A, B])).toEqual([]);
	});
});

describe("which runs keep no rows (#5138)", () => {
	it("calls the lander's run and ci.yml's rowless, and nothing else", () => {
		expect(isRowlessRun({ WFC_LANDER_RUN: "1" })).toBe(true);
		expect(isRowlessRun({ WFC_ROWLESS_RUN: "1" })).toBe(true);
		expect(isRowlessRun({ GITHUB_ACTIONS: "true" })).toBe(false);
		expect(isRowlessRun({})).toBe(false);
	});
});

describe("the uncached pragma", () => {
	it("never caches a file whose header gives a reason", () => {
		const dir = repo();
		write(dir, A, "// uncached: reads the clock\nimport x from 'y';\n");
		run(dir, [A, B]);
		const found = lookup([A, B], {
			root: dir,
			storeRoot: dir,
			values: VALUES,
			rowless: false,
		});
		expect(found.cached.map((c: { file: string }) => c.file)).toEqual([B]);
		expect(found.run).toEqual([A]);
	});

	it("refuses a pragma with no reason", () => {
		const dir = repo();
		write(dir, A, "/*\n * uncached:\n */\n");
		run(dir, [A, B]);
		const found = lookup([A, B], {
			root: dir,
			storeRoot: dir,
			values: VALUES,
			rowless: false,
		});
		expect(found.refused).toEqual([A]);
		expect(found.cached).toEqual([]);
	});

	it("reads only the header, so the word in a test's body is no pragma", () => {
		const dir = repo();
		write(dir, A, "// a test\nconst s = 'uncached:';\n");
		run(dir, [A]);
		expect(cachedOf(dir, [A])).toEqual([A]);
	});
});

describe("a store it cannot trust runs every file", () => {
	it.each([
		["before rows reached spawned scripts (#4790)", 2],
		["before the walk read a Python script's sys.path (#4864)", 3],
		["before the walk read a shell script's inline programs (#4790)", 4],
		[
			"before the walk read guard cores, data joined off __dirname and the setup's reach (#4790)",
			6,
		],
		[
			"before the walk read a path two joins off __dirname and the plugin config (#4790)",
			7,
		],
		[
			"before a red file in doubt voided an older pass, and the audit doubted the reads of pass 3's findings 2-6 and 8-10 (#4790)",
			8,
		],
		[
			"before a voiding row keyed the inputs it could read, and the audit doubted a checkout script run as the program and git's abbreviated stdin options (#4790)",
			9,
		],
		[
			"before a voiding row left a git answer and a walked tree's listing unkeyed, and the audit traced or doubted a checkout shell script run as the program and doubted a git call handed a descriptor by path (#4790)",
			10,
		],
		[
			"before an absent input was one the drift watch saw steady, and the audit knew the guard by its real file and doubted a checkout script a shell no tracer followed ran (#4790)",
			11,
		],
		[
			"before the audit doubted a git call handed its standard output or error by path (#4790)",
			12,
		],
		[
			"before the walk placed a module's imports on its importer's sys.path (#4870)",
			8,
		],
		[
			"before one layout held both that walk (#4870) and the audit's doubts of #4790's third review",
			13,
		],
		[
			"before one layout held both the handed-checkout doubts (#4982) and the audit's doubts of #4790's third review",
			14,
		],
	])("lets no row recorded %s decide", (_when, format) => {
		const dir = repo();
		run(dir, [A]);
		const line = JSON.parse(fs.readFileSync(shardOf(dir, A), "utf8"));
		fs.writeFileSync(
			shardOf(dir, A),
			`${JSON.stringify({ ...line, format })}\n`,
		);
		expect(cachedOf(dir, [A])).toEqual([]);
	});

	it("runs every file of an absent store, silently", () => {
		const dir = repo();
		const found = lookup([A], {
			root: dir,
			storeRoot: dir,
			values: VALUES,
			rowless: false,
		});
		expect(found).toMatchObject({ cached: [], run: [A], notice: null });
	});

	it("runs every file of an unreadable store, with a notice", () => {
		const dir = repo();
		fs.mkdirSync(shardOf(dir, A), { recursive: true });
		const found = lookup([A], {
			root: dir,
			storeRoot: dir,
			values: VALUES,
			rowless: false,
		});
		expect(found.run).toEqual([A]);
		expect(found.notice).toMatch(/could not be read/);
	});

	it("runs the file a line that will not parse names, with a notice, and caches the rest", () => {
		const dir = repo();
		run(dir, [A, B]);
		fs.appendFileSync(shardOf(dir, A), `{"files":[{"file":"${A}"\n`);
		const found = lookup([A, B], {
			root: dir,
			storeRoot: dir,
			values: VALUES,
			rowless: false,
		});
		expect(found.run).toEqual([A]);
		expect(found.notice).toMatch(/would not parse names scripts\/a\.test\.ts/);
	});

	it("runs the file a record zeroed by a crash names, with a notice, and caches the rest (#5775)", () => {
		const dir = repo();
		run(dir, [A, B]);
		const [row] = fs.readFileSync(shardOf(dir, A), "utf8").split("\n");
		fs.appendFileSync(shardOf(dir, A), `\0\0\0${row}\n`);
		const found = lookup([A, B], {
			root: dir,
			storeRoot: dir,
			values: VALUES,
			rowless: false,
		});
		expect(found.run).toEqual([A]);
		expect(found.notice).toMatch(
			/a record zeroed by a crash names scripts\/a\.test\.ts/,
		);
	});

	it.each([
		["missing", {}],
		["empty", { inputs: {} }],
	])("a row whose input list is %s never matches", (_name, inputs) => {
		const dir = repo();
		fs.mkdirSync(path.dirname(shardOf(dir, A)), { recursive: true });
		fs.appendFileSync(
			shardOf(dir, A),
			`${JSON.stringify({
				at: nextAt(),
				sha: "abc",
				values: VALUES,
				shared: {},
				files: [{ file: A, outcome: "pass", ...inputs }],
			})}\n`,
		);
		expect(cachedOf(dir, [A])).toEqual([]);
	});
});

describe("where the store lives", () => {
	it("lets no row past the pass-marker archive's retention decide", () => {
		const dir = repo();
		const old = new Date(Date.now() - 8 * DAY).toISOString();
		run(dir, [A, B]);
		const line = JSON.parse(fs.readFileSync(shardOf(dir, A), "utf8"));
		fs.writeFileSync(
			shardOf(dir, A),
			`${JSON.stringify({ ...line, at: old })}\n`,
		);
		expect(cachedOf(dir, [A, B])).toEqual([B]);
	});

	it("drops a shard holding a line that will not parse on its next record, so the prune never lets an older row decide again", () => {
		const dir = repo();
		run(dir, [A]);
		fs.appendFileSync(shardOf(dir, A), `{"files":[{"file":"${A}"\n`);
		run(dir, [A], { failing: [A] });
		const lines = fs.readFileSync(shardOf(dir, A), "utf8").trim().split("\n");
		expect(lines).toHaveLength(1);
		expect(JSON.parse(lines[0] as string).files[0].outcome).toBe("fail");
	});

	it("deletes a shard untouched for a day past the retention on the next record", () => {
		const dir = repo();
		run(dir, [A]);
		const touch = (file: string, days: number) => {
			const at = (Date.now() - days * DAY) / 1000;
			fs.utimesSync(file, at, at);
		};
		touch(shardOf(dir, A), 9);
		for (let days = 8; days > 0; days--) {
			const daily = shardOf(dir, `daily-${days}.test.ts`);
			fs.writeFileSync(daily, "");
			touch(daily, days);
		}
		run(dir, [B]);
		expect(fs.existsSync(shardOf(dir, A))).toBe(false);
		expect(fs.existsSync(shardOf(dir, B))).toBe(true);
	});

	it("keeps every shard when one record's clock runs a year ahead, where one untouched for a day past the retention goes (#5787)", () => {
		const dir = repo();
		run(dir, [A]);
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(Date.now() + 365 * DAY);
		try {
			run(dir, [B]);
		} finally {
			vi.useRealTimers();
		}
		expect(fs.existsSync(shardOf(dir, A))).toBe(true);
	});

	it("is the canonical checkout's, so a linked worktree's pass serves the main tree", () => {
		const dir = repo();
		const wt = path.join(dir, ".claude", "wt");
		git(dir, "worktree", "add", "-q", wt);
		run(wt, [A], { storeRoot: present(repoRoot(wt)) });
		expect(cachedOf(dir, [A], { storeRoot: present(repoRoot(dir)) })).toEqual([
			A,
		]);
	});

	it("is each repository's own, keyed on its own files", () => {
		const one = repo();
		const two = repo();
		run(one, [A]);
		expect(cachedOf(two, [A])).toEqual([]);
		write(two, "lib.js", "an adopter's own lib\n");
		run(two, [A]);
		expect(cachedOf(two, [A])).toEqual([A]);
		expect(cachedOf(one, [A])).toEqual([A]);
	});
});

describe("the cached files' hand-off to the vitest child", () => {
	const sink = () => {
		const lines: string[] = [];
		return { lines, write: (t: string) => lines.push(t) };
	};

	it("says so where it cannot be written, since the certificate then leaves the cached files out", () => {
		const err = sink();
		expect(
			writeCachedHandoff(
				[],
				path.join(os.tmpdir(), "no-such-dir-pst", "h.json"),
				err,
			),
		).toBeNull();
		expect(err.lines.join("")).toMatch(/hand-off was not written.*#4790/);
	});

	it("says so where it will not read", () => {
		const dir = scratchDir();
		const file = path.join(dir, "h.json");
		fs.writeFileSync(file, "{ torn");
		const err = sink();
		expect(readCachedHandoff({ WFC_PASS_STORE_CACHED: file }, err)).toBeNull();
		expect(err.lines.join("")).toMatch(/hand-off will not read.*#4790/);
	});
});
