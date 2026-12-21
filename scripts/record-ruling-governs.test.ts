// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	answered,
	buildOld,
	dir,
	RULING,
	readEntries,
	run,
	seed,
	writeFile,
} from "./lib/record-ruling-testkit.ts";

const governing = (governs: string) => run([...RULING, "--governs", governs]);
const registerFile = () => path.join(dir, ".claude/rulings/register.jsonl");

describe("a governs list split and checked on the work tree (#8377)", () => {
	it("keeps a heading's comma piece that names no file in the heading", () => {
		writeFile("plan/routine.md", "## Doses, 2.5kg\n");
		const r = governing("plan/routine.md#Doses, 2.5kg");
		expect(r.stderr).toBe("");
		expect(readEntries()[0]?.governs).toEqual(["plan/routine.md#Doses, 2.5kg"]);
	});

	it("refuses a heading the file does not hold, naming it", () => {
		writeFile("plan/routine.md", "## Doses\n");
		const r = governing("plan/routine.md#Doses, 2.5kg");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			'plan/routine.md holds no heading "Doses, 2.5kg"',
		);
		expect(fs.existsSync(registerFile())).toBe(false);
	});

	it("names a path piece the tree lacks, which joined the heading before it", () => {
		writeFile("docs/x.md", "## Rules\n");
		const r = governing("docs/x.md#Rules, docs/new.md");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"if docs/new.md is a path, it is not a file in the work tree",
		);
	});

	it("starts a new element at a piece naming a tracked file", () => {
		writeFile("docs/x.md", "## Rules\n");
		writeFile("LICENSE", "MIT\n");
		execFileSync("git", ["add", "LICENSE"], { cwd: dir });
		const r = governing("docs/x.md#Rules,LICENSE");
		expect(r.stderr).toBe("");
		expect(readEntries()[0]?.governs).toEqual(["docs/x.md#Rules", "LICENSE"]);
	});

	it("keeps a heading whose comma piece looks like a path", () => {
		writeFile("plan/routine.md", "## Step 1 (19 Dec, 2026)\n");
		const r = governing("plan/routine.md#Step 1 (19 Dec, 2026)");
		expect(r.stderr).toBe("");
		expect(readEntries()[0]?.governs).toEqual([
			"plan/routine.md#Step 1 (19 Dec, 2026)",
		]);
	});

	it("refuses a piece that reads as a file and as the end of a heading the file holds", () => {
		writeFile("docs/x.md", "## Rules, LICENSE\n");
		writeFile("LICENSE");
		const r = governing("docs/x.md#Rules, LICENSE");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("--governs reads LICENSE two ways");
	});

	it("refuses superseding an entry whose governed file is gone, naming it", () => {
		seed([buildOld({ governs: ["guides/gone.html"] })]);
		execFileSync("git", ["rm", "-q", "guides/gone.html"], { cwd: dir });
		writeFile("guides/move.html");
		const r = run([
			...answered(),
			"--supersedes",
			"R1",
			"--governs",
			"guides/move.html",
		]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"R1 governs guides/gone.html, but guides/gone.html is not a file in the work tree",
		);
	});
});
