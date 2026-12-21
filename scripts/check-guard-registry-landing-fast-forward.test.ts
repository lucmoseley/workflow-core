// @vitest-environment node

import { describe, expect, it } from "vitest";
import { pushLine, staleOnTip } from "./lib/guard-registry-landing-testkit.ts";

describe("scripts/landing-registry-gate.js judges a push to a queue ref on main's tree (#4458)", () => {
	it("judges a fast-forward of a queue ref against main's tip, not the ref's own", () => {
		const { root, tip, sha } = staleOnTip();
		const r = pushLine(root, `HEAD ${sha} refs/heads/queue/wt-a ${sha}`);
		expect(r.status, r.stderr).toBe(2);
		expect(r.stderr).toContain(`on main's tree at ${tip},`);
	});
});
