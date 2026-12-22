// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
	buildSweepFixture,
	CYCLE_ISSUE,
	dir,
	fixture,
	ghCalls,
	installSweepRepo,
	MANUAL_ISSUE,
	MAP_ISSUE,
	RAN_MARKER,
	run,
	SCRIPT,
	TODAY,
} from "./lib/cleared-trackers-testkit.ts";
import { stubGhScript } from "./lib/gh-stub.ts";
import { runInProcess } from "./lib/run-in-process.js";

installSweepRepo();

describe("check-cleared-trackers", () => {
	it("reports a tracking issue whose condition has cleared", () => {
		fixture({ cycleEnd: "2026-11-29" });
		const r = run([CYCLE_ISSUE]);
		expect(r.out).toContain("CLEARED TRACKER (");
		expect(r.out).toContain("#1205");
		expect(r.out).toContain("cycle 1 runs to 2026-11-29");
		expect(r.status).toBe(0);
		expect(r.out).toContain("Nothing closes it for you");
		expect(r.out).toContain("**Outstanding:**");
	});

	it("is silent about a tracking issue whose condition still holds", () => {
		fixture({ cycleEnd: "2026-08-01" });
		const r = run([CYCLE_ISSUE]);
		expect(r.out).not.toContain("CLEARED TRACKER (");
		expect(r.out).toContain("every condition still standing");
		expect(r.out).toContain("#1205");
	});

	it("never evaluates a condition whose tracking issue is not open", () => {
		fixture({ cycleEnd: "2026-11-29" });
		const r = run([]);
		expect(r.out).not.toContain("CLEARED TRACKER (");
		expect(r.out).toContain("no tracking issue is open");
	});

	it("reports an unreadable condition as unreadable, never as cleared", () => {
		fixture({ noCycleLog: true });
		const r = run([CYCLE_ISSUE]);
		expect(r.out).toContain("UNREADABLE CONDITION (");
		expect(r.out).not.toContain("CLEARED TRACKER (");
		expect(r.out).toContain("#1205");
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("cleared tracker(s)");
	});

	it("covers several reporters in one run", () => {
		fixture({ cycleEnd: "2026-11-29", mapWords: 10, freshnessExit: 0 });
		const r = run([CYCLE_ISSUE, MANUAL_ISSUE, MAP_ISSUE]);
		for (const n of ["#1205", "#1700", "#1079"]) expect(r.out).toContain(n);
		expect(r.out).toContain("CLEARED TRACKER (3)");
	});

	it("writes nothing to the tracker — it reports, and closes nothing", () => {
		fixture({ cycleEnd: "2026-11-29", mapWords: 10, freshnessExit: 0 });
		const r = run(
			[CYCLE_ISSUE, MANUAL_ISSUE, MAP_ISSUE],
			[],
			buildSweepFixture("success"),
		);
		expect(r.out).toContain("CLEARED TRACKER (3)");
		const calls = ghCalls();
		expect(calls.length).toBeGreaterThanOrEqual(3);
		for (const c of calls)
			expect(
				(c.startsWith("api repos/") && / -X GET(?: |$)/.test(c)) ||
					c.startsWith("issue list ") ||
					c.startsWith("run "),
			).toBe(true);
		for (const list of calls.filter((c) => c.startsWith("issue list ")))
			expect(list).not.toContain("--label");
	});

	it("does not evaluate a condition when no tracking issue is open", () => {
		fixture({ freshnessExit: 0 });
		run([]);
		expect(fs.existsSync(RAN_MARKER())).toBe(false);

		run([MANUAL_ISSUE]);
		expect(fs.existsSync(RAN_MARKER())).toBe(true);
	});

	it("reports the same cleared tracker on every run, having no stamp", () => {
		fixture({ cycleEnd: "2026-11-29" });
		expect(run([CYCLE_ISSUE], ["--notify"]).stdout).toContain("#1205");
		expect(run([CYCLE_ISSUE], ["--notify"]).stdout).toContain("#1205");
	});

	it("skips rather than reports when gh cannot be reached", () => {
		fixture();
		const gh = stubGhScript(dir, "", { failing: true });
		const r = runInProcess(SCRIPT, [], {
			cwd: dir,
			env: { ...process.env, ...gh.env, CYCLE_TODAY: TODAY },
		});
		expect(`${r.stdout}${r.stderr}`).toContain("SKIP");
		expect(r.status).toBe(0);
	});

	it("prints nothing under --notify when there is nothing to say", () => {
		fixture();
		const r = run([MANUAL_ISSUE], ["--notify"]);
		expect(r.stdout.trim()).toBe("");
		expect(r.stderr.trim()).toBe("");
		expect(r.status).toBe(0);
	});

	it("puts a cleared tracker on stdout under --notify, so a session reads it", () => {
		fixture({ cycleEnd: "2026-11-29" });
		const r = run([CYCLE_ISSUE], ["--notify"]);
		expect(r.stdout).toContain("#1205");
		expect(r.status).toBe(0);
	});
});
