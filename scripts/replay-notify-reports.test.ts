// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildStartEnv,
	writeJobRecord,
} from "./lib/background-start-testkit.ts";
import { readStamp, recordDelivery } from "./lib/delivery-stamp.js";
import { DEFAULT_STALE_MS, readReport } from "./lib/notify-report.js";
import { reportFile } from "./lib/notify-report-testkit.ts";
import {
	deadRun,
	dir,
	liveRun,
	read,
	readIn,
	report,
	SCRIPT,
	wireRoster,
} from "./lib/replay-notify-reports-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

const REAPER = "reap-finished-sessions";

const readAtCompaction = () =>
	runInProcess(SCRIPT, ["--notify"], {
		env: { ...process.env, ...buildStartEnv() },
		cwd: path.resolve(__dirname, ".."),
		stdin: JSON.stringify({ source: "compact" }),
	});

describe("injecting what the producers persisted", () => {
	it("prints each report with its age, and exits 0", () => {
		report("ghost-jobs", "WARN: 2 ghost job(s)\nrun A\n");
		report("hook-liveness", "FAIL: a wired hook is dead\n", {
			agoMs: 4 * 60 * 1000,
		});

		const { out } = read("--notify");
		expect(out).toContain("WARN: 2 ghost job(s)");
		expect(out).toContain("run A");
		expect(out).toContain("FAIL: a wired hook is dead");
		expect(out).toMatch(/ghost-jobs — \d+s ago/);
		expect(out).toMatch(/hook-liveness — 4 min ago/);
	});

	it("says nothing at all when no producer has written", () => {
		const { out } = read("--notify");
		expect(out).toBe("");
	});

	it("injects nothing for a report whose text is empty", () => {
		report("ci-status", "", { outcome: "OK" });
		const { out } = read("--notify");
		expect(out).toBe("");
	});

	it("does not count an old empty report as one dropped for staleness", () => {
		report("ci-status", "", {
			outcome: "OK",
			agoMs: DEFAULT_STALE_MS + 60_000,
		});
		expect(read("--notify").out).toBe("");
	});

	it("survives a corrupt report beside good ones, and names it", () => {
		report("ghost-jobs", "WARN: 2 ghost job(s)\n");
		fs.writeFileSync(reportFile("ci-status"), "{ half-writ");

		const { out } = read("--notify");
		expect(out).toContain("WARN: 2 ghost job(s)");
		expect(out).toContain("ci-status");
		expect(out).toContain("will not parse");
	});
});

describe("showing a report once", () => {
	it("suppresses a report already shown at an earlier start", () => {
		report("ghost-jobs", "WARN: 2 ghost job(s)\n");

		expect(read("--notify").out).toContain("WARN: 2 ghost job(s)");
		expect(read("--notify").out).toBe("");
	});

	it("suppresses an identical report from a later run of the producer", () => {
		report("ghost-jobs", "WARN: 2 ghost job(s)\n");
		expect(read("--notify").out).toContain("WARN: 2 ghost job(s)");

		report("ghost-jobs", "WARN: 2 ghost job(s)\n");
		expect(read("--notify").out).toBe("");
	});

	it("shows it again once the producer writes a different one", () => {
		report("ghost-jobs", "WARN: 2 ghost job(s)\n");
		read("--notify");
		report("ghost-jobs", "WARN: 3 ghost job(s)\n");

		expect(read("--notify").out).toContain("WARN: 3 ghost job(s)");
	});

	it("suppresses a report whose delivery stamp is already recorded", () => {
		report("ghost-jobs", "WARN: 2 ghost job(s)\n", { stamp: "a,b" });
		recordDelivery("ghost-jobs", "a,b");

		expect(read("--notify").out).toBe("");
	});

	it("records the stamp itself once it has shown the report", () => {
		report("ghost-jobs", "WARN: 2 ghost job(s)\n", { stamp: "a,b" });
		expect(readStamp("ghost-jobs")).toBeNull();

		expect(read("--notify").out).toContain("WARN: 2 ghost job(s)");
		expect(readStamp("ghost-jobs")).toBe("a,b");
	});

	it("a hand run shows everything and consumes nothing", () => {
		report("ghost-jobs", "WARN: 2 ghost job(s)\n", { stamp: "a,b" });

		expect(read().out).toContain("WARN: 2 ghost job(s)");
		expect(readStamp("ghost-jobs")).toBeNull();
		expect(read().out).toContain("WARN: 2 ghost job(s)");
		expect(read("--notify").out).toContain("WARN: 2 ghost job(s)");
	});

	describe("a report carrying several stamps", () => {
		it("suppresses a report only once EVERY one of its stamps is recorded", () => {
			report("hook-liveness", "FAIL: 2 hook(s) failing\n", {
				stamps: {
					"hook-liveness-census": "s1",
					"hook-liveness-manifest": "s2",
				},
			});
			recordDelivery("hook-liveness-census", "s1");
			expect(read("--notify").out).toContain("FAIL: 2 hook(s) failing");

			recordDelivery("hook-liveness-manifest", "s2");
			report(
				"hook-liveness",
				"FAIL: 2 hook(s) failing, differently narrated\n",
				{
					stamps: {
						"hook-liveness-census": "s1",
						"hook-liveness-manifest": "s2",
					},
				},
			);
			expect(read("--notify").out).toBe("");
		});

		it("records every stamp in the map once it has shown the report", () => {
			report("hook-liveness", "FAIL: 2 hook(s) failing\n", {
				stamps: {
					"hook-liveness-census": "s1",
					"hook-liveness-manifest": "s2",
				},
			});
			expect(readStamp("hook-liveness-census")).toBeNull();
			expect(readStamp("hook-liveness-manifest")).toBeNull();

			expect(read("--notify").out).toContain("FAIL: 2 hook(s) failing");
			expect(readStamp("hook-liveness-census")).toBe("s1");
			expect(readStamp("hook-liveness-manifest")).toBe("s2");
		});

		it("merges the single `stamp` field with the `stamps` map into one gate", () => {
			report("guard-errors", "FAIL: 1 guard fail-open(s)\nINERT: platform\n", {
				stamp: "log-sig",
				stamps: { "guard-errors-inert": "inert-sig" },
			});
			recordDelivery("guard-errors", "log-sig");
			expect(read("--notify").out).toContain("FAIL: 1 guard fail-open(s)");

			report(
				"guard-errors",
				"FAIL: 1 guard fail-open(s)\nINERT: platform, renarrated\n",
				{
					stamp: "log-sig",
					stamps: { "guard-errors-inert": "inert-sig" },
				},
			);
			expect(read("--notify").out).toBe("");
			expect(readStamp("guard-errors")).toBe("log-sig");
			expect(readStamp("guard-errors-inert")).toBe("inert-sig");
		});

		it("shows an unstamped report every time its text changes", () => {
			report("hook-liveness", "FAIL: the library is unreadable\n");
			expect(read("--notify").out).toContain("FAIL: the library is unreadable");

			report("hook-liveness", "FAIL: the library is unreadable, again\n");
			expect(read("--notify").out).toContain(
				"FAIL: the library is unreadable, again",
			);
		});
	});
});

describe("a report too old to be true", () => {
	it("drops a stale report rather than showing it as current", () => {
		report("ci-status", "FAIL: the suite is red\n", {
			agoMs: DEFAULT_STALE_MS + 60_000,
		});

		const { out } = read("--notify");
		expect(out).not.toContain("the suite is red");
		expect(out).toContain("dropped as stale");
		expect(out).toContain("ci-status");
	});

	it("shows one just inside the bound", () => {
		report("ci-status", "FAIL: the suite is red\n", {
			agoMs: DEFAULT_STALE_MS - 60_000,
		});
		expect(read("--notify").out).toContain("the suite is red");
	});

	describe("a report carrying its own maximum age", () => {
		const hourMs = 3_600_000;
		const weekMs = 7 * 24 * hourMs;

		it("is shown at 5 hours old", () => {
			report("weekly-reading", "WEEKLY (1) — drift gained\n", {
				agoMs: 5 * hourMs,
				maxAgeMs: weekMs,
			});
			const { out } = read("--notify");
			expect(out).toContain("drift gained");
		});

		it("is dropped as stale at 8 days old", () => {
			report("weekly-reading", "WEEKLY (1) — drift gained\n", {
				agoMs: 8 * 24 * hourMs,
				maxAgeMs: weekMs,
			});
			const { out } = read("--notify");
			expect(out).not.toContain("drift gained");
		});

		it("leaves a neighbour without one stale at 4 hours", () => {
			report("weekly-reading", "WEEKLY (1) — drift gained\n", {
				agoMs: 5 * hourMs,
				maxAgeMs: weekMs,
			});
			report("ci-status", "FAIL: the suite is red\n", { agoMs: 5 * hourMs });
			const { out } = read("--notify");
			expect(out).toContain("drift gained");
			expect(out).not.toContain("the suite is red");
		});
	});

	it("a hand run shows it, marked", () => {
		report("ci-status", "FAIL: the suite is red\n", {
			agoMs: DEFAULT_STALE_MS + 60_000,
		});
		const { out } = read();
		expect(out).toContain("the suite is red");
		expect(out).toContain("stale");
	});
});

describe("a producer cut off mid-run", () => {
	it("names an open run record whose process is gone", () => {
		deadRun("ghost-jobs", "2026-08-31T09:00:00.000Z");

		const { out } = read("--notify");
		expect(out).toContain("ghost-jobs was cut off mid-run");
		expect(out).toContain("2026-08-31T09:00:00.000Z");
	});

	it("blames the dead process, and never a timeout", () => {
		deadRun("ghost-jobs", "2026-08-31T09:00:00.000Z");

		const { out } = read("--notify");
		expect(out).toContain("its process is gone");
		expect(out).not.toMatch(
			/time[d\s-]?out|time limit|ceiling|settings\.json|raise/i,
		);
	});

	it("says nothing about a producer still running", () => {
		liveRun("ghost-jobs");
		expect(read("--notify").out).toBe("");
	});

	it("leaves the reaper's cancellation to the reaper", () => {
		deadRun(REAPER, "2026-08-31T09:00:00.000Z");
		expect(read("--notify").out).toBe("");
	});

	it("still carries it in the --json envelope, which nobody double-reports to", () => {
		deadRun(REAPER, "2026-08-31T09:00:00.000Z");
		const doc = JSON.parse(read("--json").out);
		expect(doc.cancelled.map((r: { checker: string }) => r.checker)).toEqual([
			REAPER,
		]);
	});
});

describe("--json", () => {
	it("prints one parseable document and no report text", () => {
		report("ghost-jobs", "WARN: 2 ghost job(s)\n");
		deadRun("ci-status");

		const { out } = read("--json");
		expect(out).not.toContain("WARN: 2 ghost job(s)");
		const doc = JSON.parse(out);
		expect(doc.checker).toBe("replay-notify-reports");
		expect(doc.injected.map((r: { checker: string }) => r.checker)).toEqual([
			"ghost-jobs",
		]);
		expect(doc.cancelled.map((r: { checker: string }) => r.checker)).toEqual([
			"ci-status",
		]);
	});

	it("consumes nothing", () => {
		report("ghost-jobs", "WARN: 2 ghost job(s)\n", { stamp: "a,b" });
		read("--json");
		expect(readStamp("ghost-jobs")).toBeNull();
		expect(read("--notify").out).toContain("WARN: 2 ghost job(s)");
	});
});

describe("a notice for the founder alone (#3707)", () => {
	const idle = () =>
		report("idle-efforts", "IDLE-EFFORTS (1) — o/r: 1 idle\n", {
			stamp: "o/r@2026-10-30",
		});

	it("is shown again the next day with the same text, past an empty report between (#3892)", () => {
		const standing = (stamp: string) =>
			report("idle-efforts", "IDLE-EFFORTS (1) — standing\n", { stamp });
		standing("day-1");
		expect(read("--notify").out).toContain("IDLE-EFFORTS (1)");
		report("idle-efforts", "");
		read("--notify");
		standing("day-1");
		expect(read("--notify").out).not.toContain("IDLE-EFFORTS (1)");
		standing("day-2");
		expect(read("--notify").out).toContain("IDLE-EFFORTS (1)");
		expect(readStamp("idle-efforts")).toBe("day-2");
	});

	it("is neither shown nor stamped at a background job's start", () => {
		idle();
		const { out } = readIn(path.join(dir, "job"), "--notify");
		expect(out).not.toContain("IDLE-EFFORTS (1)");
		expect(readStamp("idle-efforts")).toBeNull();
	});

	it("goes on his screen and in context, another report in context alone (#3776)", () => {
		idle();
		report("ci-status", "CI-STATUS (1) — red\n");
		const r = read("--notify");
		const { systemMessage, hookSpecificOutput } = JSON.parse(r.out);
		expect(systemMessage).toContain("IDLE-EFFORTS (1) — o/r: 1 idle");
		expect(systemMessage).not.toContain("CI-STATUS (1)");
		expect(hookSpecificOutput.hookEventName).toBe("SessionStart");
		expect(hookSpecificOutput.additionalContext).toContain("IDLE-EFFORTS (1)");
		expect(hookSpecificOutput.additionalContext).toContain("CI-STATUS (1)");
	});

	it("is shown and stamped at the next interactive start the same day", () => {
		idle();
		readIn(path.join(dir, "job"), "--notify");
		expect(read("--notify").out).toContain("IDLE-EFFORTS (1)");
		expect(readStamp("idle-efforts")).not.toBeNull();
		expect(read("--notify").out).not.toContain("IDLE-EFFORTS (1)");
	});

	it("is shown and stamped at a job he launched from the agents view (#3772)", () => {
		idle();
		const job = writeJobRecord(path.join(dir, "his"), "claude");
		expect(readIn(job, "--notify").out).toContain("IDLE-EFFORTS (1)");
		expect(readStamp("idle-efforts")).not.toBeNull();
	});

	it("is neither shown nor stamped at a plain `claude --bg` job (#3772)", () => {
		idle();
		const job = writeJobRecord(path.join(dir, "loops"), "bg");
		expect(readIn(job, "--notify").out).not.toContain("IDLE-EFFORTS (1)");
		expect(readStamp("idle-efforts")).toBeNull();
	});

	it("is neither shown nor stamped at a compaction, and waits for the next start (#3772)", () => {
		idle();
		const compaction = readAtCompaction();
		expect(`${compaction.stdout}${compaction.stderr}`).not.toContain(
			"IDLE-EFFORTS (1)",
		);
		expect(readStamp("idle-efforts")).toBeNull();
		expect(read("--notify").out).toContain("IDLE-EFFORTS (1)");
	});

	it("still reaches a compaction where it is no founder notice", () => {
		report("ghost-jobs", "WARN: 2 ghost job(s)\n");
		const compaction = readAtCompaction();
		expect(compaction.stdout).toContain("WARN: 2 ghost job(s)");
	});

	it("still reaches a background job's start where it is no founder notice", () => {
		report("ghost-jobs", "WARN: 2 ghost job(s)\n");
		expect(readIn(path.join(dir, "job"), "--notify").out).toContain(
			"WARN: 2 ghost job(s)",
		);
	});
});

describe("persist mode", () => {
	it("is refused, writing no report of its own, so an inherited variable cannot silence the reader", () => {
		report("ghost-jobs", "WARN: 2 ghost job(s)\n");

		const r = runInProcess(SCRIPT, ["--notify"], {
			env: { ...process.env, WFC_NOTIFY_PERSIST: "1" },
			cwd: path.resolve(__dirname, ".."),
		});
		expect(r.stdout).toContain("WARN: 2 ghost job(s)");
		expect(readReport("replay-notify-reports")).toBeNull();
	});
});

describe("reports a session start holds back", () => {
	const held = () => {
		report(REAPER, "REAPED (1) — a finished session\n");
		report(
			"reconcile-plugin",
			"workflow-core: deferring the v1.2.3 materialise\n",
		);
		report("repo-checks.o.r", "REPO-CHECKS (1) — drift gained\n");
		report("ghost-jobs", "WARN: 2 ghost job(s)\n");
	};

	it("injects none of them at session start, and still injects the rest", () => {
		held();
		const { out } = read("--notify");
		expect(out).not.toContain("REAPED (1)");
		expect(out).not.toContain("deferring the v1.2.3");
		expect(out).not.toContain("drift gained");
		expect(out).toContain("WARN: 2 ghost job(s)");
	});

	it("shows them alone under --status, as a warning", () => {
		held();
		read("--notify");
		const { out } = read("--status");
		expect(out).toContain("REAPED (1)");
		expect(out).toContain("deferring the v1.2.3");
		expect(out).toContain("drift gained");
		expect(out).not.toContain("ghost job(s)");
		expect(out).toMatch(/^WARN: 3 held-back report\(s\)$/m);
	});

	it("never names a stale held report among the drops at session start", () => {
		wireRoster([REAPER]);
		report(REAPER, "REAPED (1) — a finished session\n", {
			agoMs: 5 * 3_600_000,
		});
		expect(read("--notify").out).not.toContain(REAPER);
	});

	it("ends --status on its OK line where none is on disk", () => {
		report("ghost-jobs", "WARN: 2 ghost job(s)\n");
		expect(read("--status").out).toMatch(
			/OK: no held-back report on disk\.\s*$/,
		);
	});

	it("refuses --status beside --notify", () => {
		const { out } = read("--status", "--notify");
		expect(out).toContain("BROKEN: --status is a hand run; drop --notify.");
	});
});
