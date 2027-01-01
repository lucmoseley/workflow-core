import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdmissionJson, MemoryBreakdown } from "./admission.js";
import {
	buildBlockText,
	buildTickRecord,
	buildVerdict,
	readConcurrencyStatus,
	readout,
	type TickMemory,
	type TickRecord,
	tickLimb,
	type UnlistedDir,
	type UnlistedRead,
} from "./concurrency.js";
import { noop } from "./noop.js";
import {
	CHECKOUTS_HELD,
	type Decision,
	FULL,
	NOTHING_LAUNCHABLE,
	PROBE_HOLD_WAIT,
	type TickInput,
} from "./refill-decide.js";
import {
	buildAwayConfig,
	buildSizedSeat,
	stateFileFake,
} from "./refill-loop-fixture.ts";
import { loopStateOf } from "./refill-state-testkit.ts";
import { settleTick } from "./refill-tick-settle.js";
import type { WindowsRead } from "./windows-memory.js";

const T0 = Date.parse("2026-10-28T00:00:00Z");
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const STALE_MS = 15 * MIN;
const iso = (ms: number) => new Date(ms).toISOString();
const unread = () => {
	throw new Error("read admission over a fresh tick");
};

const noArgv = () => null;

const record = (
	tick: Omit<
		Parameters<typeof buildTickRecord>[0],
		"liveChange" | "agents" | "argvOf" | "holdReread"
	> & { holdReread?: { admission: AdmissionJson | null } },
) =>
	buildTickRecord({
		holdReread: null,
		...tick,
		liveChange: 0,
		agents: null,
		argvOf: noArgv,
	});

const buildMinute = (ms: number, sessions: number | null) => ({
	ts: iso(ms),
	sessions,
});
const tickMemory = (): TickMemory => {
	const { memory } = record({
		input: buildInput(),
		decision: buildIdle("no free slot"),
		admission: buildAdmission(),
	});
	if (!memory) throw new Error("a tick read on an admission records memory");
	return { ...memory, largest: { name: "non-session processes", mb: 1400 } };
};

const buildTickAt = (
	ms: number,
	binding: string | null,
	also: string[] = [],
): TickRecord & { memory: TickMemory } => ({
	at: iso(ms),
	live: 4,
	ceiling: 6,
	working: null,
	binding: binding === null ? null : { limit: binding, why: `${binding} why` },
	also: also.map((limit) => ({ limit, why: `${limit} why` })),
	memory: tickMemory(),
});

const buildSeat = (week: number, session: number, fits = 9) =>
	buildSizedSeat("s", week, session, fits);
const buildInput = (over: Partial<TickInput> = {}): TickInput => ({
	now: T0,
	mode: "away",
	runFrom: T0,
	stopRequested: false,
	frontier: [],
	retroBundles: [],
	running: [],
	freeSlots: 0,
	seats: [buildSeat(10, 10)],
	overflow: [],
	history: [],
	lastActAt: {},
	...over,
});
const buildLaunched = (count: number): Decision => ({
	launches: Array.from({ length: count }, (_, i) => ({
		root: "/r",
		issues: [i + 1],
		prompt: `/implement ${i + 1}`,
		seat: "s",
		reason: "soonest reset",
	})),
	skipped: [],
	idle: null,
	held: [],
	resumes: [],
});
const buildIdle = (reason: string): Decision => ({
	launches: [],
	skipped: [],
	idle: { reason, detail: "" },
	held: [],
	resumes: [],
});
const emptyRow = { mb: 0, unknown: null };
const LIVE_COUNT = 6;
const MEMORY: MemoryBreakdown = {
	totalMb: null,
	rounding: "",
	free: emptyRow,
	live: { ...emptyRow, count: LIVE_COUNT, mb: 3600 },
	other: { ...emptyRow, mb: 1400, overlapMb: 0, largest: [] },
	pool: { ...emptyRow, mb: 300, drift: [] },
	finished: {
		...emptyRow,
		count: 0,
		reapable: null,
		reapableUnknown: null,
	},
	unlisted: { ...emptyRow, count: 0, dirs: [] },
	slots: { unknown: null },
	cpu: {
		full: false,
		slots: 2,
		sessions: 6,
		ceiling: 12,
		idleSpares: null,
		unknown: null,
	},
};

const buildAdmission = (over: Partial<AdmissionJson> = {}): AdmissionJson => ({
	ok: true,
	slots: 0,
	admit: false,
	reason: "no slot",
	availableMb: 4000,
	reservedMb: 0,
	reclaimedMb: 0,
	budgetMb: 2800,
	byMemory: 1,
	memorySlots: 1,
	drawNeedMb: 2000,
	nextNeedMb: 2400,
	floorMb: 794,
	marginMb: 300,
	held: [],
	landerMb: 0,
	gateMb: 0,
	heldRunMb: 0,
	precommitMb: 0,
	browserMb: 0,
	largeMb: 0,
	heavyStepMb: 0,
	typecheckReserveMb: 0,
	windowsChargeMb: 0,
	windowsCapped: false,
	testsHeld: 0,
	windows: { state: "absent" },
	guestFreeMb: null,
	noProcessCharged: 0,
	reclaimableError: null,
	sessions: 6,
	processes: null,
	processesError: null,
	cpuIsSoleHold: false,
	suites: 0,
	hungJobs: [],
	allowanceWarning: null,
	load: { overloaded: false, load1: 3, ceiling: 48 },
	cpu: {
		full: false,
		slots: 2,
		sessions: 6,
		ceiling: 12,
		idleSpares: null,
		unknown: null,
	},
	memory: MEMORY,
	...over,
});

describe("readout's time weighting (#3317)", () => {
	it.each([
		{
			name: "weights each minute line until the next, over uneven gaps",
			minutes: [
				buildMinute(T0, 2),
				buildMinute(T0 + 1 * MIN, 6),
				buildMinute(T0 + 4 * MIN, 0),
			],
			now: T0 + 5 * MIN,
			sustained: 5,
			activeHours: 4 / 60,
		},
		{
			name: "excludes the minutes no session works from the sustained figure",
			minutes: [
				buildMinute(T0, 0),
				buildMinute(T0 + 10 * MIN, 3),
				buildMinute(T0 + 12 * MIN, 0),
			],
			now: T0 + 20 * MIN,
			sustained: 3,
			activeHours: 2 / 60,
		},
		{
			name: "ends a line 15 minutes on where the recorder fell silent",
			minutes: [buildMinute(T0, 4), buildMinute(T0 + 2 * HOUR, 2)],
			now: T0 + 2 * HOUR + 15 * MIN,
			sustained: 3,
			activeHours: 0.5,
		},
		{
			name: "skips a line whose count is unread",
			minutes: [buildMinute(T0, null), buildMinute(T0 + 1 * MIN, 2)],
			now: T0 + 2 * MIN,
			sustained: 2,
			activeHours: 1 / 60,
		},
		{
			name: "reads no figure off no working minute",
			minutes: [buildMinute(T0, 0)],
			now: T0 + 5 * MIN,
			sustained: null,
			activeHours: 0,
		},
	])("$name", ({ minutes, now, sustained, activeHours }) => {
		const r = readout({ ticks: [], minutes, now, windowMs: 24 * HOUR });
		if (sustained === null) expect(r.sustained).toBeNull();
		else expect(r.sustained).toBeCloseTo(sustained, 9);
		expect(r.activeHours).toBeCloseTo(activeHours, 9);
	});

	it("counts only the window's share of a line that straddles its start", () => {
		const r = readout({
			ticks: [],
			minutes: [buildMinute(T0, 2), buildMinute(T0 + 10 * MIN, 0)],
			now: T0 + 10 * MIN,
			windowMs: 4 * MIN,
		});
		expect(r.activeHours).toBeCloseTo(4 / 60, 9);
	});

	it("charges each working minute to the tick verdict standing then, stale ones to the loop", () => {
		const r = readout({
			ticks: [buildTickAt(T0, "memory"), buildTickAt(T0 + 2 * MIN, null)],
			minutes: [
				buildMinute(T0, 3),
				buildMinute(T0 + 2 * MIN, 3),
				buildMinute(T0 + 3 * MIN, 3),
				buildMinute(T0 + 20 * MIN, 3),
				buildMinute(T0 + 21 * MIN, 0),
			],
			now: T0 + 22 * MIN,
			windowMs: 24 * HOUR,
		});
		expect(r.hours.memory).toBeCloseTo(2 / 60, 9);
		expect(r.hours.none).toBeCloseTo(1 / 60 + 15 / 60, 9);
		expect(r.hours["loop not running"]).toBeCloseTo(1 / 60, 9);
		expect(r.spread).toEqual({ "3": 1 });
	});

	it("buckets the spread by session count, ten and over sharing one", () => {
		const r = readout({
			ticks: [],
			minutes: [
				buildMinute(T0, 1),
				buildMinute(T0 + 1 * MIN, 12),
				buildMinute(T0 + 4 * MIN, 0),
			],
			now: T0 + 5 * MIN,
			windowMs: 24 * HOUR,
		});
		expect(r.spread).toEqual({ "1": 0.25, "10": 0.75 });
	});
});

describe("readout's verdict (#3317)", () => {
	it.each([
		{
			name: "reads the last tick's binding and also limits while it is fresh",
			ticks: [buildTickAt(T0, "allowance", ["memory", "CPU"])],
			now: T0 + STALE_MS,
			verdict: "allowance",
			also: ["memory", "CPU"],
		},
		{
			name: "reads loop not running once the last tick is over 15 minutes old",
			ticks: [buildTickAt(T0, "memory", ["CPU"])],
			now: T0 + STALE_MS + 1,
			verdict: "loop not running",
			also: [],
		},
		{
			name: "reads loop not running with no tick at all",
			ticks: [],
			now: T0,
			verdict: "loop not running",
			also: [],
		},
		{
			name: "reads none where the fresh tick found no limit failing",
			ticks: [buildTickAt(T0, null)],
			now: T0 + MIN,
			verdict: null,
			also: [],
		},
	])("$name", ({ ticks, now, verdict, also }) => {
		const r = readout({ ticks, minutes: [], now, windowMs: 24 * HOUR });
		expect(r.verdict?.limit ?? null).toBe(verdict);
		expect(r.also.map((f: { limit: string }) => f.limit)).toEqual(also);
	});

	it("prints the verdict, the also limits and memory's holder", () => {
		const r = buildVerdict({
			ticks: [buildTickAt(T0, "allowance", ["memory"])],
			now: T0 + 5 * MIN,
		});
		expect(buildBlockText(r, unread)).toBe(
			[
				`4 live at the last tick (${iso(T0)}), admission ceiling 6`,
				"bound by:  allowance — allowance why",
				"also:      memory (memory why)",
				"memory:    non-session processes holds most (1400 MB)",
			].join("\n"),
		);
	});

	it("prints the held-run reserve the last tick held (#5555)", () => {
		const tick = buildTickAt(T0, "memory");
		const r = buildVerdict({
			ticks: [{ ...tick, memory: { ...tick.memory, heldRunMb: 3000 } }],
			now: T0 + 5 * MIN,
		});
		expect(buildBlockText(r, unread)).toContain(
			"held run:  3000 MB held at the last tick for a queued run the memory rung holds (#5555)",
		);
		expect(
			buildBlockText(
				buildVerdict({ ticks: [buildTickAt(T0, "memory")], now: T0 + 5 * MIN }),
				unread,
			),
		).not.toContain("held run:");
	});

	it("reads the held-run reserve live where the last tick is stale (#5555)", () => {
		const r = buildVerdict({ ticks: [], now: T0 });
		expect(
			buildBlockText(
				r,
				() => ({ count: 0, mb: 0 }),
				() => 2256,
			),
		).toContain(
			"held run:  2256 MB held now for a queued run the memory rung holds (#5555)",
		);
	});

	it("names a record that would not read above the verdict", () => {
		const r = buildVerdict({
			ticks: [],
			now: T0,
			unreadable: ["/x/concurrency.jsonl — EACCES"],
		});
		expect(buildBlockText(r, () => ({ count: 0, mb: 0 }))).toMatch(
			/^unreadable: \/x\/concurrency.jsonl — EACCES\nno refill-loop tick recorded$/m,
		);
	});
});

describe("the unlisted watch (#3322, #3496, #3507)", () => {
	type Kept = UnlistedRead & { dirs: UnlistedDir[] };
	const buildRow = (
		count: number | null,
		unknown: string | null = null,
	): Kept => ({
		count,
		mb: count && count * 450,
		unknown,
		dirs: [],
	});
	const block = (
		age: number,
		kept: Kept | null,
		live: UnlistedRead | (() => UnlistedRead) = unread,
	) =>
		buildBlockText(
			readout({
				ticks: [
					{
						...buildTickAt(T0, "memory"),
						memory: { ...buildTickAt(T0, "memory").memory, unlisted: kept },
					},
				],
				minutes: [],
				now: T0 + age,
				windowMs: 24 * HOUR,
			}),
			typeof live === "function" ? live : () => live,
		);

	it("reads a fresh tick's row, never admission now", () => {
		expect(block(MIN, buildRow(2))).toContain(
			"unlisted:  2 session(s) outside admission's listing hold 900 MB at the last tick, charged no draw headroom (#2502)",
		);
	});

	it("reads admission now over a stale tick's row", () => {
		expect(block(STALE_MS + MIN, buildRow(0), buildRow(1))).toContain(
			"unlisted:  1 session(s) outside admission's listing hold 450 MB now, charged no draw headroom (#2502)",
		);
	});

	it("reads admission now where no tick is recorded", () => {
		const r = readout({ ticks: [], minutes: [], now: T0, windowMs: HOUR });
		expect(buildBlockText(r, () => buildRow(1))).toContain(
			"unlisted:  1 session(s) outside admission's listing hold 450 MB now",
		);
	});

	it.each([
		{
			name: "admission now could not read",
			age: STALE_MS + MIN,
			kept: buildRow(2),
			live: buildRow(null, "session listing: refused"),
			line: "unlisted:  unknown now — session listing: refused",
		},
		{
			name: "a fresh tick kept an unread row",
			age: MIN,
			kept: buildRow(null),
			live: unread,
			line: "unlisted:  unknown at the last tick — unread",
		},
	])("prints unknown where $name", ({ age, kept, live, line }) => {
		expect(block(age, kept, live)).toContain(line);
	});

	it("prints the reason a fresh tick's unlisted row went unread (#3507)", () => {
		const tick = record({
			input: buildInput(),
			decision: buildIdle("no free slot"),
			admission: buildAdmission({
				memory: {
					...MEMORY,
					unlisted: {
						count: null,
						mb: null,
						unknown: "no ids listed",
						dirs: [],
					},
				},
			}),
		});
		const r = readout({
			ticks: [tick],
			minutes: [],
			now: T0 + MIN,
			windowMs: HOUR,
		});
		expect(buildBlockText(r, unread)).toContain(
			"unlisted:  unknown at the last tick — no ids listed",
		);
	});

	const counted = { count: 2, mb: null, unknown: "pss: EACCES", dirs: [] };
	const heldLine = (when: string, why: string) =>
		`unlisted:  2 session(s) outside admission's listing hold ? MB ${when} (${why}), charged no draw headroom (#2502)`;

	it("names a counted row's unread memory on a fresh tick (#3509)", () => {
		const tick = record({
			input: buildInput(),
			decision: buildIdle("no free slot"),
			admission: buildAdmission({
				memory: { ...MEMORY, unlisted: counted },
			}),
		});
		const r = readout({
			ticks: [tick],
			minutes: [],
			now: T0 + MIN,
			windowMs: HOUR,
		});
		expect(buildBlockText(r, unread)).toContain(
			heldLine("at the last tick", "pss: EACCES"),
		);
	});

	it.each([
		{ name: "names", live: counted, why: "pss: EACCES" },
		{
			name: "marks unread",
			live: { ...counted, unknown: null },
			why: "unread",
		},
	])(
		"$name a counted row's unread memory on admission now (#3509)",
		({ live, why }) => {
			expect(block(STALE_MS + MIN, buildRow(0), live)).toContain(
				heldLine("now", why),
			);
		},
	);

	it.each<[string, number, Kept | null, UnlistedRead | (() => UnlistedRead)]>([
		["reads none", MIN, buildRow(0), unread],
		["carries no row", MIN, null, unread],
		[
			"is stale and admission now reads none",
			STALE_MS + MIN,
			buildRow(2),
			buildRow(0),
		],
	])("prints no line where the newest tick %s", (_, age, kept, live) => {
		expect(block(age, kept, live)).not.toContain("unlisted:");
	});
});

describe("a tick's failing limits, in their fixed order (#3317)", () => {
	it.each<{
		name: string;
		tick: Parameters<typeof record>[0];
		limits: string[];
	}>([
		{
			name: "orders every failing gate from the frontier to CPU",
			tick: {
				input: buildInput({ freeSlots: 1 }),
				decision: buildIdle(NOTHING_LAUNCHABLE),
				admission: buildAdmission({
					memorySlots: 0,
					cpu: {
						full: true,
						slots: 0,
						sessions: 12,
						ceiling: 12,
						idleSpares: null,
						unknown: null,
					},
				}),
			},
			limits: ["empty frontier", "memory", "CPU"],
		},
		{
			name: "puts the allowance after the frontier where a slot is free",
			tick: {
				input: buildInput({ freeSlots: 2, seats: [buildSeat(10, FULL)] }),
				decision: buildIdle(NOTHING_LAUNCHABLE),
				admission: buildAdmission({ memorySlots: 0 }),
			},
			limits: ["empty frontier", "allowance", "memory"],
		},
		{
			name: "reads a tick a probe hold idled as the probe hold, never an empty frontier (#4736)",
			tick: {
				input: buildInput({ freeSlots: 1 }),
				decision: buildIdle(PROBE_HOLD_WAIT),
				admission: buildAdmission({ memorySlots: 0 }),
			},
			limits: ["probe hold", "memory"],
		},
		{
			name: "reads a tick a checkout hold idled as that hold, as a probe hold's, never an empty frontier (#7112)",
			tick: {
				input: buildInput({ freeSlots: 1 }),
				decision: buildIdle(CHECKOUTS_HELD),
				admission: buildAdmission({ memorySlots: 0 }),
			},
			limits: ["checkout hold", "memory"],
		},
		{
			name: "reads a pause as the loop not running, no resource known to bind (#3856)",
			tick: {
				input: buildInput({ paused: { by: "founder", at: T0 } }),
				decision: buildIdle("paused by"),
				admission: null,
			},
			limits: ["loop not running"],
		},
		{
			name: "reads a stop request as the loop not running, resources after it",
			tick: {
				input: buildInput(),
				decision: { stop: "explicit", detail: "stop was requested" },
				admission: buildAdmission({ memorySlots: 0 }),
			},
			limits: ["loop not running", "memory"],
		},
		{
			name: "reads the allowance cut as allowance",
			tick: {
				input: buildInput(),
				decision: {
					launches: [],
					skipped: [],
					idle: { reason: "a plan resets", detail: ", its time unread" },
					held: [],
					resumes: [],
					planWait: { resets: null },
				},
				admission: buildAdmission(),
			},
			limits: ["allowance"],
		},
		{
			name: "judges no allowance where no slot is free",
			tick: {
				input: buildInput({ seats: [buildSeat(10, FULL)] }),
				decision: buildIdle("no free slot"),
				admission: buildAdmission({ memorySlots: 0 }),
			},
			limits: ["memory"],
		},
		{
			name: "reads an overloaded machine as CPU",
			tick: {
				input: buildInput(),
				decision: buildIdle("no free slot"),
				admission: buildAdmission({
					load: { overloaded: true, load1: 60, ceiling: 48 },
				}),
			},
			limits: ["CPU"],
		},
		{
			name: "names Windows memory where a queued test run is held on it (#4956)",
			tick: {
				input: buildInput(),
				decision: buildIdle("no free slot"),
				admission: buildAdmission({ testsHeld: 2 }),
			},
			limits: ["Windows memory"],
		},
		{
			name: "names Windows memory, not memory, where its charge cost the last slot (#4956)",
			tick: {
				input: buildInput(),
				decision: buildIdle("no free slot"),
				admission: buildAdmission({
					memorySlots: 0,
					windowsCapped: true,
					windowsChargeMb: 1200,
				}),
			},
			limits: ["Windows memory"],
		},
		{
			name: "puts memory before a held test run where guest memory prices no slot either",
			tick: {
				input: buildInput(),
				decision: buildIdle("no free slot"),
				admission: buildAdmission({ memorySlots: 0, testsHeld: 1 }),
			},
			limits: ["memory", "Windows memory"],
		},
		{
			name: "finds nothing failing on a tick that launched",
			tick: {
				input: buildInput({ freeSlots: 2 }),
				decision: buildLaunched(1),
				admission: buildAdmission({ slots: 2 }),
			},
			limits: [],
		},
		{
			name: "reads an unread admission as memory admitting no slot",
			tick: {
				input: buildInput(),
				decision: buildIdle("no free slot"),
				admission: null,
			},
			limits: ["memory"],
		},
	])("$name", ({ tick, limits }) => {
		const r = record(tick);
		expect([r.binding, ...r.also].flatMap((f) => (f ? [f.limit] : []))).toEqual(
			limits,
		);
	});

	it("records the first as binding, the rest as also, and memory's largest holder", () => {
		const r = record({
			input: buildInput(),
			decision: buildIdle("no free slot"),
			admission: buildAdmission({
				memorySlots: 0,
				held: [
					{
						field: "landerMb",
						mb: 2200,
						holding: "the lander's suite",
						term: "lander",
					},
				],
				cpu: {
					full: true,
					slots: 0,
					sessions: 12,
					ceiling: 12,
					idleSpares: null,
					unknown: null,
				},
			}),
		});
		expect(r).toMatchObject({
			at: iso(T0),
			live: 6,
			ceiling: 6,
			binding: {
				limit: "memory",
				why: "the lander reserve holds most (2200 MB)",
			},
			also: [{ limit: "CPU", why: "12 sessions fill the ceiling of 12" }],
			memory: { rows: { live: 3600, other: 1400, pool: 300, finished: 0 } },
		});
	});

	it("carries the Windows reading, the guest's free memory, the type-check reserve and the no-process sessions charged it judged on (#4956, #5706)", () => {
		const windows: WindowsRead = {
			state: "fresh",
			mb: 1100,
			ageS: 40,
			pagesIn: 2000,
		};
		const r = record({
			input: buildInput(),
			decision: buildIdle("no free slot"),
			admission: buildAdmission({
				memorySlots: 0,
				windowsCapped: true,
				windowsChargeMb: 1200,
				typecheckReserveMb: 615,
				testsHeld: 0,
				guestFreeMb: 1300,
				noProcessCharged: 2,
				windows,
			}),
		});
		expect(r.binding).toEqual({
			limit: "Windows memory",
			why: "1200 MB of the guest's free memory is more than Windows can back",
		});
		expect(r.memory).toMatchObject({
			windows,
			guestFreeMb: 1300,
			noProcessCharged: 2,
			windowsChargeMb: 1200,
			typecheckReserveMb: 615,
			testsHeld: 0,
		});
	});

	it("carries the breakdown's unlisted row (#3322)", () => {
		const unlisted = {
			count: 1,
			mb: 420,
			dirs: [{ dir: "~/.claude-b", count: 1 }],
		};
		const r = record({
			input: buildInput(),
			decision: buildIdle("no free slot"),
			admission: buildAdmission({
				memory: {
					...MEMORY,
					unlisted: { ...unlisted, unknown: null },
				},
			}),
		});
		expect(r.memory?.unlisted).toEqual({ ...unlisted, unknown: null });
	});

	it("counts each seat's sessions in needs input but the last-typed seat's, null off an unread listing (#5293)", () => {
		const waiting = (
			rows: import("./agent-liveness.js").AgentRecord[] | null,
			typedSeat: string | null,
		) =>
			buildTickRecord({
				input: buildInput({ freeSlots: 0, typedSeat }),
				decision: buildLaunched(0),
				admission: buildAdmission({ slots: 0 }),
				holdReread: null,
				liveChange: 0,
				agents: rows,
				argvOf: noArgv,
			}).waiting;
		const buildAsking = (sessionId: string, on: string, cwd?: string) => ({
			sessionId,
			state: "needs_input",
			seat: on,
			...(cwd ? { cwd } : {}),
		});
		const listed = [
			buildAsking("a", "/h/.claude2", "/h/mantahostels/.claude/worktrees/x"),
			buildAsking("b", "/h/.claude3"),
			buildAsking("c", "/h/.claude2"),
			{ sessionId: "d", state: "working", seat: "/h/.claude2" },
			{ sessionId: "e", state: "needs_input" },
		];
		expect(waiting(listed, "/h/.claude3")).toEqual([
			{
				seat: "/h/.claude2",
				count: 2,
				cwd: "/h/mantahostels/.claude/worktrees/x",
			},
		]);
		expect(waiting(listed, null)).toHaveLength(2);
		expect(waiting([buildAsking("b", "/h/.claude3")], "/h/.claude3")).toEqual(
			[],
		);
		expect(waiting(null, "/h/.claude3")).toBeNull();
	});

	it("records the allowance limit when only the billing bar leaves no seat (#8717)", () => {
		const bindingUnder = (billingStops: { seat: string; since: number }[]) =>
			record({
				input: buildInput({ freeSlots: 1, billingStops, now: T0 + MIN }),
				decision: buildIdle("no plan has room right now"),
				admission: buildAdmission(),
			}).binding?.limit;
		expect(bindingUnder([])).toBeUndefined();
		expect(bindingUnder([{ seat: "s", since: T0 }])).toBe("allowance");
	});

	it("counts the tick's own launches as live, leaving the ceiling where admission set it (#3770)", () => {
		const r = buildTickRecord({
			input: buildInput({ freeSlots: 2 }),
			decision: buildLaunched(2),
			admission: buildAdmission({ slots: 2 }),
			holdReread: null,
			liveChange: 2,
			agents: null,
			argvOf: noArgv,
		});
		expect(r.live).toBe(LIVE_COUNT + 2);
		expect(r.ceiling).toBe(LIVE_COUNT + 2);
	});

	it("takes a session the tick stopped off the live count, leaving the ceiling where admission set it (#3778)", () => {
		const r = buildTickRecord({
			input: buildInput({ freeSlots: 0 }),
			decision: buildLaunched(0),
			admission: buildAdmission({ slots: 0 }),
			holdReread: null,
			liveChange: -1,
			agents: null,
			argvOf: noArgv,
		});
		expect(r.live).toBe(LIVE_COUNT - 1);
		expect(r.ceiling).toBe(LIVE_COUNT);
	});

	describe("a launch refused on admission mid-tick (#7329)", () => {
		const buildMember = (root: string, n: number) => ({
			root,
			issues: [n],
			prompt: `/implement ${n}`,
			seat: "s",
			reason: "soonest reset" as const,
		});
		const buildSettledRecord = (refusedRoot: string | null) => {
			const input = buildInput({ freeSlots: 4 });
			const decision: Decision = {
				launches: [
					buildMember("/a", 1),
					buildMember("/a", 2),
					buildMember("/b", 3),
				],
				skipped: [],
				idle: null,
				held: [],
				resumes: [],
			};
			const state = loopStateOf(null);
			const settled = settleTick(
				{
					input,
					decision,
					state,
					judged: [],
					probes: [],
					read: null,
					probeBrokenRoots: [],
				},
				{
					readControl: () => ({
						control: {
							runFrom: T0,
							stopRequested: false,
							seats: [],
							scope: buildAwayConfig([]),
						},
						damaged: null,
					}),
					launchBatch: (batch) =>
						batch[0].root === refusedRoot
							? {
									launched: [],
									refused: batch.map((launch) => ({
										launch,
										reason: "slots 0 — HOLD: held",
									})),
									heldOnAdmission: true,
								}
							: {
									launched: batch.map((l) => ({
										...l,
										jobId: "job",
										launchedAt: T0,
										finishedAt: null,
									})),
									refused: [],
								},
					resumeHeld: (_resumes, launches) => ({
						launches,
						started: 0,
						waiting: false,
					}),
					runReview: (lastRunOn) => lastRunOn,
					updateState: stateFileFake(state, []),
					readOmittedDirs: () => [],
					readParkMarkersOrNull: () => [],
					log: noop,
					now: () => T0,
				},
			);
			return buildTickRecord({
				input,
				decision: settled.decision,
				admission: buildAdmission({ slots: 4 }),
				holdReread: settled.heldOnAdmission
					? { admission: buildAdmission({ testsHeld: 1 }) }
					: null,
				liveChange: settled.launched,
				agents: null,
				argvOf: noArgv,
			});
		};

		it("records no room left and binds on the re-read's limit", () => {
			const r = buildSettledRecord("/b");
			expect(r.live).toBe(LIVE_COUNT + 2);
			expect(r.ceiling).toBe(r.live);
			expect(r.binding).toEqual({
				limit: "Windows memory",
				why: "1 queued run(s) are held on it",
			});
		});

		it.each([
			{ name: "every launch admits", refusedRoot: null, launched: 3 },
			{
				name: "a later batch launches past the hold",
				refusedRoot: "/a",
				launched: 1,
			},
		])(
			"keeps the opening admission's ceiling where $name",
			({ refusedRoot, launched }) => {
				const r = buildSettledRecord(refusedRoot);
				expect(r.live).toBe(LIVE_COUNT + launched);
				expect(r.ceiling).toBe(LIVE_COUNT + 4);
				expect(r.binding).toBeNull();
			},
		);

		it.each([
			{
				name: "an overloaded CPU",
				admission: buildAdmission({
					load: { overloaded: true, load1: 60, ceiling: 48 },
				}),
				binding: { limit: "CPU", why: "load1 60 over 48" },
				limb: "load",
			},
			{
				name: "a full session ceiling",
				admission: buildAdmission({
					cpu: { ...MEMORY.cpu, full: true, slots: 0, sessions: 12 },
				}),
				binding: { limit: "CPU", why: "12 sessions fill the ceiling of 12" },
				limb: "sessions",
			},
			{
				name: "no usable verdict",
				admission: null,
				binding: {
					limit: "memory",
					why: "admission.js gave no usable verdict, so no slot is admitted",
				},
				limb: "memory",
			},
			{
				name: "a re-read that admits again",
				admission: buildAdmission({ slots: 2 }),
				binding: {
					limit: "admission",
					why: "a launch this tick was held on admission, whose re-read admits again",
				},
				limb: "none",
			},
		])(
			"binds on $name where the re-read reads it",
			({ admission, binding, limb }) => {
				const r = record({
					input: buildInput({ freeSlots: 2 }),
					decision: buildLaunched(1),
					admission: buildAdmission({ slots: 2 }),
					holdReread: { admission },
				});
				expect(r.binding).toEqual(binding);
				expect(r.ceiling).toBe(r.live);
				expect(tickLimb(r)).toBe(limb);
			},
		);
	});

	it("says the last tick filled the free slots, not that one is free, where its launches reached the ceiling (#3770)", () => {
		const tick = buildTickRecord({
			input: buildInput({ freeSlots: 2 }),
			decision: buildLaunched(2),
			admission: buildAdmission({ slots: 2 }),
			holdReread: null,
			liveChange: 2,
			agents: null,
			argvOf: noArgv,
		});
		const r = readout({
			ticks: [tick],
			minutes: [],
			now: T0 + MIN,
			windowMs: HOUR,
		});
		expect(buildBlockText(r, unread)).toContain(
			"bound by:  none — the last tick filled the free slots",
		);
	});

	it("counts the listing's sessions in state working, the agents view's count, apart from the slots (#4747)", () => {
		const agents = ["working", "idle", "working", "blocked", undefined].map(
			(state, i) => ({ sessionId: `s${i}`, state }),
		);
		const r = buildTickRecord({
			input: buildInput(),
			decision: buildIdle("no free slot"),
			admission: buildAdmission(),
			holdReread: null,
			liveChange: 0,
			agents,
			argvOf: noArgv,
		});
		expect(r.working).toBe(2);
		expect(r.live).toBe(LIVE_COUNT);
	});

	it("counts the listing's interactive rows whose process runs claude --print as print runs, apart from working (#5973)", () => {
		const argvs: Record<number, string[]> = {
			1: ["claude", "--print", "--output-format", "stream-json", "--", "x"],
			2: ["claude", "-p", "grade this"],
			3: ["claude", "--resume", "abc"],
			4: ["claude", "--", "--print"],
			6: ["claude", "-pc"],
			7: ["claude", "--print"],
		};
		const agents = [1, 2, 3, 4, 5, 6].map((pid) => ({
			sessionId: `s${pid}`,
			pid,
			kind: "interactive",
		}));
		const r = buildTickRecord({
			input: buildInput(),
			decision: buildIdle("no free slot"),
			admission: buildAdmission(),
			holdReread: null,
			liveChange: 0,
			agents: [
				...agents,
				{ sessionId: "bg", pid: 1, kind: "background", state: "working" },
				{ sessionId: "s7", pid: 7, kind: "interactive", state: "working" },
			],
			argvOf: (pid: number) => argvs[pid] ?? null,
		});
		expect(r.printRuns).toBe(3);
		expect(r.working).toBe(2);
		expect(
			record({
				input: buildInput(),
				decision: buildIdle("no free slot"),
				admission: buildAdmission(),
			}).printRuns,
		).toBeNull();
	});

	it("records the working count as null where the listing went unread (#4747)", () => {
		const r = record({
			input: buildInput(),
			decision: buildIdle("no free slot"),
			admission: buildAdmission(),
		});
		expect(r.working).toBeNull();
	});

	it("records null counts and memory where admission did not read", () => {
		const r = record({
			input: buildInput(),
			decision: buildIdle("no free slot"),
			admission: null,
		});
		expect(r).toMatchObject({
			live: null,
			ceiling: null,
			binding: {
				limit: "memory",
				why: "admission.js gave no usable verdict, so no slot is admitted",
			},
			also: [],
			memory: null,
		});
	});
});

describe("what status --json carries for the panel (#4062)", () => {
	let dir: string;
	const Refused = {
		listing: { why: "no daemon" },
		typedSeat: null,
		argvOf: noArgv,
	};
	const Unread = {
		live: null,
		working: null,
		printRuns: null,
		waiting: null,
		listingReadAt: null,
		room: null,
	};
	const line = (over: object = {}, ago = MIN) =>
		JSON.stringify({
			at: iso(T0 - ago),
			live: 9,
			ceiling: 9,
			working: 6,
			printRuns: 2,
			binding: { limit: "memory", why: "w" },
			...over,
		});
	const writeTicks = (...lines: string[]) =>
		fs.writeFileSync(
			path.join(dir, "concurrency.jsonl"),
			`${lines.join("\n")}\n`,
		);
	const statusOf = (...lines: string[]) => {
		writeTicks(...lines);
		return readConcurrencyStatus(T0, Refused);
	};

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "concurrency-status-"));
		vi.stubEnv("WFC_REFILL_DIR", dir);
	});

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("reads no record and a refused listing as unread", () => {
		expect(readConcurrencyStatus(T0, Refused)).toEqual(Unread);
	});

	it("counts the sessions off the live listing, each session once as admission does, never the tick's counts, and takes the room off the newest tick (#7354)", () => {
		writeTicks(line({ live: 1 }), line());
		const agents = [
			{ sessionId: "w", kind: "interactive", state: "working" },
			{ sessionId: "i", kind: "interactive", state: "idle" },
			{ sessionId: "p", kind: "interactive", state: "idle", pid: 7 },
			{
				sessionId: "n",
				kind: "interactive",
				state: "needs_input",
				seat: "/h/.claude2",
				cwd: "/r",
			},
			{
				sessionId: "t",
				kind: "interactive",
				state: "needs_input",
				seat: "/h/.claude",
			},
			{ sessionId: "d", kind: "background", state: "done" },
			{ sessionId: "i", kind: "interactive", state: "idle" },
		];
		expect(
			readConcurrencyStatus(T0, {
				listing: { agents, readAt: T0 - 5000 },
				typedSeat: "/h/.claude",
				argvOf: (pid: number) => (pid === 7 ? ["claude", "-p"] : null),
			}),
		).toEqual({
			live: 5,
			working: 1,
			printRuns: 1,
			waiting: [{ seat: "/h/.claude2", count: 1, cwd: "/r" }],
			listingReadAt: T0 - 5000,
			room: { admitted: 9, ceiling: 9, boundBy: "memory", at: T0 - MIN },
		});
	});

	it("dates a refused listing by the newest tick that read one, stale or not, else none (#6541)", () => {
		const unreadListing = line({ live: 3, working: null, printRuns: null });
		expect(
			statusOf(
				line({}, 4 * MIN),
				line({ working: null }, 2 * MIN),
				unreadListing,
			),
		).toMatchObject({ working: null, listingReadAt: T0 - 4 * MIN });
		expect(statusOf(line({}, STALE_MS + MIN))).toEqual({
			...Unread,
			listingReadAt: T0 - STALE_MS - MIN,
		});
		expect(statusOf(unreadListing).listingReadAt).toBeNull();
	});

	it("dates a refused listing by the later of its own last read and the tick's (#7359)", () => {
		writeTicks(line({}, 4 * MIN));
		const refusedAt = (lastReadAt: number) =>
			readConcurrencyStatus(T0, {
				...Refused,
				listing: { why: "no daemon", lastReadAt },
			}).listingReadAt;
		expect(refusedAt(T0 - MIN)).toBe(T0 - MIN);
		expect(refusedAt(T0 - 9 * MIN)).toBe(T0 - 4 * MIN);
	});

	it("dates a refused listing by its own last read where no tick read one (#7359)", () => {
		expect(
			readConcurrencyStatus(T0, {
				...Refused,
				listing: { why: "no daemon", lastReadAt: T0 - 9 * MIN },
			}).listingReadAt,
		).toBe(T0 - 9 * MIN);
	});

	it("reads an unreadable record as no room", () => {
		fs.mkdirSync(path.join(dir, "concurrency.jsonl"));
		expect(readConcurrencyStatus(T0, Refused)).toEqual(Unread);
	});

	it("takes the room off a tick up to the staleness bound, and not past it", () => {
		expect(statusOf(line({}, STALE_MS)).room?.admitted).toBe(9);
		expect(statusOf(line({}, STALE_MS + 1)).room).toBeNull();
	});

	it("gives no room off a tick that read no ceiling", () => {
		expect(statusOf(line({ ceiling: null })).room).toBeNull();
	});

	it("names the resource that sets the room, past a policy limit binding first (#7329)", () => {
		const policyFirst = {
			binding: { limit: "allowance", why: "w" },
			also: [{ limit: "Windows memory", why: "w" }],
		};
		expect(statusOf(line(policyFirst)).room?.boundBy).toBe("Windows memory");
		expect(
			statusOf(line({ binding: { limit: "allowance", why: "w" } })).room
				?.boundBy,
		).toBeNull();
		expect(
			statusOf(line({ binding: { limit: "admission", why: "w" } })).room
				?.boundBy,
		).toBeNull();
	});

	it("takes a launch-held tick's room, its loop still running (#5905)", () => {
		const held = { binding: { limit: "launch hold", why: "w" } };
		expect(statusOf(line(held)).room?.admitted).toBe(9);
	});

	it("reads a stop tick as no room", () => {
		const stop = { binding: { limit: "loop not running", why: "w" } };
		expect(statusOf(line(stop))).toEqual({
			...Unread,
			listingReadAt: T0 - MIN,
		});
	});

	it("falls back to the tick before a torn last line", () => {
		expect(statusOf(line(), '{"at": "2026-').room?.admitted).toBe(9);
	});
});

describe("tickLimb (#5196)", () => {
	const limbOf = (a: ReturnType<typeof buildAdmission> | null) =>
		tickLimb(
			record({
				input: buildInput(),
				decision: buildIdle("no free slot"),
				admission: a,
			}),
		);

	it.each([
		[
			"load",
			buildAdmission({ load: { overloaded: true, load1: 60, ceiling: 48 } }),
		],
		[
			"sessions",
			buildAdmission({
				cpu: {
					full: true,
					slots: 0,
					sessions: 12,
					ceiling: 12,
					idleSpares: null,
					unknown: null,
				},
			}),
		],
		["memory", buildAdmission({ memorySlots: 0 })],
		["Windows memory", buildAdmission({ testsHeld: 2 })],
		["none", buildAdmission()],
	])("reads %s off the tick's failing limits", (limb, a) => {
		expect(limbOf(a)).toBe(limb);
	});

	it("reads no limb off a tick that read no admission", () => {
		expect(limbOf(null)).toBe(null);
	});
});
