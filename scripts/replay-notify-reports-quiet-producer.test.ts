// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { runRecordFile } from "./lib/notify-report-testkit.ts";
import {
	deadRun,
	liveRun,
	read,
	report,
	SILENT_AGE_FLOOR_MS,
} from "./lib/replay-notify-reports-testkit.ts";

describe("a producer that has gone quiet", () => {
	it("names one that has not finished a run for three starts", () => {
		report("issue-labels", "WARN: 4 label fault(s)\n", {
			agoMs: SILENT_AGE_FLOOR_MS + 1000,
		});

		expect(read("--notify").out).toContain("WARN: 4 label fault(s)");
		expect(read("--notify").out).toBe("");
		expect(read("--notify").out).toBe("");

		const { out } = read("--notify");
		expect(out).toContain("issue-labels has not finished a run for 3");
		expect(out).toContain("producer fault(s)");
	});

	it("says nothing of one that keeps finishing runs", () => {
		for (let i = 0; i < 4; i += 1) {
			report("issue-labels", `WARN: ${i} label fault(s)\n`);
			expect(read("--notify").out).not.toContain("has not finished a run");
		}
	});

	describe("the age floor (mantahostels#2327)", () => {
		it("does not name a producer wedged from start count alone, while its report is still inside a normal run", () => {
			report("check-cleared-trackers", "WARN: stuck\n", { agoMs: 72_000 });
			for (let i = 0; i < 6; i += 1)
				expect(read("--notify").out).not.toContain("has not finished a run");
		});

		it("still names one once its own measured run time has passed, even at a fraction of the fallback floor", () => {
			report("ci-status", "FAIL: red\n", { agoMs: 21_000, durationMs: 10_000 });
			read("--notify");
			read("--notify");
			read("--notify");
			const { out } = read("--notify");
			expect(out).toContain("ci-status has not finished a run for 3");
		});

		it("does not name that same fast producer wedged while still inside its own margin", () => {
			report("ci-status", "FAIL: red\n", { agoMs: 15_000, durationMs: 10_000 });
			for (let i = 0; i < 4; i += 1)
				expect(read("--notify").out).not.toContain("has not finished a run");
		});

		it("does not trust an implausibly fast durationMs, falling back to the fallback floor", () => {
			report("check-cleared-trackers", "WARN: stuck\n", {
				agoMs: 72_000,
				durationMs: 200,
			});
			for (let i = 0; i < 6; i += 1)
				expect(read("--notify").out).not.toContain("has not finished a run");
		});

		it("still fires once age clears the fallback floor, for that same fast-fluke reading", () => {
			report("check-cleared-trackers", "WARN: stuck\n", {
				agoMs: SILENT_AGE_FLOOR_MS + 1000,
				durationMs: 200,
			});
			read("--notify");
			read("--notify");
			read("--notify");
			const { out } = read("--notify");
			expect(out).toContain(
				"check-cleared-trackers has not finished a run for 3",
			);
		});

		it("does not name a producer wedged while it has a live open run", () => {
			report("check-cleared-trackers", "WARN: stuck\n", {
				agoMs: SILENT_AGE_FLOOR_MS + 1000,
			});
			liveRun("check-cleared-trackers");
			for (let i = 0; i < 6; i += 1)
				expect(read("--notify").out).not.toContain("has not finished a run");
		});

		it("names it once that open run is gone and the last report is still old enough", () => {
			report("check-cleared-trackers", "WARN: stuck\n", {
				agoMs: SILENT_AGE_FLOOR_MS + 1000,
			});
			liveRun("check-cleared-trackers");
			read("--notify");
			fs.rmSync(runRecordFile("check-cleared-trackers"), { force: true });
			read("--notify");
			read("--notify");
			const { out } = read("--notify");
			expect(out).toContain(
				"check-cleared-trackers has not finished a run for 3",
			);
		});

		it("still names a producer wedged despite a dead run record", () => {
			report("check-cleared-trackers", "WARN: stuck\n", {
				agoMs: SILENT_AGE_FLOOR_MS + 1000,
			});
			deadRun("check-cleared-trackers");
			read("--notify");
			read("--notify");
			read("--notify");
			const { out } = read("--notify");
			expect(out).toContain(
				"check-cleared-trackers has not finished a run for 3",
			);
		});
	});
});
