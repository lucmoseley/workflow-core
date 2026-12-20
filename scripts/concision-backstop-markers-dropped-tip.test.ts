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
		it("stays silent where paths= names the code this session wrote on top of the tip", () => {
			const tip = relandDroppedTip();
			marker(
				`.codereview-pass-${ME}`,
				`base=${tip}\nfindings=0\npaths=scripts/mine.ts\n`,
			);

			expect(run("stop")).toBeNull();
		});

		it("fires where paths= leaves out code this session wrote on top of the tip", () => {
			const tip = relandDroppedTip();
			marker(
				`.codereview-pass-${ME}`,
				`base=${tip}\nfindings=0\npaths=scripts/dropped.ts\n`,
			);

			expect(run("stop")).toContain("its paths= leaves out scripts/mine.ts");
		});

		it("fires where the marker has no paths=, naming the tip's dropped ref", () => {
			const tip = relandDroppedTip();
			marker(`.codereview-pass-${ME}`, `base=${tip}\nfindings=0\n`);

			const reason = run("stop");
			expect(reason).toContain(
				`its base= is the dropped tip ${DROPPED_TIP} and it has no paths= line`,
			);
			expect(reason).toContain(
				`every path this session wrote on top of ${DROPPED_TIP}`,
			);
			expect(reason).not.toContain("its start point");
		});
	});
});
