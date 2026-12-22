// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	CHECKER,
	DIGEST,
	fixture,
	GEN,
	ROADMAP,
	runGate,
	STUB_MARKER,
	TRIPLE,
} from "./lib/digest-render-gate-testkit.ts";
import { expectFixtureSupplies } from "./lib/precommit-gate-harness.js";
import { coreCall, HOOK } from "./lib/precommit-gate-testkit.ts";

const VERSION_CHECKER = "scripts/check-digest-version.js";

const armed = (opts: Parameters<typeof fixture>[0]) => fixture(opts);

describe("the pre-commit digest-render gate", () => {
	it("is wired into .husky/pre-commit", () => {
		expect(HOOK).toContain(coreCall("node", CHECKER));
	});

	it("supplies exactly the scripts the gate invokes", () => {
		expectFixtureSupplies(CHECKER, [CHECKER]);
	});

	it("runs after the digest-version gate", () => {
		const lines = HOOK.split("\n");
		const callOf = (checker: string) =>
			lines.findIndex(
				(l) => l.includes(checker) && !l.trimStart().startsWith("#"),
			);
		expect(callOf(VERSION_CHECKER)).toBeGreaterThan(-1);
		expect(callOf(CHECKER)).toBeGreaterThan(callOf(VERSION_CHECKER));
	});

	it("runs the checker for a commit staging the roadmap", () => {
		const { root } = armed({
			checkerExit: 1,
			committed: TRIPLE,
			staged: { [ROADMAP]: "html edited\n" },
		});

		const { code, output } = runGate(root);
		expect(code).not.toBe(0);
		expect(output).toContain(STUB_MARKER);
	});

	it("runs the checker for a commit staging the digest", () => {
		const { root } = armed({
			checkerExit: 1,
			committed: TRIPLE,
			staged: { [DIGEST]: "digest edited by hand\n" },
		});

		const { code, output } = runGate(root);
		expect(code).not.toBe(0);
		expect(output).toContain(STUB_MARKER);
	});

	it("runs the checker for a commit staging the generator alone", () => {
		const { root } = armed({
			checkerExit: 1,
			committed: TRIPLE,
			staged: { [GEN]: "generator edited\n" },
		});

		const { code, output } = runGate(root);
		expect(code).not.toBe(0);
		expect(output).toContain(STUB_MARKER);
	});

	it("carries the regeneration command in the refusal", () => {
		const { root } = armed({
			checkerExit: 1,
			committed: TRIPLE,
			staged: { [DIGEST]: "digest edited by hand\n" },
		});

		expect(runGate(root).output).toContain("--out docs/roadmap-digest.md");
	});

	it("says nothing when the checker passes", () => {
		const { root } = armed({
			checkerExit: 0,
			committed: TRIPLE,
			staged: { [ROADMAP]: "html edited\n" },
		});

		const { code, output } = runGate(root);
		expect(code).toBe(0);
		expect(output).not.toContain(STUB_MARKER);
	});

	it("fails the commit with 2 when the checker reports BROKEN", () => {
		const { root } = armed({
			checkerExit: 2,
			committed: TRIPLE,
			staged: { [DIGEST]: "x\n" },
		});

		const { code, output } = runGate(root);
		expect(code).toBe(2);
		expect(output).toContain(STUB_MARKER);
	});

	it("does not run the checker for a commit touching none of the three", () => {
		const { root } = armed({
			checkerExit: 1,
			committed: TRIPLE,
			staged: { "app/page.tsx": "x\n" },
		});

		const { code, output } = runGate(root);
		expect(code).toBe(0);
		expect(output).not.toContain(STUB_MARKER);
	});

	it("does not fire on a path that only resembles one of the three", () => {
		const { root } = armed({
			checkerExit: 1,
			committed: TRIPLE,
			staged: {
				[`vendor/${ROADMAP}`]: "x\n",
				[`${DIGEST}.bak`]: "x\n",
				[`${GEN}.orig`]: "x\n",
			},
		});

		expect(runGate(root).code).toBe(0);
	});

	it("judges the staged bytes, not the ones in the working tree", () => {
		const { root } = armed({
			checkerExit: 1,
			committed: TRIPLE,
			staged: { [DIGEST]: "INDEX-DIGEST\n" },
			dirty: { [DIGEST]: "NEIGHBOUR-HALF-WRITTEN\n" },
		});

		const { output } = runGate(root);
		expect(output).toContain("ARG INDEX-DIGEST");
		expect(output).not.toContain("NEIGHBOUR");
	});

	it("renders through the index's generator, not the working tree's", () => {
		const { root } = armed({
			checkerExit: 1,
			committed: TRIPLE,
			staged: { [DIGEST]: "x\n" },
			dirty: { [GEN]: "NEIGHBOUR-HALF-WRITTEN\n" },
		});

		const { output } = runGate(root);
		expect(output).toContain("ARG generator committed");
		expect(output).not.toContain("NEIGHBOUR");
	});

	it("skips, without failing, when a path is not in the index", () => {
		const { root } = armed({
			checkerExit: 1,
			committed: { [ROADMAP]: "html\n", [DIGEST]: "digest\n" },
			staged: { [DIGEST]: "x\n" },
		});

		const { code, output } = runGate(root);
		expect(code).toBe(0);
		expect(output).toContain("skipped the digest-render check");
		expect(output).toContain(GEN);
		expect(output).not.toContain(STUB_MARKER);
	});
});
