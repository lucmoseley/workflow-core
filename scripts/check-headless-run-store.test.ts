// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeHeadlessRun } from "./lib/headless-runs-testkit";
import { runInProcessAsync } from "./lib/run-in-process";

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
		expect((await report()).findings).toEqual([]);
	});

	it("names each ended record the store skips", async () => {
		writeHeadlessRun(refill, "0123abcd", "id-good", { live: false });
		const bad = writeHeadlessRun(refill, "4567cdef", "id-bad", {
			live: false,
			seat: 5,
		});
		const { findings } = await report();
		expect(findings.map((f: { tag: string }) => f.tag)).toEqual([
			"UNREADABLE-RUN",
		]);
		expect(JSON.stringify(findings)).toContain(path.join(bad, "run.json"));
	});
});
