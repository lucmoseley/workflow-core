// @vitest-environment node
// #7986

import { describe, expect, it } from "vitest";
import {
	DECISION,
	resolveTicketSandbox,
	SCRIPT,
	TRAILER,
} from "./lib/resolve-ticket-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

const { setUp, run, untouched } = resolveTicketSandbox();

const BOUND_REFUSAL =
	"no **Bound:** line, or an empty one — say on that line what you read in full and what you only sampled or cited";

describe("refusals, all before any write", () => {
	it("reports every fault in the comment and the ticket's state in one pass, and writes nothing", () => {
		setUp({
			body: "## Acceptance criteria\n\n- [ ] still open\n",
			map: "## Something else\n\nbody\n",
		});
		const r = run([], "Done.\n");
		expect(r.status).toBe(2);
		for (const fault of [
			"no **Bound:** line",
			"no **Values:** line",
			"no **Practice:** line",
			"- [ ] still open",
			"no **Outstanding:** line",
			'--decision "<one-line gist>" is required',
			"map #528 has no '## Decisions so far'",
		])
			expect(r.stderr).toContain(fault);
		expect(r.stderr).toContain(
			"the 7 faults above refuse this close. Nothing written.",
		);
		expect(r.stderr.trimEnd().split("\n").at(-1)).toContain(
			".claude/tmp/resolve-ticket-refused-",
		);
		untouched();
	});

	it("names the checks it could not run where the comment is empty, and still judges the ticket", () => {
		setUp({ body: "## Acceptance criteria\n\n- [ ] still open\n" });
		const r = run(DECISION, "\n");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("the comment is empty.");
		expect(r.stderr).toContain("not run: the comment's line checks");
		expect(r.stderr).not.toContain("**Outstanding:** line does not pass");
		expect(r.stderr).toContain("- [ ] still open");
		untouched();
	});

	it("refuses a comment with no Bound line, saying what the line must hold and leaving the issue and its claim untouched", () => {
		setUp();
		const r = run(DECISION, "Done.\n\n**Outstanding:** none.\n");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(BOUND_REFUSAL);
		untouched();
	});

	it.each([
		["an empty Bound line", "**Bound:**   \n"],
		["an empty Bound line, its text on the next", "**Bound:**\nread it all.\n"],
	])("refuses %s, saying what the line must hold (#2364)", (_, bound) => {
		setUp();
		const r = run(
			DECISION,
			`Done.\n\n${bound}**Practice:** ran — docs/practice/test-design-and-reliability.md\n**Values:** none\n**Outstanding:** none.\n`,
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(BOUND_REFUSAL);
		untouched();
	});

	it("refuses a comment with no Values line, printing the line's form and leaving the issue and its claim untouched (#1707)", () => {
		setUp();
		const r = run(
			DECISION,
			"Done.\n\n**Bound:** read it all.\n**Outstanding:** none.\n",
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("the comment has no **Values:** line");
		expect(r.stderr).toContain(
			'"**Values:** <value> — house: #<the ruling that made it a house decision>; <value> — untraced", or "**Values:** none"',
		);
		untouched();
	});

	it.each([
		["an empty Values line", "**Values:**\n"],
		[
			"an empty Values line, its value on the next (#1750)",
			"**Values:**\nnone\n",
		],
	])("refuses %s (#1707)", (_, values) => {
		setUp();
		const r = run(
			DECISION,
			`Done.\n\n**Bound:** read it all.\n${values}**Outstanding:** none.\n`,
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("no **Values:** line, or an empty one");
		untouched();
	});

	it("refuses a comment with no Practice line, naming its four forms and leaving the issue and its claim untouched (#2325)", () => {
		setUp();
		const r = run(
			DECISION,
			"Done.\n\n**Bound:** read it all.\n**Values:** none\n**Outstanding:** none.\n",
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("the comment has no **Practice:** line");
		for (const form of [
			'"**Practice:** ran — <note>"',
			'"**Practice:** covered — <note>, <Researched date>"',
			'"**Practice:** skipped — <exempt kind>"',
			'"**Practice:** none-fits — nearest <craft>"',
		])
			expect(r.stderr).toContain(form);
		untouched();
	});

	it("refuses an empty Practice line (#2325)", () => {
		setUp();
		const r = run(
			DECISION,
			"Done.\n\n**Bound:** read it all.\n**Practice:**\n**Values:** none\n**Outstanding:** none.\n",
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("no **Practice:** line, or an empty one");
		untouched();
	});

	describe("a decision ticket's reply-only Practice skip (#4535)", () => {
		const skipped = (kind: string) =>
			`Done.\n\n**Bound:** read it all.\n**Practice:** skipped — ${kind}\n**Values:** none\n**Outstanding:** none.\n`;

		it.each([
			["takes:wayfinder", ["takes:wayfinder", "kind:ticket"]],
			["a wayfinder: label", ["wayfinder:grilling", "kind:ticket"]],
		])(
			"refuses one on an issue labelled %s, leaving it untouched",
			(_, labels) => {
				setUp({ labels });
				const r = run(
					DECISION,
					skipped("a reply that only answers a question"),
				);
				expect(r.status).toBe(2);
				expect(r.stderr).toContain(
					"A decision ticket's resolution is a decision, not a reply",
				);
				untouched();
			},
		);

		it("passes another exempt kind on a decision ticket", () => {
			setUp({ labels: ["takes:wayfinder", "kind:ticket"] });
			const r = run(DECISION, skipped("a revert"));
			expect(r.stderr).not.toContain("not a reply");
			expect(r.status).toBe(0);
		});

		it("passes the reply-only kind on a build ticket", () => {
			setUp();
			const r = run(DECISION, skipped("a reply that only answers a question"));
			expect(r.stderr).not.toContain("not a reply");
			expect(r.status).toBe(0);
		});
	});

	it.each([
		["no Door line", ""],
		["a Door line with neither label", "**Door:** probably fine.\n"],
		[
			"an empty Door line, its label on the next (#1750)",
			"**Door:**\ntwo-way\n",
		],
	])("refuses a comment naming a commit sha with %s (#895)", (_, door) => {
		setUp();
		const r = run(
			DECISION,
			`Fixed in 605c04ec.\n\n${door}${TRAILER}none\n**Outstanding:** none.\n`,
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("names a commit sha but has no **Door:** line");
		expect(r.stderr).toContain(
			'"**Door:** two-way — <what undoing it takes>", or "**Door:** one-way — <which entry on the one-way list in docs/agents/issue-tracker.md>',
		);
		untouched();
	});

	it("refuses a roadmap card's own issue, pointing at /card-close", () => {
		setUp({ title: "search-v1 — Build search", parentLabels: null });
		const r = run([]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("/card-close 534");
		expect(r.stderr).toContain('re-run with --reason "not planned"');
		untouched();
	});

	it("lets a not-planned close abandon a card's own issue", () => {
		setUp({ title: "search-v1 — Build search", parentLabels: null });
		expect(run(["--reason", "not planned"]).status).toBe(0);
	});

	it("does not take a card-prefixed child for the card's own issue", () => {
		setUp({ title: "search-v1 — one slice of it" });
		expect(run(DECISION).status).toBe(0);
	});

	it.each([
		["no decision line", [] as string[], "--decision"],
		// #7471
		[
			"a decision line that is only its own #534 prefix",
			["--decision", "#534 —"],
			'--decision "<one-line gist>" is required',
		],
		[
			"a multi-line decision line",
			["--decision", "one\ntwo"],
			"more than one line",
		],
	])(
		"refuses a map parent with %s, leaving the issue and its claim untouched",
		(_, args, says) => {
			setUp();
			const r = run(args);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(says);
			untouched();
		},
	);

	it("refuses an unknown flag as an unexpected argument, naming --decision and leaving the issue and its claim untouched", () => {
		setUp();
		const r = run(["--no-such-flag", "one call resolves"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("unexpected argument '--no-such-flag'");
		expect(r.stderr).toContain('--decision "<gist>"');
		untouched();
	});

	it.each([
		["no issue number", ["--comment-file", "x"], "an issue number is required"],
		[
			"an unknown reason",
			["534", "--comment-file", "x", "--reason", "dup"],
			`--reason is completed or "not planned", not 'dup'`,
		],
	])(
		"exits 2 on a usage error: %s, saying what it requires",
		(_, args, says) => {
			const r = runInProcess(SCRIPT, args, { env: process.env });
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(says);
		},
	);
});
