// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	code,
	ME,
	PAST_FLOOR,
	reviewFixture,
} from "./lib/push-review-fixture.ts";

const { f, git, commitBy, recordLedgerHead, writeMarker, owed } =
	reviewFixture();

describe("what the adapter answers (#1163)", () => {
	it.each([
		["ledgered", false],
		["rebased", true],
	])(
		"rejects a marker whose base= follows this session's own %s commit, though paths= names its path, naming its base= as ahead of the start point",
		(_, rebased) => {
			commitBy("scripts/shared.ts", code(1));
			recordLedgerHead(ME);
			const before = git(f.shared, "rev-parse", "HEAD").trim();
			if (rebased) git(f.shared, "reset", "-q", "--hard", "HEAD~1");
			commitBy("scripts/theirs.ts", code(1), "parallel-session");
			recordLedgerHead("parallel-session");
			if (rebased) git(f.shared, "cherry-pick", before);
			const reviewed = git(f.shared, "rev-parse", "HEAD").trim();
			commitBy("scripts/shared.ts", code(PAST_FLOOR));
			writeMarker(`base=${reviewed}\nfindings=1\npaths=scripts/shared.ts\n`);
			expect(owed()?.passFault).toContain(
				"its base= is ahead of this session's start point, so it covered less than the session changed",
			);
		},
	);
});
