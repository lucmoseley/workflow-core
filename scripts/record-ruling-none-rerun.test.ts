// @vitest-environment node

import { describe, expect, it } from "vitest";
import { oweRound, readRows } from "./lib/record-ruling-rerun-testkit.ts";
import {
	dir,
	RULING,
	run,
	runKilledAfter,
} from "./lib/record-ruling-testkit.ts";
import { readOwed } from "./lib/rulings-owed.mts";

describe("--none beside a ruling already written (#8589)", () => {
	const None = ["--question", "1", "--none", "he asked a question back"];

	it.each([
		["the register is written", ".claude/rulings/register.jsonl"],
		["the question is paid", ".claude/rulings/paid.jsonl"],
		["the commit", "commit-paths.js"],
	])("is refused after a run killed once %s", (_, call) => {
		oweRound();
		const args = [...RULING, "--question", "1"];
		expect(runKilledAfter(call, args).signal).toBe("SIGKILL");
		const paid = readRows(".claude/rulings/paid.jsonl");
		const r = run(None);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("written already, as R12-1");
		expect(r.stderr).toContain("Run the command that wrote it again");
		expect(readRows(".claude/rulings/paid.jsonl")).toEqual(paid);
		expect(readOwed("s1", dir)).toHaveLength(1);
		expect(run(args).status).toBe(0);
		expect(readOwed("s1", dir)).toEqual([]);
	});
});
