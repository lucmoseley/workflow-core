// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dir, KEYED, run } from "./lib/record-ruling-testkit.ts";
import { addDebt, filingDebt, paidAt, readOwed } from "./lib/rulings-owed.mts";

describe("paying with --none", () => {
	it("pays a question that rules nothing, writing no entry", () => {
		addDebt("s1", { cause: "round", source: "r", questions: ["1"] }, dir);
		const r = run(["--question", "1", "--none", "he asked a question back"]);
		expect(r.status).toBe(0);
		expect(readOwed("s1", dir)).toEqual([]);
		expect(
			fs.existsSync(path.join(dir, ".claude/rulings/register.jsonl")),
		).toBe(false);
	});

	it("sends a 'you decide' answer to the delegated-decision step", () => {
		addDebt("s1", { cause: "round", source: "r", questions: ["1"] }, dir);
		const r = run([
			"--question",
			"1",
			"--none",
			"he handed it over",
			"--you-decide",
		]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("record-delegated-decision.js 12");
		expect(readOwed("s1", dir)).toEqual([
			expect.objectContaining({ cause: "delegated" }),
		]);
	});

	it("pays a ticket filed from the founder's words with --none, naming no question (#8140)", () => {
		addDebt("s1", filingDebt("acme/widgets", 12), dir);
		addDebt("s1", filingDebt("acme/widgets", 13), dir);
		const r = run(["--none", "his words restate R3"]);
		expect(r.status).toBe(0);
		expect(paidAt(dir).has("filed acme/widgets#12")).toBe(true);
		expect(r.stdout).toContain(
			"Paid: a ticket filed from the founder's words (filed acme/widgets#12)",
		);
		expect(readOwed("s1", dir)).toEqual([
			expect.objectContaining({ source: "filed acme/widgets#13" }),
		]);
	});

	it("pays a ticket filed from the founder's words with a write on it (#8140)", () => {
		addDebt("s1", filingDebt("acme/widgets", 12), dir);
		const r = run([
			"--statement",
			"Every move's video explains form aloud.",
			"--words",
			"founder-words",
			"--source",
			"acme/widgets#12",
			...KEYED,
		]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			"Paid: a ticket filed from the founder's words (filed acme/widgets#12)",
		);
		expect(readOwed("s1", dir)).toEqual([]);
	});

	it("refuses --none with nothing owed", () => {
		const r = run(["--none", "nothing"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"--none pays an owed question: name it with --question <q>",
		);
	});
});
