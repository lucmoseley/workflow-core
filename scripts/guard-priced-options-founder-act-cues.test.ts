// @vitest-environment node

import { describe, expect, it } from "vitest";
import { REFUSED, round, stop } from "./lib/founder-act-testkit.ts";

describe("each cue", () => {
	const cues = [
		["a normal terminal", "Run %s in a normal terminal."],
		["a URL", "Open this URL: %s."],
		["a surface named his", "Type %s in your terminal."],
		["the other repo's session", "Give %s to the other repo's session."],
	];

	it.each(cues)("%s with a back-reference is refused", (_cue, a) => {
		expect(stop(round(a.replace("%s", "the command above")))).toMatch(
			/Q1 \(A\): back-reference “/,
		);
	});

	it.each(cues)("%s with the literal text passes", (_cue, a) => {
		expect(stop(round(a.replace("%s", "`git push origin main`")))).toBe("");
	});

	it("reads git's range syntax as literal, not as an ellipsis", () => {
		expect(
			stop(round("You run `! git diff main...HEAD` and reply done.")),
		).toBe("");
	});

	it("reads a fenced `!` block as the literal line", () => {
		const a =
			"Paste this and reply done:\n```\n! git push origin main\n```\n" +
			"It is the command above, unchanged.";
		expect(stop(round(a))).toBe("");
		expect(stop(round(a.replace("main", "<branch>")))).toContain(REFUSED);
	});
});

describe("a Markdown image in a code span (#936)", () => {
	it("is not a `!` cue, so its placeholder is not read", () => {
		expect(stop(round("Embed `![diagram](<path>)` in the doc."))).toBe("");
	});

	it.each([
		["inline", "Paste the command above, beside `![x](y.png)`."],
		["fenced", "Paste the command above:\n```\n![x](y.png)\n```"],
	])(
		"%s, is not the literal line a back-reference sits beside",
		(_where, a) => {
			expect(stop(round(a))).toMatch(/Q1 \(A\): back-reference “/);
		},
	);
});

describe("an option naming no founder act", () => {
	it.each([
		"I add a `Bash(<tool> *)` rule and finish.",
		"Document the usage as `node x.js <rule> [--project]`.",
		"Rerun the command above myself, then report.",
		"I apply the block in issuecomment-6245050985 myself.",
	])("passes even with a placeholder or back-reference: %s", (a) => {
		expect(stop(round(a))).toBe("");
	});

	it("is not read into by the Relation and status lines trailing the last option", () => {
		const message =
			"❓ **Q1** — Which?\n\nRelation: rivals\n\n" +
			"(A) I do it.\nConfidence: 80% (70% - 90%). Cheap.\n\n" +
			"(B) Leave it.\nConfidence: 20% (10% - 30%). Nothing moves.\n\n" +
			"➡ (A). Or you paste the command above yourself.";
		expect(stop(message)).toBe("");
	});
});
