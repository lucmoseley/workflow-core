// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	CYCLE_ISSUE,
	fixture,
	installSweepRepo,
	MANUAL_ISSUE,
	MAP_ISSUE,
	RETRO_ISSUE,
	run,
	writeRetro,
} from "./lib/cleared-trackers-testkit.ts";
import { TITLE as RETRO_TITLE } from "./report-retro-due.js";

installSweepRepo();

describe("check-cleared-trackers", () => {
	it("reads the cycle log at the host's declared cycleLogPath (#438)", () => {
		fixture({
			cycleEnd: "2026-11-29",
			cycleLogPath: "docs/machinery/cycle-log.md",
		});
		const r = run([CYCLE_ISSUE]);
		expect(r.status).toBe(0);
		expect(r.out).toContain("cycle 1 runs to 2026-11-29");
		expect(r.out).not.toContain("UNREADABLE CONDITION (");
	});

	it("does not read a doc map with no §B heading as under budget", () => {
		fixture({ noSectionB: true });
		const r = run([MAP_ISSUE]);
		expect(r.out).toContain("UNREADABLE CONDITION (");
		expect(r.out).not.toContain("CLEARED TRACKER (");
	});

	it("reports the weekly-retro tracker cleared once a weekly run is recorded inside 7 days", () => {
		fixture();
		writeRetro("2026-08-25");
		const r = run([RETRO_ISSUE]);
		expect(r.out).toContain("CLEARED TRACKER (");
		expect(r.out).toContain(RETRO_TITLE);
	});

	it("does not report the weekly-retro tracker cleared while the last weekly run is 7 days old", () => {
		fixture();
		writeRetro("2026-08-21");
		const r = run([RETRO_ISSUE]);
		expect(r.out).not.toContain("CLEARED TRACKER (");
		expect(r.out).not.toContain("UNREADABLE CONDITION (");
	});

	it("reads the manual tracker off the freshness checker's exit code", () => {
		fixture({ freshnessExit: 0 });
		expect(run([MANUAL_ISSUE]).out).toContain("CLEARED TRACKER (");

		fixture({ freshnessExit: 1 });
		expect(run([MANUAL_ISSUE]).out).not.toContain("CLEARED TRACKER (");

		fixture({ freshnessExit: 2 });
		const broken = run([MANUAL_ISSUE]);
		expect(broken.out).toContain("UNREADABLE CONDITION (");
		expect(broken.out).not.toContain("CLEARED TRACKER (");
	});
});
