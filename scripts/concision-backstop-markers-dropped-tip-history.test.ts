// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	backstopFixture,
	DROPPED_TIP,
	ME,
	marker,
	relandDroppedTip,
	run,
} from "./lib/concision-backstop-testkit.ts";

backstopFixture();

describe("pass markers — the mantahostels#139 change", () => {
	describe("a marker whose base= is the tip of a dropped branch this session re-lands (#7627)", () => {
		it("fires where no dropped ref names the tip", () => {
			const tip = relandDroppedTip({ refKept: false });
			marker(
				`.codereview-pass-${ME}`,
				`base=${tip}\nfindings=0\npaths=scripts/mine.ts\n`,
			);

			expect(run("stop")).toContain("not on this session's line of history");
		});

		it("fires where this session committed code under the tip, which the review never saw", () => {
			const tip = relandDroppedTip({ tipMine: true });
			marker(
				`.codereview-pass-${ME}`,
				`base=${tip}\nfindings=0\npaths=scripts/mine.ts\n`,
			);

			expect(run("stop")).toContain(
				`its base= is the dropped tip ${DROPPED_TIP}, and it holds code this session committed`,
			);
		});
	});
});
