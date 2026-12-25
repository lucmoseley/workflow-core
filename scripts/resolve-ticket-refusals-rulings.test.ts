// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	BODY,
	COMMENT,
	DECISION,
	resolveTicketSandbox,
	TRAILER,
} from "./lib/resolve-ticket-testkit.ts";
import { buildEntry, writeRegister } from "./lib/rulings-testkit.ts";

const { sb, read, setUp, run, untouched } = resolveTicketSandbox();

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

	it("closes on an unmet line only where the Outstanding line or the register carries it (#8523)", () => {
		const unmet = (why: string, outstanding: string) =>
			`${COMMENT.replace("**Outstanding:** none", `**Outstanding:** ${outstanding}`)}\n**Conditions:**\n- "Make it blue" — unmet — ${why}\n`;
		setUp({ body: wordsBody, parentLabels: null });
		writeRegister(sb.repo, [buildEntry("R1")], {});
		const refused = run([], unmet("dropped by R2, left to #600", "none"));
		expect(refused.status).toBe(2);
		expect(refused.stderr).toContain("is unmet, and names neither");
		untouched();
		expect(run([], unmet("left to #600", "#600 (the blue)")).status).toBe(0);
		setUp({ body: wordsBody, parentLabels: null });
		expect(run([], unmet("dropped by R1", "none")).status).toBe(0);
		fs.rmSync(path.join(sb.repo, ".claude", "rulings"), {
			recursive: true,
			force: true,
		});
	});
});

describe("a close on a ticket an in-force ruling governs (#8175)", () => {
	afterEach(() =>
		fs.rmSync(path.join(sb.repo, ".claude", "rulings"), {
			recursive: true,
			force: true,
		}),
	);

	it("closes on its comment alone where the register governs the ticket's paths", () => {
		writeRegister(
			sb.repo,
			[
				buildEntry("R1", {
					governs: ["guides/page.html"],
					keys: ["form-video"],
				}),
			],
			{ "form-video": ["narrated"] },
		);
		setUp({ body: `${BODY}\nKeys: form-video\n`, parentLabels: null });
		const r = run([]);
		expect(r.status).toBe(0);
		expect(JSON.parse(read("issue.json")).state).toBe("closed");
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
