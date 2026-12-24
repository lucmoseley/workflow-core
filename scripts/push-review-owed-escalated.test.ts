// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	code,
	ME,
	PAST_FLOOR,
	reviewFixture,
} from "./lib/push-review-fixture.ts";
import { shellQuote } from "./lib/sh-quote.mts";

const {
	f,
	git,
	commitBy,
	commitFile,
	writeMarker,
	declareArea,
	declareRls,
	owed,
	startAt,
} = reviewFixture();

describe("what the adapter answers (#1163)", () => {
	it("names the escalated tier, the area and the marker lines it owes for a range touching a declared glob, at any size", () => {
		declareRls();
		commitBy("supabase/migrations/001_rls.sql", "create policy p on t;\n");
		const o = owed();
		expect(o?.tier).toBe("escalated");
		expect(o?.files).toBe("supabase/migrations/001_rls.sql");
		expect(o?.tierLine).toContain(
			"The `escalated` review tier is owed: this change touches declared sensitive paths (RLS)",
		);
		expect(o?.markerMore).toContain(
			"record it with --tier escalated (or mission-critical) --areas 'RLS'",
		);
	});

	it("still reads the sensitive paths where the code extensions do not load (#8543)", () => {
		declareRls();
		const bin = path.join(f.dir, "bin");
		fs.mkdirSync(bin);
		fs.writeFileSync(
			path.join(bin, "node"),
			`#!/bin/sh\n[ "$1" = -p ] && exit 1\nexec ${shellQuote(process.execPath)} "$@"\n`,
			{ mode: 0o755 },
		);
		vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
		commitBy("scripts/mine.ts", code(PAST_FLOOR));
		expect(owed()).toBeNull();
		commitBy("supabase/migrations/001_rls.sql", "create policy p on t;\n");
		expect(owed()).toMatchObject({
			tier: "escalated",
			files: "supabase/migrations/001_rls.sql",
		});
	});

	it("names the escalated tier and the area for a range narrowing the declaration", () => {
		const DeclarationPath = ".claude/workflow-core.json";
		declareRls();
		commitFile(
			DeclarationPath,
			fs.readFileSync(path.join(f.shared, DeclarationPath), "utf8"),
		);
		startAt(git(f.shared, "rev-parse", "HEAD").trim());
		commitBy(DeclarationPath, JSON.stringify({ sensitivePaths: [] }));
		const o = owed();
		expect(o?.tier).toBe("escalated");
		expect(o?.files).toBe(DeclarationPath);
		expect(o?.tierLine).toContain("declared sensitive paths (RLS)");
	});

	it("reads a worktree's narrowing in that worktree, not the shared tree's copy", () => {
		const DeclarationPath = ".claude/workflow-core.json";
		declareRls();
		const declaring = fs.readFileSync(
			path.join(f.shared, DeclarationPath),
			"utf8",
		);
		commitFile(DeclarationPath, declaring, f.worktree);
		startAt(git(f.worktree, "rev-parse", "HEAD").trim());
		commitBy(
			DeclarationPath,
			JSON.stringify({ sensitivePaths: [] }),
			ME,
			f.worktree,
		);
		const o = owed(f.worktree);
		expect(o?.tier).toBe("escalated");
		expect(o?.files).toBe(DeclarationPath);
	});

	it("reads an escalated range committed in a worktree from there, rejecting a standard review's marker", () => {
		const rel = "supabase/migrations/001_rls.sql";
		declareRls(f.worktree);
		commitBy(rel, "create policy p on t;\n", ME, f.worktree);
		writeMarker(`base=${f.base}\nfindings=2\ntier=standard\nareas=RLS\n`);
		const o = owed(f.worktree);
		expect(o?.files).toBe(rel);
		expect(o?.tier).toBe("escalated");
		expect(o?.passFault).toContain("its tier= is 'standard'");
	});

	it("matches a worktree's own declared globs, not the shared tree's", () => {
		declareRls();
		declareArea(f.worktree, "money", ["app/money/**"]);
		commitBy(
			"supabase/migrations/001_rls.sql",
			"create policy p on t;\n",
			ME,
			f.worktree,
		);
		commitBy("app/money/pay.ts", "export const pay = 1;\n", ME, f.worktree);
		const o = owed(f.worktree);
		expect(o?.tier).toBe("escalated");
		expect(o?.tierLine).toContain("declared sensitive paths (money)");
		expect(o?.tierLine).not.toContain("RLS");
	});
});
