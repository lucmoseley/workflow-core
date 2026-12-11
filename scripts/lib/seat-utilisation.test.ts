// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScopedBar, Seat } from "./seat-utilisation.js";
import {
	readHistory,
	readSeats,
	scopedVerdict,
	trialReview,
	trialVerdict,
	verdict,
} from "./seat-utilisation.js";
import type { TrialDeclaration } from "./trial-window.js";

const NOW = Date.parse("2026-09-15T12:00:00Z");
const HOUR = 36e5;
const FAR = new Date(NOW + 72 * HOUR).toISOString();
const NEAR = new Date(NOW + 6 * HOUR).toISOString();

const BASELINE = {
	sevenDay: 62,
	resetsAt: "2026-09-20T21:00:00Z",
	fetchedAtMs: Date.parse("2026-09-09T07:00:00Z"),
};

const DECL: TrialDeclaration = {
	state: "declared",
	dir: ".claude3",
	accountUuid: "acct-3",
	startIso: "2026-09-10T21:00:00Z",
	endIso: "2026-09-24T21:00:00Z",
	startMs: Date.parse("2026-09-10T21:00:00Z"),
	endMs: Date.parse("2026-09-24T21:00:00Z"),
	basis: [
		{ dir: ".claude", resetsAt: "2026-09-10T21:00:00Z", staleHours: 1 },
		{ dir: ".claude2", resetsAt: "2026-09-10T21:00:00Z", staleHours: 1 },
	],
	excludedBaseline: BASELINE,
};

type SeatOver = Partial<Seat>;

const buildScopedBar = (
	model: string,
	percent: number,
	over: Partial<ScopedBar> = {},
): ScopedBar => ({
	model,
	percent,
	severity: "x",
	resetsAt: FAR,
	effective: percent,
	rolled: false,
	...over,
});

const buildSeat = (
	dir: string,
	sevenDay: number | null,
	over: SeatOver = {},
): Seat => ({
	dir,
	accountUuid: `acct-${dir.slice(-1)}`,
	unread: false,
	sevenDay,
	fiveHour: 10,
	effective: sevenDay,
	resetsAt: FAR,
	fetchedAtMs: NOW - HOUR,
	staleHours: 1,
	rolled: false,
	severity: "x",
	scopedBars: [],
	...over,
});

const seat3 = (over: SeatOver = {}): Seat =>
	buildSeat(".claude3", BASELINE.sevenDay, {
		accountUuid: "acct-3",
		resetsAt: BASELINE.resetsAt,
		fetchedAtMs: BASELINE.fetchedAtMs,
		...over,
	});

const honouredTrial = (seats: Seat[]) => {
	const t = trialVerdict(seats, DECL, NOW);
	expect(t.honoured).toBe(true);
	const { excluded, remaining, verdict: v, use } = t;
	if (!excluded || !remaining || !v || !use)
		throw new Error(`the trial was not honoured: ${t.reason}`);
	return { excluded, remaining, verdict: v, use };
};

describe("trialVerdict — what it refuses to honour", () => {
	it("honours nothing when no trial is declared, and says so without a reason", () => {
		const t = trialVerdict([buildSeat(".claude", 100)], { state: "none" }, NOW);
		expect(t).toEqual({ honoured: false, reason: null });
	});

	it("carries a malformed declaration's own reason through", () => {
		const t = trialVerdict(
			[],
			{ state: "malformed", reason: "bad dates" },
			NOW,
		);
		expect(t.honoured).toBe(false);
		expect(t.reason).toBe("bad dates");
	});

	it("refuses when the declared account is not among the seats read", () => {
		const t = trialVerdict(
			[buildSeat(".claude", 100), buildSeat(".claude2", 100)],
			DECL,
			NOW,
		);
		expect(t.honoured).toBe(false);
		expect(t.reason).toMatch(/not among the 2 seat\(s\) read/);
	});

	it("refuses when the declared directory and account name different seats", () => {
		const t = trialVerdict(
			[buildSeat(".claude", 100), seat3({ dir: ".claude9" })],
			DECL,
			NOW,
		);
		expect(t.honoured).toBe(false);
		expect(t.reason).toMatch(
			/names `\.claude3` but account acct-3 reads as `\.claude9`/,
		);
	});
});

describe("trialVerdict — the trigger over the seats the trial leaves live", () => {
	it("fires when both remaining seats are exhausted, ignoring the excluded one", () => {
		const t = honouredTrial([
			buildSeat(".claude", 100),
			buildSeat(".claude2", 100),
			seat3(),
		]);
		expect(t.verdict.fired).toBe(true);
		expect(t.verdict.read).toHaveLength(2);
		expect(t.excluded.dir).toBe(".claude3");
	});

	it("does not fire when one remaining seat still has allowance", () => {
		const t = honouredTrial([
			buildSeat(".claude", 100),
			buildSeat(".claude2", 40),
			seat3(),
		]);
		expect(t.verdict.fired).toBe(false);
	});

	it("does not fire when the earliest remaining reset is inside the 24h wait", () => {
		const t = honouredTrial([
			buildSeat(".claude", 100, { resetsAt: NEAR }),
			buildSeat(".claude2", 100),
			seat3(),
		]);
		expect(t.verdict.fired).toBe(false);
		expect(t.verdict.allExhausted).toBe(true);
	});

	it("keeps the excluded seat EXCLUDED and never recast as unread (mantahostels#1742)", () => {
		const t = honouredTrial([
			buildSeat(".claude", 100),
			buildSeat(".claude2", 100),
			seat3(),
		]);
		expect(t.verdict.unread).toHaveLength(0);
		expect(t.verdict.seats.map((s: { dir: string }) => s.dir)).toEqual([
			".claude",
			".claude2",
		]);
	});

	it("still lets an UNREAD remaining seat block the fire, recording that the panel is needed (mantahostels#1742)", () => {
		const t = honouredTrial([
			buildSeat(".claude", 100),
			buildSeat(".claude2", null, { unread: true, accountUuid: null }),
			seat3(),
		]);
		expect(t.verdict.fired).toBe(false);
		expect(t.verdict.panelNeeded).toBe(true);
	});

	it("would fire on a seat 3 the trial did not exclude — the blindness mantahostels#2835 opened on", () => {
		const t = honouredTrial([
			buildSeat(".claude", 100),
			buildSeat(".claude2", 100),
			seat3(),
		]);
		expect(
			verdict(
				[buildSeat(".claude", 100), buildSeat(".claude2", 100), seat3()],
				NOW,
			).fired,
		).toBe(false);
		expect(t.verdict.fired).toBe(true);
	});
});

const seat3Use = (excluded: Seat) =>
	honouredTrial([buildSeat(".claude", 40), buildSeat(".claude2", 40), excluded])
		.use;

describe("the trial's read of seat 3's use — void, annotate, or clean (mantahostels#2848 Q3)", () => {
	it("is clean where seat 3's cache has not moved at all", () => {
		expect(seat3Use(seat3()).kind).toBe("clean");
	});

	it("VOIDS where the 7-day figure rose inside seat 3's declared window", () => {
		const u = seat3Use(seat3({ sevenDay: 63 }));
		expect(u.kind).toBe("void");
		expect(u.detail).toMatch(/rose from 62% to 63%/);
	});

	it("VOIDS where seat 3's window rolled and the new one is being spent", () => {
		const u = seat3Use(
			seat3({ resetsAt: "2026-09-27T21:00:00Z", sevenDay: 4 }),
		);
		expect(u.kind).toBe("void");
		expect(u.detail).toMatch(/4% of the new window/);
	});

	it("reads sub-second jitter in resets_at as the same window, not a roll", () => {
		const u = seat3Use(seat3({ resetsAt: "2026-09-20T20:59:59.886397+00:00" }));
		expect(u.kind).toBe("clean");
	});

	it("never reads a missing or unparseable reset as the declared window (mantahostels#3379)", () => {
		expect(seat3Use(seat3({ resetsAt: null })).kind).not.toBe("clean");
		expect(seat3Use(seat3({ resetsAt: "not a date" })).kind).not.toBe("clean");
	});

	it("ANNOTATES a roll that spent nothing, rather than voiding on a touch", () => {
		const u = seat3Use(
			seat3({ resetsAt: "2026-09-27T21:00:00Z", sevenDay: 0 }),
		);
		expect(u.kind).toBe("annotated");
	});

	it("ANNOTATES a bare fetch advance with the figure unchanged", () => {
		const u = seat3Use(seat3({ fetchedAtMs: NOW - HOUR }));
		expect(u.kind).toBe("annotated");
		expect(u.detail).toMatch(/unchanged at 62%/);
	});

	it("ANNOTATES rather than voids where seat 3's cache became unreadable", () => {
		expect(seat3Use(seat3({ unread: true })).kind).toBe("annotated");
	});

	it("does not void on a FALL, which is a window rolling and not work", () => {
		expect(
			seat3Use(seat3({ sevenDay: 3, fetchedAtMs: BASELINE.fetchedAtMs })).kind,
		).toBe("clean");
	});
});

type RowSeatOver = Partial<{
	sevenDay: number;
	resetsAt: string;
	fetchedAt: string;
}>;

const buildRow = (
	at: string,
	a: number,
	b: number,
	three: RowSeatOver = {},
) => ({
	at,
	seats: [
		{ dir: ".claude", accountUuid: "acct-", sevenDay: a, resetsAt: FAR },
		{ dir: ".claude2", accountUuid: "acct-2", sevenDay: b, resetsAt: FAR },
		{
			dir: ".claude3",
			accountUuid: "acct-3",
			sevenDay: BASELINE.sevenDay,
			resetsAt: BASELINE.resetsAt,
			fetchedAt: new Date(BASELINE.fetchedAtMs).toISOString(),
			...three,
		},
	],
});

describe("trialReview — the fortnight read back off the daily series", () => {
	it("passes a fortnight in which the condition never held", () => {
		const r = trialReview(
			[
				buildRow("2026-09-11T00:00:00Z", 40, 50),
				buildRow("2026-09-20T00:00:00Z", 90, 20),
			],
			DECL,
		);
		expect(r.kind).toBe("passed");
		expect(r.readingCount).toBe(2);
	});

	it("fails on a fire the live session start missed, recording the missed fire", () => {
		const r = trialReview(
			[
				buildRow("2026-09-11T00:00:00Z", 40, 50),
				buildRow("2026-09-14T00:00:00Z", 100, 100),
			],
			DECL,
		);
		expect(r.kind).toBe("failed");
		expect(r.fires).toHaveLength(1);
		expect(r.fires).toMatchObject([{ at: "2026-09-14T00:00:00Z" }]);
	});

	it("VOIDS ahead of a fire, because a used seat 3 makes the fire unreadable", () => {
		const r = trialReview(
			[buildRow("2026-09-14T00:00:00Z", 100, 100, { sevenDay: 70 })],
			DECL,
		);
		expect(r.kind).toBe("void");
		expect(r.voids).toHaveLength(1);
	});

	it("ignores rows outside the declared window, and calls that UNMEASURED", () => {
		const r = trialReview(
			[
				buildRow("2026-09-01T00:00:00Z", 100, 100),
				buildRow("2026-09-30T00:00:00Z", 100, 100),
			],
			DECL,
		);
		expect(r.kind).toBe("unmeasured");
		expect(r.readingCount).toBe(0);
	});

	it("does not count a row carrying no declared seat as coverage", () => {
		const bare = {
			at: "2026-09-12T00:00:00Z",
			seats: [
				{ dir: ".claude", accountUuid: "acct-", sevenDay: 40, resetsAt: FAR },
			],
		};
		const r = trialReview([bare], DECL);
		expect(r.readingCount).toBe(0);
		expect(r.kind).toBe("unmeasured");
	});

	it("reports readHistory()'s dropped-line count under droppedLines (mantahostels#2871)", () => {
		const rows = Object.assign(
			[
				buildRow("2026-09-11T00:00:00Z", 40, 50),
				buildRow("2026-09-20T00:00:00Z", 90, 20),
			],
			{ dropped: 3 },
		);
		expect(trialReview(rows, DECL).droppedLines).toBe(3);
	});

	it("reports readHistory()'s zeroed-record count under zeroedRecords, apart from droppedLines (#5775)", () => {
		const rows = Object.assign(
			[
				buildRow("2026-09-11T00:00:00Z", 40, 50),
				buildRow("2026-09-20T00:00:00Z", 90, 20),
			],
			{ dropped: 0, zeroed: 2 },
		);
		const r = trialReview(rows, DECL);
		expect(r.zeroedRecords).toBe(2);
		expect(r.droppedLines).toBe(0);
	});

	it("reads droppedLines as 0 off a plain array with no rider", () => {
		expect(
			trialReview(
				[
					buildRow("2026-09-11T00:00:00Z", 40, 50),
					buildRow("2026-09-20T00:00:00Z", 90, 20),
				],
				DECL,
			).droppedLines,
		).toBe(0);
	});
});

describe("readHistory — counting what it drops", () => {
	let dir: string;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "seat-history-"));
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	it("counts an unparseable line as dropped, not silently", () => {
		const file = path.join(dir, "history.jsonl");
		fs.writeFileSync(
			file,
			[
				'{"at":"2026-09-11T00:00:00Z","seats":[]}',
				"{not json at all, a truncated write",
				'{"at":"2026-09-12T00:00:00Z","seats":[]}',
			].join("\n"),
		);
		const rows = readHistory(file);
		expect(rows).toHaveLength(2);
		expect(rows.dropped).toBe(1);
	});

	it("counts a record zeroed by a crash apart from a dropped line, keeping the row after the zeros (#5775)", () => {
		const file = path.join(dir, "history.jsonl");
		fs.writeFileSync(
			file,
			[
				'{"at":"2026-09-11T00:00:00Z","seats":[]}',
				'\0\0\0{"at":"2026-09-12T00:00:00Z","seats":[]}',
				"\0\0\0\0",
			].join("\n"),
		);
		const rows = readHistory(file);
		expect(rows).toHaveLength(2);
		expect(rows.dropped).toBe(0);
		expect(rows.zeroed).toBe(2);
	});

	it("counts a well-formed JSON line missing `at` as dropped too", () => {
		const file = path.join(dir, "history.jsonl");
		fs.writeFileSync(file, '{"seats":[]}\n');
		const rows = readHistory(file);
		expect(rows).toHaveLength(0);
		expect(rows.dropped).toBe(1);
	});

	it("reports 0 dropped on an unreadable file, never throwing", () => {
		const rows = readHistory(path.join(dir, "nope.jsonl"));
		expect(rows).toHaveLength(0);
		expect(rows.dropped).toBe(0);
	});
});

describe("trialVerdict's basis refusal, and trialReview's gap and annotation handling", () => {
	it("refuses a basis that names only some of the remaining seats", () => {
		const partial = {
			...DECL,
			basis: [
				{ dir: ".claude", resetsAt: "2026-09-10T21:00:00Z", staleHours: 1 },
			],
		};
		const t = trialVerdict(
			[buildSeat(".claude", 100), buildSeat(".claude2", 100), seat3()],
			partial,
			NOW,
		);
		expect(t.honoured).toBe(false);
		expect(t.reason).toMatch(/names no reset for `\.claude2`/);
	});

	it("measures the largest gap from both edges, not just between readings", () => {
		const r = trialReview([buildRow("2026-09-12T21:00:00Z", 40, 40)], DECL);
		expect(Math.round(r.largestGapHours)).toBe(288);
	});

	it("reports annotations without letting them change the verdict", () => {
		const r = trialReview(
			[
				buildRow("2026-09-12T00:00:00Z", 40, 40, {
					fetchedAt: "2026-09-12T00:00:00Z",
				}),
			],
			DECL,
		);
		expect(r.kind).toBe("passed");
		expect(r.annotations).toHaveLength(1);
	});
});

describe("scopedVerdict — #298's second state (#304)", () => {
	it("fires a model only when every readable seat's bar for it is over ceiling", () => {
		const seats = [
			buildSeat(".claude", 16, { scopedBars: [buildScopedBar("Fable", 100)] }),
			buildSeat(".claude2", 20, { scopedBars: [buildScopedBar("Fable", 100)] }),
		];
		const sx = scopedVerdict(seats);
		expect(sx.fired).toBe(true);
		expect(sx.exhausted.map((m: { model: string }) => m.model)).toEqual([
			"Fable",
		]);
	});

	it("never fires while any seat's bar for that model still has headroom", () => {
		const seats = [
			buildSeat(".claude", 16, { scopedBars: [buildScopedBar("Fable", 100)] }),
			buildSeat(".claude2", 20, { scopedBars: [buildScopedBar("Fable", 12)] }),
		];
		expect(scopedVerdict(seats).fired).toBe(false);
	});

	it("vetoes a model a readable seat carries no bar for at all, rather than treating it as spent or as headroom", () => {
		const seats = [
			buildSeat(".claude", 16, { scopedBars: [buildScopedBar("Fable", 100)] }),
			buildSeat(".claude2", 20, { scopedBars: [] }),
		];
		expect(scopedVerdict(seats).fired).toBe(false);
	});

	it("holds the fire in total silence on a whole-cache-unread seat, mirroring verdict()'s own split", () => {
		const seats = [
			buildSeat(".claude", 16, { scopedBars: [buildScopedBar("Fable", 100)] }),
			{ ...buildSeat(".claude2", null), unread: true },
		];
		const sx = scopedVerdict(seats);
		expect(sx.fired).toBe(false);
		expect(sx.heldFire).toBe(true);
		expect(sx.unread.map((s: { dir: string }) => s.dir)).toEqual([".claude2"]);
	});

	it("reads a cache with no numeric seven-day figure as unread too, exactly as verdict() does", () => {
		const seats = [
			buildSeat(".claude", 16, { scopedBars: [buildScopedBar("Fable", 100)] }),
			buildSeat(".claude2", null, {
				scopedBars: [buildScopedBar("Fable", 100)],
			}),
		];
		const sx = scopedVerdict(seats);
		expect(sx.fired).toBe(false);
		expect(sx.heldFire).toBe(true);
	});

	it("handles N bars: two models, only the fully-exhausted one fires", () => {
		const seats = [
			buildSeat(".claude", 50, {
				scopedBars: [buildScopedBar("Fable", 100), buildScopedBar("Opus", 40)],
			}),
			buildSeat(".claude2", 50, {
				scopedBars: [buildScopedBar("Fable", 100), buildScopedBar("Opus", 30)],
			}),
		];
		const sx = scopedVerdict(seats);
		expect(sx.exhausted.map((m: { model: string }) => m.model)).toEqual([
			"Fable",
		]);
	});

	it("never touches the ordinary verdict's fired, allExhausted or panelNeeded", () => {
		const seats = [
			buildSeat(".claude", 16, { scopedBars: [buildScopedBar("Fable", 100)] }),
			buildSeat(".claude2", 20, { scopedBars: [buildScopedBar("Fable", 100)] }),
		];
		const v = verdict(seats, NOW);
		expect(v.fired).toBe(false);
		expect(v.allExhausted).toBe(false);
		expect(v.panelNeeded).toBe(false);
		expect(scopedVerdict(seats).fired).toBe(true);
	});
});

describe("readSeats on the default ~/.claude candidate (#7717)", () => {
	let home: string;
	beforeEach(() => {
		home = fs.mkdtempSync(path.join(os.tmpdir(), "seat-home-"));
		vi.stubEnv("HOME", home);
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		fs.rmSync(home, { recursive: true, force: true });
	});

	const cache = (file: string, percent: number, fetchedAtMs: number) => {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(
			file,
			JSON.stringify({
				cachedUsageUtilization: {
					fetchedAtMs,
					accountUuid: "acct-1",
					utilization: {
						limits: [{ kind: "weekly_all", percent, resets_at: FAR }],
					},
				},
			}),
		);
	};

	it("reads a /usage run with CLAUDE_CONFIG_DIR unset, written to ~/.claude.json", () => {
		cache(path.join(home, ".claude", ".claude.json"), 10, NOW - 720 * HOUR);
		cache(path.join(home, ".claude.json"), 55, NOW - HOUR);
		const [seat] = readSeats(NOW, [path.join(home, ".claude")]);
		expect(seat).toMatchObject({ dir: ".claude", sevenDay: 55, staleHours: 1 });
	});
});
