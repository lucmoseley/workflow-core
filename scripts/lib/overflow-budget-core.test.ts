// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	budgetOf,
	chainRootOf,
	chainSpendOf,
	isBudgetSpent,
	offKeyOf,
	readSharedUsd,
	replyWindowsOf,
	settleChainsOnce,
} from "./overflow-budget-core.js";

const TABLE = {
	n: 3,
	meanUsd: 4,
	quantilesUsd: [1, 3, 10],
	tailRemainderUsd: 7,
	landedByHours: [[1, 1]] as [number, number][],
};
const at = (y: number, m: number, d: number, h = 0) =>
	new Date(y, m - 1, d, h).getTime();
const now = at(2026, 10, 25, 12);
const buildEntry = (endedAt: number, costUsd: number, outcome = "priced") => ({
	sessionId: `s${endedAt}`,
	jobId: "0000000a",
	endedAt,
	bytes: 1,
	costUsd,
	outcome,
});
const base = {
	grantUsd: 200,
	cycleDay: 20,
	ledger: [],
	running: [],
	table: TABLE,
	now,
};

describe("the cycle", () => {
	it("starts at local midnight on the cycle day and runs a month", () => {
		const b = budgetOf({ ...base, now: at(2026, 10, 20) });
		expect([b.cycleStart, b.nextCycleStart]).toEqual([
			at(2026, 10, 20),
			at(2026, 11, 20),
		]);
	});

	it("puts the instant before the cycle day in the previous cycle", () => {
		expect(budgetOf({ ...base, now: at(2026, 10, 20) - 1 }).cycleStart).toBe(
			at(2026, 9, 20),
		);
	});

	it("crosses a year boundary", () => {
		const b = budgetOf({ ...base, cycleDay: 28, now: at(2026, 1, 3) });
		expect([b.cycleStart, b.nextCycleStart]).toEqual([
			at(2025, 12, 28),
			at(2026, 1, 28),
		]);
	});

	it("counts settled spend by the cycle of each session's latest write", () => {
		const b = budgetOf({
			...base,
			ledger: [
				buildEntry(at(2026, 10, 20), 50),
				buildEntry(at(2026, 10, 20) - 1, 90),
			],
		});
		expect(b.settledUsd).toBe(50);
		expect(b.headroomUsd).toBe(150);
		expect(b.fit).toBe(37);
	});
});

describe("reservations and fit", () => {
	it("reserves Q for a run with no spend yet, and spend plus remainder above it", () => {
		const b = budgetOf({
			...base,
			running: [
				{ sessionId: "a", spentUsd: null },
				{ sessionId: "b", spentUsd: 0.5 },
				{ sessionId: "c", spentUsd: 5 },
			],
		});
		expect(b.reservedUsd).toBeCloseTo(4 + (0.5 + (0.5 + 2.5 + 9.5) / 3) + 12);
		expect(b.running).toBe(3);
		expect(b.fit).toBe(Math.floor((200 - b.reservedUsd) / 4));
	});

	it("holds a resumed copy at its chain share plus its own spend's remainder (#4369)", () => {
		const b = budgetOf({
			...base,
			running: [{ sessionId: "a", spentUsd: 5, shareUsd: 1 }],
		});
		expect(b.reservedUsd).toBe(1 + 7);
	});

	it("holds a running session's ledger row rather than settling it too", () => {
		const row = buildEntry(at(2026, 10, 24), 5);
		const b = budgetOf({
			...base,
			ledger: [row, buildEntry(at(2026, 10, 24) + 1, 2)],
			running: [{ sessionId: row.sessionId, spentUsd: row.costUsd }],
		});
		expect(b.settledUsd).toBe(2);
		expect(b.reservedUsd).toBe(12);
	});

	it("holds at Q a running session whose spend fell in an earlier cycle", () => {
		const row = buildEntry(at(2026, 10, 19), 50);
		const b = budgetOf({
			...base,
			ledger: [row],
			running: [
				{ sessionId: row.sessionId, spentUsd: row.costUsd, shareUsd: 30 },
			],
		});
		expect(b.reservedUsd).toBe(4);
		expect(b.headroomUsd).toBe(196);
	});

	it("reads Q from the table", () => {
		const b = budgetOf({ ...base, table: { ...TABLE, meanUsd: 8 } });
		expect(b.qUsd).toBe(8);
		expect(b.fit).toBe(25);
	});

	it("fits none once headroom is below Q", () => {
		expect(budgetOf({ ...base, ledger: [buildEntry(now, 197)] }).fit).toBe(0);
		expect(budgetOf({ ...base, ledger: [buildEntry(now, 230)] }).fit).toBe(0);
	});
});

describe("the exhausted mark", () => {
	it("is set by a credit refusal this cycle, and clear at the next", () => {
		const ledger = [buildEntry(at(2026, 10, 24), 3, "key-exhausted")];
		const b = budgetOf({ ...base, ledger });
		expect(b.exhausted).toBe(true);
		expect(b.fit).toBe(0);
		const next = budgetOf({ ...base, ledger, now: at(2026, 11, 20) });
		expect(next.exhausted).toBe(false);
		expect(next.fit).toBe(50);
	});
});

describe("the exhausted mark's time", () => {
	it("is the refusal's own, so a later write does not carry it into the next cycle", () => {
		const ledger = [
			{
				...buildEntry(at(2026, 10, 21), 3, "key-exhausted"),
				refusedAt: at(2026, 10, 19),
			},
		];
		expect(budgetOf({ ...base, ledger }).exhausted).toBe(false);
	});
});

describe("anchored to a Console reading", () => {
	const readAt = at(2026, 10, 25, 6);
	const buildCredit = (remainingUsd: number, expiresOn: string) => ({
		remainingUsd,
		grantUsd: 200,
		grantedOn: "2026-10-01",
		expiresOn,
	});
	const reading = { at: readAt, credits: [buildCredit(170.02, "2026-12-01")] };

	it("takes off only the runs ended after the read, whatever the cycle holds", () => {
		const b = budgetOf({
			...base,
			reading,
			ledger: [buildEntry(readAt - 1, 70), buildEntry(readAt + 1, 10)],
		});
		expect(b.creditUsd).toBeCloseTo(170.02);
		expect(b.settledUsd).toBe(10);
		expect(b.headroomUsd).toBeCloseTo(160.02);
		expect(b.grantUsd).toBe(200);
		expect(b.readAt).toBe(readAt);
	});

	it("takes running reservations off too", () => {
		const b = budgetOf({
			...base,
			reading,
			running: [{ sessionId: "r", spentUsd: null }],
		});
		expect(b.headroomUsd).toBeCloseTo(170.02 - TABLE.meanUsd);
	});

	it("sums every unexpired grant", () => {
		const b = budgetOf({
			...base,
			reading: {
				at: readAt,
				credits: [buildCredit(10, "2026-12-01"), buildCredit(20, "2027-01-01")],
			},
		});
		expect(b.creditUsd).toBe(30);
		expect(b.grantUsd).toBe(400);
	});

	it("drops a grant that expires between reads, with no new read", () => {
		const two = {
			at: readAt,
			credits: [buildCredit(50, "2026-11-01"), buildCredit(170, "2026-12-01")],
		};
		const expiry = Date.UTC(2026, 10, 1);
		expect(budgetOf({ ...base, reading: two, now: expiry - 1 }).creditUsd).toBe(
			220,
		);
		const after = budgetOf({ ...base, reading: two, now: expiry });
		expect(after.creditUsd).toBe(170);
		expect(after.grantUsd).toBe(200);
		expect(after.headroomUsd).toBe(170);
	});

	const thisCycle = {
		...buildCredit(170.02, "2026-10-26"),
		grantedOn: "2026-10-20",
	};

	it("leaves nothing once every grant from this cycle has expired", () => {
		const b = budgetOf({
			...base,
			reading: { at: readAt, credits: [thisCycle] },
			now: Date.UTC(2026, 9, 26),
		});
		expect([b.creditUsd, b.fit]).toEqual([0, 0]);
		expect(b.creditsExpired).toBe(true);
		expect(b.readAt).toBe(readAt);
		expect(isBudgetSpent(b)).toBe(true);
	});

	it("falls back to the configured grant once a reading shows no live grant and none from this cycle (#6125)", () => {
		const b = budgetOf({
			...base,
			reading,
			now: at(2026, 12, 2),
			ledger: [
				buildEntry(at(2026, 11, 19), 30),
				buildEntry(at(2026, 11, 21), 10),
			],
		});
		expect([b.creditUsd, b.grantUsd, b.settledUsd]).toEqual([200, 200, 10]);
		expect([b.readAt, b.creditsExpired]).toEqual([null, false]);
		expect(b.freeAgain).toBe("2026-12-20");
		expect(isBudgetSpent(b)).toBe(false);
	});

	it("falls back too when a reading taken this cycle predates the cycle's grant (#6125)", () => {
		const b = budgetOf({
			...base,
			reading: {
				at: at(2026, 11, 20, 1),
				credits: [buildCredit(5, "2026-11-22")],
			},
			now: at(2026, 11, 23),
		});
		expect([b.creditUsd, b.readAt]).toEqual([200, null]);
	});

	it("stays anchored to a reading from before this cycle while a grant in it is live", () => {
		const b = budgetOf({ ...base, reading, now: at(2026, 11, 25) });
		expect([b.creditUsd, b.readAt]).toEqual([170.02, readAt]);
	});

	it("falls back on a reading that found no credit at all (#6125)", () => {
		const empty = { at: readAt, credits: [] };
		const b = budgetOf({ ...base, reading: empty });
		expect([b.creditUsd, b.readAt, b.creditsExpired]).toEqual([
			200,
			null,
			false,
		]);
	});

	it("reads a credit refusal after the read as exhausted", () => {
		const b = budgetOf({
			...base,
			reading,
			ledger: [buildEntry(readAt + 1, 0, "key-exhausted")],
		});
		expect([b.exhausted, b.fit]).toEqual([true, 0]);
		expect(isBudgetSpent(b)).toBe(true);
	});

	it("lets a newer reading clear an older credit refusal", () => {
		const b = budgetOf({
			...base,
			reading,
			ledger: [buildEntry(readAt - 1, 0, "key-exhausted")],
		});
		expect(b.exhausted).toBe(false);
		expect(isBudgetSpent(b)).toBe(false);
	});

	it("counts the key spent on what the reading leaves, not the configured grant", () => {
		const b = budgetOf({
			...base,
			grantUsd: 200,
			reading: { at: readAt, credits: [buildCredit(3, "2026-12-01")] },
		});
		expect(isBudgetSpent(b)).toBe(true);
	});
});

describe("when a spent key frees", () => {
	it("names the next cycle's local date with no reading", () => {
		expect(budgetOf(base).freeAgain).toBe("2026-11-20");
	});

	it("waits on a newer reading with one", () => {
		const reading = {
			at: now - 1,
			credits: [
				{
					remainingUsd: 1,
					grantUsd: 200,
					grantedOn: "2026-10-20",
					expiresOn: "2026-11-20",
				},
			],
		};
		expect(budgetOf({ ...base, reading }).freeAgain).toBe(
			"a newer Console reading",
		);
	});
});

describe("the chain of resumed copies", () => {
	const parents: Record<string, { copyOf?: string; offKeyUsd?: number }> = {
		a: { offKeyUsd: 2 },
		b: { copyOf: "a" },
		c: { copyOf: "b" },
		d: {},
	};
	const lookup = ({ sessionId }: { sessionId?: string | null }) =>
		(parents[sessionId ?? ""] ?? null) as never;
	const buildRow = (
		sessionId: string,
		costUsd: number,
		sharedUsd?: number,
	) => ({
		...buildEntry(1, costUsd),
		sessionId,
		...(sharedUsd === undefined ? {} : { sharedUsd }),
	});

	it("finds a chain's root, and stops on a loop in the records", () => {
		expect(chainRootOf(lookup, "c")).toBe("a");
		expect(chainRootOf(lookup, "d")).toBe("d");
		const buildLoop = ({ sessionId }: { sessionId?: string | null }) =>
			({ copyOf: sessionId === "x" ? "y" : "x" }) as never;
		expect(chainRootOf(buildLoop, "x")).toBe("y");
	});

	it("reads a copy's off-key spend from its chain's root", () => {
		expect(offKeyOf(lookup, "c")).toBe(2);
		expect(offKeyOf(lookup, "d")).toBe(0);
	});

	it("prices what each copy repeats from the transcripts before it", () => {
		const spend: Record<string, number> = { a: 10, "a,b": 16, "a,b,c": 25 };
		const files = new Map(["a", "b", "c"].map((id) => [id, id]));
		const shared = readSharedUsd(
			lookup,
			[
				buildRow("c", 18),
				buildRow("a", 8),
				buildRow("b", 12),
				buildRow("d", 5),
			],
			files,
			(listed) => spend[listed.join(",")],
		);
		expect(shared.map(([r, usd]) => [r.sessionId, usd])).toEqual([
			["b", 6],
			["c", 9],
		]);
	});

	it("keeps a copy's last figure once a transcript before it has gone", () => {
		const files = new Map([["b", "b"]]);
		const shared = readSharedUsd(
			lookup,
			[buildRow("a", 8), buildRow("b", 12, 6)],
			files,
			() => 99,
		);
		expect(shared.map(([r, usd]) => [r.sessionId, usd])).toEqual([["b", 6]]);
	});

	it("settles a chain's shared requests once and caps each member on the chain's spend", () => {
		const ledger = [buildRow("a", 8), buildRow("b", 12, 6), buildRow("d", 5)];
		expect(settleChainsOnce(ledger).map((e) => e.costUsd)).toEqual([8, 6, 5]);
		expect(Object.fromEntries(chainSpendOf(lookup, ledger))).toEqual({
			a: 14,
			b: 14,
			d: 5,
		});
	});

	it("takes a founder's reply spend off its chain's figure once (#4668)", () => {
		const ledger = [buildRow("a", 8), buildRow("b", 12, 6), buildRow("d", 5)];
		const replies = new Map([
			["a", 3],
			["d", 2],
		]);
		expect(Object.fromEntries(chainSpendOf(lookup, ledger, replies))).toEqual({
			a: 11,
			b: 11,
			d: 3,
		});
	});

	it("spans a reply from its launch to just before its session's next run (#4668)", () => {
		const buildRun = (
			sessionId: string,
			launchedAt: number,
			founderReply = false,
		) =>
			({
				sessionId,
				launchedAt,
				...(founderReply ? { founderReply: true } : {}),
			}) as never;
		expect(
			replyWindowsOf([
				buildRun("a", 10),
				buildRun("a", 20, true),
				buildRun("b", 25),
				buildRun("a", 40),
				buildRun("a", 30),
				buildRun("a", 50, true),
			]),
		).toEqual([
			{ sessionId: "a", fromMs: 20, toMs: 29 },
			{ sessionId: "a", fromMs: 50, toMs: Number.POSITIVE_INFINITY },
		]);
	});
});
