// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	code,
	ME,
	PAST_FLOOR,
	reviewFixture,
} from "./lib/push-review-fixture.ts";

const { f, git, commitBy, writeMarker, owed } = reviewFixture();

describe("what the adapter answers (#1163)", () => {
	it.each([
		["the shared tree", () => f.shared],
		["a worktree", () => f.worktree],
	])(
		"rejects, in %s, a marker whose base= follows a neighbour's commit and that has no paths=, naming both ways to clear it",
		(_, tree) => {
			commitBy("scripts/theirs.ts", code(1), "parallel-session", tree());
			const reviewed = git(tree(), "rev-parse", "HEAD").trim();
			commitBy("scripts/mine.ts", code(PAST_FLOOR), ME, tree());
			writeMarker(`base=${reviewed}\nfindings=1\n`);
			const fault = owed(tree())?.passFault;
			expect(fault).toContain(
				"its base= is ahead of this session's start point and it has no paths= line",
			);
			expect(fault).toContain("names them in paths=");
			expect(fault).toContain(`sets base=${f.base}, its start point`);
		},
	);

	it("is silent on a marker whose base= follows a neighbour's commit once its paths= names the session's code", () => {
		commitBy("scripts/theirs.ts", code(1), "parallel-session");
		const reviewed = git(f.shared, "rev-parse", "HEAD").trim();
		commitBy("scripts/mine.ts", code(PAST_FLOOR));
		writeMarker(`base=${reviewed}\nfindings=1\npaths=scripts/mine.ts\n`);
		expect(owed()).toBeNull();
	});
});
