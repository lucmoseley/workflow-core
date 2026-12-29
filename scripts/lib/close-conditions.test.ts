// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildGitTouchReader, conditionsRefusal } from "./close-conditions.mts";
import { defineTemplate } from "./git-fixture.ts";

type Readers = Parameters<typeof conditionsRefusal>[3];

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
	(at: string): Readers["readTouch"] =>
	(sha, file, line) =>
		sha === SHA
			? { ok: true, touched: `${file}:${line}` === at }
			: { ok: false, why: "unknown revision" };

const buildReaders = (at = ""): Readers => ({
	readTouch: touches(at),
	tracker: "o/r",
	readRulingIds: () => ["R12-1"],
});

const refuse = (comment: string, body = BODY) =>
	conditionsRefusal(569, body, comment, buildReaders("plan.md:3"));

const pass = (towel: string) =>
	`Done.\n\n**Outstanding:** #7 (check on the phone)\n\n**Conditions:**\n- "Please actually fix it this time" — \`3 passed, 0 failed\`\n- "Add a towel line" — ${towel}\n- "verify … via computer use" — unmet — only Chrome was checked, #7\n`;

describe("conditionsRefusal (#7409)", () => {
	it("passes a ticket with no founder's-words section, whatever the comment", () => {
		expect(refuse("Done.", "## Question\n\nhi\n")).toBe("");
	});

	it("refuses a close with no Conditions block, naming the forms", () => {
		const r = refuse("Done.\n");
		expect(r).toContain("has no **Conditions:** block");
		expect(r).toContain("unmet — <why, naming");
	});

	it("reads a heading with trailing text, and ends the section at any heading", () => {
		const body =
			"## Luc's words (verbatim)\n\nMake it blue now.\n\n### Notes\n\nnot his\n";
		expect(conditionsRefusal(1, body, "Done.", buildReaders())).toContain(
			"has no **Conditions:** block",
		);
		expect(
			conditionsRefusal(
				1,
				body,
				'**Conditions:**\n- "Make it blue now." — `colour: blue`\n',
				buildReaders(),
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
		const comment = `**Conditions:**\n- "Please actually fix it this time" — the suite:\n\n\`\`\`\n3 passed\n\`\`\`\n\n- "Add a towel line, and verify it works via computer use" —\n  unmet — not run, dropped by R12-1\n`;
		expect(refuse(comment)).toBe("");
	});

	it("reads founder's words that hold quote marks", () => {
		const body =
			'## Luc\'s words\n\n> All of the "form video" links seem to be dead\n';
		expect(
			conditionsRefusal(
				1,
				body,
				'**Conditions:**\n- "All of the "form video" links seem to be dead" — `200 OK`\n',
				buildReaders(),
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
			`- "Add a towel line, and verify it works via computer use"\n    has no line`,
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
			conditionsRefusal(1, body, "**Conditions:**\n", buildReaders()),
		).toContain("has no **Conditions:** block");
		expect(
			conditionsRefusal(
				1,
				"## Question\n\n```\n## Luc's words\n\n> example\n```\n",
				"Done.",
				buildReaders(),
			),
		).toBe("");
	});

	it("takes neither a file name, a blank span nor an empty fence as output", () => {
		for (const towel of ["added it to `packing.md`", "` `"])
			expect(refuse(pass(towel))).toContain("gives no evidence");
		const comment = `**Conditions:**\n- "Please actually fix it this time" — ran:\n\n\`\`\`\n\n\`\`\`\n- "Add a towel line, and verify it works via computer use" — unmet — not run, dropped by R12-1\n`;
		expect(refuse(comment)).toContain("gives no evidence");
	});

	it("reads a run of digits in prose as no sha", () => {
		expect(refuse(pass("`12 passed` (run 20261211)"))).toBe("");
	});

	it("reads a quote wrapped onto a continuation line", () => {
		const comment = `**Conditions:**\n- "Please actually fix it\n  this time" — \`ok\`\n- "Add a towel line, and verify it works via computer use" — unmet — not run, dropped by R12-1\n`;
		expect(refuse(comment)).toBe("");
	});
});

const INCIDENT =
	"## Luc's words\n\n> Let's start with gym videos, and once that's done may we can talk about re-assessing morning routine videos.\n\n## Out of scope\n\n- Re-assessing the morning-routine videos: a fresh effort after this map.\n";
const GYM = `- "Let's start with gym videos" — \`ok\`\n`;
const LATER =
	"and once that's done may we can talk about re-assessing morning routine videos.";
const close = (lines: string, outstanding = "none") =>
	`**Outstanding:** ${outstanding}\n\n**Conditions:**\n${lines}`;

describe("the founder's words no line covers (#8523)", () => {
	it("shows the half of a sentence a close left out", () => {
		expect(refuse(close(GYM), INCIDENT)).toContain(
			`- "${LATER}"\n    has no line`,
		);
	});

	it("passes that half once its unmet line names an issue on the Outstanding line, or a ruling in the register", () => {
		for (const [why, outstanding] of [
			["its own effort, #9", "#9 (the morning routine's videos)"],
			["see #7/#9", "#9 (the morning routine's videos)"],
			["its own effort, #9", "o/r#9 (the morning routine's videos)"],
			["dropped by R12-1", "none"],
		])
			expect(
				refuse(
					close(`${GYM}- "${LATER}" — unmet — ${why}\n`, outstanding),
					INCIDENT,
				),
			).toBe("");
	});

	it("refuses an unmet line naming no issue, one the Outstanding line omits, or a ruling the register lacks", () => {
		for (const [why, outstanding] of [
			["a separate effort when Luc opens it", "none"],
			["its own effort, #9", "none"],
			["its own effort, #9", "#90 (another thing)"],
			["its own effort, x/y#9", "#9 (another repo's number)"],
			["put off by R12-10", "none"],
		])
			expect(
				refuse(
					close(`${GYM}- "${LATER}" — unmet — ${why}\n`, outstanding),
					INCIDENT,
				),
			).toContain("is unmet, and names neither");
	});

	it("takes no condition as a line's whole answer, never as words in its prose", () => {
		const said = (rest: string) =>
			refuse(close(`${GYM}- "${LATER}" — ${rest}\n`), INCIDENT);
		expect(said("no condition")).toBe("");
		for (const why of [
			" (an aside)",
			", an aside",
			": an aside",
			" — an aside",
		])
			expect(said(`no condition${why}`)).toBe("");
		expect(said("no conditions left")).toContain("gives no evidence");
		expect(said("there is no condition")).toContain("gives no evidence");
	});

	it("shows a gap's words, and leaves out a stretch too short to quote", () => {
		const body =
			"## Luc's words\n\n> Make the header blue and drop the footer, please do\n";
		expect(refuse(close('- "Make the … the footer" — `ok`\n'), body)).toContain(
			'- "header blue and drop"\n    has no line',
		);
		expect(
			refuse(
				close('- "Make the header blue" — `ok`\n- "drop the footer" — `ok`\n'),
				body,
			),
		).toBe("");
	});

	it("covers every place the quoted words stand", () => {
		const body = "## Luc's words\n\n> Fix the page now, yes fix the page!\n";
		expect(refuse(close('- "Fix the page" — `ok`\n'), body)).toBe("");
	});

	it("takes back each stretch it shows, quote marks, dashes and markup included", () => {
		const said =
			'I was *surprised* - "deeply" — flawed "search" — and [...] you... said **so**';
		const body = `## Luc's words\n\n> Fix the page now. ${said}\n`;
		const fix = '- "Fix the page now." — `ok`\n';
		expect(refuse(close(fix), body)).toContain(`- "${said}"`);
		expect(refuse(close(`${fix}- "${said}" — no condition\n`), body)).toBe("");
	});

	it("counts a whole sentence of two words, shown and quoted (#8660)", () => {
		const body = "## Luc's words\n\n> Fix the gym videos. Add captions.\n";
		const fix = '- "Fix the gym videos" — `ok`\n';
		expect(refuse(close(fix), body)).toContain(
			'- "Add captions."\n    has no line',
		);
		expect(refuse(close(`${fix}- "Add captions." — \`ok\`\n`), body)).toBe("");
	});

	it("ends no sentence at an abbreviation (#8660)", () => {
		for (const said of ["e.g. Add captions.", "vs. Add captions."]) {
			const body = `## Luc's words\n\n> Try the short cut ${said}\n`;
			const lines = '- "Try the short cut" — `ok`\n- "Add captions." — `ok`\n';
			expect(refuse(close(lines), body)).toContain("quotes too few");
		}
	});

	it("still owes a line to a paragraph under three words", () => {
		const body = "## Luc's words\n\n> Fix the page now.\n\n> Then deploy\n";
		const fix = '- "Fix the page now." — `ok`\n';
		expect(refuse(close(fix), body)).toContain(
			'- "Then deploy"\n    has no line',
		);
		expect(refuse(close(`${fix}- "Then deploy" — \`up\`\n`), body)).toBe("");
	});
});
