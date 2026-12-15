import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildMorningLine,
	buildRow,
	type Candidate,
	type Cut,
	filterCandidates,
	mergeClasses,
	readShadowLogs,
	windowOf,
} from "./lapse-check.js";

const NOW = Date.parse("2026-12-15T09:00:00Z");
const buildIssue = (number: number, title: string, body = "") => ({
	number,
	title,
	body,
	closedAt: "2026-12-10T00:00:00Z",
});
const buildCut = (over: Partial<Cut> = {}): Cut => ({
	id: "notify",
	ticket: 8053,
	cutAt: "2026-12-01T00:00:00Z",
	shadowLog: "log.jsonl",
	predictedPer100: 0.1,
	...over,
});
const buildCand = (number: number, causedBy: string[] = []): Candidate => ({
	number,
	title: `t${number}`,
	closedAt: "2026-12-10T00:00:00Z",
	signals: ["caused-by"],
	causedBy,
});

describe("windowOf", () => {
	it("covers the 28 whole UTC days before now", () => {
		const w = windowOf(NOW);
		expect(w.start).toBe("2026-11-17T00:00:00.000Z");
		expect(w.end).toBe("2026-12-15T00:00:00.000Z");
		expect(w.days).toHaveLength(28);
		expect(w.days[0]).toBe("2026-11-17");
		expect(w.days.at(-1)).toBe("2026-12-14");
	});
});

describe("filterCandidates", () => {
	it("keeps #7947's signals and drops its exclusions", () => {
		const got = filterCandidates([
			buildIssue(1, "Fix X", "**Caused by:** abc1234"),
			buildIssue(2, "Red main: test y fails"),
			buildIssue(3, "Hook z regressed since 0123abcd"),
			buildIssue(4, "Ordinary work"),
			buildIssue(5, "Re-measure the census", "**Caused by:** abc1234"),
			buildIssue(6, "Unwind abc1234: it did not stop q", "regression"),
			buildIssue(7, "Fix queue/x, dropped by the queue lander", "red on main"),
			buildIssue(8, "Fix the #12 review findings", "regression"),
		]);
		expect(got.map((c) => [c.number, c.signals])).toEqual([
			[1, ["caused-by"]],
			[2, ["red-main"]],
			[3, ["regression"]],
		]);
		expect(got[0]?.causedBy).toEqual(["abc1234"]);
	});

	it("reads a cause line from a comment", () => {
		const [got] = filterCandidates([
			{
				...buildIssue(9, "Fix Y"),
				comments: [{ body: "triage\n**Caused by:** deadbeef" }],
			},
		]);
		expect(got?.causedBy).toEqual(["deadbeef"]);
	});
});

describe("mergeClasses", () => {
	it("carries last week's classes, lets this week's win, and names gaps and strays", () => {
		const got = mergeClasses(
			[buildCand(1), buildCand(2), buildCand(4)],
			{ "1": { escape: false }, "2": { escape: false }, "9": { escape: true } },
			{ "2": { escape: true }, "3": { escape: true } },
		);
		expect(got.classes).toEqual({
			"1": { escape: false },
			"2": { escape: true },
		});
		expect(got.faults).toEqual([
			"#4 is not classified",
			"#3 is classified but is no candidate",
		]);
	});
});

describe("buildRow", () => {
	const window = windowOf(NOW);
	const shadow = new Map([["notify", ["abc1234ffff"]]]);

	it("counts escapes per 100 and traces one to its cut by sha prefix", () => {
		const row = buildRow({
			nowMs: NOW,
			window,
			closed: 200,
			candidates: [buildCand(1, ["abc1234"]), buildCand(2), buildCand(3)],
			classes: {
				"1": { escape: true, founderReaching: true },
				"2": { escape: true },
				"3": { escape: false },
			},
			cuts: [buildCut({ predictedPer100: 1 })],
			shadow,
		});
		expect(row.per100).toBe(1);
		expect(row.founderReaching).toBe(1);
		expect(row.escapeList.map((e) => e.cuts)).toEqual([["notify"], []]);
		expect(row.readings).toEqual([]);
	});

	it("puts the most recent active cut back over budget", () => {
		const candidates = [1, 2, 3, 4, 5].map((n) => buildCand(n));
		const row = buildRow({
			nowMs: NOW,
			window,
			closed: 100,
			candidates,
			classes: Object.fromEntries(
				candidates.map((c) => [String(c.number), { escape: true }]),
			),
			cuts: [
				buildCut({ id: "old", cutAt: "2026-11-01T00:00:00Z" }),
				buildCut({ id: "new", cutAt: "2026-12-05T00:00:00Z" }),
				buildCut({
					id: "gone",
					cutAt: "2026-12-10T00:00:00Z",
					restoredAt: "x",
				}),
			],
			shadow: new Map(),
		});
		expect(row.readings).toEqual([
			expect.objectContaining({ kind: "over-budget", cut: "new" }),
		]);
	});

	it("puts a cut back at once for an outside-visible escape, and re-scores past twice its rate", () => {
		const row = buildRow({
			nowMs: NOW,
			window,
			closed: 100,
			candidates: [buildCand(1, ["abc1234"])],
			classes: { "1": { escape: true, outsideVisible: true } },
			cuts: [buildCut({ predictedPer100: 0.4 })],
			shadow,
		});
		expect(row.readings.map((r) => [r.kind, r.cut])).toEqual([
			["severe", "notify"],
			["rescore", "notify"],
		]);
	});
});

describe("readShadowLogs", () => {
	it("reads each cut's shas and names a missing log", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lapse-"));
		fs.writeFileSync(
			path.join(root, "log.jsonl"),
			'{"sha":"ABC1234"}\n{"other":1}\n',
		);
		const got = readShadowLogs(
			[buildCut(), buildCut({ id: "none", shadowLog: "missing.jsonl" })],
			root,
		);
		expect(got.shas.get("notify")).toEqual(["abc1234"]);
		expect(got.unread).toEqual([
			`none: no shadow log at ${path.join(root, "missing.jsonl")}`,
		]);
	});
});

describe("buildMorningLine", () => {
	it("gives the rate against baseline and budget, and the founder-reaching count", () => {
		const row = buildRow({
			nowMs: NOW,
			window: windowOf(NOW),
			closed: 300,
			candidates: [buildCand(1)],
			classes: { "1": { escape: true, founderReaching: true } },
			cuts: [],
			shadow: new Map(),
		});
		expect(buildMorningLine(row, NOW + 9 * 86_400_000)).toBe(
			"0.33 escapes per 100 closed tickets over the 4 weeks to 2026-12-15 (1 in 300), against the 1.3 baseline and the 4.3 budget; 1 reached you. The weekly row is 9 days old.",
		);
	});
});
