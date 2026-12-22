// @vitest-environment node

import path from "node:path";
import { describe, expect, it } from "vitest";
import { SCRIPT } from "./lib/guard-test-isolation-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

const REPO = path.resolve(__dirname, "..");

describe("the real repository", () => {
	it("passes, having found spawning tests to judge", () => {
		const r = runInProcess(SCRIPT, ["--json"], { cwd: REPO });
		expect(r.status).toBe(0);
		expect(JSON.parse(r.stdout ?? "{}").spawningTests).toBeGreaterThan(0);
	});
});
