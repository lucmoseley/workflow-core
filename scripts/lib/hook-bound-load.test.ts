// @vitest-environment node

import os from "node:os";
import { describe, expect, it } from "vitest";
import { hookBoundSandbox, loop, runHook } from "./hook-bound-testkit.ts";

// code-edges loads: hook-bound.sh

hookBoundSandbox();

const CORES = os.cpus().length;

describe("a checker the load slowed (#7832)", () => {
	it("passes where it ran past the limit with the load above the core count", () => {
		const r = runHook(
			"pre-commit",
			`node -e "setTimeout(() => {}, 1000)" || exit "$?"\necho PASSED`,
			{ limitS: "0.5", load1: 4 * CORES },
		);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain("PASSED");
	});

	it("stretches a pausable hook's limit across a pause", () => {
		const r = runHook(
			"prepare-commit-msg",
			`node -e 'const fs = require("node:fs"); fs.writeSync(3, "p"); setTimeout(() => { fs.writeSync(3, "r"); setTimeout(() => {}, 750); }, 750)' || exit "$?"\necho PASSED`,
			{ prelude: "hb_pausable=1\n", limitS: "0.5", load1: 4 * CORES },
		);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain("PASSED");
	});

	it("is killed at the stretched limit, which it names", () => {
		const r = runHook("pre-commit", `node "${loop}" || exit "$?"`, {
			limitS: "0.5",
			load1: 2 * CORES,
		});
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain(
			`pre-commit: ${loop} ran past its 1 s limit (0.5 s, stretched for a load of 2.0 per core)`,
		);
	});
});
