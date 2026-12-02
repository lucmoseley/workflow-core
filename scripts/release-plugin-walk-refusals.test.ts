// @vitest-environment node
// full-sweep-only: #6300

import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	buildAdopter,
	releaseRepoFixture,
} from "./lib/release-walk-testkit.ts";

const repo = releaseRepoFixture();
afterEach(() => repo.tearDown());

describe("a release's dry-run walk refuses the cut", () => {
	it("where the render's own modules fail though the checkout's pass, even under WFC_SCRIPT_ROOT, quoting the walk's stderr; release-plugin-walk.test.ts holds the passing pair (#6300)", () => {
		const tmp = repo.setUp({ engines: null });
		const r = repo.dryRunAdopter(buildAdopter(tmp, "v1.0.0"), {
			WFC_SCRIPT_ROOT: path.resolve(__dirname, ".."),
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(
			/dry-run adopter walk failed \(exit 1\): [\s\S]*engines\.node is undefined/,
		);
		expect(repo.git("tag", "--list", "v2.0.0")).toBe("");
	});

	it("where a note's Verify fails against the adopter copy, quoting the Verify output (#296)", () => {
		const tmp = repo.setUp({
			verify: () =>
				"test -f package.json || { echo no package.json here; exit 1; }",
		});
		const r = repo.dryRunAdopter(buildAdopter(tmp, "v1.0.0"));
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/dry-run adopter walk failed/);
		expect(r.stderr).toMatch(/v2\.0\.0 Verify failed.*\nno package\.json here/);
		expect(repo.git("tag", "--list", "v2.0.0")).toBe("");
	});
});
