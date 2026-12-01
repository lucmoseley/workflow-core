import { describe, expect, it } from "vitest";
import { buildShortlist, buildShortlistRow } from "./shortlist-fake";
import { parseShortlist } from "./shortlist-parse.js";

const rowsOf = (stdout: string) => {
	const out = parseShortlist(stdout);
	if ("error" in out) throw new Error(out.error);
	return out.rows;
};

describe("parseShortlist's write-sets (#4355)", () => {
	const shortlist = (conflictGraph: unknown) =>
		JSON.stringify({
			frontier: [{ number: 1 }, { number: 2 }, { number: 3 }],
			retroBundles: [],
			pulledIn: [],
			pulledInUnread: [],
			ownRepo: "o/r",
			goalSet: null,
			running: [],
			conflictGraph,
		});

	it("gives each row its predicted write-set and the substrate a session holds", () => {
		const rows = rowsOf(
			shortlist({
				candidates: [
					{ number: 1, writeSet: ["a.js", "docs/doc-map.md"] },
					{ number: 2, writeSet: ["b.js"] },
				],
				inFlight: [
					{
						candidate: 2,
						paths: ["b.js"],
						session: "Implement 9",
						sessionId: "s-9",
					},
				],
			}),
		);
		expect(rows).toEqual([
			{ number: 1, writeSet: ["a.js", "docs/doc-map.md"] },
			{
				number: 2,
				writeSet: ["b.js"],
				heldBy: { paths: ["b.js"], session: "Implement 9", sessionId: "s-9" },
			},
			{ number: 3, writeSet: [] },
		]);
	});

	it("fails a shortlist with no conflict graph rather than read it clash-free", () => {
		expect(parseShortlist(shortlist(undefined))).toEqual({
			error: "unparseable --json: no conflictGraph candidates or inFlight list",
		});
	});
});

describe("the run tests' shortlist fake (#4358)", () => {
	it("parses its bare default with no error, reading no row", () => {
		const rows = rowsOf(JSON.stringify(buildShortlist()));
		expect(rows).toEqual([]);
	});

	it("parses a row with no error, reading it back whole with an empty write-set", () => {
		const rows = rowsOf(
			JSON.stringify(buildShortlist({ frontier: [buildShortlistRow()] })),
		);
		expect(rows).toEqual([{ ...buildShortlistRow(), writeSet: [] }]);
	});
});
