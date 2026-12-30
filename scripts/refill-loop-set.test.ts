// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readText } from "./lib/file-read.js";
import { readJsonl } from "./lib/jsonl.js";
import { keptSpawn } from "./lib/kept-spawn.js";
import { closeCodeOf } from "./lib/process-fixture.ts";
import {
	AT,
	AT_MS,
	buildCommandEnv,
	dir,
	fakeLoop,
	holdLock,
	holdPidfile,
	LATER,
	readControl,
	refillCommandSandbox,
	run,
	runAt,
	runEnv,
	SCRIPT,
} from "./lib/refill-command-testkit.ts";
import { withPanelSource } from "./lib/refill-commands.js";
import { writeCheckout } from "./lib/refill-loop-fixture.ts";

refillCommandSandbox();

describe("set (#3856)", () => {
	const controlFile = () => path.join(dir, ".refill-loop-control.json");
	const lockFile = () => `${controlFile()}.lock`;
	const wakeFile = () => path.join(dir, ".refill-loop-wake");
	const plainControl = {
		runFrom: 5,
		stopRequested: false,
		seats: ["/seat"],
		scope: { mode: "normal", repos: ["/repo"], goal: null },
	};
	const writeControl = (over: Record<string, unknown> = {}) =>
		fs.writeFileSync(
			controlFile(),
			JSON.stringify({ ...plainControl, ...over }),
		);
	const paused = { by: "founder", at: 7 };

	function spawnCommand(...argv: string[]) {
		const child = keptSpawn("concurrent").spawn(
			process.execPath,
			[SCRIPT, ...argv],
			{
				cwd: dir,
				env: buildCommandEnv(),
				stdio: "ignore",
			},
		);
		return closeCodeOf(child);
	}
	const settle = () => new Promise((r) => setTimeout(r, 500));

	it("pauses, writing only the pause, touching the wake and printing it", async () => {
		writeControl();
		const r = await runAt(AT, "set", "--pause");
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/^paused by founder at \S+Z$/m);
		const { paused: written, ...rest } = readControl();
		expect(rest).toEqual(plainControl);
		expect(written).toEqual({ by: "founder", at: AT_MS });
		expect(fs.existsSync(wakeFile())).toBe(true);
		expect(fs.existsSync(lockFile())).toBe(false);
	});

	it("takes a plan by the path a shell expands ~ to (#8686)", async () => {
		const seat = path.join(dir, ".claude2");
		writeControl({ seats: ["/seat", seat] });
		const r = await runAt(AT, "set", "--launch-on", seat);
		expect(r.status).toBe(0);
		expect(readControl().launchSeat).toBe(seat);
	});

	it("stores the plan to launch on, and refuses one it does not read (#8686)", async () => {
		writeControl({ seats: ["/seat", "/other"] });
		const r = await runAt(AT, "set", "--launch-on", "/other");
		expect(r.status).toBe(0);
		expect(readControl()).toEqual({
			...plainControl,
			seats: ["/seat", "/other"],
			launchSeat: "/other",
		});
		const refused = await runAt(AT, "set", "--launch-on", "/none");
		expect(refused.status).toBe(1);
		expect(refused.stderr).toContain(
			"/none is not a plan the loop launches on",
		);
		expect(refused.stderr).toContain("it takes /seat or /other");
		expect(readControl().launchSeat).toBe("/other");
	});

	it("resumes, trading the pause for the time it ended", async () => {
		writeControl({ paused });
		holdPidfile();
		const r = await runAt(AT, "set", "--resume");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("not paused");
		expect(readControl()).toEqual({
			...plainControl,
			lastPause: { at: paused.at, until: AT_MS },
		});
		expect(r.stdout).not.toContain("refill loop started");
		expect(fs.readFileSync(path.join(dir, ".refill-loop.pid"), "utf8")).toBe(
			String(fakeLoop?.pid),
		);
	});

	it("leaves a stop pending on a running loop standing through a resume", async () => {
		writeControl({ paused, stopRequested: true, stopRequestedAt: 6 });
		holdPidfile();
		expect((await run("set", "--resume")).status).toBe(0);
		expect(readControl()).toMatchObject({
			stopRequested: true,
			stopRequestedAt: 6,
		});
		expect(readControl().paused).toBeUndefined();
	});

	it("changes nothing asked for twice, but still wakes the loop", async () => {
		writeControl({ paused });
		const repeat = await run("set", "--pause");
		expect(repeat.status).toBe(0);
		expect(repeat.stdout).toContain("unchanged: paused by founder at");
		expect(readControl().paused).toEqual(paused);
		expect(fs.existsSync(wakeFile())).toBe(true);

		writeControl();
		holdPidfile();
		const idle = await run("set", "--resume");
		expect(idle.status).toBe(0);
		expect(idle.stdout).toContain("unchanged: not paused");
		expect(readControl().runFrom).toBe(5);
	});

	describe("logs who sent a pause or resume (#5126)", () => {
		const readLog = () => {
			const read = readText(path.join(dir, ".refill-loop.log"));
			return read.state === "read" ? read.data : "";
		};

		it("names a command outside any session, and a session's", async () => {
			writeControl();
			holdPidfile();
			await runEnv({ CLAUDE_CODE_SESSION_ID: "" }, "set", "--pause");
			expect(readLog()).toMatch(/Z paused by a command outside any session\n$/);
			await runEnv({ CLAUDE_CODE_SESSION_ID: "s1" }, "set", "--resume");
			expect(readLog()).toMatch(/Z resumed by a command in session s1\n$/);
		});

		it("names the panel on its press", async () => {
			writeControl({ paused });
			holdPidfile();
			const r = await runEnv(
				withPanelSource({}) as Record<string, string>,
				"set",
				"--resume",
			);
			expect(r.status).toBe(0);
			expect(readLog()).toMatch(/Z resumed by the panel\n$/);
		});

		it("logs no resume for a restart of an unpaused, stopped loop", async () => {
			writeControl({ stopRequested: true, stopRequestedAt: 6 });
			await run("set", "--resume");
			expect(readLog()).not.toContain("resumed by");
		});

		it("logs nothing for a repeat that changes nothing", async () => {
			writeControl({ paused });
			holdPidfile();
			expect((await run("set", "--pause")).stdout).toContain("unchanged:");
			expect((await run("set", "--away")).status).toBe(0);
			expect(readLog()).toBe("");
		});
	});

	it("says a change to a stopped loop holds from its next start", async () => {
		writeControl();
		const r = await run("set", "--pause");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("not running; this holds from its next start");
	});

	it("never undoes a stop that landed while it waited on the lock", async () => {
		writeControl();
		const holder = holdLock(lockFile());
		const done = spawnCommand("set", "--pause");
		await settle();
		expect(readControl()).not.toHaveProperty("paused");
		writeControl({ stopRequested: true });
		holder.kill();
		expect(await done).toBe(0);
		expect(readControl().stopRequested).toBe(true);
		expect(readControl().paused.by).toBe("founder");
	});

	it("makes stop wait on the same lock, losing neither change", async () => {
		writeControl({ paused });
		const holder = holdLock(lockFile());
		const done = spawnCommand("stop");
		await settle();
		expect(readControl().stopRequested).toBe(false);
		holder.kill();
		expect(await done).toBe(0);
		expect(readControl().stopRequested).toBe(true);
		expect(readControl().paused).toEqual(paused);
	});

	it("makes start wait on the same lock, keeping the pause", async () => {
		holdPidfile();
		writeControl({ paused, stopRequested: true });
		const holder = holdLock(lockFile());
		const done = spawnCommand("start");
		await settle();
		expect(readControl().stopRequested).toBe(true);
		holder.kill();
		expect(await done).toBe(0);
		expect(readControl().stopRequested).toBe(false);
		expect(readControl().paused).toEqual(paused);
	});

	it("takes over a dead holder's lock", async () => {
		writeControl();
		const holder = holdLock(lockFile());
		holder.kill();
		await closeCodeOf(holder);
		expect((await run("set", "--pause")).status).toBe(0);
		expect(readControl().paused.by).toBe("founder");
		expect(fs.existsSync(lockFile())).toBe(false);
	});

	it("keeps a pause across a start, after a stop too", async () => {
		writeControl({ paused, stopRequested: true });
		fs.mkdirSync(path.join(dir, "code"));
		holdPidfile();
		const r = await run("start");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("paused by founder at");
		expect(readControl().paused).toEqual(paused);
		expect(readControl().stopRequested).toBe(false);
	});

	it("carries what the panel reads in status --json, and no code with no process", async () => {
		writeControl();
		const at = new Date(2026, 10, 2, 9).getTime();
		fs.writeFileSync(
			path.join(dir, ".refill-loop-state.json"),
			JSON.stringify({
				lastTick: {
					at,
					summary: "idle: no free slot",
					idle: { reason: "no free slot", detail: "" },
				},
			}),
		);
		const json = JSON.parse((await run("status", "--json")).stdout);
		expect(json).toMatchObject({
			running: false,
			codeSha: null,
			paused: null,
			stopRequested: false,
			lastTick: {
				at,
				summary: "idle: no free slot",
				idle: { reason: "no free slot", detail: "" },
				paused: false,
			},
		});
	});

	it("carries the newest tick's room in status --json, and no tick's counts where no listing reading is cached (#4062, #7354)", async () => {
		writeControl();
		const at = new Date().toISOString();
		fs.writeFileSync(
			path.join(dir, "concurrency.jsonl"),
			`${JSON.stringify({
				at,
				live: 9,
				ceiling: 9,
				working: 6,
				printRuns: 2,
				waiting: [],
				binding: { limit: "memory", why: "w" },
			})}\n`,
		);
		const r = await run("status", "--json");
		expect(JSON.parse(r.stdout).concurrency).toEqual({
			live: null,
			working: null,
			printRuns: null,
			waiting: null,
			listingReadAt: Date.parse(at),
			room: { admitted: 9, ceiling: 9, boundBy: "memory", at: Date.parse(at) },
		});
	});

	it("carries burn mode's state in status --json, off the marker the script writes", async () => {
		writeControl();
		const marker = path.join(dir, ".burn-mode");
		const burnMode = async () => {
			const r = await runEnv({ WFC_BURN_MARKER: marker }, "status", "--json");
			expect(r.status).toBe(0);
			return JSON.parse(r.stdout).burnMode;
		};
		expect((await burnMode()).on).toBe(false);
		fs.writeFileSync(marker, "{}");
		expect((await burnMode()).on).toBe(true);
	});

	it("shows the pause in status and status --json", async () => {
		writeControl({ paused });
		const r = await run("status");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			`paused by founder at ${new Date(7).toISOString()}; launches nothing until \`set --resume\``,
		);
		expect(JSON.parse((await run("status", "--json")).stdout).paused).toEqual(
			paused,
		);
		writeControl();
		expect(
			JSON.parse((await run("status", "--json")).stdout).paused,
		).toBeNull();
	});

	it.each([
		["no flag", [], "set names no field"],
		["both flags", ["--pause", "--resume"], "one of --pause and --resume"],
		[
			"a hold and its release",
			["--hold-launches", "20", "--release-launches"],
			"one of --hold-launches and --release-launches",
		],
		[
			"a hold of no minutes",
			["--hold-launches", "0"],
			"--hold-launches takes whole minutes, 1 to 60: 0",
		],
	])("refuses %s as a usage error on stderr", async (_name, flags, why) => {
		writeControl();
		const r = await run("set", ...flags);
		expect(r.status).toBe(2);
		expect(r.stdout).toBe("");
		expect(r.stderr).toContain(why);
		expect(r.stderr).toContain("usage:");
		expect(readControl()).toEqual(plainControl);
	});

	it("holds launches and releases them, a founder's pause standing through both (#4354)", async () => {
		writeControl({ paused });
		const Session = "0f6c2a9e-3b1d-4e57-9a28-7c4d1e5b6f30";
		const held = await runEnv(
			{ CLAUDE_CODE_SESSION_ID: Session, WFC_NOW: AT },
			"set",
			"--hold-launches",
			"20",
		);
		expect(held.status).toBe(0);
		expect(held.stdout).toMatch(
			/^launches held by a manual \/pick-next until \S+Z$/m,
		);
		const { launchHold, ...rest } = readControl();
		expect(rest).toEqual({ ...plainControl, paused });
		expect(launchHold.holder).toBe(Session);
		expect(launchHold.until).toBe(AT_MS + 20 * 60_000);

		const released = await runEnv(
			{ CLAUDE_CODE_SESSION_ID: Session },
			"set",
			"--release-launches",
		);
		expect(released.status).toBe(0);
		expect(released.stdout).toContain("launch hold released");
		expect(readControl()).toEqual({ ...plainControl, paused });
	});

	it("refuses with exit 1 where the loop was never started, writing nothing", async () => {
		const r = await run("set", "--pause");
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("never started; run `start` first");
		expect(fs.existsSync(controlFile())).toBe(false);
	});

	it("refuses with exit 1 on a damaged control, leaving its bytes", async () => {
		fs.writeFileSync(controlFile(), "{ not json");
		const r = await run("set", "--pause");
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("is damaged");
		expect(r.stderr).toContain("`start` rewrites it");
		expect(fs.readFileSync(controlFile(), "utf8")).toBe("{ not json");
	});
});

describe("set --json (#3968)", () => {
	const controlFile = () => path.join(dir, ".refill-loop-control.json");
	const parseStdout = (r: { stdout: string }) => JSON.parse(r.stdout);

	it("prints a refusal's reason and remedy apart on stdout, exit 1, writing nothing", async () => {
		const r = await run("set", "--pause", "--json");
		expect(r.status).toBe(1);
		expect(r.stderr).toBe("");
		expect(parseStdout(r)).toEqual({
			refused: {
				reason: "the loop was never started",
				remedy: "run `start` first",
				box: null,
			},
			warning: null,
			lines: [],
		});
		expect(fs.existsSync(controlFile())).toBe(false);
	});

	it("names the box at fault where a tick is refused, exit 2 with no usage", async () => {
		const r = await run("set", "--tick", "nope", "--json");
		expect(r.status).toBe(2);
		expect(r.stderr).toBe("");
		expect(parseStdout(r).refused).toMatchObject({
			reason: expect.stringContaining("nope is no workflow-core checkout"),
			box: "nope",
		});
	});

	it("names the box at fault where a goal's ref is in an unticked repo", async () => {
		const core = writeCheckout(dir, "core");
		writeCheckout(dir, "manta");
		fs.writeFileSync(
			controlFile(),
			JSON.stringify({
				runFrom: 1,
				seats: [],
				scope: { mode: "normal", repos: [core], goal: null },
			}),
		);
		const r = await run("set", "--goal", "manta#5", "--json");
		expect(r.status).toBe(2);
		expect(parseStdout(r)).toEqual({
			refused: {
				reason: "manta#5 is in manta, which is not ticked",
				remedy: "tick manta first",
				box: "manta",
			},
			warning: null,
			lines: [],
		});
	});

	it("takes no field from --json alone", async () => {
		const r = await run("set", "--json");
		expect(r.status).toBe(2);
		expect(parseStdout(r).refused.reason).toBe("set names no field");
	});

	it("prints what it said and the warning of a loop with no process", async () => {
		fs.writeFileSync(
			controlFile(),
			JSON.stringify({
				runFrom: 1,
				seats: [],
				scope: { mode: "normal", repos: [], goal: null },
			}),
		);
		const r = await run("set", "--away", "--json");
		expect(r.status).toBe(0);
		expect(parseStdout(r)).toEqual({
			refused: null,
			warning: {
				reason: "not running",
				remedy: "this holds from its next start",
				box: null,
			},
			lines: ["mode:      away"],
		});
	});
});

describe("set --close-breaker (#7133)", () => {
	const ledger = () => path.join(dir, ".refill-breaker.jsonl");
	const repo = () => path.join(dir, "wfc");
	const readEvents = () => readJsonl(ledger())?.rows ?? [];
	const openBreaker = () => {
		fs.mkdirSync(path.join(repo(), ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(repo(), ".claude", "workflow-core.json"),
			"{}\n",
		);
		fs.writeFileSync(
			ledger(),
			`${JSON.stringify({ at: AT, repo: repo(), event: "open", rate: 0.1, workingHours: 14 })}\n`,
		);
	};

	it("writes the close event with its reason", async () => {
		openBreaker();
		const r = await runAt(
			LATER,
			"set",
			"--close-breaker",
			"wfc",
			"--reason",
			"landing jammed",
		);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("closed the throughput breaker");
		expect(readEvents().at(-1)).toEqual(
			expect.objectContaining({
				at: LATER,
				repo: repo(),
				event: "close",
				reason: "landing jammed",
			}),
		);
	});

	it("refuses where the record will not read", async () => {
		openBreaker();
		fs.rmSync(ledger());
		fs.mkdirSync(ledger());
		const r = await run("set", "--close-breaker", "wfc", "--reason", "x");
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(`its record ${ledger()} will not read`);
		expect(r.stderr).toContain("make it a readable JSON-lines file");
	});

	it("refuses a breaker already closed, writing nothing", async () => {
		openBreaker();
		const args = ["set", "--close-breaker", "wfc", "--reason", "x"];
		expect((await run(...args)).status).toBe(0);
		const again = await run(...args);
		expect(again.status).toBe(1);
		expect(again.stderr).toContain("already closed");
		expect(readEvents()).toHaveLength(2);
	});

	it.each([
		[["--close-breaker", "wfc"], "--close-breaker needs --reason <text>"],
		[
			["--close-breaker", "wfc", "--reason", " "],
			"--close-breaker needs --reason <text>",
		],
		[
			["--close-breaker", "wfc", "--reason", "x", "--pause"],
			"--close-breaker takes only --reason, not --pause",
		],
		[["--reason", "x"], "--reason goes with --close-breaker"],
		[
			["--close-breaker", "nope", "--reason", "x"],
			"nope is no workflow-core checkout",
		],
	])("refuses %j as a usage error", async (flags, why) => {
		openBreaker();
		const r = await run("set", ...flags);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(why);
		expect(readEvents()).toHaveLength(1);
	});
});
