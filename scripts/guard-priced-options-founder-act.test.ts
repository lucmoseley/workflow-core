// @vitest-environment node

import { describe, expect, it } from "vitest";
import { REFUSED, round, stop } from "./lib/founder-act-testkit.ts";

describe("a founder-act option", () => {
	it.each([
		["a `!` code span", "Run `! git push origin <branch>` and reply done."],
		[
			"a verb addressed to him",
			"You run `git push origin <branch>` and reply done.",
		],
		["paste", "Paste `git push origin …` into this session."],
		["a normal terminal", "Run `git push …` in a normal terminal."],
		["a URL", "Open this URL: `https://github.com/<owner>/settings`."],
		["a surface named his", "Type `git push <remote>` in your terminal."],
		[
			"the other repo's session",
			"Give `/implement <n>` to the other repo's session.",
		],
	])(
		"with %s and a placeholder is refused, naming option and phrase",
		(_cue, a) => {
			const reason = stop(round(a));
			expect(reason).toContain(REFUSED);
			expect(reason).toMatch(
				/Q1 \(A\): placeholder “`[^”]*(<|…|\.\.\.)[^”]*`”/,
			);
		},
	);

	it.each([
		"You paste the two `!` commands above, then I verify.",
		"You run the command from my previous reply.",
		"Paste the line I gave earlier and reply done.",
		"Paste the text above into a workflow-core session.",
	])("with a back-reference is refused: %s", (a) => {
		const reason = stop(round(a));
		expect(reason).toContain(REFUSED);
		expect(reason).toMatch(/Q1 \(A\): back-reference “/);
	});

	// #1981
	it.each([
		'You make the edit yourself. Open `~/.claude/hooks/browser-profile-guard.sh` and replace lines 22–23 (the `map=` and `open_right=` lines) with the block in issuecomment-6245050985 on #1952. Reply "applied".',
		'You make the edit yourself. Open `~/.claude/hooks/browser-profile-guard.sh` and replace lines 22–23 with the block in my earlier comment on #1952. Reply "applied".',
		"Paste the code in my comment on #1952 into your terminal.",
		"You apply the patch in #1952 and reply done.",
		"You run the script at https://github.com/o/r/issues/1952#issuecomment-6245050985.",
		"You edit `browser-profile-guard.sh` with the block in issuecomment-6245050985.",
		"You replace lines 22–23 with the block at `https://github.com/o/r/issues/1952#issuecomment-6245050985` yourself.",
		"You apply what I posted at https://github.com/o/r/issues/1952#issuecomment-6245050985.",
		"You make the change in my comment on #1952 yourself.",
		"You apply the patch in issue #1952 and reply done.",
	])("with a pointer to a ticket comment is refused: %s", (a) => {
		expect(stop(round(a))).toMatch(/Q1 \(A\): back-reference “/);
	});

	it("with a prompt named as in an issue passes (rule:founder-deliverable)", () => {
		expect(
			stop(
				round(
					"You paste the prompt from #1447 into a mantahostels session yourself.",
				),
			),
		).toBe("");
	});

	it.each([
		"You run `! git push origin main` and reply done.",
		"You run `! git push origin main`, also posted in issuecomment-6245050985.",
		"Open this URL: `https://github.com/o/r/issues/1952#issuecomment-6245050985`.",
		"Paste `! node scripts/grant-permission.js 'Bash(git status *)'`, then reply done.",
		"You run `! git push origin main`, the same line as the one above.",
		"You paste the permission line I send in my reply to accept.",
	])(
		"with the literal text, or the walk promised on accept, passes: %s",
		(a) => {
			expect(stop(round(a))).toBe("");
		},
	);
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

describe("a message sending the founder away for his steps (#4058)", () => {
	it("refuses a pointer to the issue body, naming the phrase", () => {
		const reason = stop("Then follow the steps in the issue body.");
		expect(reason).toContain("sends the founder away");
		expect(reason).toContain("follow the steps in the issue body");
		expect(reason).toContain("RE-SEND THE CORRECTED MESSAGE");
	});

	it("refuses a pointer to steps given earlier when the message holds none", () => {
		expect(stop("Follow the shorter version above.")).toContain(
			"shorter version above",
		);
	});

	it("passes a message carrying the steps with its own report of the ticket", () => {
		expect(
			stop(
				"1. Click the box.\n2. Close the tab.\n\nI record your answer on #4006.",
			),
		).toBe("");
	});
});
