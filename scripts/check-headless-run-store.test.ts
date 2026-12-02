// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	writeEndedMalformedRun,
	writeHeadlessRun,
} from "./lib/headless-runs-testkit.ts";
import { runInProcessAsync } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "check-headless-run-store.js");

let refill = "";

beforeEach(() => {
	refill = fs.mkdtempSync(path.join(os.tmpdir(), "headless-store-check-"));
});

afterEach(() => {
	fs.rmSync(refill, { recursive: true, force: true });
});

const report = async () => {
	const r = await runInProcessAsync(SCRIPT, ["--json", "--json-text"], {
		env: { ...process.env, WFC_REFILL_DIR: refill },
	});
	return { status: r.status, ...JSON.parse(r.stdout) };
};

describe("check-headless-run-store (#6123)", () => {
	it("passes when every record reads", async () => {
		writeHeadlessRun(refill, "0123abcd", "id-good", { live: false });
		const r = await report();
		expect(r.status).toBe(0);
		expect(r.findings).toEqual([]);
		expect(r.summary).toBe("OK: all 1 headless run record(s) read.");
	});

	it("warns on each ended malformed record, naming it and the remedy", async () => {
		writeHeadlessRun(refill, "0123abcd", "id-good", { live: false });
		const bad = writeEndedMalformedRun(refill, "4567cdef");
		const r = await report();
		expect(r.status).toBe(0);
		expect(r.findings.map((f: { tag: string }) => f.tag)).toEqual([
			"MALFORMED-RUN",
		]);
		expect(r.findings[0].message).toContain(path.join(bad, "run.json"));
		expect(r.findings[0].message).toContain("Fix or delete it.");
	});

	it("fails, naming the record, when the store refuses one that may run", async () => {
		const bad = writeHeadlessRun(refill, "4567cdef", "id-bad", { seat: 5 });
		const r = await report();
		expect(r.status).toBe(1);
		expect(r.findings.map((f: { tag: string }) => f.tag)).toEqual([
			"REFUSED-RUN",
		]);
		expect(r.findings[0].message).toContain(path.join(bad, "run.json"));
		expect(r.findings[0].message).toContain(
			"until it is fixed or its run ends",
		);
	});
});
