// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readStoredRuns } from "./headless-runs.js";
import { writeHeadlessRun } from "./headless-runs-testkit";

let refill = "";

beforeEach(() => {
	refill = fs.mkdtempSync(path.join(os.tmpdir(), "headless-runs-"));
	vi.stubEnv("WFC_REFILL_DIR", refill);
});

afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(refill, { recursive: true, force: true });
});

describe("readStoredRuns (#6120)", () => {
	it("returns a finished run whose record carries no prompt", () => {
		writeHeadlessRun(refill, "0123abcd", "id-run", {
			live: false,
			prompt: undefined,
		});
		const runs = readStoredRuns();
		expect(runs.map((r) => r.jobId)).toEqual(["0123abcd"]);
		expect("prompt" in runs[0]).toBe(false);
	});

	it("refuses a record whose prompt is not a string", () => {
		const dir = writeHeadlessRun(refill, "0123abcd", "id-run", { prompt: 5 });
		expect(() => readStoredRuns()).toThrow(
			`${path.join(dir, "run.json")} is not a headless run record`,
		);
	});
});
