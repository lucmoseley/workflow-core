import { describe, expect, it } from "vitest";
import { type HoldReads, type HoldRow, readDuetHold } from "./duet-hold.mts";

const NOW_10AM_PST = Date.parse("2026-12-15T18:00:00Z");
const HOUR = 3_600_000;
const ROOT = "/core";

const buildRow = (over: Partial<HoldRow> = {}): HoldRow => ({
	number: 7,
	takes: ["implement"],
	labels: ["takes:implement"],
	reach: 0,
	writeSet: ["scripts/a.js"],
	...over,
});

function buildReads(over: Partial<HoldReads> = {}) {
	let since: Record<string, number> = {};
	const reads: HoldReads = {
		now: () => NOW_10AM_PST,
		isCore: () => true,
		comments: async () => [],
		tickets: async () => [
			{ number: 7, title: "Fix a", body: "Paths: scripts/a.js" },
		],
		tree: () => ({ isFile: () => true, isReached: () => false }),
		heldSince: () => since,
		writeHeldSince: (next) => {
			since = next;
		},
		...over,
	};
	return reads;
}

const heldOf = async (
	over: Partial<HoldReads> = {},
	row: Partial<HoldRow> = {},
) => [...(await readDuetHold(ROOT, [buildRow(row)], buildReads(over))).held];

const buildComments = (body: string) => ({
	comments: async () => [{ body, at: NOW_10AM_PST }],
});

describe("readDuetHold — what the refill loop leaves for the day's dispatch (#8314)", () => {
	it("holds an eligible ticket while no run has sent today", async () => {
		expect(await heldOf()).toEqual([7]);
	});

	it("goes on holding after a run that sent none", async () => {
		const empty = buildComments(
			"**Duet run:** mantahostels 2026-12-15 — sent none",
		);
		expect(await heldOf(empty)).toEqual([7]);
	});

	it("holds nothing once a run has sent today", async () => {
		const sent = buildComments(
			"**Duet run:** mantahostels 2026-12-15 — sent #3",
		);
		expect(await heldOf(sent)).toEqual([]);
	});

	it.each<[string, Partial<HoldRow>]>([
		["an urgent ticket", { labels: ["takes:implement", "urgent"] }],
		["a lander repair", { writeSet: ["scripts/queue-lander.js"] }],
		["a ticket that blocks an open one", { reach: 1 }],
		["a ticket another command takes", { takes: ["triage"] }],
	])("never holds %s", async (_what, row) => {
		expect(await heldOf({}, row)).toEqual([]);
	});

	it("never holds a ticket a run record kept local", async () => {
		expect(await heldOf(buildComments("**Duet kept local:** #7"))).toEqual([]);
	});

	it("never holds a ticket pick would skip", async () => {
		const tickets = async () => [
			{ number: 7, title: "Fix a", body: "Paths: docs/a.md" },
		];
		expect(await heldOf({ tickets })).toEqual([]);
	});

	it("releases a ticket 24 hours after it was first held, on the next day too", async () => {
		let now = NOW_10AM_PST;
		const reads = buildReads({ now: () => now });
		const held = async () =>
			(await readDuetHold(ROOT, [buildRow()], reads)).held.has(7);
		expect(await held()).toBe(true);
		now += 24 * HOUR - 1;
		expect(await held()).toBe(true);
		now += 1;
		expect(await held()).toBe(false);
	});

	it("holds nothing after the credit's last day, reading no record", async () => {
		const got = await readDuetHold(
			ROOT,
			[buildRow()],
			buildReads({
				now: () => Date.parse("2027-01-09T08:00:00Z"),
				comments: async () => {
					throw new Error("read the map after the credit ended");
				},
			}),
		);
		expect(got).toEqual({ held: new Set(), error: null });
	});

	it("holds nothing in a repo that is not workflow-core", async () => {
		expect(await heldOf({ isCore: () => false })).toEqual([]);
	});

	it.each<[string, Partial<HoldReads>]>([
		[
			"the run records cannot be read",
			{
				comments: async () => {
					throw new Error("HTTP 502");
				},
			},
		],
		[
			"the first-held times cannot be written",
			{
				writeHeldSince: () => {
					throw new Error("HTTP 502");
				},
			},
		],
	])("holds nothing where %s, saying why", async (_what, over) => {
		expect(await readDuetHold(ROOT, [buildRow()], buildReads(over))).toEqual({
			held: new Set(),
			error: "HTTP 502",
		});
	});
});
