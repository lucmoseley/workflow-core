// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	code,
	ME,
	PAST_FLOOR,
	reviewFixture,
} from "./lib/push-review-fixture.ts";

const { f, git, commitBy, recordLedgerHead, writeMarker, recordWrite, owed } =
	reviewFixture();

describe("what the adapter answers (#1163)", () => {
	it("is silent on a marker whose base= follows a neighbour's ledgered commit to a path this session wrote, once paths= names it (#3099)", () => {
		commitBy("scripts/shared.ts", code(1), "parallel-session");
		recordLedgerHead("parallel-session");
		const reviewed = git(f.shared, "rev-parse", "HEAD").trim();
		commitBy("scripts/shared.ts", code(PAST_FLOOR));
		recordLedgerHead(ME);
		writeMarker(`base=${reviewed}\nfindings=1\npaths=scripts/shared.ts\n`);
		expect(owed()).toBeNull();
	});

	it("is silent where paths= leaves out a path this session wrote whose only change since the start point is a neighbour's ledgered commit", () => {
		commitBy("scripts/shared.ts", code(1), "parallel-session");
		recordLedgerHead("parallel-session");
		recordWrite("scripts/shared.ts");
		const reviewed = git(f.shared, "rev-parse", "HEAD").trim();
		commitBy("scripts/mine.ts", code(PAST_FLOOR));
		writeMarker(`base=${reviewed}\nfindings=1\npaths=scripts/mine.ts\n`);
		expect(owed()).toBeNull();
	});

	it("is silent on a marker whose base= follows an unledgered commit matching no patch of this session's, once paths= names its path (#3108)", () => {
		commitBy("scripts/shared.ts", code(1));
		const reviewed = git(f.shared, "rev-parse", "HEAD").trim();
		commitBy("scripts/shared.ts", code(PAST_FLOOR));
		writeMarker(`base=${reviewed}\nfindings=1\npaths=scripts/shared.ts\n`);
		expect(owed()).toBeNull();
	});
});
