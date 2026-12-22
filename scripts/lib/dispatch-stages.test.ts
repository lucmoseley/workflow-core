// over 10 s in CI: at half the size, load can hide a quadratic from the growth case, #8184
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runWorkWithinHangTimeout } from "./child-work-testkit.ts";
import {
	buildBashCWordsCommand,
	measureCores,
	measureStages,
	parseBytesFlag,
	STAGE_SIZES,
	WARM_BYTES,
} from "./dispatch-stages.mts";

// guess, #6332
const MAX_GROWTH = 30;
// measured 3.4 to 4.5 linear, 10.6 to 12.2 with a quadratic noteWrapper, #6688
const MAX_FOURFOLD_GROWTH = 7;
// guess, #6688
const FOURFOLD_FROM_BYTES = 100_000;
// guess, #6688
const SMALL_COMMAND_BYTES = 3000;
// guess, #6688
const MIN_FILL = 0.99;
// guess, #6688
const RUNS = 2;
// measured CI worst work 13.9 s, doubled as a guess, #7847
const FOURFOLD_HANG_MS = 30_000;

describe("measureStages", () => {
	it("times a payload whose command is padded to the size asked", () => {
		const over = measureStages(30_000).bytes - 30_000;
		expect(over).toBeGreaterThanOrEqual(0);
		expect(over).toBeLessThan(200);
	});
});

describe("parseBytesFlag", () => {
	it("defaults to a size and refuses a size that is no positive whole number", () => {
		expect(parseBytesFlag(undefined)).toBeGreaterThan(0);
		expect(parseBytesFlag("175000")).toBe(175_000);
		for (const bad of ["0", "-5", "1.5", "lots"])
			expect(parseBytesFlag(bad)).toBeUndefined();
	});
});

describe("measureCores", () => {
	it("times each admitted core's decide on a bash -c command, whose gh issue edit --body it still denies", () => {
		const command = buildBashCWordsCommand(SMALL_COMMAND_BYTES);
		expect(command.length).toBeLessThanOrEqual(SMALL_COMMAND_BYTES);
		expect(command.length).toBeGreaterThan(MIN_FILL * SMALL_COMMAND_BYTES);
		const { cores, verdict } = measureCores(command, "guard-issue-body");
		expect(cores.map((c) => c.name)).toEqual(["guard-issue-body"]);
		expect(verdict).toBe("deny");
		expect(cores[0].decideMs).toBeGreaterThan(0);
	});
});

describe("a Bash core's decide on a bash -c command of many -c words", () => {
	it("grows linearly across a fourfold step, paired with measureCores' deny case, #6688", () => {
		const out = runWorkWithinHangTimeout({
			setup: `const { buildBashCWordsCommand, measureCores } = require(${JSON.stringify(path.join(__dirname, "dispatch-stages.mts"))});
const decideMs = (bytes) => measureCores(buildBashCWordsCommand(bytes), "guard-issue-body").cores[0].decideMs;
decideMs(${WARM_BYTES});`,
			work: `const pairs = Array.from({ length: ${RUNS} }, () => [decideMs(${FOURFOLD_FROM_BYTES}), decideMs(${4 * FOURFOLD_FROM_BYTES})]);
process.stdout.write(JSON.stringify([0, 1].map((i) => Math.min(...pairs.map((p) => p[i])))));`,
			hangMs: FOURFOLD_HANG_MS,
		});
		expect(out.status, out.stderr).toBe(0);
		const [smallMs, largeMs] = JSON.parse(out.stdout);
		expect(largeMs / smallMs).toBeLessThan(MAX_FOURFOLD_GROWTH);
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
