// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { buildAgentsBranch, buildJobRow } from "./lib/agents-stop-fake.ts";
import { writeClaudeStub } from "./lib/claude-stub.ts";
import { writeCostTable } from "./lib/cost-table-testkit.ts";
import {
	AT,
	AT_MS,
	dir,
	holdPidfile,
	LATER,
	readControl,
	refillCommandSandbox,
	run,
	runAt,
	runEnv,
} from "./lib/refill-command-testkit.ts";
import { writeCredentials } from "./lib/seat-credentials-testkit.ts";
import { ceilingsOf } from "./lib/seat-reading.js";
import { SESSION_COST_TABLE } from "./lib/session-spend.js";
import { buildUsageCache } from "./lib/usage-probe-fake.ts";

refillCommandSandbox();

describe("the wake file (#2313)", () => {
	const readWakeLines = () =>
		fs.readFileSync(path.join(dir, ".refill-loop-wake"), "utf8").split("\n");

	it("start touches it", async () => {
		holdPidfile();
		await run("start");
		expect(readControl().stopRequested).toBe(false);
		expect(readWakeLines()[0]).toMatch(/^\d{13}$/);
	});

	it("stop touches it", async () => {
		holdPidfile();
		await run("start");
		await run("stop");
		expect(readControl().stopRequested).toBe(true);
		expect(readWakeLines().filter(Boolean)).toHaveLength(2);
	});

	it("stop touches it for a running loop with no control file", async () => {
		holdPidfile();
		await run("stop");
		expect(readWakeLines()[0]).toMatch(/^\d{13}$/);
	});
});

describe("stop and status", () => {
	it("asks a running loop to stop, and status says so", async () => {
		holdPidfile();
		await run("start");
		const r = await run("stop");
		expect(r.stdout).toContain("stop requested");
		expect(r.stdout).toContain(
			"exits when the tick in flight ends, or where none is, at the tick this stop wakes; a dispatch or the morning review can hold a tick for minutes",
		);
		expect(readControl().stopRequested).toBe(true);
		expect((await run("status")).stdout).toContain(
			"at its next tick, on request",
		);
	});

	const listNoSessionOnTheKey = () =>
		writeClaudeStub(path.join(dir, "no-claude"), [
			buildAgentsBranch([buildJobRow("a-neighbour", "working")]),
		]);

	const declareOverflowKey = () => {
		fs.mkdirSync(path.join(dir, ".claude"));
		fs.writeFileSync(
			path.join(dir, ".claude", "refill-seats"),
			`${path.join(dir, ".claude3")}\n~/.claude3 api key=WFC_TEST_KEY grant=200 cycle-day=20\n`,
		);
		writeCostTable(dir, { meanUsd: 4 });
		listNoSessionOnTheKey();
	};

	const fillPlanSeat = () => {
		fs.mkdirSync(path.join(dir, ".claude3"));
		fs.writeFileSync(
			path.join(dir, ".claude3", ".claude.json"),
			JSON.stringify(buildUsageCache({ week: 100 }, Date.now())),
		);
	};

	it("carries each overflow key's budget and each plan seat's week in status --json", async () => {
		declareOverflowKey();
		fillPlanSeat();
		const json = JSON.parse((await run("status", "--json")).stdout);
		expect(json.overflow).toEqual([
			{
				seat: path.join(dir, ".claude3").replace(dir, "~"),
				keyVar: "WFC_TEST_KEY",
				spentUsd: 0,
				creditUsd: 200,
				grantUsd: 200,
				creditsExpired: false,
				creditReadAt: null,
				creditReadFailure: null,
				creditReadTriedAt: null,
				headroomUsd: 200,
				exhausted: false,
				noLaunchLeft: false,
				running: 0,
				runningReadAt: expect.any(Number),
			},
		]);
		expect(json.seats.readings).toEqual([
			expect.objectContaining({ week: 100, weekFull: true }),
		]);
	});

	it("calls a plan logged out in status --json until its credentials hold a new login, with no loop running (#8551)", async () => {
		declareOverflowKey();
		fillPlanSeat();
		const seat = path.join(dir, ".claude3");
		fs.writeFileSync(
			path.join(dir, ".refill-loop-state.json"),
			JSON.stringify({ launches: [], loggedOut: { [seat]: AT_MS } }),
		);
		const readLoggedOut = async () =>
			JSON.parse((await run("status", "--json")).stdout).seats.readings[0]
				.loggedOut;
		writeCredentials(seat, "blanked", AT_MS);
		expect(await readLoggedOut()).toBe(true);
		writeCredentials(seat, "signed-in", AT_MS + 60_000);
		expect(await readLoggedOut()).toBe(false);
	});

	it("tells a plan seat from the overflow seat on its dir in status --json (#3693)", async () => {
		fs.mkdirSync(path.join(dir, ".claude"));
		fs.writeFileSync(
			path.join(dir, ".claude", "refill-seats"),
			"~/.claude3\n~/.claude3 api key=WFC_TEST_KEY grant=200 cycle-day=20\n",
		);
		writeCostTable(dir, { meanUsd: 4 });
		listNoSessionOnTheKey();
		fillPlanSeat();
		const json = JSON.parse((await run("status", "--json")).stdout);
		expect(json.seats.readings).toEqual([
			expect.objectContaining({ seat: "~/.claude3", weekFull: true }),
		]);
		expect(json.overflow).toEqual([
			expect.objectContaining({ seat: "~/.claude3", keyVar: "WFC_TEST_KEY" }),
		]);
		expect(json.seats.next).toEqual({
			seat: "~/.claude3",
			keyVar: "WFC_TEST_KEY",
			reason: "overflow",
		});
	});

	it("gives a key's whole grant in dollars, with nothing spent and a plan seat with room", async () => {
		declareOverflowKey();
		const json = JSON.parse((await run("status", "--json")).stdout);
		expect(json.seats.readings[0].weekFull).toBe(false);
		expect(json.overflow[0]).toMatchObject({
			grantUsd: 200,
			headroomUsd: 200,
			spentUsd: 0,
		});
		expect(json.overflow[0].why).toBeUndefined();
	});

	it("reads a key's settled spend with a plan seat with room", async () => {
		declareOverflowKey();
		const ledger = path.join(dir, ".overflow-ledger", "WFC_TEST_KEY.jsonl");
		fs.mkdirSync(path.dirname(ledger), { recursive: true });
		fs.writeFileSync(
			ledger,
			`${JSON.stringify({
				sessionId: "s",
				jobId: "j",
				endedAt: Date.now(),
				bytes: 1,
				costUsd: 30,
				outcome: "priced",
			})}\n`,
		);
		const json = JSON.parse((await run("status", "--json")).stdout);
		expect(json.seats.readings[0].weekFull).toBe(false);
		expect(json.overflow[0]).toMatchObject({
			spentUsd: 30,
			headroomUsd: 170,
		});
	});

	it("carries no overflow key where the seat file declares none", async () => {
		expect(JSON.parse((await run("status", "--json")).stdout).overflow).toEqual(
			[],
		);
	});

	it("says why a key's budget or the seat file will not read", async () => {
		declareOverflowKey();
		fillPlanSeat();
		fs.rmSync(path.join(dir, SESSION_COST_TABLE));
		const [key] = JSON.parse((await run("status", "--json")).stdout).overflow;
		expect(key.why).toBe("the session cost table is unreadable");
		fs.writeFileSync(
			path.join(dir, ".claude", "refill-seats"),
			"~/.claude2\n~/.claude2 api key=WFC_TEST_KEY grant=200\n",
		);
		const [refusal] = JSON.parse(
			(await run("status", "--json")).stdout,
		).overflow;
		expect(refusal.seat).toBeNull();
		expect(refusal.why).toContain("missing cycle-day=");
	});

	it("prints each overflow seat's budget line", async () => {
		declareOverflowKey();
		const r = await run("status");
		const line = r.stdout
			.split("\n")
			.find((l) =>
				l.startsWith(
					`overflow ${path.join(dir, ".claude3")} key=WFC_TEST_KEY: `,
				),
			);
		expect(line?.slice(line.indexOf(": ") + 2)).toMatch(
			/^fits 50; headroom \$200\.00 \(\$0\.00 held by 0 running\); spent \$0\.00 of \$200\.00 since \d{4}-\d{2}-20; resets \d{4}-\d{2}-20$/,
		);
	});

	it("names the plan seats overflow rests on and the dirs the seat file omits (#3767)", async () => {
		fs.mkdirSync(path.join(dir, ".claude"));
		fs.writeFileSync(
			path.join(dir, ".claude", "refill-seats"),
			"~/.claude2\n~/.claude2 api key=WFC_TEST_KEY grant=200 cycle-day=20\n",
		);
		for (const name of [".claude2", ".claude3"]) {
			fs.mkdirSync(path.join(dir, name));
			fs.writeFileSync(path.join(dir, name, ".credentials.json"), "{}");
		}
		const now = Date.now();
		fs.writeFileSync(
			path.join(dir, ".claude2", ".claude.json"),
			JSON.stringify(buildUsageCache({ week: 40 }, now - 120_000)),
		);
		fs.writeFileSync(
			path.join(dir, ".refill-loop-control.json"),
			JSON.stringify({
				runFrom: now,
				stopRequested: false,
				seats: [path.join(dir, ".claude2")],
				scope: { mode: "normal", repos: [], goal: null },
			}),
		);
		const r = await run("status");
		expect(r.status).toBe(0);
		const lines = r.stdout.split("\n");
		const at = lines.indexOf("overflow rests on these plan seats:");
		expect(at).toBeGreaterThan(-1);
		expect(lines[at + 1]).toBe(
			"  ~/.claude2: 40% of the week, read 2m ago, not weekly-full",
		);
		expect(lines[at + 2]).toBe(
			"  credentials outside the seat file: ~/.claude3",
		);
	});

	it("prints no overflow basis where no overflow seat is declared (#3767)", async () => {
		fs.mkdirSync(path.join(dir, ".claude"));
		fs.writeFileSync(path.join(dir, ".claude", "refill-seats"), "~/.claude2\n");
		const r = await run("status");
		expect(r.status).toBe(0);
		expect(r.stdout).not.toContain("overflow rests on");
	});

	it("names a seat file that differs from the running loop's seats (#3767)", async () => {
		fs.mkdirSync(path.join(dir, ".claude"));
		fs.writeFileSync(
			path.join(dir, ".claude", "refill-seats"),
			"~/.claude3\n~/.claude3 api key=WFC_TEST_KEY grant=200 cycle-day=20\n",
		);
		fs.writeFileSync(
			path.join(dir, ".refill-loop-control.json"),
			JSON.stringify({
				runFrom: Date.now(),
				stopRequested: false,
				seats: [path.join(dir, ".claude2")],
				scope: { mode: "normal", repos: [], goal: null },
			}),
		);
		const { stdout } = await run("status");
		expect(stdout).toContain(
			"in the seat file, unread until a plain start restarts the loop: ~/.claude3",
		);
		expect(stdout).toContain(
			"read since the last start, gone from the seat file: ~/.claude2",
		);
	});

	describe("the seats: line off fixture seats (#3733)", () => {
		const Week = ceilingsOf({}).week;
		const seats = () => [".claude2", ".claude3"].map((n) => path.join(dir, n));
		const markerPath = () => path.join(dir, "typed-marker");
		const expectedLine = `~/.claude3 week 40% 5h 20%, ~/.claude2 week ${Week}% 5h 95%; next ~/.claude3 (chosen plan); passed over ~/.claude2 week ${Week}% ≥ ${Week}%, 5h 95% ≥ 90%`;

		beforeEach(() => {
			fs.mkdirSync(path.join(dir, ".claude"));
			fs.writeFileSync(
				path.join(dir, ".claude", "refill-seats"),
				"~/.claude2\n~/.claude3\n",
			);
			const now = Date.now();
			const bars = [
				{ week: Week, session: 95 },
				{ week: 40, session: 20 },
			];
			seats().forEach((seat, i) => {
				fs.mkdirSync(seat);
				fs.writeFileSync(
					path.join(seat, ".claude.json"),
					JSON.stringify(buildUsageCache(bars[i] ?? {}, now)),
				);
			});
			fs.writeFileSync(
				markerPath(),
				`${new Date(now).toISOString()}\n${path.join(dir, ".claude2")}\n`,
			);
			fs.writeFileSync(
				path.join(dir, ".refill-loop-control.json"),
				JSON.stringify({
					runFrom: now,
					stopRequested: false,
					launchSeat: path.join(dir, ".claude3"),
					seats: seats(),
					scope: { mode: "normal", repos: [], goal: null },
				}),
			);
		});

		const seatsLines = (stdout: string) =>
			stdout.split("\n").filter((l) => l.trim().startsWith("seats:"));

		it("prints it on status", async () => {
			const r = await runEnv({ WFC_PRESENCE_MARKER: markerPath() }, "status");
			expect(r.status).toBe(0);
			expect(seatsLines(r.stdout)).toEqual([`seats:     ${expectedLine}`]);
			expect(r.stdout).toMatch(/^launch on: ~\/\.claude3$/m);
		});

		it("carries the same fields in status --json", async () => {
			const r = await runEnv(
				{ WFC_PRESENCE_MARKER: markerPath() },
				"status",
				"--json",
			);
			expect(r.status).toBe(0);
			expect(r.stderr).toContain("cap on");
			const { seats: view } = JSON.parse(r.stdout);
			expect(view.readings.map((s: { seat: string }) => s.seat)).toEqual([
				"~/.claude3",
				"~/.claude2",
			]);
			expect(view.readings[1]).toMatchObject({
				week: Week,
				session: 95,
				fresh: true,
			});
			expect(view.next).toEqual({
				seat: "~/.claude3",
				reason: "chosen plan",
			});
			expect(view.passedOver).toEqual([
				{
					seat: "~/.claude2",
					limits: [
						{ bar: "week", percent: Week, ceiling: Week },
						{ bar: "5h", percent: 95, ceiling: 90 },
					],
					hold: null,
				},
			]);
			expect(view.callerSeat).toBeNull();
		});

		it("prints one on start, naming the caller's seat", async () => {
			holdPidfile();
			const r = await runEnv(
				{
					WFC_PRESENCE_MARKER: markerPath(),
					CLAUDE_CONFIG_DIR: path.join(dir, ".claude2"),
				},
				"start",
			);
			expect(r.status).toBe(0);
			expect(seatsLines(r.stdout)).toEqual([
				`  seats:     ${expectedLine}; /pick-next's launches ~/.claude2 (its caller's seat)`,
			]);
		});
	});

	it("names a seat file that refuses and prints no basis on it (#3767)", async () => {
		fs.mkdirSync(path.join(dir, ".claude"));
		fs.writeFileSync(
			path.join(dir, ".claude", "refill-seats"),
			"~/.claude2\n~/.claude2 api key=K grant=200 cycle-day=20\n~/.claude2 api nope\n",
		);
		const { stdout } = await run("status");
		expect(stdout).toContain("seat file refuses: ");
		expect(stdout).not.toContain("overflow rests on");
	});

	it("names a damaged state file (#3380)", async () => {
		const state = path.join(dir, ".refill-loop-state.json");
		fs.writeFileSync(state, "{ not json");
		const r = await run("status");
		expect(r.status).toBe(0);
		const line = r.stdout.split("\n").find((l) => l.includes(state));
		expect(line).toContain(`${state} is damaged (`);
		expect(line).toMatch(/JSON.*\); read as absent/);
	});

	it("names a damaged control file and reads it as no start (#3380)", async () => {
		const control = path.join(dir, ".refill-loop-control.json");
		fs.writeFileSync(control, "{ not json");
		const r = await run("stop");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(`${control} is damaged (`);
		expect(r.stdout).toContain("refill loop: not running");
		expect(fs.readFileSync(control, "utf8")).toBe("{ not json");
	});

	it("treats a pidfile whose process is not the loop as no loop", async () => {
		holdPidfile("something-else.js");
		expect((await run("stop")).stdout).toContain("refill loop: not running");
	});
});

describe("a stop told from a crash (#3861)", () => {
	const control = {
		runFrom: 5,
		stopRequested: false,
		seats: [],
		scope: { mode: "normal", repos: [] },
	};
	const writeControl = (over: Record<string, unknown> = {}) =>
		fs.writeFileSync(
			path.join(dir, ".refill-loop-control.json"),
			JSON.stringify({ ...control, ...over }),
		);
	const writeState = (state: Record<string, unknown>) =>
		fs.writeFileSync(
			path.join(dir, ".refill-loop-state.json"),
			JSON.stringify(state),
		);
	const status = async () => ({
		json: JSON.parse((await run("status", "--json")).stdout),
		text: (await run("status")).stdout,
	});
	const selfStop = {
		at: 9,
		reason: "control-damaged",
		detail: "/c is damaged",
	};

	it("reads a live loop as neither, showing no stop older than its run", async () => {
		writeControl();
		writeState({ stopped: selfStop, heldAt: 8 });
		holdPidfile();
		const { json, text } = await status();
		expect(json).toMatchObject({ running: true, stop: null, crashed: false });
		expect(text).not.toContain("last stop:");
		expect(text).not.toContain("died:");
	});

	it("records the time of a stop, keeping the first through a repeat", async () => {
		writeControl();
		expect((await runAt(AT, "stop")).status).toBe(0);
		expect(readControl().stopRequestedAt).toBe(AT_MS);
		expect((await runAt(LATER, "stop")).status).toBe(0);
		expect(readControl().stopRequestedAt).toBe(AT_MS);
	});

	it("reads a dead loop a `stop` reached as stopped, before any tick recorded it", async () => {
		writeControl({ stopRequested: true, stopRequestedAt: 7 });
		const { json, text } = await status();
		expect(json).toMatchObject({
			running: false,
			stop: { at: 7, reason: "explicit", detail: "stop was requested" },
			crashed: false,
		});
		expect(text).toContain(
			`last stop: ${new Date(7).toISOString()}  explicit — stop was requested`,
		);
	});

	it("reads a dead loop that ended itself as stopped, with the loop's reason", async () => {
		writeControl();
		writeState({ stopped: selfStop, heldAt: 8 });
		const { json, text } = await status();
		expect(json).toMatchObject({ stop: selfStop, crashed: false });
		expect(text).toContain("control-damaged — /c is damaged");
		expect(text).not.toContain("died:");
	});

	it("reads a dead loop with no stop recorded as crashed", async () => {
		writeControl();
		writeState({ stopped: null, heldAt: 8 });
		const { json, text } = await status();
		expect(json).toMatchObject({ running: false, stop: null, crashed: true });
		expect(text).toContain(
			"died:      with no stop recorded since its last start",
		);
		expect(text).not.toContain("last stop:");
	});

	it("does not read a loop never started as crashed", async () => {
		const { json, text } = await status();
		expect(json).toMatchObject({ stop: null, crashed: false });
		expect(text).not.toContain("died:");
	});

	it("does not read a start whose process has not held the pidfile as crashed", async () => {
		writeControl();
		writeState({ stopped: null, heldAt: null });
		const { json, text } = await status();
		expect(json).toMatchObject({ stop: null, crashed: false });
		expect(text).not.toContain("died:");
	});
});
