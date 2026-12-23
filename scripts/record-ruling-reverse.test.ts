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
	run,
	seed,
} from "./lib/record-ruling-testkit.ts";
import { addDebt, readOwed } from "./lib/rulings-owed.mts";

describe("superseding and reversing", () => {
	it("refuses --delegated: a delegated decision earns no register entry", () => {
		seed([buildOld()]);
		const r = run([
			"--delegated",
			"https://github.com/acme/widgets/issues/12#issuecomment-5",
			"--statement",
			"silent clip",
		]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("a delegated decision earns no register entry");
		expect(r.stderr).toContain("record-delegated-decision.js");
		expect(r.stderr).toContain("Only a binding founder ruling earns an entry");
		expect(readEntries()).toHaveLength(1);
	});

	it("supersedes a delegated decision's id from the tracked ledger, deleting nothing", () => {
		seed([buildOld()]);
		fs.writeFileSync(
			path.join(dir, ".claude", "rulings", "delegated.jsonl"),
			`${JSON.stringify({ id: "R9-2", issue: 9, comment: "https://x/9", governs: [] })}\n`,
		);
		const r = run([
			...answered(),
			"--reverses",
			"R9-2",
			"--build-ticket",
			"77",
		]);
		expect(r.status).toBe(0);
		expect(readEntries().map((e) => [e.id, e.supersedes ?? null])).toEqual([
			["R1", null],
			["R12-1", ["R9-2"]],
		]);
		expect(run([...answered(), "--reverses", "R9-7"]).stderr).toContain(
			"R9-7 is neither in the register nor a delegated decision's id",
		);
	});

	it("deletes every entry a comma list names, naming each in the one successor, refusing the lot without his answer (#7905)", () => {
		seed([buildOld(), buildOld({ id: "R2" }), buildOld({ id: "R3" })]);
		const refused = run([...RULING, "--supersedes", "R1,R3"]);
		expect(refused.status).toBe(2);
		expect(refused.stderr).toContain("R1 is a binding ruling");
		expect(readEntries().map((e) => e.id)).toEqual(["R1", "R2", "R3"]);
		expect(
			run([...answered(), "--supersedes", "R1, R3", "--build-ticket", "77"])
				.status,
		).toBe(0);
		expect(readEntries().map((e) => [e.id, e.supersedes ?? null])).toEqual([
			["R2", null],
			["R12-1", ["R1", "R3"]],
		]);
	});

	it("files one build ticket for a decision that retires several entries (#7905)", () => {
		seed([
			buildOld({ governs: ["guides/a.html"] }),
			buildOld({ id: "R2", governs: ["guides/b.html"] }),
		]);
		const r = run([...answered(), "--supersedes", "R1,R2"]);
		expect(r.status).toBe(0);
		const filed = readCalls().filter((c) => c.create);
		expect(filed).toHaveLength(1);
		expect(String(filed[0]?.create)).toBe(
			"Bring R1, R2's governed files into line with R12-1",
		);
		expect(String(filed[0]?.body)).toContain(
			"Paths: guides/a.html, guides/b.html",
		);
	});

	it("names a governed heading holding a comma whole on the build ticket's Paths: line (#8441)", () => {
		seed([buildOld({ governs: ["guides/a.html#Doses, 2.5kg"] })]);
		expect(run([...answered(), "--supersedes", "R1"]).status).toBe(0);
		expect(String(readCalls().find((c) => c.create)?.body)).toContain(
			"Paths: ``guides/a.html#Doses, 2.5kg``\n",
		);
	});

	it("refuses a --reverses list that names no id", () => {
		seed([buildOld()]);
		const r = run([...answered(), "--reverses", ","]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("--reverses names no rulings-register entry id");
		expect(readCalls().filter((c) => c.create)).toHaveLength(0);
	});

	it("takes --no-build only where no entry governs a path", () => {
		seed([buildOld({ governs: [] })]);
		expect(
			run([...answered(), "--reverses", "R1", "--no-build", "rules no file"])
				.status,
		).toBe(0);
		expect(readEntries()).toEqual([
			expect.objectContaining({ id: "R12-1", supersedes: ["R1"] }),
		]);
		expect(readCalls().some((c) => c.create)).toBe(false);
	});

	it("refuses --no-build where the entries govern a path", () => {
		seed([buildOld()]);
		const r = run([...RULING, "--reverses", "R1", "--no-build", "no"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"--no-build applies only where the entries govern no paths",
		);
	});

	it("deletes the old entry on a prose reversal at once", () => {
		seed([buildOld()]);
		addDebt("s1", { cause: "reversal", source: "prose x", questions: [] }, dir);
		const r = run([
			"--statement",
			"Silent clips are fine.",
			"--words",
			"founder-prose",
			"--source",
			"acme/widgets#12 comment",
			"--reverses",
			"R1",
		]);
		expect(r.status).toBe(0);
		expect(readOwed("s1", dir)).toEqual([]);
		expect(readEntries().map((e) => [e.id, e.supersedes])).toEqual([
			["R12-1", ["R1"]],
		]);
		expect(readCalls().some((c) => c.create)).toBe(true);
	});
});
