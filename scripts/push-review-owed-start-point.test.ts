// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { DROPPED_PREFIX } from "./lib/landing-refs.js";
import {
	code,
	ME,
	PAST_FLOOR,
	reviewFixture,
} from "./lib/push-review-fixture.ts";

const {
	f,
	git,
	commitBy,
	commitFile,
	recordLedgerHead,
	writeMarker,
	owed,
	startFile,
	startAt,
} = reviewFixture();

describe("what the adapter answers (#1163)", () => {
	it.each([
		["is silent where a dropped ref names", true, null],
		[
			"rejects as off this session's line of history where no dropped ref names",
			false,
			"its base= is not on this session's line of history",
		],
	])(
		"%s the tip a re-landed merge's marker takes as base= (#7627)",
		(_, refKept, fault) => {
			const fork = f.base;
			commitFile("scripts/dropped.ts", code(PAST_FLOOR));
			const tip = git(f.shared, "rev-parse", "HEAD").trim();
			if (refKept)
				git(
					f.shared,
					"update-ref",
					`refs/remotes/origin/${DROPPED_PREFIX}x`,
					tip,
				);
			git(f.shared, "reset", "-q", "--hard", fork);
			commitFile("docs/main.md", "main moves on\n");
			const start = git(f.shared, "rev-parse", "HEAD").trim();
			startAt(start);
			git(f.shared, "checkout", "-q", "--detach", tip);
			git(f.shared, "merge", "-q", "--no-ff", "-m", "merge main", start);
			recordLedgerHead(ME);
			commitBy("scripts/mine.ts", code(PAST_FLOOR));
			writeMarker(`base=${tip}\nfindings=1\npaths=scripts/mine.ts\n`);
			const o = owed();
			if (fault === null) expect(o).toBeNull();
			else expect(o?.passFault).toContain(fault);
		},
	);

	it("rejects a worktree's first-commit marker at the start point with tree= and no paths=, naming the missing paths= line", () => {
		commitBy("scripts/mine.ts", code(PAST_FLOOR), ME, f.worktree);
		const tree = git(f.worktree, "rev-parse", "HEAD^{tree}").trim();
		writeMarker(`base=${f.base}\nfindings=0\ntree=${tree}\n`);
		const fault = owed(f.worktree)?.passFault;
		expect(fault).toContain("it has a tree= line and no paths= line");
		expect(fault).toContain("names every path its diff named in paths=");
	});

	it("is silent on a marker at the start point with neither tree= nor paths=, a whole-session review", () => {
		commitBy("scripts/mine.ts", code(PAST_FLOOR), ME, f.worktree);
		writeMarker(`base=${f.base}\nfindings=0\n`);
		expect(owed(f.worktree)).toBeNull();
	});

	it("is silent, and logs nothing, with no start point recorded", () => {
		commitBy("scripts/mine.ts", code(PAST_FLOOR));
		fs.rmSync(startFile());
		expect(owed()).toBeNull();
		expect(f.logs).toEqual([]);
	});
});
