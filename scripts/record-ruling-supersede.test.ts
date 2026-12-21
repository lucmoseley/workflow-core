// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	answered,
	buildOld,
	dir,
	RULING,
	readCalls,
	readEntries,
	readLastCommit,
	run,
	seed,
	stubs,
} from "./lib/record-ruling-testkit.ts";
import { addDebt, filingDebt, readOwed } from "./lib/rulings-owed.mts";

describe("superseding and reversing", () => {
	it("refuses to retire a binding entry on a filed ticket's debt alone (#8140)", () => {
		seed([buildOld()]);
		addDebt("s1", filingDebt("acme/widgets", 12), dir);
		const r = run([...RULING, "--supersedes", "R1"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("R1 is a binding ruling");
	});

	it("refuses to retire a binding entry where no owed answer of his backs the write", () => {
		seed([buildOld()]);
		const r = run([...RULING, "--supersedes", "R1"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"R1 is a binding ruling: only an answered round, owed in this session or linked in --source, or the founder's own prose may supersede it",
		);
	});

	it("writes the successor naming the old entry, deletes the old one in the same commit, tells each open citer and files the build", () => {
		seed([buildOld()]);
		fs.writeFileSync(
			path.join(stubs, "citers.json"),
			JSON.stringify([
				{ number: 40, body: "Rulings: R1" },
				{ number: 41, body: "mentions R1 in prose only" },
			]),
		);
		const r = run([
			...answered(),
			"--supersedes",
			"R1",
			"--governs",
			"guides/move.html",
		]);
		expect(r.status).toBe(0);
		expect(readEntries()).toEqual([
			expect.objectContaining({
				id: "R12-1",
				supersedes: ["R1"],
			}),
		]);
		expect(readLastCommit()).toContain(
			"Record R12-1 in the rulings register (#12)",
		);
		const said = readCalls();
		expect(said.filter((c) => c.comment).map((c) => c.comment)).toEqual(["40"]);
		expect(String(said.find((c) => c.comment)?.body)).toContain(
			"cites R1, which is now superseded and deleted from the register. Its successor is R12-1",
		);
		const filed = said.find((c) => c.create);
		expect(filed?.labels).toContain("takes:implement");
		expect(String(filed?.body)).toContain("Rulings: R12-1\n");
		expect(String(filed?.body)).toContain("Paths: guides/move.html");
		expect(readOwed("s1", dir)).toEqual([]);
	});
});
