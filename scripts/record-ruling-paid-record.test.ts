// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { askedRound, dir, RULING, run } from "./lib/record-ruling-testkit.ts";
import { addDebt, askSource, filingDebt, paidAt } from "./lib/rulings-owed.mts";
import type { Row } from "./lib/rulings-testkit.ts";

describe("leaving a record a GitHub copy of the round can find (#7854)", () => {
	it("records each question paid, by its ask, for --none and for a write", () => {
		const asks = askedRound();
		expect(run(["--question", "1", "--none", "asked back"]).status).toBe(0);
		expect([...paidAt(dir).keys()]).toEqual([askSource(asks["1"] ?? "")]);
		expect(run([...RULING, "--question", "2"]).status).toBe(0);
		expect([...paidAt(dir).keys()]).toEqual([
			askSource(asks["1"] ?? ""),
			askSource(asks["2"] ?? ""),
		]);
	});
});

describe("naming the check each payment settles (#8176)", () => {
	const paidRows = (): Row[] =>
		fs
			.readFileSync(path.join(dir, ".claude/rulings/paid.jsonl"), "utf8")
			.split("\n")
			.filter(Boolean)
			.map((l) => JSON.parse(l));

	it("writes the debt's cause as check on an ask row", () => {
		askedRound();
		expect(run(["--question", "1", "--none", "asked back"]).status).toBe(0);
		expect(paidRows()).toEqual([expect.objectContaining({ check: "round" })]);
	});

	it("writes no check on a filed ticket's row, whose source names it", () => {
		addDebt("s1", filingDebt("acme/widgets", 12), dir);
		expect(run(["--none", "his words restate R3"]).status).toBe(0);
		const [row] = paidRows();
		expect(row?.source).toBe("filed acme/widgets#12");
		expect(row).not.toHaveProperty("check");
	});
});
