// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { fixture, GATES, run } from "./lib/precommit-declared-testkit.ts";

const PROVEN =
	'if [ -n "$WFC_VERDICT_PROBE" ]; then echo " FAIL  $1"; exit 1; fi; [ -n "$1" ] || touch "$RAN_DIR/RAN-test"';
const CANARY = "canary.test.ts";

function canaryFixture(body: string, canary: string | null) {
	const root = fixture({
		commands: { test: "run-tests", ...(canary ? { testCanary: canary } : {}) },
	});
	fs.writeFileSync(path.join(root, "bin/run-tests"), `#!/bin/sh\n${body}\n`, {
		mode: 0o755,
	});
	fs.writeFileSync(path.join(root, CANARY), "fails under the probe\n");
	return root;
}

it("stands the test gate down once the command's verdict probe passes, running nothing (#5294)", () => {
	const { code, out, ran } = run(canaryFixture(PROVEN, CANARY), GATES.test);
	expect(code).toBe(0);
	expect(ran("test")).toBe(false);
	expect(out).toContain("verdict probe: running");
	expect(out).toContain(
		"SKIP: commands.test is gated at push, where the lander runs the full suite — its verdict probe passed for this command, runner and canary\n",
	);
});

it("keeps the test gate where no canary is declared, saying so and where the contract is written", () => {
	const { code, out, ran } = run(canaryFixture(PROVEN, null), GATES.test);
	expect(code).toBe(0);
	expect(ran("test")).toBe(true);
	expect(out).toContain("no canary declared (`commands.testCanary`)");
	expect(out).toContain("docs/code-standards-base.md");
});

it("keeps the test gate on a failed probe, naming the clause the command broke", () => {
	const { code, out, ran } = run(
		canaryFixture('touch "$RAN_DIR/RAN-test"', CANARY),
		GATES.test,
	);
	expect(code).toBe(0);
	expect(ran("test")).toBe(true);
	expect(out).toContain("the verdict probe failed: it exits 0 on a red");
});
