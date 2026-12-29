import { describe, expect, it, vi } from "vitest";
import { buildOverflowStatus, buildSeatsView } from "./refill-commands.js";
import {
	buildFrame,
	createPanel,
	ESC,
	type FocusReturner,
	findHoverCell,
	type Key,
	POLL_MS,
	type Row,
	type Runner,
	type TopicResolver,
} from "./refill-panel.js";
import { buildRoutes } from "./refill-panel-routes.js";
import type { TopicResult } from "./refill-panel-topic.js";
import type { SeatList } from "./refill-seats.js";
import { overflowReadings } from "./seat-reading.js";
import { waitUntil } from "./wait-for.ts";

const buildOverflowSeat = (dir: string) => ({
	dir,
	kind: "overflow" as const,
	keyVar: "WFC_TEST_KEY",
	grantUsd: 200,
	cycleDay: 1,
});

const AT = new Date(2026, 10, 2, 14, 5).getTime();
const LATER = AT + 60_000;

const buildPickerReading = ({
	week,
	weekFull,
	weekResets = null,
	weekReadAt = AT,
}: {
	week: number;
	weekFull: boolean;
	weekResets?: number | null;
	weekReadAt?: number;
}) => ({
	seat: `${process.env.HOME}/.claude2`,
	week,
	session: 0,
	weekFull,
	sessionFull: false,
	sessionResets: null,
	weekResets,
	weekRead: { percent: week, atMs: weekReadAt },
	readAt: AT,
	fits: weekFull ? 0 : 1,
	fresh: true,
});

const BURN_OFF = { on: false, disagreeing: [], error: null };
const BURN_ON = { on: true, disagreeing: [], error: null };
const READ_AT = new Date(AT - 3_600_000).toISOString();
const buildSeatRead = (
	seat: string,
	week: number | null,
	weekFull = false,
) => ({
	seat,
	loggedOut: false,
	week,
	weekFull,
	weekResets: null,
	weekRead: { percent: week, at: READ_AT },
});
const buildPlanSeats = (week: number | null, weekFull = false) => ({
	readings: [
		buildSeatRead("~/.claude3", 47),
		buildSeatRead("~/.claude2", week, weekFull),
	],
	next: { seat: "~/.claude3", reason: "chosen plan" },
});
const WEEK_RESETS = new Date(2026, 10, 2, 20, 0).toISOString();
const FULL_READINGS = [
	{ ...buildSeatRead("~/.claude3", 100, true), weekResets: WEEK_RESETS },
	{ ...buildSeatRead("~/.claude2", 100, true), weekResets: WEEK_RESETS },
];
const FULL_SEATS = {
	readings: FULL_READINGS,
	next: null,
};
const ON_KEY_SEATS = {
	readings: FULL_READINGS,
	next: { seat: "~/.claude2", reason: "overflow" },
};
const RUNNING = {
	running: true,
	stopRequested: false,
	stop: null,
	crashed: false,
	paused: null,
	lastTick: {
		at: AT,
		summary: "idle: nothing launchable",
		idle: { reason: "nothing launchable", detail: "" },
		paused: false,
		planWait: null,
	},
	concurrency: {
		live: 9,
		working: 6,
		waiting: [],
		listingReadAt: LATER,
		room: { admitted: 9, ceiling: 9, boundBy: null, at: LATER },
	},
	mode: "normal",
	handedOffSinceAway: 0,
	repos: [],
	goal: null,
	seats: buildPlanSeats(80),
	overflow: [],
	burnMode: BURN_OFF,
};
const LOOP_COUNT = "6 working · 3 idle · room for 0";
const WAITING_ROW = "No ticket ready";
const PAUSED_TICK = {
	at: LATER,
	summary: "idle: paused by founder",
	idle: { reason: "paused by", detail: " founder" },
	paused: true,
};
const PAUSED_BY_FOUNDER = {
	...RUNNING,
	paused: { by: "founder", at: AT },
	lastTick: PAUSED_TICK,
};
const PAUSED_MID_TICK = {
	...RUNNING,
	paused: { by: "founder", at: LATER },
};
const NEVER_STARTED = { ...RUNNING, running: false };
const STOPPED = {
	...NEVER_STARTED,
	stop: { reason: "explicit", at: AT, detail: "stop asked" },
};
const CRASHED = { ...NEVER_STARTED, crashed: true };
const buildPlanWaitTick = (resets: number | null) => ({
	at: AT,
	summary: "idle",
	idle: { reason: "a plan resets", detail: " at 2026-11-02T18:40:00.000Z" },
	paused: false,
	planWait: { resets },
});
const buildKey = (over: object = {}) => ({
	seat: "~/.claude2",
	spentUsd: 142,
	grantUsd: 400,
	creditsExpired: false,
	creditReadAt: null,
	creditReadFailure: null,
	creditReadTriedAt: null,
	runningReadAt: null,
	headroomUsd: 258.5,
	exhausted: false,
	noLaunchLeft: false,
	running: 0,
	...over,
});
const STOPPING = { ...RUNNING, stopRequested: true };

const SWITCH_ROW = 2;
const AWAY_ROW = 12;
const AWAY_INDEX = AWAY_ROW - SWITCH_ROW;
const BURN_ROW = 14;
const BURN_INDEX = BURN_ROW - SWITCH_ROW;
const AWAY_NOTE_INDEX = AWAY_INDEX + 1;
const PLAN_ROWS = 5;
const CREDIT_ROWS = 4;
const RESET_ROWS = FULL_READINGS.length;
const noop = (): void => undefined;
const NAME_COLUMN = 3;
const buildCell = (row: number, column = NAME_COLUMN) => ({ row, column });

const buildView = (over: object) => ({
	status: null,
	readError: null,
	goalEdit: null,
	goalResolve: null,
	pointer: null,
	focusNote: null,
	...over,
	presses: {
		...panelOver(focusMoved).view.presses,
		...(over as { presses?: object }).presses,
	},
});
const buildPressing = (control: string, pending: object) => ({
	presses: { [control]: { pending, note: null } },
});
const buildNoted = (control: string, note: object) => ({
	presses: { [control]: { pending: null, note } },
});
const buildNote = (reason: string, remedy?: string) => ({
	reason,
	remedy: remedy ?? null,
	box: null,
	at: LATER,
});
const buildRefusedStdout = (reason: string, remedy?: string, box?: string) =>
	JSON.stringify({
		refused: { reason, remedy: remedy ?? null, box: box ?? null },
		warning: null,
		lines: [],
	});
const rowsOf = (over: object): Row[] => rowsAt(buildView(over), LATER, WIDE);
const textOf = (row: Row | undefined) =>
	row?.detail ? `${row.text}  ${row.detail}` : (row?.text ?? "");
const summary = (rows: Row[]) => rows.map((r) => [textOf(r), r.role]);
const toGap = (rows: Row[]) => {
	const end = rows.findIndex((r) => r.text === "");
	return end === -1 ? rows : rows.slice(0, end);
};
const focusMoved = async () => ({ code: 0, stdout: "", stderr: "" });
const noTopic: TopicResolver = async () => ({ why: "no topic asked" });
const stateOf = (row: Row | undefined) =>
	row?.control && "state" in row.control ? row.control.state : undefined;
const nameOf = (row: Row | undefined) =>
	row?.control && "name" in row.control ? row.control.name : undefined;
const TALL = 200;
const WIDE = 200;
const textsInSplit = (status: object): string[] => {
	const [{ args }] = buildRoutes({
		env: { TMUX: "/tmp/tmux" },
		isOnPath: () => false,
		node: "node",
		panel: "panel.js",
		pid: 1,
		viewColumns: null,
	});
	return rowsAt(
		buildView({ status }),
		LATER,
		Number(args[args.indexOf("-l") + 1]),
	).map(textOf);
};
const panelOver = (
	run: Runner,
	runBurn: Runner = run,
	resolveTopic: TopicResolver = noTopic,
	{
		returnFocus = focusMoved,
		height = TALL,
		columns = WIDE,
		at = AT,
	}: {
		returnFocus?: FocusReturner;
		height?: number;
		columns?: number;
		at?: number;
	} = {},
) =>
	createPanel({
		run,
		runBurn,
		now: () => at,
		resolveTopic,
		returnFocus,
		height: () => height,
		columns: () => columns,
		onChange: noop,
	});
function rowsAt(shown: object, at: number, columns: number, height = TALL) {
	const options = { columns, at, height };
	const panel = panelOver(focusMoved, focusMoved, noTopic, options);
	Object.assign(panel.view, shown);
	return panel.buildViewRows();
}

function runnerOf(answers: Record<string, () => object>) {
	const calls: string[][] = [];
	const run = async (argv: string[]) => {
		calls.push(argv);
		return { code: 0, stdout: "", stderr: "", ...answers[argv.join(" ")]() };
	};
	return { calls, run };
}
const showing = (status: object) => () => ({ stdout: JSON.stringify(status) });

function heldUntil() {
	let release: () => void = noop;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { held, release };
}

describe("the panel's rows", () => {
	interface Line1 {
		live?: number | null;
		ceiling?: number | null;
		boundBy?: string;
		admitted?: number;
		roomAt?: number;
		[field: string]: unknown;
	}
	const line1 = ({
		ceiling = null,
		boundBy,
		admitted,
		roomAt = LATER,
		...counts
	}: Line1) => {
		const roomAdmitted = admitted ?? counts.live ?? null;
		const room =
			ceiling === null || roomAdmitted === null
				? null
				: {
						admitted: roomAdmitted,
						ceiling,
						boundBy: boundBy ?? null,
						at: roomAt,
					};
		return summary(
			rowsOf({
				status: {
					...RUNNING,
					concurrency: { waiting: [], listingReadAt: LATER, ...counts, room },
				},
			}),
		)[1][0];
	};

	it("dates the listing's counts and the tick's room each by its own clock once older than one poll, and never a fresh one (#7354)", () => {
		const counted = { live: 7, ceiling: 9, working: 2, admitted: 8 };
		expect(line1({ ...counted, roomAt: AT })).toBe(
			"2 working · 5 idle · room for 1 at 14:05",
		);
		expect(
			line1({ ...counted, listingReadAt: LATER - POLL_MS - 1, roomAt: AT }),
		).toBe("2 working · 5 idle at 14:05 · room for 1 at 14:05");
		expect(line1({ ...counted, listingReadAt: LATER - POLL_MS })).toBe(
			"2 working · 5 idle · room for 1",
		);
		expect(
			line1({
				live: 9,
				ceiling: 9,
				working: 4,
				boundBy: "Windows memory",
				roomAt: AT,
			}),
		).toBe("4 working · 5 idle · room for 0 at 14:05, bound by Windows memory");
		expect(
			line1({
				...counted,
				listingReadAt: AT,
				waiting: [{ seat: "/x/.claude2", count: 1, cwd: null, alias: "m2" }],
			}),
		).toBe("2 working · 5 idle · 1 needs input on m2 at 14:05 · room for 1");
	});

	it("reads line 1 as the working, idle and room counts (#4747, #5158)", () => {
		expect(line1({ live: 7, ceiling: 9, working: 2 })).toBe(
			"2 working · 5 idle · room for 2",
		);
		expect(line1({ live: 3, ceiling: 2, working: 4 })).toBe(
			"4 working · 0 idle · room for 0",
		);
		expect(line1({ live: 7, ceiling: null, working: 2 })).toBe(
			"2 working · 5 idle",
		);
		expect(line1({ live: null, ceiling: null, working: 2 })).toBe("2 working");
	});

	it("names what binds where no room is left (#7329)", () => {
		expect(
			line1({ live: 8, ceiling: 8, working: 2, boundBy: "Windows memory" }),
		).toBe("2 working · 6 idle · room for 0, bound by Windows memory");
		expect(line1({ live: 7, ceiling: 9, working: 2, boundBy: "memory" })).toBe(
			"2 working · 5 idle · room for 2",
		);
	});

	it("says an unread session list and when it was last read, never bare ? counts (#6541)", () => {
		const unread = { working: null, printRuns: null, waiting: null };
		const readAt = new Date(2026, 10, 2, 13, 12).getTime();
		expect(
			line1({ ...unread, live: 3, ceiling: 6, listingReadAt: readAt }),
		).toBe("Session list unread since 13:12 · room for 3");
		expect(line1({ ...unread, live: 3, ceiling: 6, listingReadAt: null })).toBe(
			"Session list unread · room for 3",
		);
		expect(
			line1({ ...unread, live: null, ceiling: null, listingReadAt: null }),
		).toBe("Session list unread");
	});

	it("counts claude --print runs on their own, never as idle (#5973)", () => {
		expect(line1({ live: 5, ceiling: 5, working: 2, printRuns: 3 })).toBe(
			"2 working · 3 print runs · 0 idle · room for 0",
		);
		expect(line1({ live: 7, ceiling: 9, working: 2, printRuns: 1 })).toBe(
			"2 working · 1 print run · 4 idle · room for 2",
		);
		expect(line1({ live: 7, ceiling: 9, working: 2, printRuns: 0 })).toBe(
			"2 working · 5 idle · room for 2",
		);
	});

	it("names each other seat's sessions in needs input on line 1, by the alias that opens it, else the seat, none where none waits or none is recorded (#5293, #6541)", () => {
		const counted = { live: 7, ceiling: 9, working: 2 };
		expect(line1({ ...counted, waiting: [] })).toBe(
			"2 working · 5 idle · room for 2",
		);
		expect(
			line1({
				...counted,
				waiting: [
					{ seat: "/x/.claude2", count: 5, cwd: null, alias: "manta2" },
					{ seat: "/nowhere/.claude9", count: 1, cwd: null, alias: null },
				],
			}),
		).toBe(
			"2 working · 5 idle · 5 need input on manta2 · 1 needs input on /nowhere/.claude9 · room for 2",
		);
		expect(line1({ ...counted, waiting: null })).toBe(
			"2 working · 5 idle · room for 2",
		);
	});

	it("leaves the waiting row blank on no free slot, which the count already says", () => {
		const idle = { reason: "no free slot", detail: "" };
		const lastTick = { at: AT, summary: "", idle, paused: false };
		const rows = rowsOf({ status: { ...RUNNING, lastTick } });
		expect(rows[1].text).toBe(LOOP_COUNT);
		expect(rows[2].text).toBe("");
		const concurrency = {
			live: null,
			working: null,
			waiting: null,
			listingReadAt: null,
			room: null,
		};
		const unread = rowsOf({ status: { ...RUNNING, lastTick, concurrency } });
		expect(unread[1].text).toBe("Session list unread");
		expect(unread[2].text).toBe("");
	});

	it("shows a running loop", () => {
		const rows = rowsOf({ status: RUNNING });
		expect(summary(rows).slice(0, 8)).toEqual([
			["Refill loop  [on]", "name"],
			[LOOP_COUNT, "value"],
			[WAITING_ROW, "secondary"],
			["", "secondary"],
			["Launch on    [on]  claude3", "name"],
			["Weekly plan usage", "secondary"],
			["  claude3  47% used (61m ago)", "secondary"],
			["  claude2  80% used (61m ago)", "secondary"],
		]);
		expect(stateOf(rows[0])).toBe("on");
	});

	it("leaves the waiting row blank after a tick that launched", () => {
		const lastTick = {
			at: AT,
			summary: "launched 2",
			idle: null,
			paused: false,
		};
		expect(rowsOf({ status: { ...RUNNING, lastTick } })[2].text).toBe("");
	});

	it.each([
		["no plan has room right now", "", "No plan room"],
		["the 5-hour bar is full on", " ~/.claude3", "5-hour limit full"],
		["nothing launchable", "", "No ticket ready"],
		["shortlist failed in", " wc: boom", "Ticket list failed"],
		["resumes take every free slot", "", "Resuming paused sessions first"],
		[
			"every seat is spent; a resume is due",
			"",
			"All plans used up; a resume is due",
		],
		[
			"every seat is spent; a limit-held session waits on one",
			"",
			"All plans used up; a session waits",
		],
		[
			"no plan has room right now",
			"; no overflow launch: ~/.claude2 not weekly-full",
			"No plan room",
		],
	])("says %s in the founder's words", (reason, detail, words) => {
		const lastTick = {
			at: AT,
			summary: "",
			idle: { reason, detail },
			paused: false,
		};
		expect(rowsOf({ status: { ...RUNNING, lastTick } })[2].text).toBe(words);
	});

	it("names the probe hold a tick idled on, never as no ticket ready (#4736)", () => {
		const idle = {
			reason: "a probe hold stops every launch",
			detail: ": workflow-core #4716, held 6h",
		};
		const lastTick = { at: AT, summary: "", idle, paused: false };

		expect(rowsOf({ status: { ...RUNNING, lastTick } })[2].text).toBe(
			"Probe hold: workflow-core #4716, held 6h",
		);
	});

	it("names the held checkout and its hold, never as the no ticket ready a nothing-launchable tick reads (#7112)", () => {
		const idle = {
			reason: "every launchable checkout is held",
			detail: ": workflow-core its checkout's throughput breaker is open",
		};
		const lastTick = { at: AT, summary: "", idle, paused: false };

		expect(rowsOf({ status: { ...RUNNING, lastTick } })[2].text).toBe(
			"Tickets held: workflow-core its checkout's throughput breaker is open",
		);
	});

	it("names the launch hold's holder (#5905)", () => {
		const idle = {
			reason: "launches held by",
			detail: " wsl-disk-compaction until 2026-11-28T16:30:10.714Z",
		};
		const lastTick = { at: AT, summary: "", idle, paused: false };

		expect(rowsOf({ status: { ...RUNNING, lastTick } })[2].text).toBe(
			"Launches held by wsl-disk-compaction until 2026-11-28T16:30:10.714Z",
		);
	});

	it.each([
		["an unmapped reason", "a reason unmapped"],
		["one opening with a mapped reason's text", "nothing launchable yet"],
		["one opening with no free slot's text", "no free slot on any seat"],
	])("draws %s as itself, without its detail", (_case, reason) => {
		const idle = { reason, detail: "; and more" };
		const lastTick = { at: AT, summary: "", idle, paused: false };
		expect(rowsOf({ status: { ...RUNNING, lastTick } })[2].text).toBe(reason);
	});

	it("gives the idle reason once in the block", () => {
		const rows = rowsOf({ status: RUNNING });
		expect(rows.filter((r) => r.text.includes(WAITING_ROW))).toHaveLength(1);
		expect(rows.map(textOf).join("\n")).not.toContain("idle:");
	});

	it("never shows a lifted pause's words beside a switch reading on", () => {
		const rows = rowsOf({ status: { ...RUNNING, lastTick: PAUSED_TICK } });
		expect(summary(rows).slice(0, 8)).toEqual([
			["Refill loop  [on]", "name"],
			[LOOP_COUNT, "value"],
			["", "secondary"],
			["", "secondary"],
			["Launch on    [on]  claude3", "name"],
			["Weekly plan usage", "secondary"],
			["  claude3  47% used (61m ago)", "secondary"],
			["  claude2  80% used (61m ago)", "secondary"],
		]);
	});

	it("shows a press to turn off, never reading as done", () => {
		const rows = rowsOf({
			status: RUNNING,
			...buildPressing("loop", { on: false, landed: false }),
		});
		expect(summary(rows).slice(0, 3)).toEqual([
			["Refill loop  […]", "name"],
			["turning off…", "value"],
			["Turning off when this check ends", "secondary"],
		]);
		expect(stateOf(rows[0])).toBe("pending");
	});

	it("shows a press to turn on", () => {
		const rows = rowsOf({
			status: PAUSED_BY_FOUNDER,
			...buildPressing("loop", { on: true, landed: false }),
		});
		expect(rows[1].text).toBe("turning on…");
		expect(rows[2].text).toBe("");
	});

	it("names the founder's switching off with its time", () => {
		const rows = rowsOf({ status: PAUSED_BY_FOUNDER });
		expect(summary(rows).slice(0, 3)).toEqual([
			["Refill loop  [off]", "name"],
			["You switched it off at 14:05", "value"],
			["Switch on to carry on", "secondary"],
		]);
		expect(stateOf(rows[0])).toBe("off");
	});

	it("gives the date of a switching off on an earlier day", () => {
		const status = {
			...PAUSED_BY_FOUNDER,
			paused: { by: "founder", at: new Date(2026, 9, 30, 9, 7).getTime() },
		};
		expect(rowsOf({ status })[1].text).toBe(
			"You switched it off at 2026-10-30 09:07",
		);
	});

	it("says a click starts a paused loop with no process", () => {
		const status = { ...PAUSED_BY_FOUNDER, running: false };
		expect(rowsOf({ status })[2].text).toBe(
			"Not running: switch on to start it",
		);
	});

	it("reads one word, off, for a loop never started, and offers no restart", () => {
		const rows = rowsOf({ status: NEVER_STARTED });
		expect(rows[0].text).toBe("Refill loop  [off]");
		expect(rows[1].text).toBe("off");
		expect(rows[2].text).toBe("Not running: start it from the command line");
	});

	it("reads off with its time for a loop stopped from the command line", () => {
		const rows = rowsOf({ status: STOPPED });
		expect(summary(rows).slice(0, 3)).toEqual([
			["Refill loop  [off]", "name"],
			["off", "value"],
			[
				"Stopped from the command line at 14:05 · click to restart",
				"secondary",
			],
		]);
	});

	it("names the detail of a stop the command line did not ask for", () => {
		const stop = { reason: "control-damaged", at: AT, detail: "bad JSON" };
		expect(rowsOf({ status: { ...STOPPED, stop } })[2].text).toBe(
			"Stopped at 14:05: bad JSON · click to restart",
		);
	});

	it("reads needs you for a crash, with its restart", () => {
		const rows = rowsOf({ status: CRASHED });
		expect(summary(rows).slice(0, 3)).toEqual([
			["Refill loop  [off]", "name"],
			["needs you", "needsYou"],
			["It died with no stop · click to restart", "value"],
		]);
		expect(stateOf(rows[0])).toBe("off");
	});

	it("reads needs you for a founder's pause whose process died", () => {
		const status = { ...PAUSED_BY_FOUNDER, running: false, crashed: true };
		expect(summary(rowsOf({ status })).slice(1, 3)).toEqual([
			["needs you", "needsYou"],
			["It died while switched off · click to restart", "value"],
		]);
	});

	it("calls an unreadable pause not the founder's", () => {
		const paused = { by: "an unreadable record", at: AT };
		const rows = rowsOf({ status: { ...RUNNING, paused } });
		expect(summary(rows)[1]).toEqual([
			"Switched off at 14:05 by an unreadable record",
			"value",
		]);
	});

	it("reads the stop, not a founder's pause, once stopped from the command line", () => {
		const status = { ...PAUSED_BY_FOUNDER, running: false, stop: STOPPED.stop };
		expect(summary(rowsOf({ status })).slice(1, 3)).toEqual([
			["off", "value"],
			[
				"Stopped from the command line at 14:05 · click to restart",
				"secondary",
			],
		]);
	});

	it("keeps the switch on through an allowance wait, naming the earliest reset", () => {
		const resets = new Date(2026, 10, 2, 18, 40).getTime();
		const status = { ...RUNNING, lastTick: buildPlanWaitTick(resets) };
		const rows = rowsOf({ status });
		expect(stateOf(rows[0])).toBe("on");
		expect(rows[2].text).toBe("Waiting: a plan resets at 18:40");
	});

	it("says an allowance wait's reset is unread rather than invent one", () => {
		const status = { ...RUNNING, lastTick: buildPlanWaitTick(null) };
		expect(rowsOf({ status })[2].text).toBe(
			"Waiting: a plan resets, its time unread",
		);
	});

	it("reads off, not on, once a stop is asked of a running loop", () => {
		const rows = rowsOf({ status: STOPPING });
		expect(stateOf(rows[0])).toBe("off");
		expect(rows[1].text).toBe("off");
		expect(rows[2].text).toBe("Stopping: sessions running finish");
	});

	it("claims neither word while the status is unread", () => {
		expect(stateOf(rowsOf({})[0])).toBe("unknown");
		const rows = rowsOf({ readError: "status --json: bad" });
		expect(stateOf(rows[0])).toBe("unknown");
		expect(rows[1].text).toBe("Status unreadable");
		expect(rows[2].text).toBe("status --json: bad");
	});

	it("draws no plan rows where no status or seat says what to draw", () => {
		for (const c of [
			{},
			{ readError: "x" },
			{ status: { ...RUNNING, seats: { readings: [], next: null } } },
		])
			expect(rowsOf(c)[BURN_INDEX - PLAN_ROWS].text).toMatch(/^Burn mode/);
	});

	it("keeps every control where it is through every loop state, given the same seats and keys", () => {
		const buildWithKey = (status: object) => ({
			...status,
			seats: FULL_SEATS,
			overflow: [buildKey()],
		});
		const cases = [
			{ status: RUNNING },
			{ status: { ...RUNNING, lastTick: null } },
			{ status: CRASHED },
			{ status: NEVER_STARTED },
			{ status: PAUSED_BY_FOUNDER },
			{ status: { ...PAUSED_BY_FOUNDER, running: false } },
			{ status: STOPPED },
			{ status: STOPPING },
			{
				status: RUNNING,
				...buildPressing("loop", { on: false, landed: true }),
			},
			{
				status: PAUSED_BY_FOUNDER,
				...buildPressing("loop", { on: true, landed: false }),
			},
			{ status: RUNNING, ...buildNoted("loop", buildNote("refused")) },
		];
		for (const c of cases)
			expect(rowsOf(c)[BURN_INDEX].text).toMatch(/^Burn mode/);
		for (const c of cases)
			expect(
				rowsOf({ ...c, status: buildWithKey(c.status) })[
					BURN_INDEX + CREDIT_ROWS + RESET_ROWS
				].text,
			).toMatch(/^Burn mode/);
	});
});

describe("the plan and credit rows", () => {
	const Launching = {
		...RUNNING,
		lastTick: { at: AT, summary: "launched 2", idle: null, paused: false },
	};
	const usage = (status: object) => {
		const rows = rowsOf({ status });
		const from = rows.findIndex((r: Row) => r.text === "Weekly plan usage");
		const to = rows.findIndex((r: Row) => r.text.startsWith("Away"));
		return summary(rows)
			.slice(from, to)
			.filter(([text]: string[]) => text !== "");
	};
	const PlansRoom = [
		["Weekly plan usage", "secondary"],
		["  claude3  47% used (61m ago)", "secondary"],
		["  claude2  80% used (61m ago)", "secondary"],
	];
	const PlansFull = [
		["Weekly plan usage", "secondary"],
		["  claude3  100% used (61m ago)", "secondary"],
		["    resets 20:00", "secondary"],
		["  claude2  100% used (61m ago)", "secondary"],
		["    resets 20:00", "secondary"],
	];
	const keyRows = (status: object) =>
		usage(status).slice(PlansRoom.length + 1, -1);

	it("shows only the plans with no key declared, whatever they read", () => {
		expect(usage(RUNNING)).toEqual(PlansRoom);
		expect(usage({ ...RUNNING, seats: FULL_SEATS })).toEqual(PlansFull);
	});

	it("gives each key's estimate in grey and says it is not spending, with plans with room", () => {
		expect(usage({ ...RUNNING, overflow: [buildKey()] })).toEqual([
			...PlansRoom,
			["API credits left", "secondary"],
			["  claude2  ~$258 of $400", "secondary"],
			["  Not spending: plans have room", "secondary"],
		]);
	});

	it("gives the keys in white and says it is spending, with launches on a key", () => {
		const overflow = [
			buildKey(),
			buildKey({ seat: "~/.claude3", headroomUsd: 100, grantUsd: 200 }),
		];
		expect(usage({ ...Launching, seats: ON_KEY_SEATS, overflow })).toEqual([
			...PlansFull,
			["API credits left", "value"],
			["  claude3  ~$100 of $200", "value"],
			["  claude2  ~$258 of $400", "value"],
			["  Spending now: plans are full", "value"],
		]);
	});

	it("lists the keys in the plan rows' order, a key with no plan row last", () => {
		const overflow = [
			buildKey({ seat: "~/.other" }),
			buildKey({ seat: "~/.claude2" }),
			buildKey({ seat: "~/.claude3" }),
		];
		const names = keyRows({ ...RUNNING, overflow }).map(
			([text]: string[]) => text.split("  ")[1],
		);
		expect(names).toEqual(["claude3", "claude2", "other"]);
	});

	it("reads a refused key as $0 with no ~, whatever the ledger leaves", () => {
		const overflow = [
			buildKey({ seat: "~/.claude3", headroomUsd: 100.36, grantUsd: 200 }),
			buildKey({
				exhausted: true,
				noLaunchLeft: true,
				headroomUsd: 26,
				grantUsd: 200,
			}),
		];
		expect(keyRows({ ...RUNNING, overflow })).toEqual([
			["  claude3  ~$100 of $200", "secondary"],
			["  claude2  $0 of $200", "secondary"],
		]);
	});

	it("draws a refused key in white with the rest, while spending", () => {
		const overflow = [
			buildKey({ seat: "~/.claude3", running: 1 }),
			buildKey({ exhausted: true, noLaunchLeft: true, grantUsd: 200 }),
		];
		expect(keyRows({ ...RUNNING, overflow })).toEqual([
			["  claude3  ~$258 of $400", "value"],
			["  claude2  $0 of $200", "value"],
		]);
	});

	it("drops the ~ and shows the reading's age while a Console reading is held", () => {
		const overflow = [
			buildKey({
				headroomUsd: 170.02,
				grantUsd: 200,
				creditReadAt: LATER - 3 * 3600 * 1000,
			}),
		];
		expect(keyRows({ ...RUNNING, overflow })).toEqual([
			["  claude2  $170 of $200 (3h ago)", "secondary"],
		]);
	});

	it("keeps each row of the block on one line in the width the split asks for (#4104)", () => {
		const overflow = [
			buildKey({
				seat: "~/.claude3",
				headroomUsd: 170,
				grantUsd: 200,
				creditReadAt: LATER - 12 * 3600 * 1000,
			}),
			buildKey({ exhausted: true, noLaunchLeft: true, grantUsd: 200 }),
		];
		const texts = textsInSplit({ ...RUNNING, overflow });
		const at = texts.indexOf("API credits left");
		expect(texts.slice(at, at + 4)).toEqual([
			"API credits left",
			"  claude3  $170 of $200 (12h ago)",
			"  claude2  $0 of $200",
			"  Not spending: plans have room",
		]);
	});

	it("shows a refused key's $0 with its reading's age", () => {
		const overflow = [
			buildKey({
				exhausted: true,
				noLaunchLeft: true,
				creditReadAt: LATER - 2 * 86_400 * 1000,
			}),
		];
		expect(keyRows({ ...RUNNING, overflow })).toEqual([
			["  claude2  $0 of $400 (2d ago)", "secondary"],
		]);
	});

	it("says why the reading is old, and when it was last tried, where the last Console read failed; paired with 'drops the ~ and shows the reading's age while a Console reading is held' (#6121)", () => {
		const overflow = [
			buildKey({
				headroomUsd: 18,
				grantUsd: 200,
				creditReadAt: LATER - 27 * 86_400 * 1000,
				creditReadFailure:
					"the Chrome extension did not connect to the seat's Chrome profile",
				creditReadTriedAt: LATER - 86_400 * 1000,
			}),
		];
		expect(keyRows({ ...RUNNING, overflow })).toEqual([
			["  claude2  $18 of $200 (27d ago)", "secondary"],
			[
				"    Console read failed 24h ago: the Chrome extension did not connect to the seat's Chrome profile",
				"secondary",
			],
		]);
	});

	it("names a reading whose every credit has expired rather than $0 of $0; paired with 'shows a refused key's $0 with its reading's age' (#6121)", () => {
		const overflow = [
			buildKey({
				exhausted: true,
				noLaunchLeft: true,
				headroomUsd: -152,
				grantUsd: 0,
				creditsExpired: true,
				creditReadAt: LATER - 27 * 86_400 * 1000,
			}),
		];
		expect(keyRows({ ...RUNNING, overflow })).toEqual([
			["  claude2  expired (27d ago)", "secondary"],
		]);
	});

	it("shows a reading that found no credit at all as $0 of $0, not expired (#6121)", () => {
		const overflow = [
			buildKey({
				headroomUsd: 0,
				grantUsd: 0,
				creditReadAt: LATER - 86_400 * 1000,
			}),
		];
		expect(keyRows({ ...RUNNING, overflow })).toEqual([
			["  claude2  $0 of $0 (24h ago)", "secondary"],
		]);
	});

	it("keeps the ~ on a key the ledger alone calls spent", () => {
		const overflow = [buildKey({ noLaunchLeft: true, headroomUsd: 3 })];
		expect(keyRows({ ...RUNNING, overflow })).toEqual([
			["  claude2  ~$3 of $400", "secondary"],
		]);
	});

	it("says why on one row where the seat file refuses, naming no key", () => {
		const overflow = [{ seat: null, why: "it refuses: line 3" }];
		expect(keyRows({ ...RUNNING, overflow })).toEqual([
			["  the seat file  unread: it refuses: line 3", "secondary"],
		]);
	});

	it("says all used up once every plan and key is spent, the switch staying on", () => {
		const status = {
			...RUNNING,
			seats: FULL_SEATS,
			overflow: [
				buildKey({
					seat: "~/.claude3",
					exhausted: true,
					noLaunchLeft: true,
					grantUsd: 200,
				}),
				buildKey({ noLaunchLeft: true, headroomUsd: 3 }),
			],
			lastTick: buildPlanWaitTick(AT),
		};
		expect(usage(status)).toEqual([
			...PlansFull,
			["API credits left", "secondary"],
			["  claude3  $0 of $200", "secondary"],
			["  claude2  ~$3 of $400", "secondary"],
			["Plans and API credits all used up", "value"],
		]);
		expect(stateOf(rowsOf({ status })[0])).toBe("on");
	});

	it("keeps the heading while a plan has room, every key being spent", () => {
		const overflow = [buildKey({ exhausted: true, noLaunchLeft: true })];
		expect(usage({ ...RUNNING, overflow }).slice(3)).toEqual([
			["API credits left", "secondary"],
			["  claude2  $0 of $400", "secondary"],
			["  Not spending: plans have room", "secondary"],
		]);
	});

	it("gives the unread key's reason on its row, never used up, with none live", () => {
		const overflow = [
			buildKey({ noLaunchLeft: true, exhausted: true }),
			{ seat: "~/.claude3", why: "no table" },
		];
		expect(usage({ ...RUNNING, seats: FULL_SEATS, overflow })).toEqual([
			...PlansFull,
			["API credits left", "secondary"],
			["  claude3  unread: no table", "secondary"],
			["  claude2  $0 of $400", "secondary"],
			["  Spending unknown", "secondary"],
		]);
	});

	it("leaves the other key's figure showing with one unread, in white while spending", () => {
		const overflow = [buildKey(), { seat: "~/.claude3", why: "no table" }];
		expect(usage({ ...Launching, seats: ON_KEY_SEATS, overflow })).toEqual([
			...PlansFull,
			["API credits left", "value"],
			["  claude3  unread: no table", "secondary"],
			["  claude2  ~$258 of $400", "value"],
			["  Spending now: plans are full", "value"],
		]);
	});

	it("shows a key reserved past its grant as nothing left, never less", () => {
		const overflow = [buildKey({ headroomUsd: -11 })];
		expect(keyRows({ ...RUNNING, overflow })).toEqual([
			["  claude2  ~$0 of $400", "secondary"],
		]);
	});

	it("says not spending on full plans where the loop launches nothing", () => {
		const seats = ON_KEY_SEATS;
		for (const status of [PAUSED_BY_FOUNDER, STOPPED, STOPPING])
			expect(
				usage({ ...status, seats, overflow: [buildKey()] }).at(-1),
			).toEqual(["  Not spending: the loop is off", "secondary"]);
	});

	it("never says not spending over a key it cannot read, plans with room or not", () => {
		const overflow = [buildKey(), { seat: "~/.claude3", why: "no table" }];
		expect(usage({ ...RUNNING, overflow }).slice(-3)).toEqual([
			["  claude3  unread: no table", "secondary"],
			["  claude2  ~$258 of $400", "secondary"],
			["  Spending unknown", "secondary"],
		]);
	});

	it("says not spending on a key the picker takes where the last tick idled", () => {
		const status = { ...RUNNING, seats: ON_KEY_SEATS, overflow: [buildKey()] };
		expect(status.lastTick.idle).toEqual({
			reason: "nothing launchable",
			detail: "",
		});
		expect(usage(status).slice(PlansFull.length)).toEqual([
			["API credits left", "secondary"],
			["  claude2  ~$258 of $400", "secondary"],
			["  Not spending: nothing launching", "secondary"],
		]);
	});

	it("gives a key with nothing yet spent as its whole grant, a plan with room", () => {
		const overflow = [
			buildOverflowStatus(buildOverflowSeat(`${process.env.HOME}/.claude2`), {
				fit: 10,
				headroomUsd: 200,
				settledUsd: 0,
				reservedUsd: 0,
				creditUsd: 200,
				grantUsd: 200,
				readAt: null,
				expiresOn: null,
				creditsExpired: false,
				readFailure: null,
				lastAttemptAt: null,
				runningReadAt: null,
				qUsd: 5,
				running: 0,
				cycleStart: AT,
				nextCycleStart: LATER,
				exhausted: false,
				freeAgain: "2026-12-01",
			}),
		];
		expect(usage({ ...RUNNING, overflow }).slice(3)).toEqual([
			["API credits left", "secondary"],
			["  claude2  ~$200 of $200", "secondary"],
			["  Not spending: plans have room", "secondary"],
		]);
	});

	it("says not spending while no plan can launch and one is not week-full", () => {
		const seats = { ...buildPlanSeats(80), next: null };
		expect(
			usage({ ...RUNNING, seats, overflow: [buildKey()] }).at(-1)?.[0],
		).toBe("  Not spending: waiting on a plan");
	});

	it("says spending while a session runs on a key, the picker back on a plan", () => {
		expect(
			usage({ ...RUNNING, overflow: [buildKey({ running: 2 })] }).slice(3),
		).toEqual([
			["API credits left", "value"],
			["  claude2  ~$258 of $400", "value"],
			["  Spending now: 2 on credits", "value"],
		]);
	});

	it("ages a running count read off a listing older than one poll (#4175)", () => {
		const spend = (ageMs: number) =>
			usage({
				...RUNNING,
				overflow: [buildKey({ running: 2, runningReadAt: LATER - ageMs })],
			}).at(-1)?.[0];
		expect(spend(45_000)).toBe("  Spending now: 2 on credits (45s ago)");
		expect(spend(2000)).toBe("  Spending now: 2 on credits");
	});

	it("ages a not-spending verdict off an old listing (#4175)", () => {
		const seats = { ...buildPlanSeats(80), next: null };
		expect(
			usage({
				...RUNNING,
				seats,
				overflow: [buildKey({ runningReadAt: LATER - 100_000 })],
			}).at(-1)?.[0],
		).toBe("  Not spending: waiting on a plan (1m ago)");
	});

	describe("a plan's figure (#4059)", () => {
		const buildReading = (
			week: number | null,
			percent: number | null,
			at: string | null,
		) => ({
			...buildSeatRead("~/.claude2", week),
			weekRead: { percent, at },
		});
		const ago = (ms: number) => new Date(LATER - ms).toISOString();
		const buildHolding = (reading: object) => ({
			...RUNNING,
			seats: { readings: [reading], next: null },
		});
		const shown = (reading: object) => usage(buildHolding(reading))[1][0];
		const shownInSplit = (reading: object) =>
			textsInSplit(buildHolding(reading));

		it.each([
			["just read", buildReading(74, 74, ago(0)), "74% used (0m ago)"],
			[
				"minutes old",
				buildReading(null, 74, ago(300_000)),
				"74% used (5m ago)",
			],
			[
				"days old",
				buildReading(null, 100, ago(5 * 86_400_000)),
				"100% used (5d ago)",
			],
		])("gives a reading %s its figure and age", (_age, reading, figure) => {
			expect(shown(reading)).toBe(`  claude2  ${figure}`);
		});

		it.each([
			["open", { percent: 100, at: null }, "  claude2  100% used (age ?)"],
			[
				"reset",
				{ percent: 0, at: null, rolled: true },
				"  claude2  0% (reset, age ?)",
			],
		])(
			"says the age is unknown on an %s week with no read time, on one line in the width the split asks for (#4124)",
			(_week, weekRead, row) => {
				const reading = { ...buildSeatRead("~/.claude2", null), weekRead };
				expect(shownInSplit(reading)).toContain(row);
			},
		);

		it.each([
			["days", 6, "  claude2  0% (reset, read 6d)"],
			["tens of days", 45, "  claude2  0% (reset, read 45d)"],
			["hundreds of days", 365, "  claude2  0% (reset, read 365d)"],
		])(
			"shows a week reset %s after its read as 0, on one line in the width the split asks for (#4106)",
			(_age, days, row) => {
				const reading = {
					...buildSeatRead("~/.claude2", null),
					weekRead: { percent: 0, at: ago(days * 86_400_000), rolled: true },
				};
				expect(shownInSplit(reading)).toContain(row);
			},
		);

		it("reads a seat with no reading as unread", () => {
			expect(shown(buildReading(null, null, null))).toBe("  claude2  unread");
		});

		it("says a plan is logged out, in place of unread or under its last figure (#8551)", () => {
			const rowsFor = (reading: object) =>
				textsInSplit(buildHolding({ ...reading, loggedOut: true })).filter(
					(t) => t.startsWith("  "),
				);
			const unread = rowsFor(buildReading(null, null, null));
			expect(unread).toContain("  claude2  logged out");
			expect(unread).not.toContain("    logged out");
			const read = rowsFor(buildReading(null, 74, ago(300_000)));
			const i = read.indexOf("  claude2  74% used (5m ago)");
			expect(i).not.toBe(-1);
			expect(read[i + 1]).toBe("    logged out");
		});

		it("shows the picker's 0 for a week the account does not report (#3758)", () => {
			expect(shown(buildReading(0, null, null))).toBe("  claude2  0% used");
		});

		describe("a full plan's week reset (#7113)", () => {
			const buildFull = (weekResets: number | null, weekFull = true) =>
				buildSeatsView({
					seats: [
						buildPickerReading({
							week: 100,
							weekFull,
							weekResets,
							weekReadAt: LATER - 4 * 86_400_000,
						}),
					],
					overflow: [],
					launchSeat: null,
					ceilings: { week: 100, session: 100 },
				}).readings[0];
			const rowsFor = (reading: object) =>
				textsInSplit(buildHolding(reading)).filter((t) => t.startsWith("  "));

			it.each([
				["today", new Date(2026, 10, 2, 20, 0).getTime(), "    resets 20:00"],
				[
					"on a later day",
					new Date(2026, 10, 6, 12, 0).getTime(),
					"    resets 2026-11-06 12:00",
				],
				["at a time unread", null, "    resets time unread"],
			])(
				"says under a full week's row that it resets %s, in the width the split asks for",
				(_day, at, row) => {
					const rows = rowsFor(buildFull(at));
					const i = rows.indexOf("  claude2  100% used (4d ago)");
					expect(i).not.toBe(-1);
					expect(rows[i + 1]).toBe(row);
				},
			);

			it("adds no reset row for a week with room", () => {
				const reading = buildFull(
					new Date(2026, 10, 6, 12, 0).getTime(),
					false,
				);
				expect(rowsFor(reading).some((t) => t.includes("resets"))).toBe(false);
			});
		});
	});

	it("draws no plan heading with no seat read", () => {
		const rows = rowsOf({
			status: { ...RUNNING, seats: { readings: [], next: null } },
		});
		expect(rows.map(textOf)).not.toContain("Weekly plan usage");
	});

	it("stays below the loop's lines through a pending press", () => {
		const rows = rowsOf({
			status: RUNNING,
			...buildPressing("loop", { on: false, landed: false }),
		});
		expect(rows[4].text).toMatch(/^Launch on/);
		expect(rows[5].text).toBe("Weekly plan usage");
	});

	it("agrees with the picker's reading of the same status", () => {
		const dir = `${process.env.HOME}/.claude3`;
		const declared: SeatList = {
			errors: [],
			seats: [
				{ dir, kind: "overflow", keyVar: "K", grantUsd: 200, cycleDay: 1 },
			],
		};
		const buildBudget = (settledUsd: number, fit: number) => ({
			fit,
			headroomUsd: 200 - settledUsd,
			settledUsd,
			reservedUsd: 0,
			creditUsd: 200,
			grantUsd: 200,
			readAt: null,
			expiresOn: null,
			creditsExpired: false,
			readFailure: null,
			lastAttemptAt: null,
			runningReadAt: null,
			qUsd: 5,
			running: 0,
			cycleStart: AT,
			nextCycleStart: LATER,
			exhausted: false,
			freeAgain: "2026-12-01",
		});
		const buildStatusFor = (
			seat: ReturnType<typeof buildPickerReading>,
			b: ReturnType<typeof buildBudget>,
			tick: object = Launching,
		) => ({
			...tick,
			seats: buildSeatsView({
				seats: [seat],
				overflow: overflowReadings(declared, [seat], () => b),
				launchSeat: null,
				ceilings: { week: 100, session: 100 },
			}),
			overflow: [buildOverflowStatus(buildOverflowSeat(dir), b)],
		});
		const lastRow = (status: object) => usage(status).at(-1)?.[0];
		const full = buildPickerReading({ week: 100, weekFull: true });
		const onKey = buildStatusFor(full, buildBudget(150, 10));
		expect(onKey.seats.next?.seat).toBe(onKey.overflow[0].seat);
		expect(lastRow(onKey)).toBe("  Spending now: plans are full");
		const onPlan = buildStatusFor(
			buildPickerReading({ week: 40, weekFull: false }),
			buildBudget(150, 10),
		);
		expect(onPlan.seats.next?.seat).not.toBe(onPlan.overflow[0].seat);
		expect(lastRow(onPlan)).toBe("  Not spending: plans have room");
		const idled = buildStatusFor(full, buildBudget(150, 10), RUNNING);
		expect(idled.seats.next?.seat).toBe(idled.overflow[0].seat);
		expect(lastRow(idled)).toBe("  Not spending: nothing launching");
		const spent = buildStatusFor(full, buildBudget(198, 0));
		expect(spent.seats.next).toBeNull();
		expect(lastRow(spent)).toBe("Plans and API credits all used up");
	});
});

describe("yellow", () => {
	const yellow = "38;2;255;215;0m";
	const framed = (status: object) => buildFrame(rowsOf({ status }), 120, 40);

	it("draws only the words needs you", () => {
		for (const status of [CRASHED]) {
			const after = framed(status).split(yellow);
			expect(after).toHaveLength(2);
			expect(after[1].startsWith("needs you")).toBe(true);
		}
	});

	it("appears in no other state", () => {
		for (const status of [
			RUNNING,
			STOPPED,
			NEVER_STARTED,
			STOPPING,
			PAUSED_BY_FOUNDER,
			{
				...RUNNING,
				seats: FULL_SEATS,
				overflow: [buildKey({ noLaunchLeft: true })],
			},
			{ ...RUNNING, lastTick: buildPlanWaitTick(AT) },
		])
			expect(framed(status)).not.toContain(yellow);
	});
});

describe("the panel's colours", () => {
	const frame = buildFrame(rowsOf({ status: RUNNING }), 80, 40);

	it("draws names bold white, live values white, secondary text #949494", () => {
		expect(frame).toContain(`${ESC}[1m${ESC}[38;2;242;242;242mRefill loop`);
		expect(frame).toContain(`${ESC}[38;2;242;242;242m${LOOP_COUNT}`);
		expect(frame).toContain(`${ESC}[38;2;148;148;148m${WAITING_ROW}`);
	});

	it("uses no blue in any colour it draws", () => {
		const all = frame + buildFrame(rowsOf({ status: CRASHED }), 80, 40);
		for (const [, r, g, b] of all.matchAll(/38;2;(\d+);(\d+);(\d+)m/g))
			expect(Number(b)).toBeLessThanOrEqual(Math.max(Number(r), Number(g)));
	});
});

describe("the panel's frame", () => {
	const buildTickOf = (reason: string) => ({
		...RUNNING,
		lastTick: {
			at: AT,
			summary: "",
			idle: { reason, detail: "" },
			paused: false,
		},
	});

	it("wraps a long row whole at its word boundaries", () => {
		const status = buildTickOf("a reason far longer than one row of this pane");
		const frame = buildFrame(rowsAt(buildView({ status }), LATER, 31), 31, 40);
		for (const line of ["a reason far longer than", "one row of this pane"])
			expect(frame).toContain(`${line}${ESC}`);
		expect(frame).not.toContain("…");
	});

	it("breaks a word longer than a row where the row ends", () => {
		const rows = rowsAt(
			buildView({ status: buildTickOf(`a ${"x".repeat(30)}`) }),
			LATER,
			24,
		);
		expect(rows.map(textOf)).toEqual(
			expect.arrayContaining(["a", "x".repeat(20), "x".repeat(10)]),
		);
	});

	it("draws a row of nothing but spaces longer than a line", () => {
		const unread = { status: null, readError: " ".repeat(40) };
		expect(rowsAt(buildView(unread), LATER, 24)[2].text.trim()).toBe("");
	});

	it("keeps a wrapped row's indent", () => {
		const rows = rowsAt(buildView({ status: RUNNING }), LATER, 20);
		const at = rows.findIndex((r: Row) => r.text === "  claude3  47%");
		expect(rows[at + 1].text).toBe("  used (61m ago)");
	});

	it("leaves a row holding an image on its one line, cut", () => {
		const repos = [
			{ name: "n".repeat(40), root: "/h/n", ticked: true, disabled: null },
		];
		const rows = rowsAt(
			buildView({ status: { ...RUNNING, repos } }),
			LATER,
			24,
		);
		expect(rows.filter((r: Row) => r.text.includes("nnn"))).toHaveLength(1);
		expect(buildFrame(rows, 24, 80)).toContain("n…");
	});

	it("erases below its last row, so a report gone from the rows goes from the screen", () => {
		const frame = buildFrame(rowsOf({ status: RUNNING }), 80, 40);
		expect(frame.endsWith(`${ESC}[J`)).toBe(true);
	});

	it("draws no control character a command printed", () => {
		const refusal = buildNoted("loop", buildNote(`bad${ESC}[31m\nthing`));
		const frame = buildFrame(rowsOf({ status: RUNNING, ...refusal }), 80, 40);
		expect(frame).toContain("bad [31m thing");
	});
});

describe("the press record", () => {
	it.each<["loop" | "away", string, number]>([
		["loop", "set --pause --json", SWITCH_ROW],
		["away", "set --away --json", AWAY_ROW],
	])("holds the %s press's mark, then its note", async (control, argv, row) => {
		const { held, release } = heldUntil();
		const runSet = async (asked: string[]) => {
			if (asked.join(" ") !== argv)
				return { code: 0, stdout: JSON.stringify(RUNNING), stderr: "" };
			await held;
			return {
				code: 1,
				stdout: buildRefusedStdout("refused", "do this"),
				stderr: "",
			};
		};
		const panel = panelOver(runSet);
		await panel.refreshStatus();
		const done = panel.click(buildCell(row));
		expect(panel.view.presses[control].pending).toMatchObject({
			landed: false,
		});
		release();
		await done;
		expect(panel.view.presses[control]).toMatchObject({
			pending: null,
			note: { reason: "refused", remedy: "do this", box: null },
		});
	});
});

describe("a status read", () => {
	it("reads a status --json missing its repos list as a read error", async () => {
		const { repos: _repos, ...noRepos } = RUNNING;
		const { run } = runnerOf({ "status --json": showing(noRepos) });
		const panel = panelOver(run);
		await panel.refreshStatus();
		expect(panel.view.status).toBeNull();
		expect(panel.view.readError).toBe("status --json is no refill status");
	});
});

describe("a click on the switch", () => {
	it("pauses a running loop through `set --pause`", async () => {
		const { calls, run } = runnerOf({
			"set --pause --json": () => ({}),
			"status --json": showing(RUNNING),
		});
		const panel = panelOver(run);
		await panel.refreshStatus();
		await panel.click(buildCell(SWITCH_ROW));
		expect(calls[1]).toEqual(["set", "--pause", "--json"]);
	});

	it("resumes a paused loop through `set --resume`", async () => {
		const { calls, run } = runnerOf({
			"set --resume --json": () => ({}),
			"status --json": showing(PAUSED_BY_FOUNDER),
		});
		const panel = panelOver(run);
		await panel.refreshStatus();
		await panel.click(buildCell(SWITCH_ROW));
		expect(calls[1]).toEqual(["set", "--resume", "--json"]);
	});

	it.each([
		["crashed", CRASHED],
		["stopped", STOPPED],
		[
			"paused, its process dead",
			{ ...PAUSED_BY_FOUNDER, running: false, crashed: true },
		],
	])("restarts a %s loop through `set --resume`", async (_name, status) => {
		const { calls, run } = runnerOf({
			"status --json": showing(status),
			"set --resume --json": () => ({}),
		});
		const panel = panelOver(run);
		await panel.refreshStatus();
		await panel.click(buildCell(SWITCH_ROW));
		expect(calls).toContainEqual(["set", "--resume", "--json"]);
	});

	it.each([
		["crashed", CRASHED, 3],
		["stopped", STOPPED, 3],
		["never started", NEVER_STARTED, 1],
	])(
		"takes a click on a %s loop's words as on the switch",
		async (_name, status, callCount) => {
			const { calls, run } = runnerOf({
				"status --json": showing(status),
				"set --resume --json": () => ({}),
			});
			const panel = panelOver(run);
			await panel.refreshStatus();
			await panel.click(buildCell(SWITCH_ROW + 2));
			expect(calls).toHaveLength(callCount);
		},
	);

	it("holds the word until a read shows the restarted process", async () => {
		let status: object = CRASHED;
		const { run } = runnerOf({
			"status --json": () => ({ stdout: JSON.stringify(status) }),
			"set --resume --json": () => ({}),
		});
		const panel = panelOver(run);
		await panel.refreshStatus();
		await panel.click(buildCell(SWITCH_ROW));
		expect(panel.view.presses.loop.pending?.on).toBe(true);
		status = RUNNING;
		await panel.refreshStatus();
		expect(panel.view.presses.loop.pending).toBeNull();
	});

	it("gives the row back where the restarted process never shows", async () => {
		const { run } = runnerOf({
			"status --json": showing(CRASHED),
			"set --resume --json": () => ({}),
		});
		let at = AT;
		const panel = createPanel({
			run,
			runBurn: run,
			now: () => at,
			resolveTopic: noTopic,
			returnFocus: focusMoved,
			height: () => TALL,
			columns: () => WIDE,
			onChange: noop,
		});
		await panel.refreshStatus();
		await panel.click(buildCell(SWITCH_ROW));
		at += 29_000;
		await panel.refreshStatus();
		expect(panel.view.presses.loop.pending?.on).toBe(true);
		at += 1000;
		await panel.refreshStatus();
		expect(panel.view.presses.loop.pending).toBeNull();
		expect(rowsAt(panel.view, at, WIDE)[1].text).toBe("needs you");
	});

	it.each([
		["never started", NEVER_STARTED],
		["stopping", STOPPING],
	])("writes nothing for a press on a loop %s", async (_name, status) => {
		const { calls, run } = runnerOf({ "status --json": showing(status) });
		const panel = panelOver(run);
		await panel.refreshStatus();
		await panel.click(buildCell(SWITCH_ROW));
		expect(calls).toEqual([["status", "--json"]]);
	});

	it("has no argv on any row that stops the process", async () => {
		const asked: string[][] = [];
		for (const status of [RUNNING, CRASHED, STOPPED, STOPPING]) {
			const { calls, run } = runnerOf({
				"status --json": showing(status),
				"set --pause --json": () => ({}),
				"set --resume --json": () => ({}),
				"set --away --json": () => ({}),
				"set --launch-on ~/.claude2 --json": () => ({}),
				on: () => ({}),
				off: () => ({}),
			});
			const panel = panelOver(run);
			await panel.refreshStatus();
			const rows = rowsAt(panel.view, AT, WIDE).length;
			for (let row = SWITCH_ROW; row < SWITCH_ROW + rows; row++)
				await panel.click(buildCell(row));
			asked.push(...calls);
		}
		expect(asked.flat()).not.toContain("stop");
	});

	it("runs nothing before a read, or off the switch row", async () => {
		const { calls, run } = runnerOf({ "status --json": showing(RUNNING) });
		const panel = panelOver(run);
		await panel.click(buildCell(SWITCH_ROW));
		expect(calls).toEqual([]);
		await panel.refreshStatus();
		await panel.click(buildCell(SWITCH_ROW + 2));
		expect(calls).toHaveLength(1);
	});

	it("shows the word before the command returns, and takes a second click as nothing", async () => {
		const { held, release } = heldUntil();
		const sets: string[][] = [];
		const run = async (argv: string[]) => {
			if (argv[0] === "set") {
				sets.push(argv);
				await held;
			}
			return { code: 0, stdout: JSON.stringify(RUNNING), stderr: "" };
		};
		const panel = panelOver(run);
		await panel.refreshStatus();
		const clicked = panel.click(buildCell(SWITCH_ROW));
		expect(rowsAt(panel.view, LATER, WIDE)[1].text).toBe("turning off…");
		await panel.click(buildCell(SWITCH_ROW));
		expect(sets).toHaveLength(1);
		release();
		await clicked;
	});
});

describe("the status reads", () => {
	it("never overlap: one asked for during another runs after it", async () => {
		const { held, release } = heldUntil();
		let live = 0;
		let most = 0;
		let reads = 0;
		const run = async () => {
			live += 1;
			reads += 1;
			most = Math.max(most, live);
			if (reads === 1) await held;
			live -= 1;
			return { code: 0, stdout: JSON.stringify(RUNNING), stderr: "" };
		};
		const panel = panelOver(run);
		const first = panel.refreshStatus();
		await panel.refreshStatus();
		expect(reads).toBe(1);
		release();
		await first;
		expect(reads).toBe(2);
		expect(most).toBe(1);
	});
});

describe("the pending word", () => {
	async function pressed(
		before: object,
		after: object,
		press = "set --pause --json",
	) {
		let status = before;
		const { run } = runnerOf({
			[press]: () => {
				status = after;
				return {};
			},
			"status --json": () => ({ stdout: JSON.stringify(status) }),
		});
		const panel = panelOver(run);
		await panel.refreshStatus();
		await panel.click(buildCell(SWITCH_ROW));
		return {
			panel,
			show: async (next: object) => {
				status = next;
				await panel.refreshStatus();
			},
		};
	}

	it("stays on a read showing the pause while the running tick finishes", async () => {
		const { panel } = await pressed(RUNNING, PAUSED_MID_TICK);
		expect(panel.view.presses.loop.pending).not.toBeNull();
		expect(rowsAt(panel.view, LATER, WIDE)[2].text).toBe(
			"Turning off when this check ends",
		);
	});

	it("clears once a tick has started since the pause", async () => {
		const { panel, show } = await pressed(RUNNING, PAUSED_MID_TICK);
		await show({ ...PAUSED_MID_TICK, lastTick: PAUSED_TICK });
		expect(panel.view.presses.loop.pending).toBeNull();
		expect(rowsAt(panel.view, LATER, WIDE)[1].text).toBe(
			"You switched it off at 14:06",
		);
	});

	it("clears at once where no process runs to take the pause", async () => {
		const { panel } = await pressed(RUNNING, {
			...PAUSED_MID_TICK,
			running: false,
		});
		expect(panel.view.presses.loop.pending).toBeNull();
	});

	it("clears on a read showing a resume", async () => {
		const { panel } = await pressed(
			PAUSED_BY_FOUNDER,
			{ ...RUNNING, lastTick: PAUSED_TICK },
			"set --resume --json",
		);
		expect(panel.view.presses.loop.pending).toBeNull();
		const rows = rowsAt(panel.view, LATER, WIDE);
		expect(stateOf(rows[0])).toBe("on");
		expect(rows[2].text).toBe("");
	});

	it("does not clear on a read begun before the command returned, even one showing no process", async () => {
		const { held, release } = heldUntil();
		let status: object = RUNNING;
		const run = async (argv: string[]) => {
			if (argv[0] === "set") await held;
			return { code: 0, stdout: JSON.stringify(status), stderr: "" };
		};
		const panel = panelOver(run);
		await panel.refreshStatus();
		const clicked = panel.click(buildCell(SWITCH_ROW));
		status = STOPPED;
		await panel.refreshStatus();
		expect(panel.view.presses.loop.pending).not.toBeNull();
		release();
		await clicked;
		expect(panel.view.presses.loop.pending).toBeNull();
	});

	it("clears where another writer has since reversed the press", async () => {
		const { panel } = await pressed(RUNNING, RUNNING);
		expect(panel.view.presses.loop.pending).toBeNull();
	});

	it("clears on the command's refusal and shows it, then gives line 2 back", async () => {
		const { run } = runnerOf({
			"set --pause --json": () => ({
				code: 1,
				stdout: buildRefusedStdout(
					"the control is damaged",
					"`start` rewrites it",
				),
			}),
			"status --json": showing(RUNNING),
		});
		const panel = panelOver(run);
		await panel.refreshStatus();
		await panel.click(buildCell(SWITCH_ROW));
		expect(panel.view.presses.loop.pending).toBeNull();
		const rows = rowsAt(panel.view, AT + 1, WIDE);
		expect(stateOf(rows[0])).toBe("on");
		expect(rows[2].text).toBe("the control is damaged; `start` rewrites it");
		expect(rowsAt(panel.view, LATER, WIDE)[2].text).toBe(WAITING_ROW);
	});

	it("survives an unreadable status, and claims nothing during it", async () => {
		const { panel, show } = await pressed(RUNNING, PAUSED_MID_TICK);
		await show({ nonsense: true });
		expect(panel.view.presses.loop.pending).not.toBeNull();
		expect(panel.view.status).toBeNull();
	});
});

describe("the Burn mode switch", () => {
	const Plan = ".claude2/settings.json";
	const NoRestart =
		"The dispatch routing applies from the next Agent call; no session needs a restart.";
	const Stuck = {
		code: 1,
		stdout: `burn mode: off\n  ${Plan} claude-opus-5-5 effort=high\n`,
		stderr:
			"error: a plan above departs from the routing file's settings — rerun once it is writable\n",
	};
	const buildRunning = (burnMode: object) => ({ ...RUNNING, burnMode });
	const burnSection = (rows: Row[]) => {
		const at = rows.findIndex((r) => r.text.startsWith("Burn mode"));
		return toGap(rows.slice(at));
	};
	const burnRowsOf = (over: object) => burnSection(rowsOf(over));
	const burnRows = (panel: { view: object }): Row[] =>
		burnSection(rowsAt(panel.view, LATER, WIDE));
	const answerOk = { code: 0, stdout: "", stderr: "" };

	async function panelFlipping(status: object, ...answers: object[]) {
		const flips: string[][] = [];
		let current = status;
		const panel = panelOver(
			async () => ({ ...answerOk, stdout: JSON.stringify(current) }),
			async (argv: string[]) => {
				flips.push(argv);
				return { ...answerOk, ...answers[flips.length - 1] };
			},
		);
		await panel.refreshStatus();
		return {
			flips,
			panel,
			setStatus: (next: object) => {
				current = next;
			},
		};
	}

	it.each([
		[BURN_OFF, "[off]", "off"],
		[BURN_ON, "[on]", "on"],
	])("shows %j as %s", (burnMode, shown, state) => {
		const [row] = burnRowsOf({ status: buildRunning(burnMode) });
		expect(row.text).toBe(`Burn mode    ${shown}`);
		expect(stateOf(row)).toBe(state);
	});

	it("claims neither word while the status is unread, or where the machine will not say", () => {
		expect(stateOf(burnRowsOf({})[0])).toBe("unknown");
		const rows = burnRowsOf({
			status: buildRunning({
				on: null,
				disagreeing: [],
				error: "HOME is unset",
			}),
		});
		expect(stateOf(rows[0])).toBe("unknown");
		expect(rows[1].text).toBe("HOME is unset");
	});

	it("runs nothing where the machine will not say", async () => {
		const { flips, panel } = await panelFlipping(
			buildRunning({ on: null, disagreeing: [], error: "HOME is unset" }),
		);
		await panel.click(buildCell(BURN_ROW));
		expect(flips).toEqual([]);
	});

	it("turns burn mode on through the script's `on`, and leaves the loop's command line alone", async () => {
		const { flips, panel } = await panelFlipping(RUNNING);
		await panel.click(buildCell(BURN_ROW));
		expect(flips).toEqual([["on"]]);
		expect(panel.view.presses.loop.pending).toBeNull();
	});

	it("turns burn mode off through the script's `off`", async () => {
		const { flips, panel } = await panelFlipping(buildRunning(BURN_ON));
		await panel.click(buildCell(BURN_ROW));
		expect(flips).toEqual([["off"]]);
	});

	it("runs nothing before a read", async () => {
		const flips: string[][] = [];
		const panel = panelOver(focusMoved, async (argv: string[]) => {
			flips.push(argv);
			return answerOk;
		});
		await panel.click(buildCell(BURN_ROW));
		expect(flips).toEqual([]);
	});

	it("reads pending until a read after the flip, and takes a second click as nothing", async () => {
		const { held, release } = heldUntil();
		const flips: string[][] = [];
		const panel = panelOver(
			async () => ({ ...answerOk, stdout: JSON.stringify(RUNNING) }),
			async (argv: string[]) => {
				flips.push(argv);
				await held;
				return answerOk;
			},
		);
		await panel.refreshStatus();
		const clicked = panel.click(buildCell(BURN_ROW));
		const [row] = burnRows(panel);
		expect(textOf(row)).toBe("Burn mode    […]  turning on…");
		expect(stateOf(row)).toBe("pending");
		await panel.refreshStatus();
		expect(panel.view.presses.burn.pending).not.toBeNull();
		await panel.click(buildCell(BURN_ROW));
		expect(flips).toHaveLength(1);
		release();
		await clicked;
		expect(panel.view.presses.burn.pending).toBeNull();
	});

	it("shows the observed state alone after a clean flip", async () => {
		const { panel, setStatus } = await panelFlipping(RUNNING, {
			stdout: "burn mode: on\n",
		});
		setStatus(buildRunning(BURN_ON));
		await panel.click(buildCell(BURN_ROW));
		expect(summary(burnRows(panel))).toEqual([["Burn mode    [on]", "name"]]);
	});

	it("shows a failed flip's exit and output, not a done state, whatever the status reads", async () => {
		const { panel } = await panelFlipping(RUNNING, {
			code: 2,
			stderr: "error: cannot place the burn-mode marker\n",
		});
		await panel.click(buildCell(BURN_ROW));
		const rows = burnRows(panel);
		expect(summary(rows)).toEqual([
			["Burn mode    [!]", "name"],
			["burn-mode.sh on: exit 2", "value"],
			["error: cannot place the burn-mode marker", "secondary"],
			["Click runs burn-mode.sh on", "secondary"],
		]);
		expect(stateOf(rows[0])).toBe("failed");
		expect(panel.view.presses.burn.pending).toBeNull();
	});

	it("shows a half-flip's exit and output, and the plan it left", async () => {
		const stuck = buildRunning({ on: false, disagreeing: [Plan], error: null });
		const { panel, setStatus } = await panelFlipping(
			buildRunning(BURN_ON),
			Stuck,
		);
		setStatus(stuck);
		await panel.click(buildCell(BURN_ROW));
		const rows = burnRows(panel);
		expect(rows.map(textOf)).toEqual([
			"Burn mode    [!]",
			`Off the routing file's settings: ${Plan}`,
			"burn-mode.sh off: exit 1",
			"error: a plan above departs from the routing file's settings — rerun once it is writable",
			"burn mode: off",
			`  ${Plan} claude-opus-5-5 effort=high`,
			"Click runs burn-mode.sh off",
		]);
		expect(stateOf(rows[0])).toBe("failed");
	});

	it("reads a plan off the routing file's settings as no done state, its click rerunning the standing mode", () => {
		const rows = burnRowsOf({
			status: buildRunning({ on: false, disagreeing: [Plan], error: null }),
		});
		expect(stateOf(rows[0])).toBe("failed");
		expect(rows[1]).toMatchObject({
			text: `Off the routing file's settings: ${Plan}`,
			role: "value",
		});
		expect(rows[2].text).toBe("Click runs burn-mode.sh off");
	});

	it("holds a failed flip's report across reads that still show it", async () => {
		const { panel } = await panelFlipping(RUNNING, Stuck);
		await panel.click(buildCell(BURN_ROW));
		await panel.refreshStatus();
		expect(stateOf(burnRows(panel)[0])).toBe("failed");
	});

	it("drops the report once a read shows the flip finished elsewhere", async () => {
		const { panel, setStatus } = await panelFlipping(
			buildRunning(BURN_ON),
			Stuck,
		);
		await panel.click(buildCell(BURN_ROW));
		setStatus(RUNNING);
		await panel.refreshStatus();
		expect(burnRows(panel).map(textOf)).toEqual(["Burn mode    [off]"]);
	});

	it.each([
		[
			"a departing plan with the marker on",
			buildRunning({ on: true, disagreeing: [Plan], error: null }),
			"on",
		],
		[
			"a departing plan with the marker off",
			buildRunning({ on: false, disagreeing: [Plan], error: null }),
			"off",
		],
		["a failed on that moved nothing", RUNNING, "on"],
	])("runs the mode that repairs %s", async (_name, status, verb) => {
		const { flips, panel } = await panelFlipping(status, { code: 1 });
		await panel.click(buildCell(BURN_ROW));
		await panel.click(buildCell(BURN_ROW));
		expect(flips).toEqual([[verb], [verb]]);
	});

	it("clears the report on the next clean flip", async () => {
		const { panel, setStatus } = await panelFlipping(
			buildRunning(BURN_ON),
			Stuck,
			{},
		);
		await panel.click(buildCell(BURN_ROW));
		setStatus(RUNNING);
		await panel.click(buildCell(BURN_ROW));
		expect(burnRows(panel).map(textOf)).toEqual(["Burn mode    [off]"]);
	});

	it("shows no progress output on exit 0, past the read (#5578)", async () => {
		const { panel, setStatus } = await panelFlipping(buildRunning(BURN_ON), {
			stdout: `burn mode: off\n${NoRestart}\n`,
		});
		setStatus(RUNNING);
		await panel.click(buildCell(BURN_ROW));
		await panel.refreshStatus();
		expect(burnRows(panel).map(textOf)).toEqual(["Burn mode    [off]"]);
	});

	it("shows a warning on exit 0 beside the observed state, and holds it past the read", async () => {
		const warning =
			"warning: skipping .claude2/settings.json — it resolves to nothing";
		const { panel, setStatus } = await panelFlipping(RUNNING, {
			stdout: `burn mode: on\n${NoRestart}\n`,
			stderr: `${warning}\n`,
		});
		setStatus(buildRunning(BURN_ON));
		await panel.click(buildCell(BURN_ROW));
		await panel.refreshStatus();
		expect(burnRows(panel).map(textOf)).toEqual([
			"Burn mode    [on]",
			"burn-mode.sh on: exit 0",
			warning,
		]);
	});

	it("shows a script that cannot start as a failure", async () => {
		const { panel } = await panelFlipping(RUNNING, {
			code: 1,
			stderr: "spawn burn-mode.sh ENOENT",
		});
		await panel.click(buildCell(BURN_ROW));
		const rows = burnRows(panel);
		expect(stateOf(rows[0])).toBe("failed");
		expect(rows[2].text).toBe("spawn burn-mode.sh ENOENT");
	});
});

describe("the plan the loop launches on", () => {
	const buildOn = (first: string) => {
		const { readings, next } = buildPlanSeats(40);
		return {
			...RUNNING,
			seats: {
				next,
				readings: readings.toSorted((r) => (r.seat === first ? -1 : 1)),
			},
		};
	};
	const planRowOf = (rows: Row[]) =>
		rows.find((r) => r.text.startsWith("Launch on"));

	it("is a switch, its side and its word the plan the loop tries first", () => {
		const textOn = (first: string) =>
			textOf(planRowOf(rowsOf({ status: buildOn(first) })));
		expect(textOn("~/.claude2")).toBe("Launch on    [off]  claude2");
		expect(textOn("~/.claude3")).toBe("Launch on    [on]  claude3");
	});

	it("is drawn as an image, as the other switches are", () => {
		const row = planRowOf(rowsOf({ status: buildOn("~/.claude3") }));
		const frame = buildFrame(row ? [row] : [], 80, 50, { images: true });
		expect(frame).toContain("P0;1;0q");
		expect(frame).not.toContain("[on]");
	});

	it("shows no row with one plan to launch on", () => {
		const seats = buildPlanSeats(40);
		const status = {
			...RUNNING,
			seats: { ...seats, readings: seats.readings.slice(0, 1) },
		};
		expect(planRowOf(rowsOf({ status }))).toBeUndefined();
	});

	it.each([
		["~/.claude3", "~/.claude2"],
		["~/.claude2", "~/.claude3"],
	])("moves from %s to %s on a click", async (from, to) => {
		let shown = buildOn(from);
		const { calls, run } = runnerOf({
			[`set --launch-on ${to} --json`]: () => {
				shown = buildOn(to);
				return {};
			},
			"status --json": () => ({ stdout: JSON.stringify(shown) }),
		});
		const panel = panelOver(run);
		await panel.refreshStatus();
		const at = rowsAt(panel.view, LATER, WIDE).findIndex(
			(r: Row) => r.control?.id === "plan",
		);
		await panel.click(buildCell(at + SWITCH_ROW));
		expect(calls).toContainEqual(["set", "--launch-on", to, "--json"]);
		expect(textOf(planRowOf(rowsAt(panel.view, LATER, WIDE)))).toContain(
			`]  ${to.replace("~/.", "")}`,
		);
	});

	it("shows a press in flight, and a refusal without moving the rows below", () => {
		const status = buildOn("~/.claude3");
		const pending = rowsOf({
			status,
			...buildPressing("plan", { on: true, landed: false }),
		});
		expect(textOf(planRowOf(pending))).toBe("Launch on    […]  switching…");
		const refused = rowsOf({
			status,
			...buildNoted("plan", buildNote("refused")),
		});
		expect(refused.some((r) => r.text.includes("refused"))).toBe(true);
		expect(refused[BURN_INDEX].text).toMatch(/^Burn mode/);
	});
});

describe("the Away switch", () => {
	const Away = { ...RUNNING, mode: "away" };
	const awayRowsOf = (over: object) => {
		const rows = rowsOf(over);
		const at = rows.findIndex((r: Row) => r.text.startsWith("Away"));
		return [rows[at], rows[at + AWAY_NOTE_INDEX - AWAY_INDEX]];
	};

	it("reads normal, with the switch off", () => {
		const [row, sibling] = awayRowsOf({ status: RUNNING });
		expect(textOf(row)).toBe("Away         [off]  normal");
		expect(stateOf(row)).toBe("off");
		expect(sibling.text).toBe("");
	});

	it("reads on with no count before anything is handed off", () => {
		const [row] = awayRowsOf({ status: Away });
		expect(row.text).toBe("Away         [on]");
		expect(stateOf(row)).toBe("on");
	});

	it("shows how many sessions were handed off while away", () => {
		const [row] = awayRowsOf({
			status: { ...Away, handedOffSinceAway: 2 },
		});
		expect(textOf(row)).toBe("Away         [on]  2 handed off");
	});

	it("reads pending in either direction, claiming neither mode and no count", () => {
		const [turningOff] = awayRowsOf({
			status: { ...Away, handedOffSinceAway: 2 },
			...buildPressing("away", { on: false, landed: false }),
		});
		expect(textOf(turningOff)).toBe("Away         […]  turning off…");
		expect(stateOf(turningOff)).toBe("pending");
		const [turningOn] = awayRowsOf({
			status: RUNNING,
			...buildPressing("away", { on: true, landed: false }),
		});
		expect(textOf(turningOn)).toBe("Away         […]  turning on…");
	});

	it("claims neither word while the status is unread, or with no control to read", () => {
		for (const over of [{}, { status: { ...RUNNING, mode: null } }]) {
			const [row] = awayRowsOf(over);
			expect(row.text).toBe("Away         [?]");
			expect(stateOf(row)).toBe("unknown");
		}
	});

	it("keeps the rows below it in place, whatever it shows", () => {
		const cases = [
			{ status: RUNNING },
			{ status: Away, ...buildPressing("away", { on: false, landed: false }) },
			{ status: RUNNING, ...buildNoted("away", buildNote("refused")) },
		];
		for (const c of cases)
			expect(rowsOf(c)[BURN_INDEX].text).toMatch(/^Burn mode/);
	});

	async function clicked(
		status: object,
		command: string,
		after: object = status,
	) {
		let shown = status;
		const { calls, run } = runnerOf({
			[command]: () => {
				shown = after;
				return {};
			},
			"status --json": () => ({ stdout: JSON.stringify(shown) }),
		});
		const panel = panelOver(run);
		await panel.refreshStatus();
		await panel.click(buildCell(AWAY_ROW));
		return { calls, panel };
	}

	it("turns away on through `set --away`", async () => {
		const { calls, panel } = await clicked(RUNNING, "set --away --json", Away);
		expect(calls).toContainEqual(["set", "--away", "--json"]);
		expect(rowsAt(panel.view, LATER, WIDE)[AWAY_INDEX].text).toBe(
			"Away         [on]",
		);
	});

	it("turns away off through `set --normal`", async () => {
		const { calls, panel } = await clicked(
			Away,
			"set --normal --json",
			RUNNING,
		);
		expect(calls).toContainEqual(["set", "--normal", "--json"]);
		expect(textOf(rowsAt(panel.view, LATER, WIDE)[AWAY_INDEX])).toBe(
			"Away         [off]  normal",
		);
	});

	it("works with the loop stopped or paused, either way", async () => {
		const stopped = await clicked(STOPPED, "set --away --json");
		expect(stopped.calls).toContainEqual(["set", "--away", "--json"]);
		const paused = await clicked(
			{ ...PAUSED_BY_FOUNDER, mode: "away" },
			"set --normal --json",
		);
		expect(paused.calls).toContainEqual(["set", "--normal", "--json"]);
	});

	it("runs nothing before a read, or with no control to read", async () => {
		const { calls, run } = runnerOf({
			"status --json": showing({ ...RUNNING, mode: null }),
		});
		const panel = panelOver(run);
		await panel.click(buildCell(AWAY_ROW));
		expect(calls).toEqual([]);
		await panel.refreshStatus();
		await panel.click(buildCell(AWAY_ROW));
		expect(calls).toEqual([["status", "--json"]]);
	});

	it("reads normal once a status read shows another writer's switch, and turns on again", async () => {
		let shown: object = { ...Away, handedOffSinceAway: 2 };
		const { calls, run } = runnerOf({
			"set --away --json": () => ({}),
			"status --json": () => ({ stdout: JSON.stringify(shown) }),
		});
		const panel = panelOver(run);
		await panel.refreshStatus();
		expect(textOf(rowsAt(panel.view, LATER, WIDE)[AWAY_INDEX])).toBe(
			"Away         [on]  2 handed off",
		);
		shown = RUNNING;
		await panel.refreshStatus();
		expect(textOf(rowsAt(panel.view, LATER, WIDE)[AWAY_INDEX])).toBe(
			"Away         [off]  normal",
		);
		await panel.click(buildCell(AWAY_ROW));
		expect(calls).toContainEqual(["set", "--away", "--json"]);
	});

	it("holds the word until a read after the command, taking a second click as nothing", async () => {
		const { held, release } = heldUntil();
		const calls: string[][] = [];
		let shown: object = RUNNING;
		const run = async (argv: string[]) => {
			calls.push(argv);
			if (argv[0] === "set") {
				await held;
				shown = Away;
			}
			return { code: 0, stdout: JSON.stringify(shown), stderr: "" };
		};
		const panel = panelOver(run);
		await panel.refreshStatus();
		const press = panel.click(buildCell(AWAY_ROW));
		expect(stateOf(rowsAt(panel.view, LATER, WIDE)[AWAY_INDEX])).toBe(
			"pending",
		);
		await panel.refreshStatus();
		expect(panel.view.presses.away.pending).not.toBeNull();
		await panel.click(buildCell(AWAY_ROW));
		expect(calls.filter((c) => c[0] === "set")).toHaveLength(1);
		release();
		await press;
		expect(panel.view.presses.away.pending).toBeNull();
		expect(stateOf(rowsAt(panel.view, LATER, WIDE)[AWAY_INDEX])).toBe("on");
	});

	it("clears on the command's refusal and shows it under the two switches, then blanks it", async () => {
		const { run } = runnerOf({
			"set --away --json": () => ({
				code: 1,
				stdout: buildRefusedStdout("busy"),
			}),
			"status --json": showing(RUNNING),
		});
		const panel = panelOver(run);
		await panel.refreshStatus();
		await panel.click(buildCell(AWAY_ROW));
		expect(panel.view.presses.away.pending).toBeNull();
		const rows = rowsAt(panel.view, AT, WIDE);
		expect(stateOf(rows[AWAY_INDEX])).toBe("off");
		expect(rows[AWAY_NOTE_INDEX]).toMatchObject({
			text: "Away: busy",
			role: "value",
		});
		expect(rows[2].text).toBe(WAITING_ROW);
		expect(rowsAt(panel.view, AT + 60_000, WIDE)[AWAY_NOTE_INDEX].text).toBe(
			"",
		);
	});

	it("shows the command's warning on a loop with no process, then blanks it", async () => {
		let shown: object = STOPPED;
		const { run } = runnerOf({
			"set --away --json": () => {
				shown = { ...STOPPED, mode: "away" };
				return {
					stdout: JSON.stringify({
						refused: null,
						warning: {
							reason: "not running",
							remedy: "this holds from its next start",
							box: null,
						},
						lines: ["mode:      away"],
					}),
				};
			},
			"status --json": () => ({ stdout: JSON.stringify(shown) }),
		});
		const panel = panelOver(run);
		await panel.refreshStatus();
		await panel.click(buildCell(AWAY_ROW));
		const rows = rowsAt(panel.view, AT, WIDE);
		expect(rows[AWAY_INDEX].text).toBe("Away         [on]");
		expect(rows[AWAY_NOTE_INDEX]).toMatchObject({
			text: "Away: not running; this holds from its next start",
			role: "value",
		});
		expect(rowsAt(panel.view, AT + 60_000, WIDE)[AWAY_NOTE_INDEX].text).toBe(
			"",
		);
	});

	it("says why a click does nothing with no control to read, and nothing before a read", () => {
		const [, sibling] = awayRowsOf({ status: { ...RUNNING, mode: null } });
		expect(sibling.text).toBe("Away: No loop settings to change: run `start`");
		expect(awayRowsOf({})[1].text).toBe("");
	});

	it("never marks the loop switch pending mid-press", async () => {
		const { held, release } = heldUntil();
		const run = async (argv: string[]) => {
			if (argv[0] === "set") await held;
			return { code: 0, stdout: JSON.stringify(RUNNING), stderr: "" };
		};
		const panel = panelOver(run);
		await panel.refreshStatus();
		const press = panel.click(buildCell(AWAY_ROW));
		const rows = rowsAt(panel.view, LATER, WIDE);
		expect(stateOf(rows[AWAY_INDEX])).toBe("pending");
		expect(stateOf(rows[0])).toBe("on");
		release();
		await press;
	});
});

describe("the Repos section", () => {
	const buildRepo = (name: string, ticked: boolean, disabled?: string) => ({
		name,
		root: `/home/x/${name}`,
		ticked,
		disabled: disabled ?? null,
	});
	const Repos = [
		buildRepo("design-vault", false),
		buildRepo("mantahostels", true),
		buildRepo("opted-out", false, "refillLoop: false"),
		buildRepo("workflow-core", true),
	];
	const WithRepos = { ...RUNNING, repos: Repos };
	const reposOf = (over: object) => {
		const rows = rowsOf(over);
		return rows.slice(rows.findIndex((r) => r.text.startsWith("Repos")));
	};
	const boxOf = (rows: Row[], name: string) =>
		rows
			.flatMap((r) => [r, r.beside ?? r])
			.find((r) => nameOf(r as Row) === name);
	const cellOfBox = (panel: { view: object }, name: string) => {
		const rows: Row[] = rowsAt(panel.view, LATER, WIDE);
		const at = rows.findIndex((r) => boxOf([r], name));
		return buildCell(
			SWITCH_ROW + at,
			NAME_COLUMN + (boxOf([rows[at]], name)?.at ?? 0),
		);
	};

	function repoPanel(status: object, failure?: object) {
		let shown = status;
		const calls: string[][] = [];
		const run = async (argv: string[]) => {
			calls.push(argv);
			if (argv[0] === "status")
				return { code: 0, stdout: JSON.stringify(shown), stderr: "" };
			return { code: 0, stdout: "", stderr: "", ...failure };
		};
		const panel = panelOver(run);
		const show = (next: object) => {
			shown = next;
		};
		const presses = () => calls.filter((argv) => argv[0] !== "status");
		return { panel, show, presses };
	}

	it("counts the ticked boxes in the heading, its count in regular weight", () => {
		const [heading] = reposOf({ status: WithRepos });
		expect(heading).toEqual({
			text: "Repos      ",
			detail: "2 of 4 on",
			role: "name",
		});
		expect(buildFrame([heading], 80, 40)).toContain(
			`${ESC}[1m${ESC}[38;2;242;242;242mRepos      ${ESC}[22m  2 of 4 on`,
		);
	});

	it("leaves an opted-out tick out of the count", () => {
		const status = {
			...RUNNING,
			repos: [buildRepo("a", true), buildRepo("b", true, "refillLoop: false")],
		};
		expect(reposOf({ status })[0].detail).toBe("1 of 2 on");
		expect(stateOf(boxOf(rowsOf({ status }), "b"))).toBe("disabled");
	});

	it("draws a ticked name in regular weight, and an unticked one grey", () => {
		const rows = rowsOf({ status: WithRepos });
		expect(boxOf(rows, "workflow-core")).toMatchObject({
			text: "[✓] workflow-core",
			role: "value",
		});
		expect(boxOf(rows, "design-vault")).toMatchObject({
			text: "[ ] design-vault",
			role: "secondary",
		});
	});

	it("shows a disabled box, its reason named beneath the boxes", () => {
		const rows = reposOf({ status: WithRepos });
		expect(boxOf(rows, "opted-out")).toMatchObject({
			text: "[-] opted-out",
			role: "secondary",
			control: { state: "disabled" },
		});
		expect(rows.at(-3)).toEqual({
			text: "opted-out: refillLoop: false",
			role: "secondary",
		});
	});

	it("shows a checkout found later unticked, the count's total grown", () => {
		const status = {
			...WithRepos,
			repos: [...Repos, buildRepo("found-later", false)],
		};
		const rows = reposOf({ status });
		expect(rows[0].detail).toBe("2 of 5 on");
		expect(stateOf(boxOf(rows, "found-later"))).toBe("unticked");
	});

	it("says under the title that an unticked repo still supplies bumps and blockers", () => {
		expect(textOf(reposOf({ status: WithRepos })[1])).toBe(
			"Unticked repos still supply bumps and blockers",
		);
	});

	const Three = {
		...RUNNING,
		repos: [buildRepo("a", true), buildRepo("bb", false), buildRepo("c", true)],
	};
	const linesOf = (rows: Row[]) =>
		rows.map((r) =>
			r.beside ? `${r.text.padEnd(r.beside.at ?? 0)}${r.beside.text}` : r.text,
		);

	it("sets the boxes in two columns, read down the left one first", () => {
		expect(linesOf(reposOf({ status: Three })).slice(3)).toEqual([
			"[✓] a   [✓] c",
			"",
			"[ ] bb",
			"",
			"↑↓ move · space change · Esc leave",
		]);
	});

	it("sets the boxes in one column where two would not fit", () => {
		const rows = rowsAt(buildView({ status: Three }), LATER, 14);
		const boxes = rows.filter((r: Row) => r.control?.id === "repo");
		expect(boxes.map(textOf)).toEqual(["[✓] a", "[ ] bb", "[✓] c"]);
		expect(boxes.every((r: Row) => !r.beside)).toBe(true);
	});

	it("presses the box under the pointer, on whichever side of the row", async () => {
		const { panel, presses } = repoPanel(Three);
		await panel.refreshStatus();
		await panel.click(cellOfBox(panel, "a"));
		await panel.click(cellOfBox(panel, "c"));
		expect(presses()).toEqual([
			["set", "--untick", "a", "--json"],
			["set", "--untick", "c", "--json"],
		]);
	});

	it("draws and hovers each box of a row at its own column", () => {
		const rows = rowsOf({ status: Three });
		const row = SWITCH_ROW + rows.findIndex((r) => r.beside);
		const right = NAME_COLUMN + (rows.find((r) => r.beside)?.beside?.at ?? 0);
		const hoverAt = (column: number) =>
			findHoverCell(rows, buildCell(row, column), 60, 0);
		expect(hoverAt(NAME_COLUMN + 1)).toEqual(buildCell(row));
		expect(hoverAt(right + 1)).toEqual(buildCell(row, right));
		const [still, hovered] = [null, buildCell(row, right)].map((hover) =>
			buildFrame(rows, 80, 60, { images: true, hover })
				.split(`${ESC}P`)
				.slice(-3),
		);
		expect(hovered[0]).toBe(still[0]);
		expect(hovered[1]).not.toBe(still[1]);
		expect(hovered[2]).toBe(still[2]);
	});

	it("draws only the rows that fit, so none stacks on the last line", () => {
		const frame = buildFrame(rowsOf({ status: WithRepos }), 80, 21);
		expect(frame).toContain(`${ESC}[21;3H`);
		expect(frame).not.toContain(`${ESC}[22;3H`);
	});

	it("draws no section before the first read", () => {
		const texts = rowsOf({}).map(textOf);
		expect(texts.join("\n")).not.toContain("Repos");
	});

	it("ticks an unticked repo on a press, reading pending until a read shows it", async () => {
		const { held, release } = heldUntil();
		const calls: string[][] = [];
		let shown = WithRepos;
		const panel = panelOver(async (argv: string[]) => {
			calls.push(argv);
			if (argv[0] === "status")
				return { code: 0, stdout: JSON.stringify(shown), stderr: "" };
			await held;
			return { code: 0, stdout: "", stderr: "" };
		});
		await panel.refreshStatus();
		const clicked = panel.click(cellOfBox(panel, "design-vault"));
		const rows = rowsAt(panel.view, LATER, WIDE);
		expect(boxOf(rows, "design-vault")).toMatchObject({
			text: "[…] design-vault",
			control: { state: "pending" },
		});
		expect(rows.find((r: Row) => r.text.startsWith("Repos"))?.detail).toBe(
			"2 of 4 on",
		);
		await panel.refreshStatus();
		expect(
			stateOf(boxOf(rowsAt(panel.view, LATER, WIDE), "design-vault")),
		).toBe("pending");
		await panel.click(cellOfBox(panel, "design-vault"));
		shown = {
			...RUNNING,
			repos: Repos.map((r) =>
				r.name === "design-vault" ? { ...r, ticked: true } : r,
			),
		};
		release();
		await clicked;
		expect(calls.filter((argv) => argv[0] !== "status")).toEqual([
			["set", "--tick", "design-vault", "--json"],
		]);
		expect(
			stateOf(boxOf(rowsAt(panel.view, LATER, WIDE), "design-vault")),
		).toBe("ticked");
	});

	it("unticks a ticked repo on a press", async () => {
		const { panel, presses, show } = repoPanel(WithRepos);
		await panel.refreshStatus();
		const cell = cellOfBox(panel, "workflow-core");
		show({
			...RUNNING,
			repos: Repos.map((r) =>
				r.name === "workflow-core" ? { ...r, ticked: false } : r,
			),
		});
		await panel.click(cell);
		expect(presses()).toEqual([["set", "--untick", "workflow-core", "--json"]]);
		expect(
			boxOf(rowsAt(panel.view, LATER, WIDE), "workflow-core"),
		).toMatchObject({
			text: "[ ] workflow-core",
			control: { state: "unticked" },
		});
	});

	it("runs nothing on a press on a disabled box, or on its reason", async () => {
		const { panel, presses } = repoPanel(WithRepos);
		await panel.refreshStatus();
		const cell = cellOfBox(panel, "opted-out");
		await panel.click(cell);
		const reason = rowsAt(panel.view, LATER, WIDE).findIndex(
			(r: Row) => r.text === "opted-out: refillLoop: false",
		);
		expect(reason).toBeGreaterThan(0);
		await panel.click(buildCell(SWITCH_ROW + reason));
		expect(presses()).toEqual([]);
	});

	it("runs nothing on a press on the heading or the note", async () => {
		const { panel, presses } = repoPanel(WithRepos);
		await panel.refreshStatus();
		const rows = rowsAt(panel.view, LATER, WIDE);
		await panel.click(
			buildCell(
				SWITCH_ROW + rows.findIndex((r: Row) => r.text.startsWith("Repos")),
			),
		);
		await panel.click(buildCell(SWITCH_ROW + rows.length - 1));
		expect(presses()).toEqual([]);
	});

	it("clips a refusal longer than its rows, so no box moves", () => {
		const note = buildNote(
			"the control file is busy: held by pid 12345 for 11 s, longer than the 10 s wait",
			"re-run once it finishes",
		);
		const at = (presses: object): Row[] =>
			rowsAt(buildView({ status: Three, presses }), LATER, 48);
		const said: Row[] = at({ repos: { bb: { pending: null, note } } });
		expect(said.findIndex((r) => boxOf([r], "bb"))).toBe(
			at({}).findIndex((r) => boxOf([r], "bb")),
		);
		const title = said.findIndex((r) => r.text.startsWith("Repos"));
		expect(said[title + 1].text).toMatch(/^bb: the control file is busy/);
		expect(said[title + 2].text).toMatch(/…$/);
	});

	it("shows a refusal in place of the caption, moving no box, and clears the mark", async () => {
		const { panel } = repoPanel(WithRepos, {
			code: 2,
			stdout: buildRefusedStdout(
				"design-vault: no workflow-core config",
				undefined,
				"design-vault",
			),
		});
		await panel.refreshStatus();
		const rowsBefore = rowsAt(panel.view, LATER, WIDE);
		const cell = cellOfBox(panel, "design-vault");
		await panel.click(cell);
		const rows = rowsAt(panel.view, AT, WIDE);
		expect(rows).toHaveLength(rowsBefore.length);
		expect(stateOf(boxOf(rows, "design-vault"))).toBe("unticked");
		const said = {
			text: "design-vault: no workflow-core config",
			role: "value",
		};
		expect(
			rows[rows.findIndex((r: Row) => r.text.startsWith("Repos")) + 1],
		).toEqual(said);
		expect(cellOfBox(panel, "design-vault")).toEqual(cell);
		const expired = rowsAt(panel.view, AT + 10_000, WIDE);
		expect(expired).not.toContainEqual(said);
	});
});

describe("the Goal section", () => {
	const SetAt = AT - 3_600_000;
	const buildGoalOf = (over: object = {}) => ({
		form: "drain",
		text: "drain #2518",
		refs: [{ repo: "wc", number: 2518 }],
		setAt: SetAt,
		set: [],
		open: 5,
		takeable: 2,
		running: 1,
		readAt: AT,
		doneAt: null,
		...over,
	});
	const Live = {
		...buildGoalOf(),
		set: [1, 2, 3, 4, 5].map((number) => ({
			repo: "o/wc",
			number,
			title: "t",
		})),
	};
	const WithGoal = { ...RUNNING, goal: Live };
	const Done = {
		...RUNNING,
		goal: buildGoalOf({ open: 0, takeable: 0, running: 0, doneAt: AT }),
	};
	const Unread = {
		...RUNNING,
		goal: buildGoalOf({
			set: null,
			open: null,
			takeable: null,
			running: null,
			readAt: null,
		}),
	};
	const Caption = ["Click to change it", "Enter to save · Esc to cancel"];
	const Enter: Key = { name: "enter" };
	const Esc: Key = { name: "escape" };

	const goalRows = (over: object) => {
		const rows = rowsOf(over);
		const at = rows.findIndex((r) => r.text.startsWith("Goal"));
		return rows.slice(at, at + 3);
	};
	const rowWhere = (panel: { view: object }, test: (r: Row) => boolean) =>
		SWITCH_ROW + rowsAt(panel.view, AT, WIDE).findIndex(test);
	const switchRow = (panel: { view: object }) =>
		rowWhere(panel, (r) => r.text.startsWith("Goal"));
	const fieldRow = (panel: { view: object }) => switchRow(panel) + 1;

	async function goalPanel(
		status: object,
		answer: object = {},
		resolveTopic: TopicResolver = noTopic,
	) {
		let shown = status;
		const calls: string[][] = [];
		const run = async (argv: string[]) => {
			calls.push(argv);
			if (argv[0] === "status")
				return { code: 0, stdout: JSON.stringify(shown), stderr: "" };
			return { code: 0, stdout: "", stderr: "", ...answer };
		};
		const panel = panelOver(run, run, resolveTopic);
		await panel.refreshStatus();
		return {
			panel,
			presses: () => calls.filter((argv) => argv[0] !== "status"),
			show: (next: object) => {
				shown = next;
			},
		};
	}
	const fakeResolve = async () => ({
		issues: [
			{ repo: "wc", number: 5, title: "Speed the suite" },
			{ repo: "wc", number: 7, title: "Rename a flag" },
		],
		dropped: 0,
	});
	type GoalPanel = Awaited<ReturnType<typeof goalPanel>>["panel"];
	async function typeGoal(panel: GoalPanel, text: string) {
		await panel.click(buildCell(fieldRow(panel)));
		panel.view.goalEdit = { text: "", caret: 0 };
		await panel.pressKey({ text });
		await panel.pressKey(Enter);
	}

	describe("what it shows", () => {
		it("shows a live goal with its progress", () => {
			expect(goalRows({ status: WithGoal })[1]).toMatchObject({
				text: "drain #2518 — 5 open, 2 takeable, 1 running",
				role: "value",
			});
			expect(goalRows({ status: WithGoal })[0]).toMatchObject({
				text: "Goal         [on]",
				role: "name",
				control: { id: "goal", state: "on" },
			});
		});

		it("shows a goal no read has reached as typed, with no counts", () => {
			expect(goalRows({ status: Unread })[1].text).toBe("drain #2518");
		});

		it("shows a finished goal, its switch still on until cleared", () => {
			const rows = goalRows({ status: Done });
			expect(rows[1].text).toBe("drain #2518 — done 14:05; running bare");
			expect(stateOf(rows[0])).toBe("on");
		});

		it("shows a cleared goal off and running bare", () => {
			const rows = goalRows({ status: RUNNING });
			expect(rows[0]).toMatchObject({
				text: "Goal         [off]",
				control: { state: "off" },
			});
			expect(rows[1]).toMatchObject({
				text: "No goal: running bare",
				role: "secondary",
			});
		});

		it("draws neither word until the status reads", () => {
			expect(stateOf(goalRows({ status: null })[0])).toBe("unknown");
		});

		it("says a press is on its way, the old goal showing beneath", () => {
			const rows = goalRows({
				status: WithGoal,
				...buildPressing("goal", { on: true, landed: false }),
			});
			expect(rows[0]).toMatchObject({
				text: "Goal         […]",
				detail: "setting…",
				control: { state: "pending" },
			});
			expect(rows[1].text).toContain("drain #2518");
			expect(
				textOf(
					goalRows({
						status: WithGoal,
						...buildPressing("goal", { on: false, landed: false }),
					})[0],
				),
			).toBe("Goal         […]  turning off…");
		});
	});

	describe("its two-line caption", () => {
		const refused = buildNote(
			"wc#5 is in wc, which is not ticked",
			"tick wc first",
		);
		const states: [string, object][] = [
			["unread", { status: null }],
			["no goal", { status: RUNNING }],
			["a live goal", { status: WithGoal }],
			["a done goal", { status: Done }],
			[
				"editing",
				{ status: WithGoal, goalEdit: { text: "drain #1", caret: 8 } },
			],
			[
				"a pending press",
				{
					status: WithGoal,
					...buildPressing("goal", { on: true, landed: false }),
				},
			],
			["a refusal", { status: WithGoal, ...buildNoted("goal", refused) }],
			[
				"a note of one clause",
				{ status: WithGoal, ...buildNoted("goal", buildNote("exit 1")) },
			],
		];

		it.each(states)("keeps what is below it in place: %s", (_, over) => {
			const rows = rowsOf({ status: WithGoal, ...over });
			const at = rows.findIndex((r) => r.text.startsWith("Goal"));
			expect(rows[at + 4].text).toBe("");
			expect([-1, at + 6]).toContain(
				rows.findIndex((r) => r.text.startsWith("Repos")),
			);
		});

		it("reads the same with a goal or none, and while editing", () => {
			for (const over of [
				{ status: RUNNING },
				{ status: WithGoal },
				{ status: WithGoal, goalEdit: { text: "x", caret: 1 } },
			]) {
				const at = rowsOf(over).findIndex((r) => r.text.startsWith("Goal"));
				const caption = rowsOf(over).slice(at + 2, at + 4);
				expect(caption.map(textOf)).toEqual(Caption);
			}
		});

		it("gives way to a refusal for as long as a note shows, then returns", () => {
			const rows = (now: number) =>
				rowsAt(
					buildView({ status: WithGoal, ...buildNoted("goal", refused) }),
					now,
					WIDE,
				).map(textOf);
			expect(rows(LATER)).toContain("wc#5 is in wc, which is not ticked");
			expect(rows(LATER)).toContain("tick wc first");
			expect(rows(LATER)).not.toContain(Caption[0]);
			expect(rows(LATER + 10_000)).toContain(Caption[0]);
		});

		it("shows a note's reason and remedy on their own rows", () => {
			const note = buildNote("not running", "this holds from its next start");
			const texts = rowsOf({
				status: WithGoal,
				...buildNoted("goal", note),
			}).map(textOf);
			expect(texts).toContain("not running");
			expect(texts).toContain("this holds from its next start");
		});
	});

	describe("the switch", () => {
		it("clears the goal, and only that", async () => {
			const { panel, presses } = await goalPanel(WithGoal);
			await panel.click(buildCell(switchRow(panel)));
			expect(presses()).toEqual([["set", "--clear-goal", "--json"]]);
		});

		it("clears a finished goal too", async () => {
			const { panel, presses } = await goalPanel(Done);
			await panel.click(buildCell(switchRow(panel)));
			expect(presses()).toEqual([["set", "--clear-goal", "--json"]]);
		});

		it("opens the empty field where there is no goal, running nothing", async () => {
			const { panel, presses } = await goalPanel(RUNNING);
			await panel.click(buildCell(switchRow(panel)));
			expect(presses()).toEqual([]);
			expect(panel.view.goalEdit).toEqual({ text: "", caret: 0 });
		});

		it("does nothing before a read, or on a press still pending", async () => {
			const before = await goalPanel(WithGoal);
			before.panel.view.status = null;
			await before.panel.click(buildCell(switchRow(before.panel)));
			expect(before.presses()).toEqual([]);
			expect(before.panel.view.goalEdit).toBeNull();

			const pending = await goalPanel(WithGoal);
			pending.panel.view.presses.goal.pending = { on: true, landed: false };
			await pending.panel.click(buildCell(switchRow(pending.panel)));
			expect(pending.presses()).toEqual([]);
		});

		it("holds its pending word until a read after the command", async () => {
			const { held, release } = heldUntil();
			let readsDone = 0;
			const run = async (argv: string[]) => {
				if (argv[0] === "status") {
					readsDone += 1;
					const status = readsDone === 1 ? WithGoal : RUNNING;
					return { code: 0, stdout: JSON.stringify(status), stderr: "" };
				}
				await held;
				return { code: 0, stdout: "", stderr: "" };
			};
			const panel = panelOver(run);
			await panel.refreshStatus();
			const press = panel.click(buildCell(switchRow(panel)));
			expect(panel.view.presses.goal.pending).toMatchObject({ on: false });
			release();
			await press;
			expect(readsDone).toBe(2);
			expect(panel.view.presses.goal.pending).toBeNull();
			if (!panel.view.status) throw new Error("no status read");
			expect(panel.view.status.goal).toBeNull();
		});
	});

	describe("the field", () => {
		it("starts an edit from the current goal, the caret at its end", async () => {
			const { panel, presses } = await goalPanel(WithGoal);
			await panel.click(buildCell(fieldRow(panel)));
			expect(panel.view.goalEdit).toEqual({ text: "drain #2518", caret: 11 });
			expect(presses()).toEqual([]);
			const row = goalRows(panel.view)[1];
			expect(row).toMatchObject({ text: "drain #2518", caret: 11 });
		});

		it("takes keys as a small edit of what is there", async () => {
			const { panel } = await goalPanel(WithGoal);
			await panel.click(buildCell(fieldRow(panel)));
			await panel.pressKey({ name: "backspace" });
			await panel.pressKey({ text: "9" });
			await panel.pressKey({ name: "home" });
			await panel.pressKey({ name: "delete" });
			await panel.pressKey({ name: "right" });
			await panel.pressKey({ name: "left" });
			await panel.pressKey({ name: "left" });
			await panel.pressKey({ text: "d" });
			await panel.pressKey({ name: "end" });
			expect(panel.view.goalEdit).toEqual({ text: "drain #2519", caret: 11 });
		});

		it("keeps the caret inside the text", async () => {
			const { panel } = await goalPanel(RUNNING);
			await panel.click(buildCell(fieldRow(panel)));
			await panel.pressKey({ name: "left" });
			await panel.pressKey({ name: "backspace" });
			await panel.pressKey({ name: "delete" });
			await panel.pressKey({ name: "right" });
			expect(panel.view.goalEdit).toEqual({ text: "", caret: 0 });
		});

		it("counts a character beyond one code unit as one", async () => {
			const { panel } = await goalPanel(RUNNING);
			await panel.click(buildCell(fieldRow(panel)));
			await panel.pressKey({ text: "a😀" });
			await panel.pressKey({ name: "backspace" });
			expect(panel.view.goalEdit).toEqual({ text: "a", caret: 1 });
		});

		it("changes nothing on Esc", async () => {
			const { panel, presses } = await goalPanel(WithGoal);
			await panel.click(buildCell(fieldRow(panel)));
			await panel.pressKey({ text: "9" });
			await panel.pressKey(Esc);
			expect(panel.view.goalEdit).toBeNull();
			expect(presses()).toEqual([]);
		});

		it("takes no key at all with the field closed", async () => {
			const { panel, presses } = await goalPanel(WithGoal);
			const Strays: Key[] = [{ text: "p" }, Enter, Esc, { name: "left" }];
			for (const pressed of Strays) await panel.pressKey(pressed);
			expect(presses()).toEqual([]);
			expect(panel.view.goalEdit).toBeNull();
		});

		it.each([
			["2518,2520", "--goal=2518,2520"],
			["#2518", "--goal=#2518"],
			["drain #2518", "--goal=drain #2518"],
			["drain wc#2518", "--goal=drain wc#2518"],
			["unblock #2518", "--goal=unblock #2518"],
			["  unblock wc#2518 ", "--goal=unblock wc#2518"],
		])("sends %j through set --goal", async (typed, flag) => {
			const { panel, presses } = await goalPanel(WithGoal);
			await typeGoal(panel, typed);
			expect(presses()).toEqual([["set", flag, "--json"]]);
			expect(panel.view.goalEdit).toBeNull();
		});

		it.each(["--pause", "--help", "--", "--untick wc"])(
			"keeps typed %j to the one argument, so it reaches no other flag",
			async (typed) => {
				const { panel, presses } = await goalPanel(WithGoal, {}, fakeResolve);
				await typeGoal(panel, typed);
				await panel.pressKey(Enter);
				expect(presses()).toEqual([
					["set", "--goal-issues=wc#5,wc#7", `--goal-text=${typed}`, "--json"],
				]);
			},
		);

		describe("a topic", () => {
			const Ticked = {
				...WithGoal,
				repos: [
					{ name: "wc", root: "/h/wc", ticked: true, disabled: null },
					{ name: "off", root: "/h/off", ticked: false, disabled: null },
					{ name: "out", root: "/h/out", ticked: true, disabled: "opted out" },
				],
			};
			const texts = (panel: GoalPanel) =>
				rowsAt(panel.view, AT, WIDE).map((r: { text: string }) => r.text);
			const rowOf = (panel: GoalPanel, text: string) =>
				rowWhere(panel, (r) => r.text === text);
			const SaveTwo = "Save these 2 · Enter";
			const Cancel = "Cancel · Esc";

			it("says it is resolving, writing nothing, from the ticked repos alone", async () => {
				let finish: (found: TopicResult) => void = noop;
				const resolve = vi.fn<TopicResolver>(
					() =>
						new Promise<TopicResult>((done) => {
							finish = done;
						}),
				);
				const { panel, presses } = await goalPanel(Ticked, {}, resolve);
				const typed = typeGoal(panel, "clear Phase 0");
				await waitUntil("the resolver to be called", () =>
					expect(resolve).toHaveBeenCalled(),
				);
				expect(texts(panel)).toContain('resolving "clear Phase 0"…');
				const call = resolve.mock.calls[0];
				if (!call) throw new Error("resolve was never called");
				const [text, repos] = call;
				expect(text).toBe("clear Phase 0");
				expect(repos.map((r) => r.name)).toEqual(["wc"]);
				expect(presses()).toEqual([]);
				finish(await fakeResolve());
				await typed;
			});

			it("shows the set with titles, and saves it only on the confirm press", async () => {
				const { panel, presses } = await goalPanel(WithGoal, {}, fakeResolve);
				await typeGoal(panel, "clear Phase 0");
				const rows = rowsAt(panel.view, AT, WIDE);
				expect(rows).toEqual(
					expect.arrayContaining([
						expect.objectContaining({ text: "clear Phase 0" }),
						expect.objectContaining({ text: "#5", detail: "Speed the suite" }),
						expect.objectContaining({ text: "#7", detail: "Rename a flag" }),
					]),
				);
				expect(presses()).toEqual([]);
				await panel.click(buildCell(rowOf(panel, SaveTwo)));
				expect(presses()).toEqual([
					[
						"set",
						"--goal-issues=wc#5,wc#7",
						"--goal-text=clear Phase 0",
						"--json",
					],
				]);
				expect(panel.view.goalResolve).toBeNull();
			});

			it("holds the set in the Repos section's place, so no box moves under a click", async () => {
				const { panel, presses } = await goalPanel(Ticked, {}, fakeResolve);
				const before = texts(panel).findIndex((t) => t.startsWith("Repos"));
				await typeGoal(panel, "topic");
				expect(texts(panel).join("\n")).not.toContain("Repos");
				expect(texts(panel).indexOf("#5")).toBe(before);
				await panel.click(buildCell(rowOf(panel, "#5")));
				expect(presses()).toEqual([]);
				await panel.pressKey({ name: "escape" });
				expect(texts(panel).findIndex((t) => t.startsWith("Repos"))).toBe(
					before,
				);
			});

			it("offers nothing to save on the row Save lands on while it resolves", async () => {
				let finish: (found: TopicResult) => void = noop;
				const resolve = () =>
					new Promise<TopicResult>((done) => {
						finish = done;
					});
				const { panel, presses } = await goalPanel(WithGoal, {}, resolve);
				const typed = typeGoal(panel, "topic");
				await waitUntil("the Cancel row to show", () =>
					expect(texts(panel)).toContain(Cancel),
				);
				const saveRow = rowOf(panel, Cancel) - 1;
				await panel.click(buildCell(saveRow));
				expect(presses()).toEqual([]);
				await panel.click(buildCell(rowOf(panel, Cancel)));
				expect(panel.view.goalResolve).toBeNull();
				finish(await fakeResolve());
				await typed;
			});

			it("gives the read's fault, asking nothing, where the status has gone", async () => {
				const resolve = vi.fn(fakeResolve);
				const { panel, presses } = await goalPanel(WithGoal, {}, resolve);
				await panel.click(buildCell(fieldRow(panel)));
				panel.view.goalEdit = { text: "topic", caret: 5 };
				panel.view.status = null;
				panel.view.readError = "status --json: bad";
				await panel.pressKey(Enter);
				expect(resolve).not.toHaveBeenCalled();
				expect(panel.view.presses.goal.note).toMatchObject({
					reason: "Topic not resolved",
					remedy: "status --json: bad",
				});
				expect(presses()).toEqual([]);
			});

			it("clears a held reason on a repo press", async () => {
				const { panel } = await goalPanel(Ticked, {}, async () => ({
					why: "no repo is ticked",
				}));
				await typeGoal(panel, "topic");
				expect(panel.view.presses.goal.note?.held).toBe(true);
				await panel.click(buildCell(rowOf(panel, "[✓] wc")));
				expect(panel.view.presses.goal.note).toBeNull();
			});

			it("names each ref's repo and counts what was dropped where the set spans repos", async () => {
				const { panel } = await goalPanel(WithGoal, {}, async () => ({
					issues: [
						{ repo: "wc", number: 5, title: "A" },
						{ repo: "books", number: 5, title: "B" },
					],
					dropped: 1,
				}));
				await typeGoal(panel, "topic");
				expect(texts(panel)).toEqual(
					expect.arrayContaining([
						"wc#5",
						"books#5",
						"1 dropped: not open in a ticked repo",
					]),
				);
			});

			it.each([
				["Esc", (p: GoalPanel) => p.pressKey({ name: "escape" })],
				["its row", (p: GoalPanel) => p.click(buildCell(rowOf(p, Cancel)))],
				["the switch", (p: GoalPanel) => p.click(buildCell(switchRow(p)))],
			])("cancels on %s, leaving the old goal", async (_, cancel) => {
				const { panel, presses } = await goalPanel(WithGoal, {}, fakeResolve);
				await typeGoal(panel, "topic");
				await cancel(panel);
				expect(presses()).toEqual([]);
				expect(panel.view.goalResolve).toBeNull();
				expect(goalRows(panel.view)[1].text).toContain("drain #2518");
			});

			it("aborts the call on Esc, and a late answer shows nothing", async () => {
				let finish: (found: TopicResult) => void = noop;
				let aborted: AbortSignal | undefined;
				const resolve = (_t: string, _r: unknown, signal: AbortSignal) => {
					aborted = signal;
					return new Promise<TopicResult>((done) => {
						finish = done;
					});
				};
				const { panel } = await goalPanel(WithGoal, {}, resolve);
				const typed = typeGoal(panel, "topic");
				await waitUntil("the resolver to get its abort signal", () =>
					expect(aborted).toBeDefined(),
				);
				await panel.pressKey({ name: "escape" });
				expect(aborted?.aborted).toBe(true);
				finish(await fakeResolve());
				await typed;
				expect(panel.view.goalResolve).toBeNull();
				expect(panel.view.presses.goal.note).toBeNull();
			});

			it("shows a failure's reason past the note time, the old goal in place", async () => {
				const { panel, presses } = await goalPanel(WithGoal, {}, async () => ({
					why: "the model named no issue",
				}));
				await typeGoal(panel, "topic");
				const shown = rowsAt(panel.view, AT + 3_600_000, WIDE).map(
					(r: { text: string }) => r.text,
				);
				expect(shown).toContain("Topic not resolved");
				expect(shown).toContain("the model named no issue");
				expect(presses()).toEqual([]);
				expect(goalRows(panel.view)[1].text).toContain("drain #2518");
			});

			it("shows `set`'s refusal of a confirmed set, the old goal in place", async () => {
				const { panel } = await goalPanel(
					WithGoal,
					{
						code: 1,
						stdout: buildRefusedStdout("wc#5 is closed", "name an open issue"),
					},
					fakeResolve,
				);
				await typeGoal(panel, "topic");
				await panel.pressKey(Enter);
				expect(texts(panel)).toContain("wc#5 is closed");
				expect(goalRows(panel.view)[1].text).toContain("drain #2518");
			});

			it("reopens the field from the topic on a click on it", async () => {
				const { panel } = await goalPanel(WithGoal, {}, fakeResolve);
				await typeGoal(panel, "topic");
				await panel.click(buildCell(rowOf(panel, "topic")));
				expect(panel.view.goalEdit?.text).toBe("topic");
				expect(panel.view.goalResolve).toBeNull();
			});

			it("keeps a confirmed set as resolved through later reads, asking again only on a new resolve", async () => {
				const resolve = vi.fn(fakeResolve);
				const Saved = {
					...RUNNING,
					goal: buildGoalOf({
						form: "topic",
						text: "clear Phase 0",
						refs: [{ repo: "wc", number: 5 }],
					}),
				};
				const { panel } = await goalPanel(Saved, {}, resolve);
				await panel.refreshStatus();
				await panel.refreshStatus();
				expect(resolve).not.toHaveBeenCalled();
				await panel.click(buildCell(fieldRow(panel)));
				await panel.pressKey(Enter);
				expect(resolve).toHaveBeenCalledTimes(1);
			});

			it("leaves keys alone but Enter and Esc", async () => {
				const { panel, presses } = await goalPanel(WithGoal, {}, fakeResolve);
				await typeGoal(panel, "topic");
				await panel.pressKey({ text: "x" });
				expect(panel.view.goalResolve?.text).toBe("topic");
				expect(presses()).toEqual([]);
			});
		});

		it("closes on a blank Enter with no goal, setting nothing", async () => {
			const { panel, presses } = await goalPanel(RUNNING);
			await panel.click(buildCell(fieldRow(panel)));
			await panel.pressKey({ text: "   " });
			await panel.pressKey(Enter);
			expect(panel.view.goalEdit).toBeNull();
			expect(panel.view.presses.goal.pending).toBeNull();
			expect(presses()).toEqual([]);
		});

		it("clears the goal on a blank Enter", async () => {
			const { panel, presses } = await goalPanel(WithGoal);
			await panel.click(buildCell(fieldRow(panel)));
			for (const _ of panel.view.goalEdit?.text ?? "")
				await panel.pressKey({ name: "backspace" });
			expect(panel.view.goalEdit?.text).toBe("");
			await panel.pressKey(Enter);
			expect(panel.view.goalEdit).toBeNull();
			expect(presses()).toEqual([["set", "--clear-goal", "--json"]]);
		});

		it("shows the new goal once a read shows it", async () => {
			const { panel, show } = await goalPanel(WithGoal);
			show({
				...RUNNING,
				goal: buildGoalOf({ text: "#7", set: null, open: null }),
			});
			await typeGoal(panel, "#7");
			expect(panel.view.presses.goal.pending).toBeNull();
			expect(goalRows({ ...panel.view })[1].text).toBe("#7");
		});

		it("drops what was typed on a click elsewhere, which still acts once", async () => {
			const { panel, presses } = await goalPanel(WithGoal);
			await panel.click(buildCell(fieldRow(panel)));
			await panel.pressKey({ text: "9" });
			await panel.click(buildCell(AWAY_ROW));
			expect(panel.view.goalEdit).toBeNull();
			expect(presses()).toEqual([["set", "--away", "--json"]]);
		});

		it("stays open on a click on itself", async () => {
			const { panel } = await goalPanel(WithGoal);
			await panel.click(buildCell(fieldRow(panel)));
			await panel.pressKey({ text: "9" });
			await panel.click(buildCell(fieldRow(panel)));
			expect(panel.view.goalEdit?.text).toBe("drain #25189");
		});

		it("closes on a second press of the switch with no goal, setting nothing", async () => {
			const { panel, presses } = await goalPanel(RUNNING);
			await panel.click(buildCell(switchRow(panel)));
			await panel.click(buildCell(switchRow(panel)));
			expect(panel.view.goalEdit).toBeNull();
			expect(presses()).toEqual([]);
		});

		it("cannot open while a press is pending", async () => {
			const { panel } = await goalPanel(WithGoal);
			panel.view.presses.goal.pending = { on: true, landed: false };
			await panel.click(buildCell(fieldRow(panel)));
			expect(panel.view.goalEdit).toBeNull();
		});
	});

	describe("a refused goal", () => {
		const NotTicked = buildRefusedStdout(
			"wc#5 is in wc, which is not ticked",
			"tick wc first",
			"wc",
		);

		it("shows in place, naming the box, and leaves the old goal showing", async () => {
			const { panel, presses } = await goalPanel(WithGoal, {
				code: 2,
				stdout: NotTicked,
			});
			await typeGoal(panel, "wc#5");
			expect(panel.view.presses.goal.pending).toBeNull();
			expect(presses()).toEqual([["set", "--goal=wc#5", "--json"]]);
			const rows: Row[] = rowsAt(panel.view, AT, WIDE);
			const at = rows.findIndex((r) => r.text.startsWith("Goal"));
			expect(stateOf(rows[at])).toBe("on");
			expect(rows.slice(at + 1, at + 4).map(textOf)).toEqual([
				"drain #2518 — 5 open, 2 takeable, 1 running",
				"wc#5 is in wc, which is not ticked",
				"tick wc first",
			]);
			expect(panel.view.presses.goal).toMatchObject({
				pending: null,
				note: {
					reason: "wc#5 is in wc, which is not ticked",
					remedy: "tick wc first",
					box: "wc",
				},
			});
		});

		it("shows in the Repos caption too, naming the box at fault, the boxes staying put", async () => {
			const Repo = { root: "/h/wc", ticked: false, disabled: null };
			const status = { ...WithGoal, repos: [{ ...Repo, name: "wc" }] };
			const { panel } = await goalPanel(status, {
				code: 1,
				stdout: NotTicked,
			});
			const before: Row[] = rowsAt(panel.view, AT, WIDE);
			const boxBefore = before.findIndex((r) => nameOf(r) === "wc");
			await typeGoal(panel, "wc#5");
			const rows: Row[] = rowsAt(panel.view, AT, WIDE);
			expect(rows).toHaveLength(before.length);
			const box = rows.findIndex((r) => nameOf(r) === "wc");
			const said = "wc: wc#5 is in wc, which is not ticked; tick wc first";
			expect(box).toBe(boxBefore);
			expect(
				rows[rows.findIndex((r) => r.text.startsWith("Repos")) + 1].text,
			).toBe(said);
			await panel.click(buildCell(fieldRow(panel)));
			const edited: Row[] = rowsAt(panel.view, AT, WIDE);
			expect(edited.map(textOf)).not.toContain(said);
		});

		it("shows stderr's first line where the command died before its object", async () => {
			const { panel } = await goalPanel(WithGoal, {
				code: 1,
				stderr: "spawn node ENOENT\nmore\n",
			});
			await typeGoal(panel, "wc#5");
			expect(panel.view.presses.goal.note).toMatchObject({
				reason: "spawn node ENOENT",
				remedy: null,
			});
		});

		it("is gone on the next edit", async () => {
			const { panel } = await goalPanel(WithGoal, {
				code: 2,
				stdout: NotTicked,
			});
			await typeGoal(panel, "wc#5");
			await panel.click(buildCell(fieldRow(panel)));
			expect(panel.view.presses.goal.note).toBeNull();
			expect(panel.view.goalEdit?.text).toBe("drain #2518");
		});

		it("changes no row above the Goal section", async () => {
			const { panel } = await goalPanel(
				{ ...WithGoal, repos: [] },
				{ code: 2, stdout: NotTicked },
			);
			const others = () =>
				rowsAt(panel.view, AT, WIDE)
					.slice(0, switchRow(panel) - SWITCH_ROW)
					.map(textOf);
			const before = others();
			await typeGoal(panel, "wc#5");
			expect(others()).toEqual(before);
		});
	});

	describe("the frame", () => {
		const editing = (text: string, caret: number): Row[] => [
			{ text, role: "value", caret, control: { id: "goalField" } },
		];

		it("hides the cursor with no row being typed in", () => {
			const frame = buildFrame(rowsOf({ status: WithGoal }), 80, 60);
			expect(frame.startsWith(`${ESC}[?25l`)).toBe(true);
			expect(frame).not.toContain(`${ESC}[?25h`);
		});

		it("stands the cursor at the caret", () => {
			const frame = buildFrame(editing("drain #1", 2), 80, 60);
			expect(frame.endsWith(`${ESC}[2;5H${ESC}[?25h`)).toBe(true);
		});

		it("scrolls a long edit to keep the caret in view, cutting no end word", () => {
			const text = "x".repeat(50);
			const frame = buildFrame(editing(`${text}END`, 53), 24, 60);
			expect(frame).toContain("END");
			expect(frame).not.toContain("…");
			expect(frame.endsWith(`${ESC}[2;22H${ESC}[?25h`)).toBe(true);
		});

		it("shows no cursor where the row is below the pane", () => {
			const rows: Row[] = [{ text: "a", role: "value" }, ...editing("b", 1)];
			expect(buildFrame(rows, 80, 2)).not.toContain(`${ESC}[?25h`);
		});
	});
});

describe("the spacing scale", () => {
	const blankRunBefore = (drawn: Row[], text: string) => {
		const at = drawn.findIndex((r) => r.text.startsWith(text));
		let blanks = 0;
		while (drawn[at - blanks - 1]?.text === "") blanks += 1;
		return blanks;
	};
	const repos = [
		{ name: "wc", root: "/h/wc", ticked: true, disabled: null },
		{ name: "dv", root: "/h/dv", ticked: false, disabled: null },
	];
	const rows = rowsOf({
		status: { ...RUNNING, repos, overflow: [buildKey()] },
	});

	it("sets what Burn mode reports right under its title", () => {
		const burnMode = { on: true, disagreeing: [".claude2"], error: null };
		const drawn = rowsOf({ status: { ...RUNNING, repos, burnMode } });
		expect(blankRunBefore(drawn, "Off the routing file's settings")).toBe(0);
		expect(blankRunBefore(drawn, "Click runs")).toBe(0);
	});

	it.each([
		["the loop's block, under its title", LOOP_COUNT, 0],
		["the loop's line 2", WAITING_ROW, 0],
		["the plan switch, apart from the loop's lines", "Launch on", 1],
		["the plan rows, under the plan switch", "Weekly plan usage", 0],
		["the first plan", "  claude3", 0],
		["the credit rows, apart from the plans", "API credits left", 1],
		["Away, a new section", "Away", 2],
		["Burn mode, in Away's section", "Burn mode", 1],
		["the Goal, in Away's section", "Goal", 1],
		["the goal's field, under its title", "No goal", 0],
		["the caption under the field", "Click to change", 0],
		["the caption's second line", "Enter to save", 0],
		["Repos, a new section", "Repos", 2],
		["the note, under its title", "Unticked repos", 0],
		["the first box", "[✓] wc", 1],
		["the key hint", "↑↓ move", 1],
	])("sets the rows above %s", (_, text, blanks) => {
		expect(blankRunBefore(rows, text)).toBe(blanks);
	});
});

describe("the spare rows", () => {
	const drawAt = (height: number) =>
		rowsAt(buildView({ status: RUNNING }), LATER, WIDE, height);
	const full = drawAt(TALL);
	const spare = full.filter((r) => r.spare).length;

	it("are drawn where every row fits the pane, and dropped where one would not", () => {
		const fits = SWITCH_ROW + full.length - 1;
		expect(spare).toBeGreaterThan(0);
		expect(drawAt(fits)).toHaveLength(full.length);
		expect(drawAt(fits - 1)).toHaveLength(full.length - spare);
	});

	const Goal = {
		form: "topic",
		text: "drain the queue",
		refs: [],
		setAt: AT,
		open: 1,
		takeable: 0,
		running: 0,
		doneAt: null,
	};
	const Narrow = 48;
	const drawGoal = (over: object, height = TALL): Row[] =>
		rowsAt(
			buildView({ status: { ...RUNNING, goal: Goal }, ...over }),
			LATER,
			Narrow,
			height,
		);
	const atRest = SWITCH_ROW + drawGoal({}).length - 1;
	const longNote = buildNote(
		"the control file is busy",
		"re-run once it finishes",
	);

	it.each([
		["a press's message", atRest, buildNoted("away", longNote)],
		["a failed focus return", atRest, { focusNote: "no pane to go to" }],
		["an open goal field", atRest - 1, { goalEdit: { text: "x", caret: 1 } }],
	])(
		"stay as they are at rest through %s, so no control moves",
		(_, height, over) => {
			const spareIn = (rows: Row[]) => rows.filter((r) => r.spare).length;
			expect(drawGoal(over).length).not.toBe(drawGoal({}).length);
			expect(spareIn(drawGoal(over, height))).toBe(
				spareIn(drawGoal({}, height)),
			);
		},
	);
});

describe("the frame's controls", () => {
	const Dcs = `${ESC}P`;
	const repos = [{ name: "wc", root: "/h/wc", ticked: true, disabled: null }];
	const rows = rowsOf({ status: { ...RUNNING, repos } });
	const Tall = 60;
	const imagesOf = (frame: string) => frame.split(Dcs).length - 1;
	const controls = rows.filter((r) => stateOf(r));

	it("keeps the text controls where images are not on", () => {
		const frame = buildFrame(rows, 80, Tall);
		expect(frame).not.toContain(Dcs);
		expect(frame).toContain("[on]");
		expect(frame).toContain("[✓]");
	});

	it("draws every control as an image, its mark gone and its cells blank", () => {
		const frame = buildFrame(rows, 80, Tall, { images: true });
		expect(imagesOf(frame)).toBe(controls.length);
		expect(frame).not.toContain("[on]");
		expect(frame).not.toContain("[✓]");
		expect(frame).toContain("Refill loop      ");
		expect(frame).toContain(`${ESC}[${SWITCH_ROW};16H${Dcs}`);
	});

	it("draws text under the images first, and holds the frame until whole", () => {
		const frame = buildFrame(rows, 80, Tall, { images: true });
		expect(frame.startsWith(`${ESC}[?2026h`)).toBe(true);
		expect(frame.endsWith(`${ESC}[?2026l`)).toBe(true);
		expect(frame.indexOf(`${ESC}[J`)).toBeLessThan(frame.indexOf(Dcs));
	});

	it("keeps the text control on the pane's last row, where an image would scroll", () => {
		const repoRow = SWITCH_ROW + rows.findIndex((r) => nameOf(r) === "wc");
		const frame = buildFrame(rows.slice(0, repoRow - 1), 80, repoRow, {
			images: true,
		});
		expect(frame).toContain("[✓]");
		expect(imagesOf(frame)).toBe(controls.length - 1);
	});

	describe("after a scroll", () => {
		const secondControl = rows.indexOf(controls[1]);
		const scrolledRow = SWITCH_ROW + secondControl - 1;

		it("draws each control's image on the row it has moved to", () => {
			const frame = buildFrame(rows, 80, rows.length, {
				images: true,
				scroll: 1,
			});
			expect(frame).toContain(`${ESC}[${scrolledRow};`);
			expect(imagesOf(frame)).toBe(controls.length - 1);
		});

		it("hovers the control on the row the pointer rests on", () => {
			const cell = buildCell(scrolledRow);
			expect(findHoverCell(rows, cell, rows.length, 1)).toEqual(cell);
			expect(findHoverCell(rows, cell, rows.length, 0)).toBeNull();
		});
	});

	it("keeps the text control where the image would pass the row's end", () => {
		const frame = buildFrame(rows.slice(0, 1), 18, Tall, { images: true });
		expect(frame).not.toContain(Dcs);
	});

	it("grows only the hovered row's control", () => {
		const still = buildFrame(rows, 80, Tall, { images: true });
		const hovered = buildFrame(rows, 80, Tall, {
			images: true,
			hover: buildCell(SWITCH_ROW),
		});
		expect(hovered).not.toBe(still);
		expect(hovered.split(Dcs).slice(2)).toEqual(still.split(Dcs).slice(2));
	});

	it("hovers a row holding a control, and no other", () => {
		const hoverAt = (row: number) =>
			findHoverCell(rows, buildCell(row, 20), Tall, 0);
		expect(hoverAt(SWITCH_ROW)).toEqual(buildCell(SWITCH_ROW));
		expect(hoverAt(SWITCH_ROW + 1)).toBeNull();
		expect(hoverAt(SWITCH_ROW + 999)).toBeNull();
	});
});

describe("keys and focus", () => {
	const Status = {
		...RUNNING,
		mode: "normal",
		repos: [
			{ name: "a", root: "/a", ticked: true, disabled: null },
			{ name: "b", root: "/b", ticked: false, disabled: null },
			{ name: "c", root: "/c", ticked: false, disabled: "refillLoop is false" },
		],
		burnMode: { on: false, disagreeing: [], error: null },
	};
	const Walk = [
		"Refill",
		"Launch on",
		"Away",
		"Burn",
		"Goal  ",
		"No goal",
		"[✓] a",
		"[ ] b",
	];
	const Down: Key = { name: "down" };
	const Up: Key = { name: "up" };
	const Space: Key = { text: " " };
	const Escape: Key = { name: "escape" };
	const Enter: Key = { name: "enter" };

	async function buildCountingPanel(
		resolveTopic: TopicResolver = noTopic,
		held?: Promise<void>,
		{
			status = Status,
			height = TALL,
			columns = WIDE,
			returned = focusMoved,
		}: {
			status?: object;
			height?: number;
			columns?: number;
			returned?: typeof focusMoved;
		} = {},
	) {
		const calls: string[][] = [];
		let returns = 0;
		const run = async (argv: string[]) => {
			calls.push(argv);
			if (argv[0] === "status")
				return { code: 0, stdout: JSON.stringify(status), stderr: "" };
			await held;
			return { code: 0, stdout: "", stderr: "" };
		};
		const returnFocus = () => {
			returns += 1;
			return returned();
		};
		const panel = panelOver(run, run, resolveTopic, {
			returnFocus,
			height,
			columns,
		});
		await panel.refreshStatus();
		return {
			panel,
			returns: () => returns,
			presses: () => calls.filter((argv) => argv[0] !== "status"),
		};
	}
	type Panel = Awaited<ReturnType<typeof buildCountingPanel>>["panel"];
	const pointedText = (panel: Panel) =>
		(rowsAt(panel.view, AT, WIDE) as (Row & { pointed?: boolean })[])
			.filter((r) => r.pointed)
			.map(textOf);
	const rowOf = (panel: Panel, start: string) =>
		SWITCH_ROW +
		rowsAt(panel.view, AT, WIDE).findIndex((r: Row) =>
			r.text.startsWith(start),
		);
	async function pointAt(panel: Panel, start: string) {
		panel.takeFocus();
		for (const _ of Walk) {
			if (pointedText(panel)[0]?.startsWith(start)) return;
			await panel.pressKey(Down);
		}
		throw new Error(`never reached ${start}`);
	}

	describe("a pane too narrow for a row", () => {
		const Narrow = 24;
		const drawn = (panel: Panel) => rowsAt(panel.view, AT, Narrow);
		const narrowPanel = () =>
			buildCountingPanel(noTopic, undefined, { columns: Narrow });

		it("presses the control showing, below a wrapped row", async () => {
			const { panel, presses } = await narrowPanel();
			const rows = drawn(panel);
			expect(rows.length).toBeGreaterThan(rowsAt(panel.view, AT, WIDE).length);
			const box = rows.findIndex((r: Row) => r.text.startsWith("Away"));
			await panel.click(buildCell(SWITCH_ROW + box));
			expect(presses().flat()).toContain("--away");
		});

		it("presses a wrapped row's press from any of its rows", async () => {
			const { panel, presses } = await buildCountingPanel(noTopic, undefined, {
				columns: Narrow,
				status: STOPPED,
			});
			const isPress = (r: Row & { presses?: string }) => r.presses === "loop";
			const rows = drawn(panel);
			expect(rows.filter(isPress).length).toBeGreaterThan(1);
			await panel.click(buildCell(SWITCH_ROW + rows.findLastIndex(isPress)));
			expect(presses().flat()).toContain("--resume");
		});

		it("moves the pointer once over a control wrapped onto two rows", async () => {
			const goal = {
				form: "topic",
				text: "a goal far too long to sit on one row of this pane",
				refs: [],
				setAt: AT,
				open: 1,
				takeable: 0,
				running: 0,
				doneAt: null,
			};
			const { panel } = await buildCountingPanel(noTopic, undefined, {
				columns: Narrow,
				status: { ...Status, goal },
			});
			await pointAt(panel, "Goal");
			await panel.pressKey(Down);
			const pointed = drawn(panel).filter(
				(r: Row & { pointed?: boolean }) => r.pointed,
			);
			expect(pointed).toHaveLength(1);
			await panel.pressKey(Down);
			expect(pointedText(panel)[0]).toMatch(/^\[/);
		});
	});

	describe("a pane shorter than the rows", () => {
		const Short = BURN_ROW;
		const Columns = 60;
		const shortPanel = () =>
			buildCountingPanel(noTopic, undefined, { height: Short });
		const frameOf = (panel: Panel) =>
			buildFrame(panel.buildViewRows(), Columns, Short, {
				scroll: panel.view.scroll,
			});
		const clickOn = (frame: string, text: string) => {
			const found = frame.indexOf(text);
			const [row, column] =
				frame
					.slice(0, Math.max(found, 0))
					.match(/\[\d+;\d+H/g)
					?.at(-1)
					?.match(/\d+/g)
					?.map(Number) ?? [];
			if (row === undefined) throw new Error(`the frame drew no "${text}"`);
			return buildCell(row, column);
		};
		const drawnRowOf = (frame: string, text: string) =>
			clickOn(frame, text).row;
		const toBottom = (panel: Panel) => panel.scrollBy(99);

		it("brings the last box into view on the wheel", async () => {
			const { panel } = await shortPanel();
			expect(frameOf(panel)).not.toContain("[ ] b");
			toBottom(panel);
			expect(frameOf(panel)).toContain("[ ] b");
		});

		it("presses the row showing on a click after scrolling", async () => {
			const { panel, presses } = await shortPanel();
			toBottom(panel);
			await panel.click(clickOn(frameOf(panel), "[ ] b"));
			expect(presses()).toEqual([["set", "--tick", "b", "--json"]]);
		});

		it("presses nothing on the row above the first drawn with nothing above it", async () => {
			const { panel, presses } = await shortPanel();
			await panel.click(buildCell(SWITCH_ROW - 1));
			expect(presses()).toEqual([]);
			expect(panel.view.scroll).toBe(0);
		});

		it("scrolls, pressing nothing, on a click on either mark", async () => {
			const { panel, presses } = await shortPanel();
			await panel.click(buildCell(Short));
			expect(panel.view.scroll).toBeGreaterThan(0);
			await panel.click(buildCell(SWITCH_ROW - 1));
			expect(panel.view.scroll).toBe(0);
			expect(presses()).toEqual([]);
		});

		it("keeps a typed goal open through a click on a mark", async () => {
			const { panel } = await shortPanel();
			panel.scrollBy(2);
			await panel.click(clickOn(frameOf(panel), "No goal"));
			await panel.click(buildCell(Short));
			expect(panel.view.goalEdit).not.toBeNull();
		});

		it("stops at each end, the last row on the pane's last line", async () => {
			const { panel } = await shortPanel();
			panel.scrollBy(-1);
			expect(frameOf(panel)).toContain("Refill loop");
			toBottom(panel);
			const last = panel.buildViewRows().at(-1)?.text;
			if (last === undefined) throw new Error("the panel drew no row");
			expect(drawnRowOf(frameOf(panel), last)).toBe(Short);
			panel.scrollBy(-99);
			expect(frameOf(panel)).toContain("Refill loop");
		});

		it("draws from a kept scroll only as far as the rows now reach", async () => {
			const { panel } = await shortPanel();
			toBottom(panel);
			const fewer = panel.buildViewRows().slice(0, Short - 1);
			const frame = buildFrame(fewer, Columns, Short, {
				scroll: panel.view.scroll,
			});
			expect(frame).toContain("Refill loop");
		});

		it("marks the way more rows lie, on neither where all fit", async () => {
			const { panel } = await shortPanel();
			const marks = () => [
				frameOf(panel).includes("↑ more"),
				frameOf(panel).includes("↓ more"),
			];
			expect(marks()).toEqual([false, true]);
			panel.scrollBy(1);
			expect(marks()).toEqual([true, true]);
			toBottom(panel);
			expect(marks()).toEqual([true, false]);
			const all = buildFrame(panel.buildViewRows(), Columns, TALL);
			expect(all).not.toMatch(/[↑↓] more/);
		});

		it("rubs out the mark above once back at the top", async () => {
			const { panel } = await shortPanel();
			expect(frameOf(panel)).toContain(`${ESC}[1;3H`);
			expect(frameOf(panel)).not.toContain("↑ more");
		});

		it("takes the key hint along on reaching the last control", async () => {
			const { panel } = await shortPanel();
			panel.takeFocus();
			for (const _ of Walk) await panel.pressKey(Down);
			expect(frameOf(panel)).toContain("Esc leave");
		});

		it("parks a control walked down to clear of the pane's last row", async () => {
			const { panel } = await shortPanel();
			await pointAt(panel, "Goal  ");
			expect(drawnRowOf(frameOf(panel), "Goal  ")).toBeLessThan(Short);
		});

		it("walks the pointer to the last box, bringing it into view", async () => {
			const { panel, presses } = await shortPanel();
			panel.takeFocus();
			for (const _ of Walk) await panel.pressKey(Down);
			expect(pointedText(panel)[0]).toMatch(/b$/);
			expect(frameOf(panel)).toContain("❯");
			await panel.pressKey(Space);
			expect(presses()).toEqual([["set", "--tick", "b", "--json"]]);
		});

		it("brings the pointer's control back on space, pressing nothing", async () => {
			const { panel, presses } = await shortPanel();
			panel.takeFocus();
			toBottom(panel);
			expect(frameOf(panel)).not.toContain("❯");
			await panel.pressKey(Space);
			expect(presses()).toEqual([]);
			expect(frameOf(panel)).toContain("❯");
		});

		const fieldScrolledOff = async () => {
			const counted = await shortPanel();
			const { panel } = counted;
			panel.scrollBy(2);
			await panel.click(clickOn(frameOf(panel), "No goal"));
			expect(frameOf(panel)).toContain(`${ESC}[?25h`);
			panel.scrollBy(-99);
			expect(frameOf(panel)).not.toContain(`${ESC}[?25h`);
			return counted;
		};

		it("brings the field back on Enter rather than save it unseen", async () => {
			const { panel, presses } = await fieldScrolledOff();
			await panel.pressKey(Enter);
			expect(presses()).toEqual([]);
			expect(panel.view.goalEdit).not.toBeNull();
			expect(frameOf(panel)).toContain(`${ESC}[?25h`);
		});

		it("brings the field back on a key typed after scrolling away", async () => {
			const { panel } = await fieldScrolledOff();
			await panel.pressKey({ text: "x" });
			expect(frameOf(panel)).toContain(`${ESC}[?25h`);
		});

		it("brings Save into view when a topic's issues arrive, and Enter then saves", async () => {
			const found = {
				issues: [{ repo: "a", number: 5, title: "Speed the suite" }],
				dropped: 0,
			};
			const { panel, presses } = await buildCountingPanel(
				async () => found,
				undefined,
				{ height: Short },
			);
			panel.scrollBy(2);
			await panel.click(clickOn(frameOf(panel), "No goal"));
			await panel.pressKey({ text: "speed" });
			await panel.pressKey(Enter);
			expect(frameOf(panel)).toContain("Save this one");
			await panel.pressKey(Enter);
			expect(presses().flat()).toContain("--goal-text=speed");
		});
	});

	describe("the pointer", () => {
		it("moves through every control, skipping a disabled box, and stops at each end", async () => {
			const { panel } = await buildCountingPanel();
			panel.takeFocus();
			const walked = [pointedText(panel)[0]];
			for (const _ of Walk) {
				await panel.pressKey(Down);
				walked.push(pointedText(panel)[0]);
			}
			expect(
				walked
					.slice(0, Walk.length)
					.map((t, i) => t?.startsWith(Walk[i] ?? "")),
			).toEqual(Walk.map(() => true));
			expect(walked.at(-1)).toBe(walked.at(-2));
			await panel.pressKey(Up);
			expect(pointedText(panel)[0]).toMatch(/a$/);
			for (const _ of Walk) await panel.pressKey(Up);
			expect(pointedText(panel)[0]).toMatch(/^Refill/);
		});

		it("marks no row while a field is open, as the arrows do not move then", async () => {
			const { panel } = await buildCountingPanel();
			panel.takeFocus();
			await panel.click(buildCell(rowOf(panel, "No goal")));
			expect(pointedText(panel)).toEqual([]);
		});

		it("shows on the first arrow where the terminal reports no focus", async () => {
			const { panel } = await buildCountingPanel();
			expect(pointedText(panel)).toEqual([]);
			await panel.pressKey(Down);
			expect(pointedText(panel)[0]).toMatch(/^Refill/);
		});

		it("draws in the column left of the rows, and erases when it moves off", async () => {
			const { panel } = await buildCountingPanel();
			panel.takeFocus();
			const frame = () => buildFrame(rowsAt(panel.view, AT, WIDE), 60, 50);
			expect(frame()).toContain(`${ESC}[${SWITCH_ROW};1H❯`);
			await panel.pressKey(Down);
			expect(frame()).toContain(`${ESC}[${SWITCH_ROW};1H `);
			expect(frame().match(/❯/g)).toHaveLength(1);
		});

		it("lists the hint under the last control, and drops it while typing", async () => {
			const { panel } = await buildCountingPanel();
			const last = () => rowsAt(panel.view, AT, WIDE).at(-1)?.text;
			const hint = "↑↓ move · space change · Esc leave";
			expect(last()).toBe(hint);
			await panel.click(buildCell(rowOf(panel, "No goal")));
			expect(last()).not.toBe(hint);
		});
	});

	describe("space", () => {
		it.each([
			["Refill", ["set", "--pause", "--json"]],
			["Launch on", ["set", "--launch-on", "~/.claude2", "--json"]],
			["Away", ["set", "--away", "--json"]],
			["[ ] b", ["set", "--tick", "b", "--json"]],
			["Burn", ["on"]],
		])("on %s runs what a click runs", async (start, argv) => {
			const clicked = await buildCountingPanel();
			await clicked.panel.click(buildCell(rowOf(clicked.panel, start)));
			const keyed = await buildCountingPanel();
			await pointAt(keyed.panel, start);
			await keyed.panel.pressKey(Space);
			expect(keyed.presses()).toEqual(clicked.presses());
			expect(keyed.presses()).toEqual([argv]);
		});

		it("on a set goal's switch runs what a click runs", async () => {
			const status = {
				...Status,
				goal: {
					form: "issues",
					text: "#5",
					set: [],
					open: 1,
					takeable: 1,
					running: 0,
					doneAt: null,
					readAt: AT,
				},
			};
			const clicked = await buildCountingPanel(noTopic, undefined, { status });
			await clicked.panel.click(buildCell(rowOf(clicked.panel, "Goal  ")));
			const keyed = await buildCountingPanel(noTopic, undefined, { status });
			await pointAt(keyed.panel, "Goal  ");
			await keyed.panel.pressKey(Space);
			expect(keyed.presses()).toEqual(clicked.presses());
			expect(keyed.presses()).toEqual([["set", "--clear-goal", "--json"]]);
		});

		it("keeps focus, for the next control", async () => {
			const { panel, returns } = await buildCountingPanel();
			await pointAt(panel, "Away");
			await panel.pressKey(Space);
			expect(returns()).toBe(0);
			expect(pointedText(panel)[0]).toMatch(/^Away/);
		});

		it("on the goal text opens the field, whose keys then type", async () => {
			const { panel, returns } = await buildCountingPanel();
			await pointAt(panel, "No goal");
			await panel.pressKey(Space);
			await panel.pressKey(Space);
			expect(panel.view.goalEdit?.text).toBe(" ");
			expect(returns()).toBe(0);
		});

		it.each([
			["with no pointer", false, Space],
			["pasted", true, { text: " ", pasted: true }],
			["twice in one read", true, { text: "  " }],
		])("does nothing %s", async (_label, pointed, pressed) => {
			const { panel, presses } = await buildCountingPanel();
			if (pointed) panel.takeFocus();
			await panel.pressKey(pressed);
			expect(presses()).toEqual([]);
		});
	});

	describe("a stray key", () => {
		it.each<[string, Key]>([
			["a letter", { text: "p" }],
			["Enter", Enter],
			["a left arrow", { name: "left" }],
			["backspace", { name: "backspace" }],
		])("%s changes nothing, on any control", async (_label, pressed) => {
			const { panel, presses, returns } = await buildCountingPanel();
			panel.takeFocus();
			for (const _step of Walk) {
				await panel.pressKey(pressed);
				await panel.pressKey(Down);
			}
			expect(presses()).toEqual([]);
			expect(returns()).toBe(0);
			expect(panel.view.goalEdit).toBeNull();
		});
	});

	describe("Esc", () => {
		it("leaves: the pointer goes, focus returns and nothing runs", async () => {
			const { panel, presses, returns } = await buildCountingPanel();
			panel.takeFocus();
			await panel.pressKey(Escape);
			expect(pointedText(panel)).toEqual([]);
			expect(returns()).toBe(1);
			expect(presses()).toEqual([]);
		});
	});

	describe("a click", () => {
		it("returns focus before its command ends", async () => {
			const { held, release } = heldUntil();
			const { panel, returns } = await buildCountingPanel(noTopic, held);
			const clicking = panel.click(buildCell(rowOf(panel, "Away")));
			expect(returns()).toBe(1);
			release();
			await clicking;
			expect(returns()).toBe(1);
		});

		it("returns focus off any control, so the focusing click cannot trap it", async () => {
			const { panel, presses, returns } = await buildCountingPanel();
			await panel.click(buildCell(SWITCH_ROW + 1));
			expect(returns()).toBe(1);
			expect(presses()).toEqual([]);
		});

		it("on the goal text keeps focus while typing, and clicking away gives it back", async () => {
			const { panel, returns } = await buildCountingPanel();
			await panel.click(buildCell(rowOf(panel, "No goal")));
			await panel.pressKey({ text: "#5" });
			expect(panel.view.goalEdit?.text).toBe("#5");
			expect(returns()).toBe(0);
			await panel.click(buildCell(SWITCH_ROW + 1));
			expect(returns()).toBe(1);
		});
	});

	describe("handing focus back", () => {
		it("returns once for two presses while the first return runs", async () => {
			const { held, release } = heldUntil();
			const { panel, returns } = await buildCountingPanel(noTopic, undefined, {
				returned: async () => {
					await held;
					return { code: 0, stdout: "", stderr: "" };
				},
			});
			const first = panel.pressKey(Escape);
			const second = panel.pressKey(Escape);
			release();
			await Promise.all([first, second]);
			expect(returns()).toBe(1);
		});

		it("does not return where a focus report says the founder has gone", async () => {
			const { panel, returns } = await buildCountingPanel();
			panel.takeFocus();
			panel.loseFocus();
			await panel.pressKey(Escape);
			expect(returns()).toBe(0);
		});

		it("shows why and keeps the pointer where the return fails", async () => {
			const { panel } = await buildCountingPanel(noTopic, undefined, {
				returned: async () => ({ code: 1, stdout: "", stderr: "no wt.exe" }),
			});
			panel.takeFocus();
			await panel.pressKey(Escape);
			const texts = rowsAt(panel.view, AT, WIDE).map(textOf);
			expect(texts).toContain("Focus stayed here: no wt.exe");
			expect(pointedText(panel)[0]).toMatch(/^Refill/);
		});

		it("clears that once a return works", async () => {
			let code = 1;
			const { panel } = await buildCountingPanel(noTopic, undefined, {
				returned: async () => ({ code, stdout: "", stderr: "no wt.exe" }),
			});
			await panel.pressKey(Escape);
			code = 0;
			await panel.pressKey(Escape);
			expect(panel.view.focusNote).toBeNull();
		});

		it("leaves on a miss, pressing nothing, but not while typing", async () => {
			const { panel, presses, returns } = await buildCountingPanel();
			await panel.missClick();
			expect(returns()).toBe(1);
			await panel.click(buildCell(rowOf(panel, "No goal")));
			await panel.missClick();
			expect(returns()).toBe(1);
			expect(presses()).toEqual([]);
		});
	});

	describe("the goal field", () => {
		async function typing(text: string, resolveTopic: TopicResolver = noTopic) {
			const open = await buildCountingPanel(resolveTopic);
			await open.panel.click(buildCell(rowOf(open.panel, "No goal")));
			await open.panel.pressKey({ text });
			return open;
		}

		it("gives focus back on Enter, as the goal goes off", async () => {
			const { panel, presses, returns } = await typing("#5");
			await panel.pressKey(Enter);
			expect(returns()).toBe(1);
			expect(presses()).toEqual([["set", "--goal=#5", "--json"]]);
		});

		it("gives focus back on Esc, saving nothing", async () => {
			const { panel, presses, returns } = await typing("#5");
			await panel.pressKey(Escape);
			expect(returns()).toBe(1);
			expect(presses()).toEqual([]);
		});

		it("gives focus back on a blank Enter", async () => {
			const { panel, returns } = await typing("  ");
			await panel.pressKey(Enter);
			expect(returns()).toBe(1);
		});

		it("holds focus through a topic to its save", async () => {
			const found = async () => ({
				issues: [{ repo: "a", number: 5, title: "Speed" }],
				dropped: 0,
			});
			const { panel, presses, returns } = await typing("make it fast", found);
			await panel.pressKey(Enter);
			expect(returns()).toBe(0);
			await panel.pressKey(Enter);
			expect(returns()).toBe(1);
			expect(presses()[0]?.[1]).toBe("--goal-issues=a#5");
		});

		it("gives focus back on a click elsewhere, the topic staying open", async () => {
			const found = async () => ({
				issues: [{ repo: "a", number: 5, title: "Speed" }],
				dropped: 0,
			});
			const { panel, returns } = await typing("make it fast", found);
			await panel.pressKey(Enter);
			expect(returns()).toBe(0);
			await panel.click(buildCell(rowOf(panel, "Away")));
			expect(returns()).toBe(1);
			expect(panel.view.goalResolve?.found).not.toBeNull();
		});

		it("does not pull focus back when a resolve fails after the founder left", async () => {
			const { held, release } = heldUntil();
			const answer = async () => {
				await held;
				return { why: "no reply" };
			};
			const { panel, returns } = await typing("make it fast", answer);
			const saving = panel.pressKey(Enter);
			panel.loseFocus();
			release();
			await saving;
			expect(returns()).toBe(0);
			expect(panel.view.goalResolve).toBeNull();
		});

		it("gives focus back on a topic's Esc", async () => {
			const found = async () => ({ issues: [], dropped: 0 });
			const { panel, returns } = await typing("make it fast", found);
			await panel.pressKey(Enter);
			await panel.pressKey(Escape);
			expect(returns()).toBe(1);
		});

		it("takes no Enter while a topic resolves, so focus waits on the answer", async () => {
			const { held, release } = heldUntil();
			const answer = async () => {
				await held;
				return { why: "no reply" };
			};
			const { panel, returns } = await typing("make it fast", answer);
			const saving = panel.pressKey(Enter);
			await panel.pressKey(Enter);
			expect(returns()).toBe(0);
			release();
			await saving;
			expect(returns()).toBe(1);
			expect(panel.view.goalResolve).toBeNull();
		});
	});
});
