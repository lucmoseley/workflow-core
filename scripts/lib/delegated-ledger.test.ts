// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	commentsOrNoneIfGone,
	findRows,
	rowFromComments,
} from "./delegated-ledger.mts";

const URL = "https://github.com/acme/widgets/issues/7#issuecomment-9";
const BODY = [
	"**Delegated decision:**",
	"",
	"- Id: R7-2",
	"- Question: Which key?",
	"- Governs: a.js, docs/b.md#Cache, warm",
	"- Supersedes: R7-1",
	"",
].join("\n");

describe("the delegated-id backfill (#8369)", () => {
	it("takes a row from the markers ledger, else the issue comment, and lists the rest", () => {
		const asked: string[] = [];
		const found = findRows({
			anchored: ["R1", "R3-1", "R7-2", "R9-1", "R3-1"],
			held: new Set(["R1"]),
			markers: [
				{ id: "R3-1", issue: 3, comment: URL, governs: ["c.js"], session: "s" },
			],
			comment: (id, issue) => {
				asked.push(id);
				return rowFromComments([{ body: BODY, html_url: URL }], id, issue);
			},
		});
		expect(found).toEqual({
			rows: [
				{ id: "R3-1", issue: 3, comment: URL, governs: ["c.js"] },
				{
					id: "R7-2",
					issue: 7,
					comment: URL,
					governs: ["a.js", "docs/b.md#Cache, warm"],
					supersedes: ["R7-1"],
				},
			],
			unresolved: ["R9-1"],
		});
		expect(asked).toEqual(["R7-2", "R9-1"]);
	});

	it("reads a gone issue's comments as none, and throws any other failure", () => {
		const fail = (stderr: string) => () => {
			throw Object.assign(new Error("gh failed"), { stderr });
		};
		expect(commentsOrNoneIfGone(fail("gh: Not Found (HTTP 404)"))).toEqual([]);
		expect(() =>
			commentsOrNoneIfGone(fail("gh: Bad credentials (HTTP 401)")),
		).toThrow("gh failed");
	});
});
