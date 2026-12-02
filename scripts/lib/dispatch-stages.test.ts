import path from "node:path";
import { describe, expect, it } from "vitest";
import { runWorkWithinHangTimeout } from "./child-work-testkit.ts";
import { measureStages, STAGE_SIZES, WARM_BYTES } from "./dispatch-stages.mts";

// guess, #6332
const MAX_GROWTH = 30;

describe("measureStages", () => {
	it("times a payload whose command is padded to the size asked", () => {
		const over = measureStages(30_000).bytes - 30_000;
		expect(over).toBeGreaterThanOrEqual(0);
		expect(over).toBeLessThan(200);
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
