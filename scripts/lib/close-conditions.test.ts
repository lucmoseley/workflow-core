// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildGitTouchReader, conditionsRefusal } from "./close-conditions.mts";
import { defineTemplate } from "./git-fixture.ts";

type ReadTouch = Parameters<typeof conditionsRefusal>[3];

const BODY = `## Question

Fix the routine.

## Luc's words

> Please actually fix it this time

> Add a towel line, and verify it works via computer use

### Notes

an agent's note, not his words

## Values

- none
`;

const SHA = "abc1234";
const touches =
	(at: string): ReadTouch =>
	(sha, file, line) =>
		sha === SHA
			? { ok: true, touched: `${file}:${line}` === at }
			: { ok: false, why: "unknown revision" };

const refuse = (comment: string, body = BODY) =>
	conditionsRefusal(569, body, comment, touches("plan.md:3"));

const pass = (towel: string) =>
	`Done.\n\n**Conditions:**\n- "Please actually fix it this time" — \`3 passed, 0 failed\`\n- "Add a towel line" — ${towel}\n- "verify … via computer use" — unmet — only Chrome was checked\n`;

describe("conditionsRefusal (#7409)", () => {
	it("passes a ticket with no founder's-words section, whatever the comment", () => {
		expect(refuse("Done.", "## Question\n\nhi\n")).toBe("");
	});

	it("refuses a close with no Conditions block, naming the forms", () => {
		const r = refuse("Done.\n");
		expect(r).toContain("has no **Conditions:** block");
		expect(r).toContain("unmet — <why>");
	});

	it("reads a heading with trailing text, and ends the section at any heading", () => {
		const body =
			"## Luc's words (verbatim)\n\nMake it blue now.\n\n### Notes\n\nnot his\n";
		expect(conditionsRefusal(1, body, "Done.", touches(""))).toContain(
			"has no **Conditions:** block",
		);
		expect(
			conditionsRefusal(
				1,
				body,
				'**Conditions:**\n- "Make it blue now." — `colour: blue`\n',
				touches(""),
			),
		).toBe("");
	});

	it("passes when every line's commit touches its path:line, and one line covers part of a paragraph", () => {
		expect(refuse(pass(`${SHA} plan.md:3`))).toBe("");
		expect(refuse(pass(`\`${SHA}\` at \`plan.md:3\``))).toBe("");
	});

	it("refuses a line whose commit does not touch its path:line, naming the condition", () => {
		const r = refuse(pass(`${SHA} plan.md:1`));
		expect(r).toContain(`"Add a towel line"`);
		expect(r).toContain(
			`commit ${SHA}'s diff does not add or change plan.md:1`,
		);
	});

	it("refuses a commit the reader cannot read", () => {
		expect(refuse(pass("def5678 plan.md:3"))).toContain(
			"commit def5678 could not be read here (unknown revision)",
		);
	});

	it("refuses a sha with no path:line, even in a code span", () => {
		for (const towel of [`done in \`${SHA}\``, `${SHA} \`plan.md\``])
			expect(refuse(pass(towel))).toContain("names a commit with no");
	});

	it("refuses a path:line with no sha and a line with no evidence, but takes a path in check output", () => {
		expect(refuse(pass("`plan.md:3`"))).toContain("no commit sha before it");
		expect(refuse(pass("added it"))).toContain("gives no evidence");
		expect(refuse(pass("`FAIL plan.test.ts:12 expected 3`"))).toBe("");
	});

	it("reads no item inside a fence an item line opens (#7575)", () => {
		const comment = `**Conditions:**\n- \`\`\`\n- "Not his words at all" — \`ok\`\n\`\`\`\n`;
		expect(refuse(comment)).not.toContain("Not his words at all");
	});

	it("takes a fenced block under a line as its output, and an indented line as its evidence", () => {
		const comment = `**Conditions:**\n- "Please actually fix it this time" — the suite:\n\n\`\`\`\n3 passed\n\`\`\`\n\n- "Add a towel line, and verify it works via computer use" —\n  unmet — not run\n`;
		expect(refuse(comment)).toBe("");
	});

	it("reads founder's words that hold quote marks", () => {
		const body =
			'## Luc\'s words\n\n> All of the "form video" links seem to be dead\n';
		expect(
			conditionsRefusal(
				1,
				body,
				'**Conditions:**\n- "All of the "form video" links" — `200 OK`\n',
				touches(""),
			),
		).toBe("");
	});

	it("refuses a quote paragraph with no line, a line quoting words not in the section, and one too short to place", () => {
		const r = refuse(
			`**Conditions:**\n- "Please actually fix it this time" — \`ok\`\n- "make it blue" — \`ok\`\n- "a" — \`ok\`\n`,
		);
		expect(r).toContain(
			`"make it blue"\n    is not in #569's founder's-words section`,
		);
		expect(r).toContain(`"a"\n    is not in`);
		expect(r).toContain(
			"> Add a towel line, and verify it works via computer use\n    has no line",
		);
	});

	it("refuses a line that opens with no quoted words", () => {
		expect(
			refuse(`**Conditions:**\n- the towel — ${SHA} plan.md:3\n`),
		).toContain("opens with none of the founder's words");
	});

	it("ignores a Conditions marker inside a fence", () => {
		expect(
			refuse(
				'```\n**Conditions:**\n- "Please actually fix it this time" — `ok`\n```\n',
			),
		).toContain("has no **Conditions:** block");
	});
});

const plan = defineTemplate((dir) => {
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, encoding: "utf8" });
	git("init", "-q", "-b", "main");
	git("config", "user.email", "t@example.com");
	git("config", "user.name", "T");
	fs.writeFileSync(path.join(dir, "plan.md"), "one\ntwo\nthree\nfour\nfive\n");
	git("add", ".");
	git("commit", "-qm", "base");
	git("checkout", "-qb", "side");
	fs.writeFileSync(
		path.join(dir, "plan.md"),
		"one\ntwo, with a towel\nthree\nfive\n",
	);
	git("commit", "-qam", "towel, and drop four");
	git("checkout", "-q", "main");
	git("merge", "-q", "--no-ff", "-m", "merge side", "side");
});

describe("buildGitTouchReader", () => {
	let root = "";
	const rev = (ref: string) =>
		execFileSync("git", ["rev-parse", "--short", ref], {
			cwd: root,
			encoding: "utf8",
		}).trim();
	beforeEach(() => {
		root = plan.instantiate(
			fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "close-cond-"))),
		);
	});
	afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

	it("reads a changed line, a removal's place, an untouched line and a merge's first-parent diff", () => {
		const read = buildGitTouchReader(root);
		const towel = rev("side");
		expect(read(towel, "plan.md", 2)).toEqual({ ok: true, touched: true });
		expect(read(towel, "plan.md", 4)).toEqual({ ok: true, touched: true });
		expect(read(towel, "plan.md", 1)).toEqual({ ok: true, touched: false });
		expect(read(rev("main"), "plan.md", 2)).toEqual({
			ok: true,
			touched: true,
		});
		expect(read("abc1234", "plan.md", 3).ok).toBe(false);
	});
});

describe("conditionsRefusal edge cases (#7409 review round two)", () => {
	it("checks every commit on a line, not only the first", () => {
		expect(refuse(pass(`${SHA} plan.md:3, ${SHA} plan.md:9`))).toContain(
			`commit ${SHA}'s diff does not add or change plan.md:9`,
		);
	});

	it("takes unmet only as the line's own evidence, never a word in its prose", () => {
		expect(refuse(pass("handles the unmet-need case"))).toContain(
			"gives no evidence",
		);
		expect(refuse(pass(`${SHA} plan.md:9 — rest unmet — later`))).toContain(
			"does not add or change plan.md:9",
		);
	});

	it("reads past a fence in the words section, and never opens one from a fenced example", () => {
		const body =
			"## Luc's words\n\n```\n# not a heading\n```\n\n> Please actually fix it this time\n";
		expect(
			conditionsRefusal(1, body, "**Conditions:**\n", touches("")),
		).toContain("has no **Conditions:** block");
		expect(
			conditionsRefusal(
				1,
				"## Question\n\n```\n## Luc's words\n\n> example\n```\n",
				"Done.",
				touches(""),
			),
		).toBe("");
	});

	it("takes neither a file name, a blank span nor an empty fence as output", () => {
		for (const towel of ["added it to `packing.md`", "` `"])
			expect(refuse(pass(towel))).toContain("gives no evidence");
		const comment = `**Conditions:**\n- "Please actually fix it this time" — ran:\n\n\`\`\`\n\n\`\`\`\n- "Add a towel line, and verify it works via computer use" — unmet — not run\n`;
		expect(refuse(comment)).toContain("gives no evidence");
	});

	it("reads a run of digits in prose as no sha", () => {
		expect(refuse(pass("`12 passed` (run 20261211)"))).toBe("");
	});

	it("reads a quote wrapped onto a continuation line", () => {
		const comment = `**Conditions:**\n- "Please actually fix it\n  this time" — \`ok\`\n- "Add a towel line, and verify it works via computer use" — unmet — not run\n`;
		expect(refuse(comment)).toBe("");
	});
});
