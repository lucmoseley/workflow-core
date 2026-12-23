// @vitest-environment node
import { describe, expect, it } from "vitest";
import { findRows, rowFromComments } from "./delegated-backfill.mts";

const URL = "https://github.com/acme/widgets/issues/7#issuecomment-9";
const BODY = [
	"**Delegated decision:**",
	"",
	"- Id: R7-2",
	"- Question: Which key?",
	"- Governs: a.js, docs/b.md#Cache, warm, LICENSE",
	"- Supersedes: R7-1",
	"",
].join("\n");
const TREE = new Set(["a.js", "docs/b.md", "LICENSE"]);
const tree = { has: (file: string) => TREE.has(file), headings: () => [] };

describe("the delegated-id backfill (#8369)", () => {
	it("takes a row from the markers ledger, else the issue comment split on the work tree, and lists the rest", () => {
		const asked: string[] = [];
		const found = findRows({
			anchored: ["R1", "R3-1", "R7-2", "R9-1", "R3-1"],
			held: new Set(["R1"]),
			markers: [
				{ id: "R3-1", issue: 3, comment: URL, governs: ["c.js"], session: "s" },
			],
			comment: (id, issue) => {
				asked.push(id);
				return rowFromComments(
					[{ body: BODY, html_url: URL }],
					id,
					issue,
					tree,
				);
			},
		});
		expect(found).toEqual({
			rows: [
				{ id: "R3-1", issue: 3, comment: URL, governs: ["c.js"] },
				{
					id: "R7-2",
					issue: 7,
					comment: URL,
					governs: ["a.js", "docs/b.md#Cache, warm", "LICENSE"],
					supersedes: ["R7-1"],
				},
			],
			unresolved: ["R9-1"],
		});
		expect(asked).toEqual(["R7-2", "R9-1"]);
	});
});
