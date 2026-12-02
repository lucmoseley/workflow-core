import path from "node:path";
import { describe, expect, it } from "vitest";
import { runWorkWithinHangTimeout } from "./child-work-testkit.ts";
import {
	buildLargeCommand,
	STAGE_SIZES,
	WARM_BYTES,
} from "./dispatch-stages.mts";

// guess, #6332
const MAX_GROWTH = 30;

describe("buildLargeCommand", () => {
	it("pads a gh issue create to the size asked", () => {
		const cmd = buildLargeCommand(30_000);
		expect(cmd.startsWith("gh issue create")).toBe(true);
		expect(Math.abs(cmd.length - 30_000)).toBeLessThan(3);
	});
});

describe("the dispatch's per-call stages on a large command", () => {
	it("grow linearly across the last tenfold step", () => {
		const [small, large] = STAGE_SIZES.slice(-2);
		const out = runWorkWithinHangTimeout({
			setup: `const { measureStages } = require(${JSON.stringify(path.join(__dirname, "dispatch-stages.mts"))});
measureStages(${WARM_BYTES}, "warm");
const least = (bytes) => Math.min(...["x", "y", "z"].map((m) => { const s = measureStages(bytes, m); return s.parseMs + s.admitMs; }));`,
			work: `process.stdout.write(JSON.stringify([least(${small}), least(${large})]));`,
		});
		expect(out.status, out.stderr).toBe(0);
		const [smallMs, largeMs] = JSON.parse(out.stdout);
		// #6332
		expect(largeMs / smallMs).toBeLessThan(MAX_GROWTH);
	});
});
