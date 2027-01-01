// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { isOpen, readDeclines } from "./lib/declines.mts";
import { defineTemplate } from "./lib/git-fixture.ts";
import {
	declineDirFixture,
	dir,
	FLAGS,
	readRows,
	register,
	run,
} from "./lib/record-decline-testkit.ts";

declineDirFixture();

describe("record-decline.mts --fixed (#8406)", () => {
	const Accepted = "R1-1, 2026-12-22";
	let sha: string;

	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

	const seed = (...lines: object[]) =>
		fs.writeFileSync(
			register(),
			lines.map((l) => `${JSON.stringify(l)}\n`).join(""),
		);

	const seeded = defineTemplate((at) => {
		const build = (...args: string[]) => execFileSync("git", args, { cwd: at });
		build("init", "-q");
		build(
			...["-c", "user.name=t", "-c", "user.email=t@example.invalid"],
			...["commit", "-q", "--allow-empty", "-m", "fix"],
		);
		for (const ticket of ["9", "9", "12"]) run([ticket, ...FLAGS], at);
	});

	beforeEach(() => {
		seeded.instantiate(dir);
		sha = git("rev-parse", "HEAD");
	});

	it("closes each named row with the full sha, leaving accepted-by and the rest alone", () => {
		const [first, second, third] = readRows();
		const out = run([
			"--fixed",
			`D9-1=${sha.slice(0, 9)}`,
			`--fixed=D12-1=${sha}`,
		]);
		expect(out.stderr).toBe("");
		expect(out.status).toBe(0);
		expect(readRows()).toEqual([
			{ ...first, fixedBy: sha },
			second,
			{ ...third, fixedBy: sha },
		]);
		expect(readDeclines(dir).filter(isOpen)).toEqual([second]);
	});

	it.each([
		["an unknown id", () => [`D9-7=${sha}`], "D9-7 is not a row of"],
		["an id on two rows", () => [`D9-2=${sha}`], "D9-2 names 2 different rows"],
		["an accepted row", () => [`D9-3=${sha}`], "D9-3 is accepted already"],
		["a fixed row", () => [`D9-4=${sha}`], "D9-4 is fixed already, by commit"],
		["no sha", () => ["D9-1"], "--fixed takes D<ticket>-<n>=<sha>, not D9-1"],
		["a ref name", () => ["D9-1=HEAD"], "not D9-1=HEAD"],
		["an unknown sha", () => ["D9-1=0123456789"], "0123456789 is not a commit"],
		[
			"a tree's sha",
			() => [`D9-1=${git("rev-parse", "HEAD^{tree}")}`],
			"is not a commit",
		],
		[
			"one id twice",
			() => [`D9-1=${sha}`, `D9-1=${sha}`],
			"D9-1 is given twice",
		],
	])("refuses %s, writing none of the call", (_name, pairs, said) => {
		const [first, second, third] = readRows();
		seed(
			first,
			second,
			{ ...second, finding: "another" },
			{ ...second, id: "D9-3", acceptedBy: Accepted },
			{ ...second, id: "D9-4", fixedBy: sha },
			third,
		);
		const before = fs.readFileSync(register(), "utf8");
		const out = run(
			[`D12-1=${sha}`, ...pairs()].flatMap((pair) => ["--fixed", pair]),
		);
		expect(out.status).toBe(2);
		expect(out.stderr).toContain(said);
		expect(fs.readFileSync(register(), "utf8")).toBe(before);
	});

	it.each([
		["a ticket", ["9"]],
		["a row-writing flag", ["--reason", "r"]],
		["a path", ["--path", "site"]],
	])("refuses a mix with %s", (_name, extra) => {
		const before = fs.readFileSync(register(), "utf8");
		const out = run(["--fixed", `D9-1=${sha}`, ...extra]);
		expect(out.status).toBe(2);
		expect(out.stderr).toContain("--fixed goes alone");
		expect(fs.readFileSync(register(), "utf8")).toBe(before);
	});

	it("reads union-merged copies of one row as one closed row", () => {
		const [open] = readRows();
		const accepted = { ...open, acceptedBy: Accepted };
		const fixed = { ...open, fixedBy: sha };
		const both = { ...accepted, fixedBy: sha };
		const cases: [object[], object | undefined][] = [
			[[open ?? {}, fixed], fixed],
			[[fixed, open ?? {}], fixed],
			[[accepted, fixed], both],
			[[fixed, open ?? {}, accepted], both],
		];
		for (const [copies, want] of cases) {
			seed(...copies);
			expect(readDeclines(dir)).toEqual([want]);
		}
	});
});
