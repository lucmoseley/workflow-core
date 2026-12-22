// @vitest-environment node

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../in-flight-runs.js";
import { readWriters } from "./file-writers.mts";
import { mkScratchDir } from "./git-fixture.ts";
import { readInFlightRuns, recordRun, waitForRuns } from "./in-flight-runs.js";

const S = "sess-own";
const T = "sess-neighbour";
const AT = Date.parse("2026-11-24T10:00:00.000Z");

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0))
		fs.rmSync(d, { recursive: true, force: true });
});

function queueDir() {
	const d = mkScratchDir("in-flight-");
	dirs.push(d);
	return path.join(d, "wfc-suite-queue");
}

const dead = new Set<number>();
const alive = (pid: number) => !dead.has(pid);

function join(
	dir: string,
	pid: number,
	{
		session = S,
		args = [] as string[],
		at = AT,
	}: { session?: string; args?: string[]; at?: number } = {},
) {
	return recordRun({ session, args, queueDir: dir, pid, clock: () => at });
}

const read = (dir: string, session = S) =>
	readInFlightRuns(session, { queueDir: dir, alive });

afterEach(() => dead.clear());

describe("the session's in-flight test runs, read from the launcher's run records (#5717)", () => {
	it("says so on stderr where its record will not write, and records nothing", () => {
		const dir = queueDir();
		fs.mkdirSync(path.dirname(dir), { recursive: true });
		fs.writeFileSync(dir, "a file where the queue directory goes");
		const warned: string[] = [];
		const drop = recordRun({
			session: S,
			args: [],
			queueDir: dir,
			pid: 11,
			warn: (t: string) => warned.push(t),
		});
		drop();
		expect(warned.join("")).toMatch(
			/^run-vitest: could not write this run's record \(.+\), so a rerun or commit meanwhile is not refused, nor waited on \(#5716\)\.\n$/,
		);
		expect(read(dir)).toBeNull();
	});

	it("returns a queued run by its own command, which the wait holds for (#8402)", async () => {
		const dir = queueDir();
		const drop = recordRun({
			session: S,
			args: ["pytest", "tests/test_a.py"],
			runner: "queue-run.js",
			queueDir: dir,
			pid: 11,
			clock: () => AT,
		});

		expect(read(dir)).toEqual([
			{
				pid: 11,
				startedAt: AT,
				command: "queue-run.js -- pytest tests/test_a.py",
				lane: "queued",
			},
		]);
		const held = await waitForRuns(() => read(dir), { ceilingS: 0 });
		expect(held).toMatchObject({ verdict: "CEILING" });
		drop();
		expect(await waitForRuns(() => read(dir))).toEqual({ verdict: "DONE" });
	});

	it("returns each live run with its pid, start time, command and lane, oldest first", () => {
		const dir = queueDir();
		join(dir, 12, { args: ["--queue", "a.test.ts"], at: AT + 1000 });
		join(dir, 11, { args: ["--queue"] });
		expect(read(dir)).toEqual([
			{
				pid: 11,
				startedAt: AT,
				command: expect.stringMatching(/ \S*run-vitest\.js --queue$/),
				lane: "touched",
			},
			{
				pid: 12,
				startedAt: AT + 1000,
				command: expect.stringMatching(
					/ \S*run-vitest\.js --queue a\.test\.ts$/,
				),
				lane: "named",
			},
		]);
	});

	it.each([
		[["--queue", "--full=suite-edit"], "full"],
		[["--queue", "--shared"], "shared"],
		[["--isolated"], "isolated"],
		[["--queue", "--changed"], "changed"],
		[["--retest"], "touched"],
		[[], "touched"],
	])("tells %j's lane", (args, lane) => {
		const dir = queueDir();
		join(dir, 11, { args });
		expect(read(dir)?.map((r: { lane: string }) => r.lane)).toEqual([lane]);
	});

	it("counts nothing for a dead pid, another session's run or a sessionless one", () => {
		const dir = queueDir();
		join(dir, 11);
		dead.add(11);
		join(dir, 12, { session: T });
		join(dir, 13, { session: "" });
		expect(read(dir)).toEqual([]);
	});

	it("deletes a dead run's record, whichever session it was", () => {
		const dir = queueDir();
		join(dir, 11, { session: T });
		dead.add(11);
		expect(read(dir)).toEqual([]);
		expect(fs.readdirSync(dir)).toEqual([]);
	});

	it("keeps and counts a live run's record whose start time will not read, unlike a reused pid's (#5742)", () => {
		const dir = queueDir();
		join(dir, process.pid);
		expect(
			readInFlightRuns(S, {
				queueDir: dir,
				alive: () => true,
				startTime: () => 0,
			}),
		).toHaveLength(1);
		expect(fs.readdirSync(dir)).toHaveLength(1);
	});

	it("drops a run's record when the run ends", () => {
		const dir = queueDir();
		const drop = join(dir, 11);
		expect(read(dir)).toHaveLength(1);
		drop();
		expect(read(dir)).toEqual([]);
	});

	it("never reads a suite-queue place as a run", () => {
		const dir = queueDir();
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(
			path.join(dir, "wfc-suite-queue-11.json"),
			JSON.stringify({ pid: 11, at: AT, session: S }),
		);
		expect(read(dir)).toEqual([]);
	});

	it("counts nothing for a stale record whose pid was reused, and deletes it", () => {
		const dir = queueDir();
		join(dir, process.pid);
		expect(
			readInFlightRuns(S, {
				queueDir: dir,
				alive: () => true,
				startTime: () => 1,
			}),
		).toEqual([]);
		expect(fs.readdirSync(dir)).toEqual([]);
	});

	it("reads no runs from a queue directory never made", () => {
		expect(read(queueDir())).toEqual([]);
	});

	it("answers null, not no runs, where the directory will not read", () => {
		const dir = queueDir();
		fs.mkdirSync(path.dirname(dir), { recursive: true });
		fs.writeFileSync(dir, "not a directory");
		expect(read(dir)).toBeNull();
	});
});

describe("the background-job wait (#5716)", () => {
	const said = () => {
		const out: string[] = [];
		const err: string[] = [];
		return {
			out,
			err,
			io: {
				out: (s: string) => out.push(s),
				err: (s: string) => err.push(s),
			},
		};
	};
	const env = { CLAUDE_CODE_SESSION_ID: S };

	it("waits until the session holds no live touched, named or isolated run, then exits 0 saying so", async () => {
		const dir = queueDir();
		join(dir, 11);
		join(dir, 12, { args: ["a.test.ts"] });
		join(dir, 13, { args: ["--full=suite-edit"] });
		join(dir, 14, { args: ["--isolated"] });
		let polls = 0;
		const s = said();
		const code = await main(["wait"], {
			env,
			read: (session) => readInFlightRuns(session, { queueDir: dir, alive }),
			...s.io,
			wait: {
				sleep: async () => {
					polls += 1;
					for (const pid of polls === 1 ? [11, 14] : [12]) dead.add(pid);
				},
			},
		});
		expect(code).toBe(0);
		expect(polls).toBe(2);
		expect(s.out.join("")).toBe(
			"DONE: this session holds no live touched, named, changed, isolated or queued test run; read each run's notification for its verdict.\n",
		);
	});

	it("exits 5 at its ceiling, naming the run still held and saying to re-run the wait", async () => {
		const dir = queueDir();
		join(dir, 11, { args: ["--queue"] });
		let now = 0;
		const s = said();
		const code = await main(["wait"], {
			env,
			read: (session) => readInFlightRuns(session, { queueDir: dir, alive }),
			...s.io,
			wait: {
				clock: () => now,
				sleep: async (ms) => {
					now += ms;
				},
			},
		});
		expect(code).toBe(5);
		expect(now).toBe(540_000);
		expect(s.out.join("")).toMatch(
			/^CEILING: after 540 s this session still holds PID 11, started 2026-11-24T10:00:00\.000Z, `NODE_OPTIONS=--max-old-space-size=2048 node \S*run-vitest\.js --queue`; re-run this wait to keep waiting\.\n$/,
		);
	});

	it("exits 4 where the queue will not read", async () => {
		const s = said();
		expect(await main(["wait"], { env, read: () => null, ...s.io })).toBe(4);
		expect(s.err.join("")).toMatch(/^UNREAD: the run records would not read/);
	});

	describe("given a background task's output file (#8307)", () => {
		const outputFile = () => {
			const dir = mkScratchDir("task-output-");
			dirs.push(dir);
			const file = path.join(fs.realpathSync(dir), "b1.output");
			fs.writeFileSync(file, "");
			return file;
		};

		it("exits 0 once no process holds the file open for writing", async () => {
			const file = outputFile();
			const fd = fs.openSync(file, "a");
			const child = spawn("sleep", ["30"], {
				stdio: ["ignore", fd, "ignore"],
			});
			fs.closeSync(fd);
			const held: (number[] | null)[] = [];
			const s = said();
			try {
				const code = await main(["wait", file], {
					env,
					...s.io,
					writers: (f) => {
						const pids = readWriters(f);
						held.push(pids);
						return pids;
					},
					wait: {
						sleep: () =>
							new Promise((resolve) => {
								child.once("exit", () => resolve());
								child.kill();
							}),
					},
				});
				expect(code).toBe(0);
				expect(held).toEqual([[child.pid], []]);
				expect(s.out.join("")).toMatch(/^DONE: no process writes to /);
			} finally {
				child.kill();
			}
		});

		it("does not count a process that only reads the file", () => {
			const file = outputFile();
			const reader = fs.openSync(file, "r");
			try {
				expect(readWriters(file)).toEqual([]);
			} finally {
				fs.closeSync(reader);
			}
		});

		it("exits 5 at its ceiling, naming the writer", async () => {
			let now = 0;
			const s = said();
			const code = await main(["wait", outputFile()], {
				env,
				...s.io,
				writers: () => [77],
				wait: {
					clock: () => now,
					sleep: async (ms) => {
						now += ms;
					},
				},
			});
			expect(code).toBe(5);
			expect(s.out.join("")).toMatch(/^CEILING: after 540 s PID 77 still/);
		});

		it("exits 4 where the process table will not read", async () => {
			const s = said();
			const file = outputFile();
			expect(readWriters(file, path.join(file, "absent"))).toBeNull();
			expect(
				await main(["wait", file], { env, ...s.io, writers: () => null }),
			).toBe(4);
			expect(s.err.join("")).toMatch(/^UNREAD: /);
		});

		it("exits 2 on an absent file, and on a subagent's log, which is a link", async () => {
			const file = outputFile();
			const link = `${file}.link`;
			fs.symlinkSync(file, link);
			const s = said();
			expect(await main(["wait", `${file}.gone`], { env, ...s.io })).toBe(2);
			expect(s.err.join("")).toContain(`${file}.gone`);
			expect(await main(["wait", link], { env, ...s.io })).toBe(2);
			expect(s.err.join("")).toContain("watch-artefact.js --log");
		});
	});

	it("exits 2 on an unknown command, naming the usage", async () => {
		const s = said();
		expect(await main(["bogus"], { env, read: () => [], ...s.io })).toBe(2);
	});

	it("exits 2 with no session id", async () => {
		const s = said();
		expect(await main(["wait"], { env: {}, read: () => [], ...s.io })).toBe(2);
		expect(s.err.join("")).toContain("no session id");
	});
});
