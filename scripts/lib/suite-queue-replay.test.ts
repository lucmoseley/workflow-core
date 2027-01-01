// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chargeMb } from "./launch-charge.js";
import type { HeldLimb } from "./queue-exit-log.js";
import {
	DRAW_MARGIN_MB,
	rungMb,
	suiteRungMb,
	WHOLE_SUITE_MAX,
} from "./suite-ladder.js";
import { PART_PASS_AGE_MS, turnOf } from "./suite-queue.js";
import { readLogs, render, replay, waitSpans } from "./suite-queue-replay.js";

const peak5 = chargeMb({ kind: "tsc", major: 5 });
const rung5 = rungMb(peak5);

const MIN = 60_000;
const T0 = Date.parse("2026-10-27T00:00:00Z");
const iso = (t: number) => new Date(t).toISOString();

interface Waiter {
	from: number;
	to: number;
	reason?: string;
	kind?: string;
	session?: string | null;
	pid?: number;
	slotFree?: boolean;
	passed?: number;
	climbMb?: number;
	chargeMb?: number;
	peerS?: number;
	sessionCapS?: number;
	limb?: HeldLimb;
	background?: boolean;
	joined?: { pid: number; session: string | null };
}
const buildExit = (w: Waiter, i: number) => ({
	reason: "refused",
	kind: "named",
	session: `s-${i}`,
	pid: 100 + i,
	empty: false,
	...w,
	at: iso(T0 + w.to * MIN),
	waitS: (w.to - w.from) * 60,
});

interface Run {
	from: number;
	to: number;
	kind?: string;
	session?: string | null;
	wholeSlot?: boolean | null;
	resolvedFiles?: number | null;
}
const buildRun = (r: Run) => ({
	kind: "named",
	session: null,
	wholeSlot: false,
	resolvedFiles: 1,
	verdict: "green",
	modulesRun: null,
	modulesTotal: null,
	...r,
	st: T0 + r.from * MIN,
	en: T0 + r.to * MIN,
});

const buildWindow = (
	until = 60,
	eras: { label: string; from: number }[] = [],
) => ({
	since: T0,
	until: T0 + until * MIN,
	eras: eras.map((e) => ({ label: e.label, from: T0 + e.from * MIN })),
	memTotalMb: 10_000,
	loadCeiling: 48,
});

const blocks = (from: number, to: number, used: number, load = 1) =>
	Array.from(
		{ length: to - from },
		(_, i) =>
			[Math.floor(T0 / MIN) + from + i, { used, load, tsc: 0 }] as const,
	);
const tscBlocks = (from: number, to: number, used: number, load = 1) =>
	blocks(from, to, used, load).map(([k, b]) => [k, { ...b, tsc: 1 }] as const);

function replayOf({
	waiters = [] as Waiter[],
	runs = [] as Run[],
	mem = [] as (readonly [
		number,
		{ used: number; load: number; tsc: number },
	])[],
	until = 60,
	eras = [] as { label: string; from: number }[],
	capFrom = undefined as number | undefined,
}) {
	return replay(
		{
			exits: waiters.map(buildExit),
			runs: runs.map(buildRun),
			mem: new Map(mem),
			windows: new Map(),
			landers: [],
			unread: { absent: [], unparsed: 0, zeroed: 0 },
		},
		{
			...buildWindow(until, eras),
			...(capFrom === undefined ? {} : { capFrom: T0 + capFrom * MIN }),
		},
	);
}
const hoursOf = (m: Map<string, number>) => Object.fromEntries(m);
const limbsOfS1 = (r: ReturnType<typeof replay>) =>
	Object.fromEntries(r.sessions.find((x) => x.session === "s-1")?.limbs ?? []);

describe("the passes the waiters recorded (#3115)", () => {
	it("tallies the exit lines that count their passes, apart from the model", () => {
		const r = replayOf({
			waiters: [
				{ from: 0, to: 10, slotFree: true, reason: "opened", passed: 2 },
				{ from: 0, to: 5, slotFree: true, reason: "opened", passed: 0 },
				{ from: 0, to: 5, slotFree: false, reason: "opened" },
			],
		});
		expect(r.passes).toEqual({ counted: 2, passing: 1, passed: 2 });
		expect(render(r, buildWindow())).toContain(
			"Recorded passes: 1 of the 2 waits whose exit line counts its passes opened their turn past 2 older part waiter(s)",
		);
	});

	it("counts the opened part waits the rung still held at the bound's age, and their rung-held time past it (#5680)", () => {
		const r = replayOf({
			mem: blocks(0, 10, 9000),
			waiters: [
				{ from: 0, to: 10, slotFree: true, reason: "opened" },
				{ from: 6, to: 8, slotFree: true, reason: "opened" },
				{ from: 0, to: 4, slotFree: true, reason: "refused" },
				{ from: 0, to: 3, slotFree: false, reason: "opened" },
				{ from: 0, to: 2, slotFree: true, reason: "opened", kind: "tsc" },
			],
		});
		expect(r.rungHeldPart).toBe(2);
		expect(r.pastBoundS).toEqual([(10 * MIN - PART_PASS_AGE_MS) / 1000]);
		expect(render(r, buildWindow())).toContain(
			`What the bound protects: 1 of the 2 opened part waits the rung (memory or climb) held were still rung-held at PART_PASS_AGE_MS (${PART_PASS_AGE_MS / 1000} s) of age, 50.0%; their rung-held time past it p50 180 s, p90 180 s.`,
		);
	});

	it("says where no line counts its passes", () => {
		const r = replayOf({ waiters: [{ from: 0, to: 5, reason: "opened" }] });
		expect(render(r, buildWindow())).toContain(
			"no exit line in the window counts its passes",
		);
	});
});

describe("the peer holds the waiters recorded (#4765)", () => {
	it("tallies `tsc` and suite exit lines' peer seconds and bound refusals apart from the model", () => {
		const r = replayOf({
			waiters: [
				{ from: 0, to: 40, kind: "tsc", peerS: 2400, limb: "peer" },
				{ from: 0, to: 5, kind: "tsc", reason: "opened", peerS: 60 },
				{ from: 0, to: 5, kind: "tsc", reason: "opened" },
				{ from: 0, to: 5, slotFree: true, reason: "opened", peerS: 30 },
			],
		});
		expect(r.peers).toEqual({
			tsc: { held: 2, heldS: 2460, atBound: 1 },
			suite: { held: 1, heldS: 30, atBound: 0 },
		});
		const said = render(r, buildWindow());
		expect(said).toContain(
			"Recorded peer holds, tsc waits: 2 held on an older waiter in the other queue the climb charge holds, 0.68 h, 1 still held at the queue's wait bound (#4765).",
		);
		expect(said).toContain(
			"Recorded peer holds, suite waits: 1 held on an older waiter in the other queue the climb charge holds, 0.01 h, 0 still held at the queue's wait bound (#4765).",
		);
	});
});

describe("the limbs, in the gate's order", () => {
	it("holds a whole waiter on the count while a whole run has the slot, and names the holder", () => {
		const r = replayOf({
			runs: [{ from: 0, to: 20, kind: "lander", wholeSlot: true }],
			waiters: [{ from: 0, to: 10, kind: "bare", slotFree: false }],
		});
		expect(hoursOf(r.limb)).toEqual({ count: 600 });
		expect(hoursOf(r.holder)).toEqual({ "lander push gate": 600 });
		expect(hoursOf(r.holderSession)).toEqual({ lander: 600 });
	});

	it("holds a part waiter on memory where memwatch's available is under its rung, and only in minutes with a block", () => {
		const r = replayOf({
			waiters: [{ from: 0, to: 10, slotFree: true }],
			mem: blocks(0, 5, 9000),
		});
		expect(hoursOf(r.limb)).toEqual({ memory: 300, open: 300 });
		expect(r.memMinutes).toBe(5);
	});

	it("charges the rung for every running worker, not the waiter's own alone", () => {
		const held = (used: number) =>
			replayOf({
				runs: [{ from: 0, to: 10, resolvedFiles: 5, session: "x" }],
				waiters: [{ from: 0, to: 10, slotFree: true }],
				mem: blocks(0, 10, used),
			}).limb.get("memory") ?? 0;
		expect(held(7500)).toBe(600);
		expect(held(5000)).toBe(0);
	});

	it("holds a waiter while another is admitted but not yet spawned", () => {
		const r = replayOf({
			waiters: [
				{ from: 0, to: 10, slotFree: true },
				{ from: 4, to: 5, slotFree: true, reason: "opened", session: "x" },
			],
			runs: [{ from: 6, to: 8, session: "x" }],
		});
		expect(r.matched).toBe(1);
		expect(r.gaps).toEqual([60]);
		expect(r.limbClass.get("admitted / part")).toBe(60);
	});

	it("holds on load at the ceiling where nothing earlier holds", () => {
		const r = replayOf({
			waiters: [{ from: 0, to: 10, slotFree: true }],
			mem: blocks(0, 10, 1000, 48),
		});
		expect(hoursOf(r.limb)).toEqual({ load: 600 });
	});

	it("tallies each later limb that held the same waiter as well as its first", () => {
		const r = replayOf({
			waiters: [
				{ from: 0, to: 10, slotFree: true },
				{ from: 5, to: 10, slotFree: true },
			],
			mem: blocks(0, 10, 9000, 48),
		});
		expect(hoursOf(r.limb)).toEqual({ memory: 900 });
		expect(hoursOf(r.limbAlso)).toEqual({
			"memory / fifo-part": (10 * MIN - PART_PASS_AGE_MS) / 1000,
			"memory / load": 900,
		});
	});
});

describe("a `tsc` wait, on the type-check slot's gate (#3163)", () => {
	it("is held on a `tsc` running, then its own rung, never on a suite limb, in the Era table too", () => {
		const cfg = {
			runs: [{ from: 0, to: 10, kind: "lander", wholeSlot: true }],
			waiters: [
				{ from: 0, to: 10, kind: "bare", slotFree: false },
				{ from: 1, to: 10, kind: "tsc", reason: "opened", session: null },
			],
			mem: [...tscBlocks(1, 4, 1000, 48), ...blocks(4, 7, 8000, 48)],
		};
		const r = replayOf(cfg);
		expect(r.matched).toBe(0);
		expect(r.matchable).toBe(0);
		expect(hoursOf(r.limbClass)).toEqual({
			"count / whole": 600,
			"tsc-count / tsc": 180,
			"tsc-memory / tsc": 180,
			"open / tsc": 180,
		});
		expect(render(r, buildWindow())).toContain("| tsc-count | 0.05 |");
		const eras = [{ label: "later", from: 4 }];
		const out = render(replayOf({ ...cfg, eras }), buildWindow(60, eras));
		expect(out).toContain(
			"| tsc-count | tsc-memory | climb | windows | fifo-whole | fifo-part | touched-claim | tsc-fifo |",
		);
		expect(out).toContain(
			"| window start | 0.07 | 0.12 | — | 0.07 | — | 0.05 | — | — | — | — | — | — | — | — | — | — |",
		);
	});

	it("names the climb limb where the charge held a wait the reading clears, ahead of the `tsc` fifo", () => {
		const r = replayOf({
			waiters: [
				{ from: 0, to: 10, kind: "tsc" },
				{ from: 0, to: 10, kind: "tsc", climbMb: 2000 },
			],
			mem: blocks(0, 5, 6000),
		});
		expect(hoursOf(r.limb)).toMatchObject({ climb: 300 });
		expect(render(r, buildWindow())).toContain("| climb | 0.08 |");
	});

	it("reads no climb where the reading alone is under the rung, or a charge leaves it clear", () => {
		const under = replayOf({
			waiters: [{ from: 0, to: 5, kind: "tsc", climbMb: 2000 }],
			mem: blocks(0, 5, 8000),
		});
		expect(hoursOf(under.limb)).toEqual({ "tsc-memory": 300 });
		const clear = replayOf({
			waiters: [{ from: 0, to: 5, kind: "tsc", climbMb: 100 }],
			mem: blocks(0, 5, 6000),
		});
		expect(hoursOf(clear.limb)).toEqual({ open: 300 });
	});

	it("charges each logged type-check the peak of the compiler it ran", () => {
		const lightPeak = peak5 - 200;
		expect(rungMb(lightPeak)).toBeLessThan(rung5);
		const between = 10_000 - (rungMb(lightPeak) + rung5) / 2;
		const limbsOf = (logged?: number, reason = "refused") =>
			hoursOf(
				replayOf({
					waiters: [
						{
							from: 0,
							to: 5,
							kind: "tsc",
							reason,
							...(logged ? { chargeMb: logged } : {}),
						},
					],
					mem: blocks(0, 5, between),
				}).limb,
			);
		expect(limbsOf(lightPeak)).toEqual({ open: 300 });
		expect(limbsOf(lightPeak, "killed")).toEqual({ open: 300 });
		expect(limbsOf(peak5)).toEqual({ "tsc-memory": 300 });
		expect(limbsOf()).toEqual({ "tsc-memory": 300 });
	});

	it("names the climb limb on a suite waiter too", () => {
		const r = replayOf({
			waiters: [{ from: 0, to: 5, slotFree: true, climbMb: 4500 }],
			mem: blocks(0, 5, 5000),
		});
		expect(hoursOf(r.limb)).toEqual({ climb: 300 });
	});
});

describe("the turn limbs, the gate's own turnOf (#4260)", () => {
	const Class = {
		part: { slotFree: true },
		whole: { kind: "bare", slotFree: false },
		tsc: { kind: "tsc" },
	} as const;
	type Cls = keyof typeof Class;
	const pairs = (["part", "whole", "tsc"] as Cls[]).flatMap((older) =>
		(["part", "whole", "tsc"] as Cls[]).flatMap((younger) =>
			[true, false].map((held) => [older, younger, held] as const),
		),
	);
	it.each(pairs)(
		"holds a %s wait's younger %s neighbour as turnOf says, and never the older on it (rung-held: %s)",
		(older, younger, held) => {
			const r = replayOf({
				waiters: [
					{
						from: 0,
						to: 10,
						...Class[older],
						...(held ? { climbMb: 9000 } : {}),
					},
					{ from: 2, to: 10, ...Class[younger] },
				],
				mem: blocks(0, 10, 1000),
			});
			const sameQueue = (older === "tsc") === (younger === "tsc");
			const expected = new Map<string, number>();
			for (let t = T0 + 2 * MIN; t < T0 + 10 * MIN; t += 10_000) {
				const { reasons } = turnOf(
					{
						waiter: younger,
						ahead: sameQueue
							? [
									{
										at: T0,
										part: older === "part",
										spawned: false,
										memoryHeld: held,
									},
								]
							: [],
						admissionOpen: false,
						slots: WHOLE_SUITE_MAX,
						now: t,
					},
					{ partPass: true },
				);
				const limb = reasons[0] ?? "open";
				expected.set(limb, (expected.get(limb) ?? 0) + 10);
			}
			const limbsOf = (session: string) =>
				Object.fromEntries(
					r.sessions.find((s) => s.session === session)?.limbs ?? [],
				);
			if (!held) expect(limbsOf("s-0")).toEqual({ open: 600 });
			const mine = r.sessions.find((s) => s.session === "s-1");
			expect(Object.fromEntries(mine?.limbs ?? [])).toEqual(
				Object.fromEntries(expected),
			);
		},
	);
});

describe("matching a wait to its run", () => {
	it("takes the same session's run spawned within 900 s, and weighs the waiter by it", () => {
		const r = replayOf({
			waiters: [{ from: 0, to: 5, reason: "opened", session: "a" }],
			runs: [
				{ from: 6, to: 20, session: "b", wholeSlot: true },
				{ from: 7, to: 20, session: "a", wholeSlot: true, resolvedFiles: 700 },
			],
		});
		expect(r.matched).toBe(1);
		expect(hoursOf(r.limbClass)).toEqual({ "open / whole": 300 });
	});

	it("classes an unmatched waiter by its kind, marked unsure", () => {
		const r = replayOf({
			waiters: [
				{ from: 1, to: 5, kind: "bare" },
				{ from: 0, to: 5, kind: "named", session: "z" },
			],
		});
		expect([...r.limbClass.keys()].sort()).toEqual([
			"fifo-whole / whole?",
			"open / part?",
		]);
	});
});

describe("the window", () => {
	it("counts only the part of a wait inside it, and no exit logged after it", () => {
		const r = replayOf({
			until: 10,
			waiters: [
				{ from: -5, to: 5, slotFree: true },
				{ from: 8, to: 12, slotFree: true },
			],
		});
		expect(r.queued).toBe(1);
		expect(r.waitS).toBe(300);
		expect(r.limb.get("open")).toBe(300);
	});

	it("splits the limbs and the wait at each era, the window's start before the first", () => {
		const r = replayOf({
			waiters: [{ from: 0, to: 20, slotFree: true }],
			eras: [{ label: "after #1", from: 15 }],
		});
		expect(r.eraWait.map((e) => [e.label, e.waitS])).toEqual([
			["window start", 900],
			["after #1", 300],
		]);
		expect(hoursOf(r.limbEra.get("after #1") ?? new Map())).toEqual({
			open: 300,
		});
	});
});

it("sums a session's waits and their union apart", () => {
	const r = replayOf({
		waiters: [
			{ from: 0, to: 10, session: "a", slotFree: true },
			{ from: 5, to: 15, session: "a", slotFree: true },
		],
	});
	expect(r.sessions).toHaveLength(1);
	expect(r.sessions[0]).toMatchObject({ waits: 2, sum: 1200, union: 900 });
	expect(r.peak.n).toBe(2);
});

describe("a wait that joined a queued same-key `tsc` run (#5639)", () => {
	const cfg = {
		waiters: [
			{
				from: 0,
				to: 10,
				kind: "tsc",
				reason: "opened",
				session: "s1",
				pid: 101,
			},
			{
				from: 2,
				to: 10,
				kind: "tsc",
				reason: "opened",
				session: "s1",
				joined: { pid: 101, session: "s1" },
			},
		],
	};

	it("counts it as a wait in the sums, the session's sum and union and the peak", () => {
		const r = replayOf(cfg);
		const eras = [{ label: "later", from: 5 }];
		expect(
			replayOf({ ...cfg, eras }).eraWait.map((e) => [e.label, e.waitS]),
		).toEqual([
			["window start", 480],
			["later", 600],
		]);
		expect(r.queued).toBe(2);
		expect(r.waitS).toBe(1080);
		expect(r.joined).toEqual({ waits: 1, waitS: 480 });
		expect(r.sessions).toEqual([
			expect.objectContaining({
				session: "s1",
				waits: 2,
				sum: 1080,
				union: 600,
				joined: 1,
				joinedS: 480,
			}),
		]);
		expect(r.peak.n).toBe(2);
	});

	it("keeps it out of the `tsc` fifo and every run count", () => {
		const r = replayOf(cfg);
		expect(hoursOf(r.limb)).toEqual({ open: 600 });
		expect(r.matchable).toBe(0);
		expect(r.passes.counted).toBe(0);
		expect(r.peers.tsc).toEqual({ held: 0, heldS: 0, atBound: 0 });
	});

	it("reports it apart in the summary and the Sessions table", () => {
		const out = render(replayOf(cfg), buildWindow());
		expect(out).toContain(
			"1 of the waits joined a queued same-key `tsc` run rather than queue their own, 0.13 h; no limb, run count or match counts them (#5639).",
		);
		expect(out).toContain(
			"| Session | Waits | Sum (h) | Union (h) | Joined | Joined (h) | Limbs (h) |",
		);
		expect(out).toContain("| `s1` | 2 | 0.30 | 0.17 | 1 | 0.13 | open 0.17 |");
	});
});

describe("the alarm's figure, each launching session's wall-clock wait (#5740)", () => {
	const cfg = {
		waiters: [
			...[1, 2, 3].map((pid) => ({ from: 0, to: 11, session: "s1", pid })),
			...[7, 8].map((pid) => ({ from: 0, to: 11, session: null, pid })),
			{ from: -5, to: 5, session: "s2", pid: 9 },
		],
	};

	it("counts one session's overlapping waits once, and each no-session wait by its pid", () => {
		const r = replayOf(cfg);
		expect(r.waitS).toBe(60 * 60);
		expect(r.sessionWallS).toBe(38 * 60);
		expect(r.sessions.map((s) => s.session).sort()).toEqual([
			"(no session, pid 7)",
			"(no session, pid 8)",
			"s1",
			"s2",
		]);
	});

	it("names both figures in the summary", () => {
		expect(render(replayOf(cfg), buildWindow())).toContain(
			"1.00 h inside the window summed per wait; 0.63 h as each launching session's wall-clock wait, its overlapping waits counted once, the figure the queue-wait alarm compares to its limit (#5740), leaving out 0 background waits queued by the after-commit run or a lander, 0.00 h, which the limbs still count as load (#6384).",
		);
	});
});

describe("a background wait the after-commit run queued (#6384)", () => {
	const cfg = {
		waiters: [
			{
				from: 0,
				to: 30,
				kind: "tsc",
				reason: "opened",
				session: "s1",
				pid: 1,
				background: true,
			},
			{
				from: 20,
				to: 30,
				kind: "tsc",
				reason: "opened",
				session: "s1",
				pid: 2,
			},
		],
	};

	it("leaves it out of the alarm's figure and still holds the slot with it", () => {
		const r = replayOf(cfg);
		expect(r.sessionWallS).toBe(10 * 60);
		expect(r.background).toEqual({ waits: 1, waitS: 30 * 60 });
		expect(r.waitS).toBe(40 * 60);
		expect([...r.limb.values()].reduce((a, b) => a + b, 0)).toBe(40 * 60);
		expect(r.limb.get("tsc-fifo")).toBe(10 * 60);
	});

	it("leaves it out of the wait spans the throughput readout divides by session time (#8525)", () => {
		const logs = {
			exits: cfg.waiters.map(buildExit),
			runs: [],
			mem: new Map(),
			windows: new Map(),
			landers: [],
			unread: { absent: [], unparsed: 0, zeroed: 0 },
		};
		expect(waitSpans(logs, buildWindow())).toEqual([
			{ st: T0 + 20 * MIN, en: T0 + 30 * MIN },
		]);
	});

	it("names the background share apart in the summary", () => {
		expect(render(replayOf(cfg), buildWindow())).toContain(
			"0.17 h as each launching session's wall-clock wait, its overlapping waits counted once, the figure the queue-wait alarm compares to its limit (#5740), leaving out 1 background waits queued by the after-commit run or a lander, 0.50 h, which the limbs still count as load (#6384).",
		);
	});
});

describe("the windows limb, the Windows-memory hold (#4782, #4850)", () => {
	const replayAt = (
		at: string,
		mb: number,
		pagesIn?: number,
		exitChargeMb?: number,
	) => {
		const Shift = Date.parse(at) - T0;
		const later = (t: number) => t + Shift;
		const exits = [
			{ from: 0, to: 30, slotFree: true, reason: "timeout" },
			{ from: 2, to: 10, slotFree: true, reason: "opened" },
		].map((waiter, i) => {
			const e = buildExit(waiter, i);
			return {
				...e,
				at: iso(later(Date.parse(e.at))),
				...(exitChargeMb === undefined ? {} : { chargeMb: exitChargeMb }),
			};
		});
		const runs = [
			{ from: 30, to: 35, session: "s-0", resolvedFiles: 4 },
			{ from: 10, to: 11, session: "s-1", resolvedFiles: 1 },
		].map((spec) => {
			const x = buildRun(spec);
			return { ...x, st: later(x.st), en: later(x.en) };
		});
		const w = buildWindow();
		const r = replay(
			{
				exits,
				runs,
				mem: new Map(),
				windows: new Map(
					Array.from({ length: 60 }, (_, m) => [
						Math.floor(later(T0) / MIN) + m,
						{
							state: "fresh" as const,
							mb,
							ageS: 0,
							...(pagesIn === undefined ? {} : { pagesIn }),
						},
					]),
				),
				landers: [],
				unread: { absent: [], unparsed: 0, zeroed: 0 },
			},
			{ ...w, since: later(w.since), until: later(w.until) },
		);
		return (session: string) =>
			Object.fromEntries(
				r.sessions.find((s) => s.session === session)?.limbs ?? [],
			);
	};

	it("holds a 4-file head on its draw and lets a 1-file part wait that fits pass it, before #4850", () => {
		const limbsOf = replayAt("2026-11-10T00:00:00Z", 1500);
		expect(limbsOf("s-0")).toEqual({ windows: 1800 });
		expect(limbsOf("s-1")).toEqual({ open: 480 });
	});

	it("holds neither at 1,500 MB free with Windows not paging, from #4850", () => {
		const limbsOf = replayAt("2026-11-11T00:00:00Z", 1500, 1500);
		expect(limbsOf("s-0")).not.toHaveProperty("windows");
		expect(limbsOf("s-1")).not.toHaveProperty("windows");
	});

	it("holds a wait under the floor on no charge, or on the paging line, but not on a charge under the line (#8734)", () => {
		const limbsAt = (pagesIn: number, exitChargeMb?: number) =>
			replayAt("2027-01-02T00:00:00Z", 700, pagesIn, exitChargeMb)("s-0");
		expect(limbsAt(0, 71)).not.toHaveProperty("windows");
		expect(limbsAt(150_000, 71)).toHaveProperty("windows");
		expect(limbsAt(0)).toHaveProperty("windows");
	});

	it("holds a small charge on the floor before #8734", () => {
		expect(replayAt("2026-11-11T00:00:00Z", 700, 0, 71)("s-0")).toHaveProperty(
			"windows",
		);
	});

	it("holds both while Windows pages hard, from #4850", () => {
		const limbsOf = replayAt("2026-11-11T00:00:00Z", 1500, 150_000);
		expect(limbsOf("s-0")).toHaveProperty("windows");
		expect(limbsOf("s-1")).toHaveProperty("windows");
	});

	it("holds a 30-minute wait on it for one 10-minute spell only, from #4850", () => {
		const limbsOf = replayAt("2026-11-11T00:00:00Z", 1500, 150_000);
		expect(limbsOf("s-0").windows).toBe(600);
	});
});

describe("the peer-climb limb, a younger waiter yielding to a climb-held one (#4760, #4799)", () => {
	const head = (at: string, { tsc = 1, wholeSlot = false } = {}) => {
		const base = Date.parse(at);
		const shift = (t: number) => t - T0 + base;
		const minute = (m: number) => Math.floor(base / MIN) + m;
		const used = (m: number) =>
			[6000, 4500, 10_000 - rung5][Math.floor(m / 10)];
		const tscWin = chargeMb({ kind: "tsc" }) + DRAW_MARGIN_MB;
		const win = (m: number) => [tscWin, 2100, tscWin][Math.floor(m / 10)];
		const w = buildWindow();
		const r = replay(
			{
				exits: [
					{ from: 0, to: 30, slotFree: false, climbMb: 1587 },
					{ from: 2, to: 30, kind: "tsc", reason: "opened" },
				].map((waiter, i) => {
					const e = buildExit(waiter, i);
					return { ...e, at: iso(shift(Date.parse(e.at))) };
				}),
				runs: [{ from: 0, to: 30, session: "s-9", wholeSlot }].map((spec) => {
					const x = buildRun(spec);
					return { ...x, st: shift(x.st), en: shift(x.en) };
				}),
				mem: new Map(
					Array.from({ length: 30 }, (_, m) => [
						minute(m),
						{ used: used(m), load: 1, tsc },
					]),
				),
				windows: new Map(
					Array.from({ length: 30 }, (_, m) => [
						minute(m),
						{ state: "fresh" as const, mb: win(m), ageS: 0 },
					]),
				),
				landers: [],
				unread: { absent: [], unparsed: 0, zeroed: 0 },
			},
			{ ...w, since: shift(w.since), until: shift(w.until) },
		);
		return {
			limbsOf: (session: string) =>
				Object.fromEntries(
					r.sessions.find((s) => s.session === session)?.limbs ?? [],
				),
			peerS: r.limbAlso.get("tsc-count / peer-climb") ?? 0,
		};
	};

	it("holds the `tsc` back throughout, the head's stamp kept on the Windows hold and the rung", () => {
		const { limbsOf, peerS } = head("2026-11-10T00:00:00Z");
		expect(limbsOf("s-0")).toEqual({ climb: 600, windows: 600, memory: 600 });
		expect(peerS).toBe(1680);
	});

	it("keeps no stamp where only the head's own queue runs, which charges it nothing", () => {
		const { limbsOf } = head("2026-11-10T00:00:00Z", { tsc: 0 });
		expect(limbsOf("s-1")).toEqual({
			"peer-climb": 480,
			windows: 600,
			open: 600,
		});
	});

	it("stamps no head the count limb holds first", () => {
		const { limbsOf, peerS } = head("2026-11-10T00:00:00Z", {
			wholeSlot: true,
		});
		expect(limbsOf("s-0")).toEqual({ count: 1800 });
		expect(peerS).toBe(0);
	});

	it("lets the `tsc` go once the climb limb clears, before #4799's commit", () => {
		expect(head("2026-11-09T09:00:00Z").peerS).toBe(480);
	});

	it("reads no peer-climb before #4760's commit", () => {
		expect(head("2026-11-09T07:00:00Z").peerS).toBe(0);
	});
});

describe("the rung clamped to MemTotal less earlyoom's line (#5310)", () => {
	const memoryHeldS = (at: string) => {
		const later = (t: number) => t + Date.parse(at) - T0;
		const r = replay(
			{
				exits: [
					{ from: 0, to: 10, slotFree: true, reason: "opened", session: "w" },
				].map((waiter, i) => {
					const e = buildExit(waiter, i);
					return { ...e, at: iso(later(Date.parse(e.at))) };
				}),
				runs: [
					{ from: 10, to: 12, session: "w", resolvedFiles: 5 },
					...["a", "b", "c", "d"].map((session) => ({
						from: 0,
						to: 20,
						session,
						resolvedFiles: 5,
					})),
				].map((spec) => {
					const x = buildRun(spec);
					return { ...x, st: later(x.st), en: later(x.en) };
				}),
				mem: new Map(
					Array.from({ length: 20 }, (_, m) => [
						Math.floor(later(T0) / MIN) + m,
						{ used: 500, load: 1, tsc: 0 },
					]),
				),
				windows: new Map(),
				landers: [],
				unread: { absent: [], unparsed: 0, zeroed: 0 },
			},
			{ ...buildWindow(), since: later(T0), until: later(T0 + 60 * MIN) },
		);
		return r.limb.get("memory") ?? 0;
	};

	it("opens at the ceiling from #5310's commit", () => {
		expect(suiteRungMb(25)).toBeGreaterThan(10_000);
		expect(memoryHeldS("2026-11-18T00:00:00Z")).toBe(0);
	});

	it("held it on the rung as priced before", () => {
		expect(memoryHeldS("2026-11-16T00:00:00Z")).toBe(600);
	});
});

describe("the pass past a head the memory rung holds at rest (#4783)", () => {
	const heldReplay = (shift: number, alongside: Run[] = []) => {
		const later = (t: number) => t + shift;
		const used = 10_000 - (suiteRungMb(1) + suiteRungMb(4)) / 2;
		const r = replay(
			{
				exits: [
					{ from: 0, to: 30, slotFree: true, reason: "timeout" },
					{ from: 10, to: 12, slotFree: true, reason: "opened" },
				].map((waiter, i) => {
					const e = buildExit(waiter, i);
					return { ...e, at: iso(later(Date.parse(e.at))) };
				}),
				runs: [
					{ from: 30, to: 35, session: "s-0", resolvedFiles: 4 },
					{ from: 12, to: 13, session: "s-1", resolvedFiles: 1 },
					...alongside,
				].map((spec) => {
					const x = buildRun(spec);
					return { ...x, st: later(x.st), en: later(x.en) };
				}),
				mem: new Map(
					Array.from({ length: 60 }, (_, m) => [
						Math.floor(later(T0) / MIN) + m,
						{ used, load: 1, tsc: 0 },
					]),
				),
				windows: new Map(),
				landers: [],
				unread: { absent: [], unparsed: 0, zeroed: 0 },
			},
			{ ...buildWindow(), since: later(T0), until: later(T0 + 60 * MIN) },
		);
		return r;
	};
	const held = (shift: number, alongside: Run[] = []) =>
		limbsOfS1(heldReplay(shift, alongside));

	it("lets the part that fits pass, from #4783's commit", () => {
		expect(held(Date.parse("2026-11-10T00:00:00Z") - T0)).toEqual({
			open: 120,
		});
	});

	it("holds the part behind a head a running run's end could let in", () => {
		expect(
			held(Date.parse("2026-11-10T00:00:00Z") - T0, [
				{ from: 0, to: 40, session: "s-9", resolvedFiles: 1 },
			]),
		).toEqual({ "fifo-part": 120 });
	});

	it("held it behind the head before", () => {
		expect(held(0)).toEqual({ "fifo-part": 120 });
	});

	it("counts a fifo-part hold the bound makes as the bound's cost (#5680)", () => {
		const r = heldReplay(0);
		expect(r.boundCostS).toBe(120);
		expect(render(r, buildWindow())).toContain(
			"The part-pass bound's cost (#5679): with PART_PASS_AGE_MS lifted, 0.03 h of fifo-part and touched-claim time goes, 6.3% of the window's 0.53 h summed wait.",
		);
	});
});

describe("the named lane and a touched waiter's first claim (#5367)", () => {
	const namedReplay = (from: number, start: number, lane?: "touched") => {
		const later = (t: number) => t - T0 - from * MIN + start;
		const r = replay(
			{
				exits: [
					{ from: 0, to: 30, slotFree: true, kind: "touched" },
					{ from, to: from + 2, slotFree: true, kind: "named" },
				].map((waiter, i) => {
					const e = buildExit(waiter, i);
					return {
						...e,
						at: iso(later(Date.parse(e.at))),
						...(i === 1 && lane ? { lane } : {}),
					};
				}),
				runs: [],
				mem: new Map(),
				windows: new Map(),
				landers: [],
				unread: { absent: [], unparsed: 0, zeroed: 0 },
			},
			{ ...buildWindow(), since: later(T0), until: later(T0 + 60 * MIN) },
		);
		return r;
	};
	const named = (from: number, start: number, lane?: "touched") =>
		limbsOfS1(namedReplay(from, start, lane));

	const BeforeLane = Date.parse("2026-11-16T00:00:00Z");
	const AfterLane = Date.parse("2027-01-01T00:00:00Z");

	it("lets the named part pass a touched one younger than PART_PASS_AGE_MS, from #5367's commit", () => {
		expect(named(2, AfterLane)).toEqual({ open: 120 });
	});

	it("holds it on the touched waiter's first claim past that age, from #5367's commit", () => {
		expect(named(PART_PASS_AGE_MS / MIN + 1, AfterLane)).toEqual({
			"touched-claim": 120,
		});
	});

	it("counts the touched waiter's first claim as the bound's cost, and a hold the bound does not make as none (#5680)", () => {
		expect(namedReplay(PART_PASS_AGE_MS / MIN + 1, AfterLane).boundCostS).toBe(
			120,
		);
		expect(namedReplay(2, BeforeLane).boundCostS).toBe(0);
	});

	it("held it behind the touched waiter before", () => {
		expect(named(2, BeforeLane)).toEqual({ "fifo-part": 120 });
	});

	it("reads the lane its exit line records over its kind, as an --adopt run's", () => {
		expect(named(2, AfterLane, "touched")).toEqual({ "fifo-part": 120 });
	});
});

describe("a part waiter the gate charged its own peak (#5366)", () => {
	const memoryHeldS = (at: string) => {
		const later = (t: number) => t + Date.parse(at) - T0;
		const admission = {
			mode: "peak",
			kind: "named",
			sizedBy: "named",
			bucket: "1",
			p99Mb: 609,
			rungMb: 1750,
			climbMb: 0,
			samples: 683,
			perFileMb: 0,
		} as const;
		const r = replay(
			{
				exits: [
					{ from: 0, to: 10, slotFree: true, reason: "opened", session: "w" },
				].map((waiter, i) => {
					const e = buildExit(waiter, i);
					return { ...e, admission, at: iso(later(Date.parse(e.at))) };
				}),
				runs: [{ from: 0, to: 20, session: "a", resolvedFiles: 5 }].map(
					(spec) => {
						const x = buildRun(spec);
						return { ...x, st: later(x.st), en: later(x.en) };
					},
				),
				mem: new Map(
					Array.from({ length: 20 }, (_, m) => [
						Math.floor(later(T0) / MIN) + m,
						{ used: 8000, load: 1, tsc: 0 },
					]),
				),
				windows: new Map(),
				landers: [],
				unread: { absent: [], unparsed: 0, zeroed: 0 },
			},
			{ ...buildWindow(), since: later(T0), until: later(T0 + 60 * MIN) },
		);
		return r.limb.get("memory") ?? 0;
	};

	it("holds it on that peak's rung from #5367's commit", () => {
		expect(suiteRungMb(6)).toBeGreaterThan(2000);
		expect(memoryHeldS("2027-01-01T00:00:00Z")).toBe(0);
	});

	it("held it on the ladder's rung before", () => {
		expect(memoryHeldS("2026-11-16T00:00:00Z")).toBe(600);
	});
});

describe("reading the logs", () => {
	let dir: string;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "replay-queue-"));
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	const jsonl = (file: string, rows: object[]) =>
		fs.writeFileSync(
			path.join(dir, file),
			rows.map((r) => JSON.stringify(r)).join("\n"),
		);
	const local = (t: number) => {
		const d = new Date(t);
		const p = (n: number) => String(n).padStart(2, "0");
		return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
	};

	it("reads every store and prints the reading with its limits", () => {
		jsonl(".suite-queue-exits.jsonl", [
			buildExit({ from: 0, to: 10, slotFree: false, kind: "bare" }, 1),
		]);
		fs.appendFileSync(
			path.join(dir, ".suite-queue-exits.jsonl"),
			"\nnot json\n",
		);
		jsonl(".test-runs.jsonl", [
			{
				startedAt: iso(T0),
				at: iso(T0 + 20 * MIN),
				kind: "lander",
				verdict: "green",
				suite: "vitest",
				session: null,
				sha: "abcdef1234567",
			},
			{
				startedAt: iso(T0),
				at: iso(T0 + MIN),
				kind: "pytest",
				suite: "pytest",
				session: "p",
				sha: "x",
			},
		]);
		const memwatch = path.join(dir, "memwatch.log");
		fs.writeFileSync(
			memwatch,
			[
				`=== ${local(T0 + 30 * MIN)} 9500MB used | cpu: 700% busy of 800% (sys 1%), load 3.10 | claude sessions: 1 ===`,
				"  1234 node vitest",
				"  5678 1600000 node /repo/node_modules/.bin/tsc --noEmit",
				"  9012 1200 node scripts/queue-run.js --tsc -- /repo/node_modules/.bin/tsc",
				"  5678 R  12.8 1600000 node /repo/node_modules/.bin/tsc --noEmit",
				`=== ${local(T0)} 9000MB used ===`,
			].join("\n"),
		);
		const logs = readLogs({
			markers: dir,
			memwatch: [memwatch, path.join(dir, "absent.log")],
			minuteLog: path.join(dir, "memwatch-minute.jsonl"),
			since: T0,
			until: T0 + 60 * MIN,
		});
		expect(logs.exits).toHaveLength(1);
		expect(logs.runs).toHaveLength(1);
		expect([...logs.mem]).toEqual([
			[Math.floor(T0 / MIN) + 30, { used: 9500, load: 3.1, tsc: 1 }],
		]);
		expect(logs.unread.unparsed).toBe(1);
		expect(logs.unread.absent).toContain(path.join(dir, "absent.log"));

		const w = buildWindow();
		const out = render(replay(logs, w), w);
		expect(out).toContain("| count | 0.17 |");
		expect(out).toContain("| lander push gate | 0.17 |");
		expect(out).toContain(
			"memwatch wrote a block in 1 of the window's 60 minutes",
		);
		expect(out).toContain("1 log line(s) would not parse");
		expect(out).toMatch(/Not found, so read as empty: .*absent\.log/);
	});

	it("counts a record zeroed by a crash apart from a line that will not parse, and says so (#5775)", () => {
		jsonl(".suite-queue-exits.jsonl", [
			buildExit({ from: 0, to: 10, slotFree: false, kind: "bare" }, 1),
		]);
		fs.appendFileSync(
			path.join(dir, ".suite-queue-exits.jsonl"),
			`\n\0\0\0${JSON.stringify(buildExit({ from: 20, to: 30, slotFree: false, kind: "bare" }, 2))}\n`,
		);
		const logs = readLogs({
			markers: dir,
			memwatch: [],
			minuteLog: path.join(dir, "memwatch-minute.jsonl"),
			since: T0,
			until: T0 + 60 * MIN,
		});
		expect(logs.unread.zeroed).toBe(1);
		expect(logs.unread.unparsed).toBe(0);
		const out = render(replay(logs, buildWindow()), buildWindow());
		expect(out).toContain(
			"- 1 log record(s) zeroed by a crash are not counted.",
		);
	});

	it("counts a 7.0 native `tsc` off memwatch's cut rows once, a 5.x runner once, a waiter never (#5217)", () => {
		const store =
			"/home/lucmo/workflow-core/.claude/worktrees/.dep-stores/8a38214acca573b5/node_modules";
		const memwatch = path.join(dir, "memwatch.log");
		fs.writeFileSync(
			memwatch,
			[
				`=== ${local(T0)} 4462MB used | cpu: 607% busy of 800% (sys 261%), load 9.73 | claude sessions: 5 ===`,
				"    PID    RSS COMMAND",
				`  91476 1311104 ${store}/@typescr`,
				"  9012 1200 node scripts/queue-run.js --tsc -- /repo/node_modules/.bin/tsc",
				"    PID S  %CPU     RSS COMMAND",
				`  91476 S 131.4 1323264 ${store}/`,
				`=== ${local(T0 + MIN)} 4462MB used | cpu: 607% busy of 800% (sys 261%), load 9.73 | claude sessions: 5 ===`,
				"    PID    RSS COMMAND",
				`1975479 478516 ${store}/@typescri`,
				"  5678 1600000 node /repo/node_modules/.bin/tsc --noEmit",
				"    PID S  %CPU     RSS COMMAND",
				"  5678 R  12.8 1600000 node /repo/node_modules/.bin/tsc --noEmit",
				`=== ${local(T0 + 2 * MIN)} 4462MB used | cpu: 607% busy of 800% (sys 261%), load 9.73 | claude sessions: 5 ===`,
				"  9012 1200 node scripts/queue-run.js --tsc -- /repo/node_modules/.bin/tsc",
			].join("\n"),
		);
		const logs = readLogs({
			markers: dir,
			memwatch: [memwatch],
			minuteLog: path.join(dir, "memwatch-minute.jsonl"),
			since: T0,
			until: T0 + 60 * MIN,
		});
		const minute = Math.floor(T0 / MIN);
		expect([...logs.mem].map(([t, { tsc }]) => [t - minute, tsc])).toEqual([
			[0, 1],
			[1, 2],
			[2, 0],
		]);
	});

	it("names a hold by a non-vitest whole run `count`, never `open` (#5450)", () => {
		const read = (gateRuns: object[], ledger: object[] = []) => {
			jsonl(".suite-queue-exits.jsonl", [
				buildExit({ from: 0, to: 10, slotFree: false, kind: "bare" }, 1),
			]);
			jsonl(".test-runs.jsonl", ledger);
			jsonl(".gate-runs.jsonl", gateRuns);
			const logs = readLogs({
				markers: dir,
				memwatch: [],
				minuteLog: path.join(dir, "memwatch-minute.jsonl"),
				since: T0,
				until: T0 + 60 * MIN,
			});
			return render(replay(logs, buildWindow()), buildWindow());
		};
		const gate = {
			at: iso(T0 + 20 * MIN),
			repo: "r",
			command: "python3 -m unittest discover tests",
			session: "g",
			runS: 20 * 60,
			outcome: "pass",
			peakTreeMb: 400,
		};
		const pytest = {
			startedAt: iso(T0),
			at: iso(T0 + 20 * MIN),
			kind: "pytest",
			suite: "pytest",
			session: "p",
			wholeSlot: true,
		};
		expect(read([gate])).toContain("| count | 0.17 |");
		expect(read([gate])).toContain("| `gate` | 0.17 |");
		expect(read([], [pytest])).toContain("| count | 0.17 |");
		expect(read([{ ...gate, part: true }])).toContain("| open | 0.17 |");
		const own = { ...pytest, suite: "vitest", kind: "bare", session: "g" };
		expect(read([gate], [own])).toContain("| `bare` | 0.17 |");
		expect(read([gate], [own])).not.toContain("`gate`");
		const queued = {
			...pytest,
			startedAt: iso(T0 - 499),
			at: iso(T0 + 20 * MIN + 80),
			session: "g",
		};
		expect(read([gate], [queued])).toContain("| `pytest` | 0.17 |");
		expect(read([gate], [queued])).not.toContain("`gate`");
	});

	it("weighs a run logged before `resolvedFiles` by its vitest marker", () => {
		const st = Date.parse("2026-10-25T09:00:00Z");
		jsonl(".test-runs.jsonl", [
			{
				startedAt: iso(st),
				at: iso(st + MIN),
				kind: "named",
				verdict: "green",
				suite: "vitest",
				session: "a",
				sha: "s",
			},
		]);
		jsonl(".test-pass-markers.archive.jsonl", [
			{
				at: iso(st + MIN),
				sessionId: "a",
				startedAt: iso(st + 1000),
				scope: { modulesRun: 4, modulesTotal: 600 },
			},
		]);
		const logs = readLogs({
			markers: dir,
			memwatch: [],
			minuteLog: path.join(dir, "memwatch-minute.jsonl"),
			since: st,
			until: st + 10 * MIN,
		});
		expect(logs.runs[0]).toMatchObject({ modulesRun: 4, modulesTotal: 600 });
	});
});

describe("the session-cap limb, a session's waiters past its two places (#5595)", () => {
	const Fan = "fan-out";
	const started = (from: number) => [
		{
			from,
			to: from,
			reason: "opened",
			kind: "touched",
			session: Fan,
			slotFree: true,
		},
	];
	const buildPlaces = (...spans: [number, number][]) => ({
		waiters: spans.flatMap(([from]) => started(from)),
		runs: spans.map(([from, to]) => ({
			from,
			to,
			kind: "touched",
			session: Fan,
		})),
	});
	const buildWait = (from: number, session: string, kind = "touched") => ({
		from,
		to: 30,
		kind,
		session,
		slotFree: true,
	});
	const limbs = (r: ReturnType<typeof replayOf>, session: string) =>
		hoursOf(r.sessions.find((x) => x.session === session)?.limbs ?? new Map());

	it("holds a third waiter out of the shared queue, so another session's later waiter opens ahead of it", () => {
		const fan = buildPlaces([0, 30], [0, 30]);
		const given = {
			waiters: [...fan.waiters, buildWait(1, Fan), buildWait(5, "other")],
			runs: fan.runs,
		};
		const before = replayOf(given);
		expect(limbs(before, "other")).toEqual({ "fifo-part": 1500 });
		const after = replayOf({ ...given, capFrom: 0 });
		expect(limbs(after, Fan)).toEqual({ "session-cap": 1740 });
		expect(limbs(after, "other")).toEqual({ open: 1500 });
		expect(render(after, { ...buildWindow(), capFrom: T0 })).toContain(
			"| session-cap | 0.48 |",
		);
	});

	it("lets it in at the back of the queue once a place frees", () => {
		const fan = buildPlaces([0, 10], [0, 30]);
		const r = replayOf({
			waiters: [...fan.waiters, buildWait(1, Fan), buildWait(5, "other")],
			runs: fan.runs,
			capFrom: 0,
		});
		expect(limbs(r, Fan)).toEqual({ "session-cap": 540, "fifo-part": 1200 });
		expect(limbs(r, "other")).toEqual({ open: 1500 });
	});

	it("caps the `tsc` queue apart from the suite queue, and no waiter without a session", () => {
		const fan = buildPlaces([0, 30], [0, 30]);
		const r = replayOf({
			waiters: [
				...fan.waiters,
				buildWait(1, Fan, "tsc"),
				...[1, 2, 3].map((from) => ({
					...buildWait(from, "x"),
					session: null,
				})),
			],
			runs: fan.runs,
			capFrom: 0,
		});
		expect(r.limb.has("session-cap")).toBe(false);
	});

	it("caps nothing before its commit", () => {
		const fan = buildPlaces([0, 30], [0, 30]);
		const r = replayOf({
			waiters: [...fan.waiters, buildWait(1, Fan)],
			runs: fan.runs,
		});
		expect(r.limb.has("session-cap")).toBe(false);
	});

	it("tallies the exit lines' session-cap seconds and bound refusals apart from the model", () => {
		const r = replayOf({
			waiters: [
				{
					from: 0,
					to: 40,
					kind: "tsc",
					sessionCapS: 2400,
					limb: "session-cap",
				},
				{ from: 0, to: 5, slotFree: true, reason: "opened", sessionCapS: 120 },
			],
		});
		expect(r.capHolds).toEqual({
			tsc: { held: 1, heldS: 2400, atBound: 1 },
			suite: { held: 1, heldS: 120, atBound: 0 },
		});
		expect(render(r, buildWindow())).toContain(
			"Recorded session-cap holds, tsc waits: 1 held behind their own session's 2 places, 0.67 h, 1 refused at the queue's wait bound (#5595).",
		);
	});
});

describe("the waits beside each repo's local lander (#8486)", () => {
	let home: string;
	beforeEach(() => {
		home = fs.mkdtempSync(path.join(os.tmpdir(), "replay-landers-"));
	});
	afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

	const markersOf = (repo: string) =>
		path.join(home, repo, ".claude", "tmp", "markers");
	const buildLanderRow = (from: number, to: number, tester = "local") => ({
		at: iso(T0 + to * MIN),
		kind: "whole",
		verdict: "green",
		tester,
		suiteSeconds: (to - from) * 60,
	});
	const writeRecord = (repo: string, lines: (object | string)[]) => {
		fs.mkdirSync(markersOf(repo), { recursive: true });
		fs.writeFileSync(
			path.join(markersOf(repo), ".lander-runs.jsonl"),
			lines
				.map((l) => (typeof l === "string" ? l : JSON.stringify(l)))
				.join("\n"),
		);
	};
	const read = (repos: string[], waiters: Waiter[]) => {
		fs.mkdirSync(markersOf("core"), { recursive: true });
		fs.writeFileSync(
			path.join(markersOf("core"), ".suite-queue-exits.jsonl"),
			waiters.map((e, i) => JSON.stringify(buildExit(e, i))).join("\n"),
		);
		const w = buildWindow();
		const logs = readLogs({
			markers: markersOf("core"),
			memwatch: [],
			minuteLog: path.join(home, "minute.jsonl"),
			landerRoots: repos.map((repo) => path.join(home, repo)),
			since: w.since,
			until: w.until,
		});
		const r = replay(logs, w);
		return { landers: r.landers, unread: r.unread, out: render(r, w) };
	};

	it("counts a wait inside a run whole, one across its edge by the part inside, and one outside not at all", () => {
		writeRecord("adopter", [buildLanderRow(10, 30)]);
		const { landers, out } = read(
			["adopter"],
			[
				{ from: 12, to: 18 },
				{ from: 25, to: 37 },
				{ from: 4, to: 13 },
				{ from: 40, to: 43 },
			],
		);
		expect(landers).toEqual([
			{
				repo: "adopter",
				waitS: (6 + 5 + 3) * 60,
				landerS: 20 * 60,
				inside: { runs: 2, meanS: 9 * 60 },
				outside: { runs: 2, meanS: 6 * 60 },
			},
		]);
		expect(out).toContain("| adopter | 0.23 | 0.33 | 540.0 (2) | 360.0 (2) |");
	});

	it("takes a run's start as inside it and its end as outside", () => {
		writeRecord("adopter", [buildLanderRow(10, 30)]);
		const { landers } = read(
			["adopter"],
			[
				{ from: 10, to: 11 },
				{ from: 30, to: 32 },
			],
		);
		expect(landers).toMatchObject([
			{
				waitS: 60,
				inside: { runs: 1, meanS: 60 },
				outside: { runs: 1, meanS: 120 },
			},
		]);
	});

	it("cuts a run and a wait at the window's edges, and counts overlapping runs once", () => {
		writeRecord("adopter", [
			buildLanderRow(-20, 5),
			buildLanderRow(20, 30),
			buildLanderRow(25, 35),
			buildLanderRow(55, 70),
		]);
		const { landers } = read(
			["adopter"],
			[
				{ from: -10, to: 10 },
				{ from: 22, to: 34 },
			],
		);
		expect(landers).toMatchObject([
			{
				waitS: (5 + 12) * 60,
				landerS: (5 + 15 + 5) * 60,
				inside: { runs: 2, meanS: 16 * 60 },
				outside: { runs: 0 },
			},
		]);
	});

	it("counts a joined `tsc` wait in the hours, never as a run that joined the queue", () => {
		writeRecord("adopter", [buildLanderRow(10, 30)]);
		const { landers } = read(
			["adopter"],
			[
				{ from: 12, to: 14, kind: "tsc" },
				{
					from: 12,
					to: 14,
					kind: "tsc",
					joined: { pid: 100, session: "s-0" },
				},
			],
		);
		expect(landers).toMatchObject([
			{ waitS: 240, inside: { runs: 1, meanS: 120 }, outside: { runs: 0 } },
		]);
	});

	it("reads each repo apart, an Actions suite as no local run", () => {
		writeRecord("adopter", [buildLanderRow(10, 30)]);
		writeRecord("remote", [buildLanderRow(10, 30, "actions")]);
		const { out } = read(["adopter", "remote"], [{ from: 12, to: 18 }]);
		expect(out).toContain("| adopter | 0.10 | 0.33 | 360.0 (1) | — |");
		expect(out).toContain("| remote | 0.00 | 0.00 | — | 360.0 (1) |");
	});

	it("names a repo whose record is missing, will not read or will not parse, never as zero", () => {
		fs.mkdirSync(path.join(markersOf("shut"), ".lander-runs.jsonl"), {
			recursive: true,
		});
		writeRecord("garbled", ["not json"]);
		const { landers, out } = read(
			["absent", "shut", "garbled"],
			[{ from: 12, to: 18 }],
		);
		const file = (repo: string) =>
			path.join(markersOf(repo), ".lander-runs.jsonl");
		expect(landers).toEqual([
			{ repo: "absent", why: `no \`${file("absent")}\`` },
			{
				repo: "shut",
				why: expect.stringContaining(
					`\`${file("shut")}\` would not read (EISDIR`,
				),
			},
			{
				repo: "garbled",
				why: `no line of \`${file("garbled")}\` would parse`,
			},
		]);
		for (const repo of ["absent", "shut", "garbled"]) {
			expect(out).toContain(`- ${repo}: not known, not zero: `);
			expect(out).not.toContain(`| ${repo} |`);
		}
	});

	it("counts a line that will not parse and a local run with no usable time as unread lines", () => {
		writeRecord("adopter", [
			buildLanderRow(10, 30),
			"not json",
			{ ...buildLanderRow(40, 50), at: "soon" },
			{ ...buildLanderRow(40, 50), suiteSeconds: null },
		]);
		const { landers, unread } = read(["adopter"], []);
		expect(landers).toMatchObject([{ landerS: 20 * 60 }]);
		expect(unread.unparsed).toBe(3);
	});

	it("says so where no repo was looked for", () => {
		expect(read([], []).out).toContain("no checkout found");
	});
});
