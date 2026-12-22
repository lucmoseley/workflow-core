// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	buildSweepFixture,
	fixture,
	ghCalls,
	installSweepRepo,
	run,
} from "./lib/cleared-trackers-testkit.ts";
import {
	LABEL as REDSUITE_LABEL,
	TITLE as REDSUITE_TITLE,
} from "./report-red-suite.js";

installSweepRepo();

const REDSUITE_ISSUE = {
	number: 2299,
	title: REDSUITE_TITLE,
	label: REDSUITE_LABEL,
};

describe("check-cleared-trackers", () => {
	it("reports a red suite with no open ci-red issue as CONDITION-UNFILED (mantahostels#2297)", () => {
		fixture();
		const r = run([], [], buildSweepFixture("failure"));
		expect(r.out).toContain("CONDITION UNFILED (1)");
		expect(r.out).toContain(REDSUITE_TITLE);
		expect(r.out).toContain("No open issue tracks it");
		expect(r.out).toContain(
			"File it by hand — node scripts/report-red-suite.js",
		);
		expect(r.status).not.toBe(0);
		const calls = ghCalls();
		expect(calls.filter((c) => c.startsWith("api repos/"))).toHaveLength(21);
		expect(calls.filter((c) => c.includes("/actions/workflows/"))).toHaveLength(
			1,
		);
		expect(calls).toHaveLength(22);
	});

	it("says nothing about a green suite with no ci-red issue open (mantahostels#2297)", () => {
		fixture();
		const r = run([], [], buildSweepFixture("success"));
		expect(r.out).not.toContain("CONDITION UNFILED (");
	});

	it("uses the expensive condition, never the cheap unfiled probe, once the issue is open (mantahostels#2297)", () => {
		fixture();
		const r = run([REDSUITE_ISSUE]);
		expect(r.out).not.toContain("CONDITION UNFILED (");
		expect(r.out).toContain("UNREADABLE CONDITION (");
	});

	it("fails open to silence when the red-suite probe itself is unreadable (mantahostels#2297)", () => {
		fixture();
		const r = run([]);
		expect(r.out).not.toContain("CONDITION UNFILED (");
		expect(r.out).not.toContain(REDSUITE_TITLE);
	});
});
