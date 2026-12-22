// @vitest-environment node
// #7986

import { describe, it } from "vitest";
import {
	Head,
	reviewRecordSandbox,
	Tier,
} from "./lib/resolve-ticket-review-testkit.ts";

const { setUp, onTicket, refused, passes } = reviewRecordSandbox();

describe("a review record in the close comment (#3846)", () => {
	it("refuses a record under no tier or the standard tier, naming the tier owed (#3907)", () => {
		setUp();
		onTicket();
		refused(`${Head}, paths a.ts`, "under no tier line");
		onTicket("**Review tier:** standard");
		refused(`${Head}, paths a.ts`, "under the tier standard");
		refused(`${Head}, paths a.ts`, "as plain prose");
	});

	it("refuses a record under a tier in no known word on an earlier comment (#3907)", () => {
		setUp();
		onTicket("**Review tier:** mission critical");
		refused(`${Head}, paths a.ts`, "under the tier mission");
	});

	it.each([
		"- Fixed: a leak",
		"- **FIXED**: a leak",
		"* FIXED: a leak",
		"1. FIXED: a leak",
		"- Fix: a leak",
		"- Fixes: a leak",
		"- TICKET #12: a leak",
		"- Ticket #12: a leak",
		"- Fixing: a leak",
		"- TICKETING: a leak",
		"- Logged: a leak",
	])("refuses the disposition line %s (#3907)", (line) => {
		setUp();
		onTicket(Tier);
		refused(
			`${Head}, paths a.ts\n${line} (Focus)`,
			"1 disposition line not spelt - FIXED, - TICKETED or - LOGGED, so they count 0. Correct it: write the record with each line spelt",
		);
	});

	it("refuses a tier in no known word in the comment, a record under it or none (#3907)", () => {
		setUp();
		onTicket();
		refused("**Review tier:** mission critical", "a tier in no known word");
		refused(
			`**Review tier:** mission critical\n${Head}, paths a.ts`,
			"**Review tier:** mission critical",
		);
	});

	it("passes a tier or record only named: in backticks, in a fence, in a quote, in a quoted line (#3907)", () => {
		setUp();
		onTicket(Tier);
		passes(
			`\`**Review tier:** mission critical\` and "**Review tier:** nope" name the form.\n\`\`\`\n${Head} (queued)\n\`\`\`\n> ${Head} (queued)`,
		);
	});
});
