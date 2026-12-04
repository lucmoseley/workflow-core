// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	isolateEach,
	npmRun,
	REAL_CHILD_TIMEOUT_MS,
	WHOLE,
} from "./lib/run-vitest-testkit.ts";

isolateEach();

describe("a runner flag npm swallowed, launched through `npm run` (#2284)", {
	timeout: REAL_CHILD_TIMEOUT_MS,
}, () => {
	it("refuses vitest's --no-cache written after --, naming --fresh, and runs nothing (#4790)", async () => {
		const result = await npmRun(["--", "--no-cache"]);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("pass --fresh");
		expect(result.ran).toBe(false);
	});

	it("runs a flag written after --, which npm passes through", async () => {
		const result = await npmRun(["--", ...WHOLE]);
		expect(result.stderr).not.toContain("NPM TOOK");
		expect(result.ran).toBe(true);
	});
});
