// @vitest-environment node

import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	EXIT,
	grow,
	INTERVAL_S,
	paths,
	watch,
	watchRootPerCase,
} from "./lib/watch-artefact-testkit.ts";

watchRootPerCase();

describe("verdicts", () => {
	it("stalls after exactly two checks without growth, one being not enough", async () => {
		writeFileSync(paths.artefact, "");
		const r = await watch(
			[paths.artefact, String(INTERVAL_S)],
			[
				[0.5, grow(paths.artefact)],
				[2.5, grow(paths.artefact)],
				[5.5, grow(paths.artefact)],
			],
		);
		expect(r.status).toBe(EXIT.STALLED);
		expect(r.stdout).toMatch(
			new RegExp(
				`^STALLED ${paths.artefact} size=20 last-growth=\\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z — .*abandon`,
			),
		);
	}, 15_000);

	it("reports a still-growing artefact at the ceiling as CEILING, not a stall", async () => {
		writeFileSync(paths.artefact, "");
		const steps: [number, () => void][] = [];
		for (let at = 0.25; at < 6; at += 0.5)
			steps.push([at, grow(paths.artefact)]);
		const r = await watch(
			[paths.artefact, String(INTERVAL_S), String(4 * INTERVAL_S)],
			steps,
		);
		expect(r.status).toBe(EXIT.CEILING);
		expect(r.stdout).toMatch(
			new RegExp(
				`^CEILING ${paths.artefact} size=\\d+ last-growth=\\d{4}-.* — .*before two checks without growth; re-run the watch`,
			),
		);
	}, 15_000);

	it("watches a file that appears after one absent check as it would any other", async () => {
		const r = await watch(
			[paths.artefact, String(INTERVAL_S)],
			[[1.5, grow(paths.artefact)]],
		);
		expect(r.status).toBe(EXIT.STALLED);
		expect(r.stdout).toMatch(
			new RegExp(`^STALLED ${paths.artefact} size=10 .* — .*abandon`),
		);
	}, 15_000);
});
