// @vitest-environment node
// #7986

import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	BODY,
	COMMENT,
	DECISION,
	resolveTicketSandbox,
	SCRIPT,
	TRAILER,
} from "./lib/resolve-ticket-testkit.ts";
import { buildEntry, writeRegister } from "./lib/rulings-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

const { sb, put, read, setUp, run, readCalls, untouched } =
	resolveTicketSandbox();

describe("a build close's untagged guess on its Values line (#5647)", () => {
	const closing = (values: string) =>
		`Done.\n\n${TRAILER}${values}\n**Outstanding:** none.\n`;
	const guessEntry = "X = 0.25 (a first guess)";

	it.each([["takes:implement"], ["wayfinder:task"]])(
		"refuses %s, naming the entry and both tags",
		(label) => {
			setUp({ labels: [label, "kind:ticket"] });
			const r = run(
				DECISION,
				closing(`10 tool calls — house: #1684; ${guessEntry}`),
			);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(`  - ${guessEntry}\n`);
			expect(r.stderr).not.toContain("10 tool calls");
			expect(r.stderr).toContain(
				'"<entry> — delegated — <why no goal of the founder\'s turns on it>" or "<entry> — house: #<the ruling that set it>"',
			);
			untouched();
		},
	);

	const refusedNaming = (entry: string, comment = closing(entry)) => {
		const r = run(DECISION, comment);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`  - ${entry}\n`);
		expect(r.stderr).toContain("— delegated — <why no goal");
		untouched();
	};

	it.each([
		["untraced", "cap of 3 — untraced"],
		["an estimate", "40 KiB — estimated from one run"],
		["a guess", "timeout 30 s — my guess"],
	])("refuses a value marked %s", (_, entry) => {
		setUp();
		refusedNaming(entry);
	});

	it("reads a tag inside the entry's own parentheses as that entry's", () => {
		setUp();
		const r = run(
			DECISION,
			closing("X = 0.25 (a first guess; delegated — no goal turns on it)"),
		);
		expect(r.status).toBe(0);
	});

	it("skips a Values line quoted in a fenced block", () => {
		setUp();
		const r = run(
			DECISION,
			`Done.\n\n\`\`\`\n**Values:** ${guessEntry}\n\`\`\`\n\n${TRAILER}none\n**Outstanding:** none.\n`,
		);
		expect(r.status).toBe(0);
	});

	it.each([
		[
			"delegated",
			`${guessEntry} — delegated — a test fixture no goal turns on`,
		],
		["house", `${guessEntry} — house: #5619`],
		["house in another tracker", `${guessEntry} — house: mantahostels#1728`],
	])("passes the same entry tagged %s", (_, entry) => {
		setUp();
		expect(run(DECISION, closing(entry)).status).toBe(0);
	});

	it("reads a marker inside a code span as a mention", () => {
		setUp();
		const r = run(
			DECISION,
			closing("the marker words (`untraced`, `first guess`) — from #5619"),
		);
		expect(r.status).toBe(0);
	});

	it("refuses a delegated tag with no reason", () => {
		setUp();
		refusedNaming(`${guessEntry} — delegated —`);
	});

	it("passes an untagged guess on a ticket that is not a build", () => {
		setUp({ labels: ["wayfinder:grilling", "kind:ticket"] });
		expect(run(DECISION, closing(guessEntry)).status).toBe(0);
	});

	it("exempts a not-planned build close", () => {
		setUp();
		const r = run(
			[...DECISION, "--reason", "not planned"],
			`Dropped.\n\n**Bound:** read the ticket.\n**Values:** ${guessEntry}\n`,
		);
		expect(r.status).toBe(0);
	});
});

const BOUND_REFUSAL =
	"no **Bound:** line, or an empty one — say on that line what you read in full and what you only sampled or cited";

describe("refusals, all before any write", () => {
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

	describe("a whole-spec review's TICKETED lines (#4492)", () => {
		const review = (finding: string) =>
			`## Whole-spec review\n\n1. **Duplicated Code, ${finding}** The filter is spelt out at 8 sites.\n2. **§N7, FIXED \`a3ffe7ad6\`.** Moved.\n\n${TRAILER}none\n**Door:** two-way — revert a3ffe7ad6.\n**Outstanding:** #600 (the filter).\n\n**Reviewed through:** 39ebdf38e279f005d505ab6780242507818865d9\n`;

		it("refuses a TICKETED line naming no exception, quoting it and the three tags, and writes nothing", () => {
			setUp();
			const r = run(DECISION, review("TICKETED #600."));
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(
				"1. **Duplicated Code, TICKETED #600.** The filter is spelt out at 8 sites.",
			);
			for (const tag of [
				"`claimed by <session name>`",
				"`needs its own design: <reason>`",
				"`exposed, not caused`",
			])
				expect(r.stderr).toContain(tag);
			untouched();
		});

		it.each([
			"TICKETED #600, claimed by brisk-otter.",
			"TICKETED #600, needs its own design: the seat model is changing.",
			"TICKETED #600, exposed, not caused.",
		])("passes a TICKETED line tagged %s", (finding) => {
			setUp();
			expect(run(DECISION, review(finding)).status).toBe(0);
		});

		it("leaves an untagged TICKETED line alone where the comment carries no Reviewed through line", () => {
			setUp();
			const r = run(
				DECISION,
				`Done.\n\n- **Removal leftover, TICKETED #600.**\n\n${TRAILER}none\n**Outstanding:** #600 (the leftover).\n`,
			);
			expect(r.status).toBe(0);
		});
	});

	it("refuses a comment with no Outstanding line, leaving the issue and its claim untouched", () => {
		setUp();
		const r = run(DECISION, `Done.\n\n${TRAILER}none\n`);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("the comment has no **Outstanding:** line");
		untouched();
	});

	it("passes an Outstanding line whose items cite open issues (#984)", () => {
		setUp();
		const r = run(
			DECISION,
			`Done.\n\n${TRAILER}none\n**Outstanding:** #600 (log rotation), other#7 (the warn).\n`,
		);
		expect(r.status).toBe(0);
		expect(
			readCalls().some((c) => c.includes('owner: "acme", name: "other"')),
		).toBe(true);
	});

	it.each([
		[
			"a reason beside none",
			"none — but check the dashboard by eye",
			"`none` stands alone",
		],
		["a closed carrier", "#600 (log rotation)", "acme/widgets#600 is closed"],
		[
			"the ticket itself",
			"#534 (the rest)",
			"acme/widgets#534 is the issue in hand",
		],
	])(
		"refuses %s on the Outstanding line, naming the accepted form and writing nothing (#984)",
		(_, line, why) => {
			setUp();
			put("gql-closed", "600");
			const r = run(
				DECISION,
				`Done.\n\n${TRAILER}none\n**Outstanding:** ${line}\n`,
			);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(why);
			expect(r.stderr).toContain("`**Outstanding:** none`, or");
			untouched();
		},
	);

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

	const labellings: [string, string[]][] = [
		["a kind:ticket", ["takes:implement", "kind:ticket"]],
		["an issue without kind:ticket", ["takes:implement", "wayfinder:task"]],
	];

	it.each(labellings)(
		"refuses %s with an unticked criterion carrying no waived note",
		(_, labels) => {
			setUp({
				labels,
				body: "## Acceptance criteria\n\n- [x] done\n- [ ] still open\n",
			});
			const r = run(DECISION);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("- [ ] still open");
			expect(r.stderr).toContain(
				"Tick each one you verified (issue-body.js tick), or annotate it **waived:** <why>",
			);
			untouched();
		},
	);

	it.each(labellings)(
		"skips the criteria on a not-planned close of %s",
		(_, labels) => {
			setUp({
				labels,
				body: "## Acceptance criteria\n\n- [ ] never started\n",
			});
			expect(run([...DECISION, "--reason", "not planned"]).status).toBe(0);
		},
	);

	it.each(labellings)(
		"passes %s whose criteria are all ticked or waived",
		(_, labels) => {
			setUp({
				labels,
				body: "## Acceptance criteria\n\n- [x] done\n- [ ] not met **waived:** out of reach\n",
			});
			expect(run(DECISION).status).toBe(0);
		},
	);

	describe("a criterion waived to a follow-up (#8028)", () => {
		const waivedTo = () =>
			setUp({
				body: "## Acceptance criteria\n\n- [x] done\n- [ ] the live run **waived:** moved to #540, no data yet\n",
			});

		it("refuses while the open follow-up lacks a Waived check line naming the ticket", () => {
			waivedTo();
			put("issue-540.json", { number: 540, state: "open", body: "" });
			const r = run(DECISION);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(
				"#534 waives acceptance criteria to open follow-ups that carry no `**Waived check:**` line naming #534:\n  - #540 ← the live run\n",
			);
			untouched();
		});

		it("passes once the follow-up carries the line", () => {
			waivedTo();
			put("issue-540.json", {
				number: 540,
				state: "open",
				body: "**Waived check:** the live run — from #534\n",
			});
			expect(run(DECISION).status).toBe(0);
		});

		it("passes, saying so, where the follow-up cannot be read", () => {
			waivedTo();
			const r = run(DECISION);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain(
				"#534: Waived check line unchecked — could not read #540",
			);
		});
	});

	it("passes an issue with no criteria section", () => {
		setUp({
			labels: ["takes:implement"],
			body: "## What to build\n\n- [ ] a list that is not criteria\n",
		});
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

describe("the founder's-words conditions (#7409)", () => {
	const wordsBody = `${BODY}\n## T's words\n\n> Make it blue\n`;

	it("refuses a close of a ticket quoting the founder with no Conditions block, writing nothing", () => {
		setUp({ body: wordsBody, parentLabels: null });
		const r = run([]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("has no **Conditions:** block");
		untouched();
	});

	it("closes one whose Conditions block gives each condition its evidence", () => {
		setUp({ body: wordsBody, parentLabels: null });
		const r = run(
			[],
			`${COMMENT}\n**Conditions:**\n- "Make it blue" — \`colour: blue\`\n`,
		);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	});
});

describe("the rulings in force on the ticket, read before its close posts (#7736)", () => {
	const seedRegister = (status: string) =>
		writeRegister(
			sb.repo,
			[
				buildEntry("R1", {
					statement: "Every move's form video explains form aloud.",
					governs: ["guides/page.html"],
					keys: ["form-video"],
					status,
					...(status === "in-force" ? {} : { supersededBy: "R1" }),
				}),
			],
			{ "form-video": ["narrated"] },
		);
	afterEach(() =>
		fs.rmSync(path.join(sb.repo, ".claude", "rulings"), {
			recursive: true,
			force: true,
		}),
	);
	const Pick = COMMENT.replace(
		"Done.",
		"Pick: a clinic clip (0:14, no voice).",
	);

	it("prints the entries on its keys and paths before anything posts, then closes on the digest", () => {
		seedRegister("in-force");
		setUp({ body: `${BODY}\nKeys: form-video\n`, parentLabels: null });
		const first = run([], Pick);
		expect(first.status).toBe(2);
		expect(first.stdout).toContain(
			"Rulings in force on this ticket's keys and paths",
		);
		expect(first.stdout).toContain(
			'R1 (binding; keys: form-video; governs: guides/page.html) — "Every move\'s form video explains form aloud."',
		);
		expect(first.stderr).toContain("Nothing written.");
		untouched();
		const digest = /--rulings-read ([0-9a-f]+)/.exec(first.stderr)?.[1];
		expect(digest).toBeDefined();
		const r = run(["--rulings-read", String(digest)], Pick);
		expect(r.status).toBe(0);
		expect(JSON.parse(read("issue.json")).state).toBe("closed");
	});

	it("matches a governed path the close comment declares", () => {
		seedRegister("in-force");
		setUp({ parentLabels: null });
		const r = run(
			[],
			COMMENT.replace("Done.", "Done.\n\nPaths: guides/page.html"),
		);
		expect(r.status).toBe(2);
		expect(r.stdout).toContain("R1 (binding;");
	});

	it("asks for no read while the register holds no in-force entry", () => {
		seedRegister("superseded");
		setUp({ body: `${BODY}\nKeys: form-video\n`, parentLabels: null });
		const r = run([]);
		expect(r.status).toBe(0);
		expect(r.stdout).not.toContain("Rulings in force");
	});
});

describe("a close recording an answered round (#7737)", () => {
	const Refused =
		"the comment records an answered round but cites no rulings-register entry";

	it.each([
		["an answered Round line", "Done: answered Round 2 on the cache key."],
		["a question and its letter", "Done: the founder took Q1 (B)."],
		["a question and its letter unspaced (#7791)", "Done: he took Q1(B)."],
		[
			"a round answered here beside a cited one (#7791)",
			"Done: per #7722 Q1 (C), the founder took Q2 (A).",
		],
		[
			"a round cited by this ticket's own number (#7791)",
			"Done: the founder took #534 Q1 (B).",
		],
		[
			"a round cited by this ticket's repo-qualified number (#7791)",
			"Done: the founder took owner/repo#534 Q1 (B).",
		],
		[
			"a round on the line after a citation (#7791)",
			"Done: read #7722\nQ1 (B) taken.",
		],
	])("refuses %s citing no register id, writing nothing", (_, said) => {
		setUp({ parentLabels: null });
		const r = run([], COMMENT.replace("Done.", said));
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(Refused);
		expect(r.stderr).toContain("record-ruling.mts");
		untouched();
	});

	it.each([
		["a register id", "Done: the founder took Q1 (B), recorded as R4."],
		[
			"only cited past answers (#7791)",
			"Done: per his #7722 Q1 (C) answer and #7508's Q2 (A).",
		],
		[
			"a Rulings: none line",
			"Done: answered Round 2; he asked a question back.\n\nRulings: none — keys checked: cache",
		],
	])("passes one naming %s", (_, said) => {
		setUp({ parentLabels: null });
		const r = run([], COMMENT.replace("Done.", said));
		expect(r.stderr).not.toContain(Refused);
		expect(r.status).toBe(0);
	});
});

describe("an accepted-option ruling cited as Luc's limit or as settled (#8019)", () => {
	afterEach(() =>
		fs.rmSync(path.join(sb.repo, ".claude", "rulings"), {
			recursive: true,
			force: true,
		}),
	);
	const citing = (sentence: string) =>
		`Done. ${sentence}\n\n${TRAILER}none\n**Outstanding:** none.\n`;
	const seed = () =>
		writeRegister(sb.repo, [
			buildEntry("R40-2", {
				wordsKind: "accepted-option",
				statement: "Sessions run about 50 minutes.",
			}),
		]);

	it("refuses the close, naming the entry and both ways past, and writes nothing", () => {
		setUp();
		seed();
		const r = run(DECISION, citing("The gap is settled by R40-2."));
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("  - R40-2 — Sessions run about 50 minutes.");
		expect(r.stderr).toContain("traced to <a published source");
		expect(r.stderr).toContain("Nothing written.");
		untouched();
	});

	it("passes the sentence once it calls the entry evidence", () => {
		setUp();
		seed();
		const r = run(
			DECISION,
			citing(
				"R40-2 settles nothing alone: it is evidence, its reason recovery.",
			),
		);
		expect(r.status).toBe(0);
	});
});
