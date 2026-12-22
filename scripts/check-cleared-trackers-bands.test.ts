// @vitest-environment node

import { describe, expect, it } from "vitest";
import { TITLE as BAND_TITLE, TOP_TITLE } from "./check-band-drift.js";
import {
	BAND_BASELINE,
	MIN_BAND_SAMPLE,
	MIN_TOP_SAMPLE,
	TOP_BASELINE,
} from "./lib/band-baseline.js";
import {
	BAND_ISSUE,
	fixture,
	installSweepRepo,
	run,
	TOP_ISSUE,
	writeBandCorpus,
	writeTopCorpus,
} from "./lib/cleared-trackers-testkit.ts";

installSweepRepo();

describe("check-cleared-trackers", () => {
	it("reports the band-drift tracker cleared once the overlap share recovers", () => {
		fixture();
		const n = MIN_BAND_SAMPLE + 20;
		writeBandCorpus(n, Math.ceil(n * BAND_BASELINE.overlapShare));
		const r = run([BAND_ISSUE]);
		expect(r.out).toContain("CLEARED TRACKER (");
		expect(r.out).toContain(BAND_TITLE);
	});

	it("does not report the band-drift tracker cleared while bands stay narrow", () => {
		fixture();
		writeBandCorpus(MIN_BAND_SAMPLE + 20, 0);
		const r = run([BAND_ISSUE]);
		expect(r.out).not.toContain("CLEARED TRACKER (");
		expect(r.out).toContain("every condition still standing");
	});

	it("reports the band-drift tracker unreadable, never cleared, on too small a sample", () => {
		fixture();
		const n = MIN_BAND_SAMPLE - 1;
		writeBandCorpus(n, n);
		const r = run([BAND_ISSUE]);
		expect(r.out).toContain("UNREADABLE CONDITION (");
		expect(r.out).not.toContain("CLEARED TRACKER (");
	});

	it("reports the top-figure tracker cleared once the share at 70 falls back", () => {
		fixture();
		const n = MIN_TOP_SAMPLE + 20;
		writeTopCorpus(
			n,
			Math.floor((n * TOP_BASELINE.atLine) / TOP_BASELINE.passingTops),
		);
		const r = run([TOP_ISSUE]);
		expect(r.out).toContain("CLEARED TRACKER (");
		expect(r.out).toContain(TOP_TITLE);
	});

	it("does not report the top-figure tracker cleared while tops bunch at 70", () => {
		fixture();
		const n = MIN_TOP_SAMPLE + 20;
		writeTopCorpus(n, n);
		const r = run([TOP_ISSUE]);
		expect(r.out).not.toContain("CLEARED TRACKER (");
		expect(r.out).toContain("every condition still standing");
	});

	it("reports the top-figure tracker unreadable, never cleared, on too small a sample", () => {
		fixture();
		writeTopCorpus(MIN_TOP_SAMPLE - 1, 0);
		const r = run([TOP_ISSUE]);
		expect(r.out).toContain("UNREADABLE CONDITION (");
		expect(r.out).not.toContain("CLEARED TRACKER (");
	});
});
