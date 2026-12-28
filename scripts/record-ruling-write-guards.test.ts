// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { setCutOver } from "./lib/git-fixture.ts";
import {
	dir,
	KEYED,
	RULING,
	readLastCommit,
	run,
} from "./lib/record-ruling-testkit.ts";
import { addDebt, paidAt, readOwed } from "./lib/rulings-owed.mts";

describe("writing an answered question (#7737)", () => {
	it("refuses in a cut-over main checkout before writing anything, naming the cut — paired with 'writes one binding entry on an empty register' (#7865 (the register written where its commit is refused))", () => {
		setCutOver(dir, true);
		const r = run(RULING);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("which takes no commits");
		expect(r.stderr).toContain("session-checkout.js cut");
		expect(fs.existsSync(path.join(dir, ".claude/rulings"))).toBe(false);
		expect(
			fs.existsSync(path.join(dir, ".claude/tmp/markers/rulings-minted.json")),
		).toBe(false);
	});

	it("refuses a key outside the closed list, writing nothing", () => {
		const r = run([...RULING, "--keys", "nope"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("key nope is not in .claude/rulings/keys.json");
		expect(
			fs.existsSync(path.join(dir, ".claude/rulings/register.jsonl")),
		).toBe(false);
	});

	it("refuses an entry with no key and no governed path, writing nothing (#8635)", () => {
		const r = run(RULING.filter((a) => !KEYED.includes(a)));
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("has no key and governs no path");
		expect(r.stderr).toContain("give it a key from .claude/rulings/keys.json");
		expect(
			fs.existsSync(path.join(dir, ".claude/rulings/register.jsonl")),
		).toBe(false);
	});

	it("commits a GitHub round's payment in the register write's own commit (#7855)", () => {
		const url = "https://github.com/acme/widgets/issues/12#issuecomment-3";
		addDebt("s1", { cause: "github", source: url, questions: ["1"] }, dir);
		expect(run([...RULING, "--question", "1"]).status).toBe(0);
		expect(readLastCommit()).toContain(".claude/rulings/paid.jsonl");
		expect(readLastCommit()).toContain(".claude/rulings/register.jsonl");
		expect([...paidAt(dir).keys()]).toEqual([url]);
		const row = JSON.parse(
			fs.readFileSync(path.join(dir, ".claude/rulings/paid.jsonl"), "utf8"),
		);
		expect(row.issue).toBe(12);
		expect(row.check).toBe("github");
	});

	it("pays the owed question it records, leaving the others owed", () => {
		addDebt("s1", { cause: "round", source: "r", questions: ["1", "2"] }, dir);
		expect(run([...RULING, "--question", "1"]).status).toBe(0);
		expect(readOwed("s1", dir)[0]?.questions).toEqual(["2"]);
	});
});
