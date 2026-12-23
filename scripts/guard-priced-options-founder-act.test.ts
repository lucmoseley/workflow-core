// @vitest-environment node

import { describe, expect, it } from "vitest";
import { REFUSED, round, stop } from "./lib/founder-act-testkit.ts";

describe("a `!` paste in a round option", () => {
	it.each([
		"Run `! git push origin <branch>` and reply done.",
		"Paste `! git push origin …` into this session.",
		"Paste `! git push ...` and reply done.",
		"Paste this and reply done:\n```\n! git push origin <branch>\n```",
	])("with a placeholder is refused, naming option and paste: %s", (a) => {
		const reason = stop(round(a));
		expect(reason).toContain(REFUSED);
		expect(reason).toMatch(/Q1 \(A\): “`[^”]*(<|…|\.\.\.)[^”]*`”/);
		expect(reason).toContain("RE-SEND THE CORRECTED MESSAGE.");
	});

	it.each([
		"You run `! git push origin main` and reply done.",
		"You run `! git diff main...HEAD` and reply done.",
		"Paste `! node scripts/grant-permission.js 'Bash(git status *)'`, then reply done.",
		"Paste this and reply done:\n```\n! git push origin main\n```",
		"Embed `![diagram](<path>)` in the doc.",
		"Document the usage as `node x.js <rule> [--project]`.",
	])("with the literal text, or no paste at all, passes: %s", (a) => {
		expect(stop(round(a))).toBe("");
	});

	it("is not read into by the recommendation line trailing the last option", () => {
		expect(
			stop(`${round("I do it.")} Or you paste \`! git push <branch>\`.`),
		).toBe("");
	});
});

describe("its budget", () => {
	const bad = round("Paste `! <cmd>` and reply done.");

	it("stops at its own cap of 3", () => {
		for (let i = 0; i < 3; i++) expect(stop(bad)).toContain(REFUSED);
		expect(stop(bad)).toBe("");
	});

	it("reports beside another shape defect in one block", () => {
		const text = stop(bad.replace(" (70% - 90%)", ""));
		expect(text).toContain(REFUSED);
		expect(text).toContain("bare percentage");
		expect(text.match(/A Stop guard refused this turn/g)).toHaveLength(1);
	});

	it("counts towards the session ceiling and never spends its reserved last block", () => {
		const marked = `${bad}\n\nneeds input: how it lands`;
		const unpriced =
			"❓ **Q2** — Which?\n\nRelation: rivals\n\n(A) x\n\n(B) y\n\n➡ (A).\n\nneeds input: which";
		expect(stop(unpriced, { job: true })).toContain("no Confidence line");
		expect(stop(unpriced, { job: true })).toContain("no Confidence line");
		expect(stop(marked, { job: true })).toContain(REFUSED);
		expect(stop(marked, { job: true })).toContain(REFUSED);
		expect(stop(marked, { job: true })).toBe("");
		expect(stop("Done.", { job: true })).toContain(
			"carrying neither status marker",
		);
	});
});
