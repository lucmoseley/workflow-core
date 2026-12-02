// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readRun, readStore, readStoredRuns } from "./headless-runs.js";
import {
	writeEndedMalformedRun,
	writeHeadlessRun,
} from "./headless-runs-testkit.ts";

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

describe("readStore (#6123)", () => {
	const file = (dir: string) => path.join(dir, "run.json");

	it("skips and names a malformed record whose run has ended", () => {
		writeHeadlessRun(refill, "0123abcd", "id-good", { live: false });
		const bad = writeEndedMalformedRun(refill, "4567cdef");
		const { runs, skipped } = readStore();
		expect(runs.map((r) => r.jobId)).toEqual(["0123abcd"]);
		expect(skipped).toEqual([`${file(bad)} is not a headless run record`]);
	});

	it("still refuses that record when it is read by its job id", () => {
		writeEndedMalformedRun(refill, "4567cdef");
		expect(() => readRun("4567cdef")).toThrow("is not a headless run record");
	});

	it("refuses a malformed record whose process still runs", () => {
		const bad = writeHeadlessRun(refill, "4567cdef", "id-bad", { seat: 5 });
		expect(() => readStoredRuns()).toThrow(
			`${file(bad)} is not a headless run record, and may be running`,
		);
	});

	it("refuses a malformed record whose liveness cannot be judged", () => {
		writeHeadlessRun(refill, "4567cdef", "id-bad", { pid: "1" });
		expect(() => readStoredRuns()).toThrow("may be running");
	});

	it("refuses a malformed record whose start was never read", () => {
		writeHeadlessRun(refill, "4567cdef", "id-bad", {
			procStart: null,
			seat: 5,
		});
		expect(() => readStoredRuns()).toThrow("may be running");
	});

	it("refuses a record that is not JSON", () => {
		const bad = writeHeadlessRun(refill, "4567cdef", "id-bad");
		fs.writeFileSync(file(bad), "{");
		expect(() => readStoredRuns()).toThrow(`${file(bad)} is not JSON`);
	});
});
