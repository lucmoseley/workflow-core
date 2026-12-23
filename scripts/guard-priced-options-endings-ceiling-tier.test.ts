// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { markersDir } from "./lib/marker-root.js";
import { GOOD, GOOD_B } from "./lib/priced-options-guard-testkit.ts";
import {
	dir,
	pricedOptionsSandbox,
	runInJob,
	sid,
	transcriptWith,
} from "./lib/priced-options-run-testkit.ts";

pricedOptionsSandbox();

describe("the ceiling is reserved by stake tier (mantahostels#3430)", () => {
	const unpriced = `${GOOD.replace(`${GOOD_B} `, "")}\n\nneeds input: the expiry period.`;
	const noRound = "needs input: whether to widen the guard.";
	const noMarker = "Both commits are in. Nothing else ran.";

	function spendFourOnShape() {
		for (let i = 0; i < 3; i++)
			expect(runInJob(transcriptWith(unpriced))).not.toBeNull();
		expect(runInJob(transcriptWith(noRound))).not.toBeNull();
	}

	it("still refuses an unmarked turn after four shape blocks, saying it is the last Stop block of the session", () => {
		spendFourOnShape();
		const reason = runInJob(transcriptWith(noMarker))?.reason ?? "";
		expect(reason).toContain("carrying neither status marker");
		expect(reason).toContain("last Stop block of the session");
	});

	it("lets a shape-only turn stop at SESSION_MAX - 1", () => {
		spendFourOnShape();
		expect(runInJob(transcriptWith(noRound))).toBeNull();
		expect(runInJob(transcriptWith(noMarker))).not.toBeNull();
	});

	it("carries the shape reasons on a mixed turn in the reserved block", () => {
		spendFourOnShape();
		const mixed = `${noRound} ${"Then the next. ".repeat(300)}`;
		const reason = runInJob(transcriptWith(mixed))?.reason ?? "";
		expect(reason).toContain("cannot see the marker at all");
		expect(reason).toContain("round above it");
	});

	it("tells a filing-only fourth block that shape has gone quiet", () => {
		for (let i = 0; i < 3; i++) runInJob(transcriptWith(unpriced));
		const reason = runInJob(transcriptWith(noMarker))?.reason ?? "";
		expect(reason).toContain("carrying neither status marker");
		expect(reason).toContain("will not refuse a turn for reply shape alone");
		expect(runInJob(transcriptWith(noRound))).toBeNull();
	});

	it("charges a waiting: to its own counter, not the shape one", () => {
		runInJob(transcriptWith("Dispatched it.\n\nwaiting: the notification."));
		expect(
			fs.existsSync(
				path.join(markersDir(dir), `.waiting-in-job-nagged-${sid}`),
			),
		).toBe(true);
		expect(
			fs.existsSync(
				path.join(markersDir(dir), `.priced-options-nagged-${sid}`),
			),
		).toBe(false);
	});
});
