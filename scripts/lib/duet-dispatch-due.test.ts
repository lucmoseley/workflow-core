import { describe, expect, it } from "vitest";
import type { Landing } from "./duet-dispatch.mts";
import {
	type DueReads,
	decideDueIssue,
	keptLocalOf,
	runRecordsOf,
} from "./duet-dispatch-due.mts";

const at = (iso: string) => Date.parse(iso);
const NOW_10AM_PST = at("2026-12-15T18:00:00Z");
const HOUR = 3_600_000;
const PROCEDURE = "`docs/agents/duet-dispatch.md`";

const buildRecord = (
	day: string,
	sent = "#7, #8",
	postedAt = NOW_10AM_PST,
) => ({
	body: `**Duet run:** mantahostels ${day} — sent ${sent}\nCredit before $75, after $40.`,
	at: postedAt,
});
const buildReads = (over: Partial<DueReads> = {}): DueReads => ({
	comments: () => [],
	threads: () => [],
	eligible: () => [],
	...over,
});
const decide = (over: Partial<DueReads>, now = NOW_10AM_PST) =>
	decideDueIssue(now, PROCEDURE, buildReads(over));
const eligible = () => [9];
const buildThreads = (landing: Landing) => () => [{ ticket: 7, landing }];
const NOT_PUSHED: Landing = { kind: "not-pushed" };

describe("decideDueIssue", () => {
	it("files a body naming the eligible tickets and the procedure on a day with no sent run", () => {
		const action = decide({
			comments: () => [buildRecord("2026-12-14")],
			eligible: () => [9, 10],
		});
		expect(action).toMatchObject({
			kind: "file",
			reason:
				"No Duet run has sent a ticket on 2026-12-15 (Pacific), and a thread may take these tickets: #9, #10",
		});
		expect(action.kind === "file" && action.body).toContain(PROCEDURE);
		expect(action.kind === "file" && action.body).toContain(
			"once step 7 records the run on the Duet credit map (#7869)",
		);
	});

	it("closes with no eligible ticket and no thread to settle", () => {
		expect(decide({}).kind).toBe("close");
	});

	it("closes on a sent run dated today, Pacific, at 8 pm PST on the next UTC day", () => {
		expect(
			decide(
				{ comments: () => [buildRecord("2026-12-15")], eligible },
				at("2026-12-16T04:00:00Z"),
			),
		).toEqual({
			kind: "close",
			reason: "#7869 records a Duet run that sent tickets on 2026-12-15",
		});
	});

	it.each([
		["a run that sent none", buildRecord("2026-12-15", "none").body],
		["a run line naming no ticket", "**Duet run:** mantahostels 2026-12-15"],
		["a comment without the run line", "a note on the map"],
		[
			"a run line in a code block",
			"    **Duet run:** mantahostels 2026-12-15 — sent #7",
		],
	])("files on an eligible ticket after %s the same day", (_what, body) => {
		const comments = () => [{ body, at: NOW_10AM_PST }];
		expect(decide({ comments, eligible }).kind).toBe("file");
	});

	it("passes the tickets earlier runs kept local to the eligibility read", () => {
		let seen: number[] = [];
		decide({
			comments: () => [
				{ body: "**Duet kept local:** #5, #6 — live load, see #4", at: 0 },
			],
			eligible: (keptLocal) => {
				seen = [...keptLocal];
				return [];
			},
		});
		expect(seen).toEqual([5, 6]);
	});

	it.each<[string, Landing]>([
		["landed", { kind: "landed", sha: "a" }],
		["dropped", { kind: "dropped", branch: null, sha: "a" }],
	])(
		"files on a %s thread after an empty run the same day",
		(_what, landing) => {
			expect(
				decide({
					comments: () => [buildRecord("2026-12-15", "none")],
					threads: buildThreads(landing),
				}),
			).toMatchObject({
				kind: "file",
				reason: expect.stringContaining("threads wait to be settled: #7"),
			});
		},
	);

	it("does not file on a thread the lander still holds", () => {
		const threads = buildThreads({ kind: "queued", sha: "a" });
		expect(decide({ threads }).kind).toBe("close");
	});

	it.each([
		["close", 23],
		["file", 24],
	])(
		"says %s for an unpushed thread %i hours after its record",
		(kind, hours) => {
			const sentAt = NOW_10AM_PST - hours * HOUR;
			expect(
				decide({
					comments: () => [buildRecord("2026-12-14", "#7", sentAt)],
					threads: buildThreads(NOT_PUSHED),
				}).kind,
			).toBe(kind);
		},
	);

	it("files on an unpushed thread no record names, its run unfinished", () => {
		expect(decide({ threads: buildThreads(NOT_PUSHED) }).kind).toBe("file");
	});

	it("files on 8 Jan 2027 at 23:00 PST", () => {
		expect(decide({ eligible }, at("2027-01-09T07:00:00Z")).kind).toBe("file");
	});

	it("closes after 8 Jan 2027, Pacific, reading no comment", () => {
		expect(
			decide(
				{
					comments: () => {
						throw new Error("read the map after the credit ended");
					},
				},
				at("2027-01-09T08:00:00Z"),
			),
		).toEqual({
			kind: "close",
			reason: "The Duet credit ended on 8 Jan 2027 11:59 PM PST",
		});
	});
});

describe("keptLocalOf", () => {
	it("gathers every record's kept-local tickets", () => {
		const records = runRecordsOf([
			{ body: "**Duet kept local:** #5", at: 0 },
			{ body: "**Duet kept local:** #6", at: 0 },
		]);
		expect([...keptLocalOf(records)]).toEqual([5, 6]);
	});
});
