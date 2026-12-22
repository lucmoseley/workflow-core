// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	fixture,
	installSweepRepo,
	ROADMAP_ISSUE,
	run,
	writeRoadmap,
} from "./lib/cleared-trackers-testkit.ts";
import { TITLE as ROADMAP_TITLE } from "./report-roadmap-ceilings.js";

installSweepRepo();

describe("check-cleared-trackers", () => {
	it("reports the roadmap-ceilings tracker cleared once every card is under ceiling", () => {
		fixture();
		writeRoadmap([{ id: "fine" }]);
		const r = run([ROADMAP_ISSUE]);
		expect(r.out).toContain("CLEARED TRACKER (");
		expect(r.out).toContain(ROADMAP_TITLE);
	});

	it("does not report the roadmap-ceilings tracker cleared while a card is over ceiling", () => {
		fixture();
		writeRoadmap([{ id: "over", b: new Array(260).fill("w").join(" ") }]);
		const r = run([ROADMAP_ISSUE]);
		expect(r.out).not.toContain("CLEARED TRACKER (");
	});

	it("reports the roadmap-ceilings tracker cleared when every over-ceiling row is capOk-exempt", () => {
		fixture();
		writeRoadmap([
			{ id: "over", b: new Array(260).fill("w").join(" "), capOk: { b: 3368 } },
		]);
		const r = run([ROADMAP_ISSUE]);
		expect(r.out).toContain("CLEARED TRACKER (");
		expect(r.out).toContain(ROADMAP_TITLE);
	});

	it("reports the roadmap-ceilings tracker unreadable when the roadmap is missing", () => {
		fixture();
		const r = run([ROADMAP_ISSUE]);
		expect(r.out).toContain("UNREADABLE CONDITION (");
		expect(r.out).not.toContain("CLEARED TRACKER (");
	});
});
