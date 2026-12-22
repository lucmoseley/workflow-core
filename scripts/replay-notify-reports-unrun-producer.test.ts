// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { base, DEFAULT_STALE_MS } from "./lib/notify-report.js";
import { reportFile } from "./lib/notify-report-testkit.ts";
import {
	DEFAULT_ROSTER,
	deadRun,
	liveRun,
	read,
	report,
	SCRIPT,
	SILENT_AGE_FLOOR_MS,
	wireRoster,
} from "./lib/replay-notify-reports-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

const wireSyncHook = (checker: string) => {
	const settingsDir = path.join(
		process.env.CLAUDE_PROJECT_DIR as string,
		".claude",
	);
	fs.mkdirSync(settingsDir, { recursive: true });
	fs.writeFileSync(
		path.join(settingsDir, "settings.json"),
		JSON.stringify({
			hooks: {
				SessionStart: [
					{
						hooks: [
							{
								type: "command",
								command: `node "$CLAUDE_PROJECT_DIR"/scripts/${checker}.js --notify`,
								timeout: 15,
							},
						],
					},
				],
			},
		}),
	);
};

const wireExecRoster = (checker: string) => {
	const settingsDir = path.join(
		process.env.CLAUDE_PROJECT_DIR as string,
		".claude",
	);
	fs.mkdirSync(settingsDir, { recursive: true });
	fs.writeFileSync(
		path.join(settingsDir, "settings.json"),
		JSON.stringify({
			hooks: {
				SessionStart: [
					{
						hooks: [
							{
								type: "command",
								command: "node",
								args: [
									"WFC_NOTIFY_PERSIST=1",
									`scripts/${checker}.js`,
									"--notify",
								],
								timeout: 15,
								async: true,
							},
						],
					},
				],
			},
		}),
	);
};

const shownFile = (checker: string) =>
	path.join(base(), `${checker.replace(/[^A-Za-z0-9_-]/g, "-")}.shown.json`);

const backdateShown = (checker: string, start: number, agoMs: number) =>
	fs.writeFileSync(
		shownFile(checker),
		JSON.stringify({
			at: new Date(Date.now() - agoMs).toISOString(),
			start,
			digest: "",
		}),
	);

describe("a producer wired but never run", () => {
	it("names a roster member that has never written a report or an open run", () => {
		wireRoster(["check-ghost-jobs"]);

		expect(read("--notify").out).toBe("");
		backdateShown("ghost-jobs", 1, SILENT_AGE_FLOOR_MS + 1000);
		expect(read("--notify").out).toBe("");
		expect(read("--notify").out).toBe("");

		const { out } = read("--notify");
		expect(out).toContain("ghost-jobs is wired at SessionStart");
		expect(out).toContain("never written a report or an open run");
		expect(out).toContain("producer fault(s)");
	});

	it("does not name a roster member NEVER-RAN from start count alone, inside the age floor", () => {
		wireRoster(["check-ghost-jobs"]);
		for (let i = 0; i < 6; i += 1)
			expect(read("--notify").out).not.toContain(
				"never written a report or an open run",
			);
	});

	it("says nothing about a roster member with an open run", () => {
		wireRoster(["check-ghost-jobs"]);
		liveRun("ghost-jobs");

		for (let i = 0; i < 4; i += 1) expect(read("--notify").out).toBe("");
	});

	it("says nothing once the producer has finally reported", () => {
		wireRoster(["check-ghost-jobs"]);
		read("--notify");
		read("--notify");
		expect(read("--notify").out).toBe("");

		report("ghost-jobs", "WARN: 2 ghost job(s)\n");
		const { out } = read("--notify");
		expect(out).not.toContain("never written a report");
		expect(out).toContain("WARN: 2 ghost job(s)");
	});

	it("stays silent past the bound once it starts reporting", () => {
		wireRoster(["check-ghost-jobs"]);
		expect(read("--notify").out).toBe("");
		backdateShown("ghost-jobs", 1, SILENT_AGE_FLOOR_MS + 1000);
		expect(read("--notify").out).toBe("");
		expect(read("--notify").out).toBe("");
		const { out } = read("--notify");
		expect(out).toContain("never written a report or an open run");

		report("ghost-jobs", "WARN: 2 ghost job(s)\n");
		for (let i = 0; i < 4; i += 1)
			expect(read("--notify").out).not.toContain("never written a report");
	});

	it("says nothing where .claude/settings.json is absent", () => {
		const settings = path.join(
			process.env.CLAUDE_PROJECT_DIR as string,
			".claude",
			"settings.json",
		);
		fs.rmSync(settings);
		for (let i = 0; i < 4; i += 1) {
			const r = runInProcess(SCRIPT, ["--notify"], {
				env: { ...process.env },
				cwd: path.resolve(__dirname, ".."),
			});
			expect(r.stdout).toBe("");
			expect(r.stderr).toBe("");
		}
	});

	it("says nothing where .claude/settings.json will not parse", () => {
		const settingsDir = path.join(
			process.env.CLAUDE_PROJECT_DIR as string,
			".claude",
		);
		fs.mkdirSync(settingsDir, { recursive: true });
		fs.writeFileSync(path.join(settingsDir, "settings.json"), "{ half-writ");
		for (let i = 0; i < 4; i += 1) expect(read("--notify").out).toBe("");
	});

	it("uses check-cleared-trackers's own name, which keeps its check- prefix", () => {
		wireRoster(["check-cleared-trackers"]);
		expect(read("--notify").out).toBe("");
		backdateShown("check-cleared-trackers", 1, SILENT_AGE_FLOOR_MS + 1000);
		expect(read("--notify").out).toBe("");
		expect(read("--notify").out).toBe("");

		const { out } = read("--notify");
		expect(out).toContain("check-cleared-trackers is wired at SessionStart");
	});

	it("ignores a hook wired with no WFC_NOTIFY_PERSIST=1", () => {
		wireSyncHook("check-ghost-jobs");
		for (let i = 0; i < 4; i += 1) expect(read("--notify").out).toBe("");
	});

	it("names a roster member wired in exec form, its markers split into args", () => {
		wireExecRoster("check-ghost-jobs");
		expect(read("--notify").out).toBe("");
		backdateShown("ghost-jobs", 1, SILENT_AGE_FLOOR_MS + 1000);
		expect(read("--notify").out).toBe("");
		expect(read("--notify").out).toBe("");

		const { out } = read("--notify");
		expect(out).toContain("ghost-jobs is wired at SessionStart");
		expect(out).toContain("never written a report or an open run");
	});

	it("carries it in the --json envelope", () => {
		wireRoster(["check-ghost-jobs"]);
		read("--notify");
		backdateShown("ghost-jobs", 1, SILENT_AGE_FLOOR_MS + 1000);
		read("--notify");
		read("--notify");

		const doc = JSON.parse(read("--json").out);
		expect(doc.neverRan.map((r: { checker: string }) => r.checker)).toEqual([
			"ghost-jobs",
		]);
	});
});

describe("a producer the repo's hooks no longer wire", () => {
	const unwire = () =>
		wireRoster(DEFAULT_ROSTER.filter((s) => s !== "check-ghost-jobs"));

	it("is never named wedged, however many starts pass", () => {
		unwire();
		report("ghost-jobs", "WARN: 2 ghost job(s)\n", {
			agoMs: SILENT_AGE_FLOOR_MS + 1000,
		});
		for (let i = 0; i < 6; i += 1)
			expect(read("--notify").out).not.toContain("has not finished a run");
	});

	it("still names a wedged producer that is wired", () => {
		unwire();
		report("issue-labels", "WARN: 4 label fault(s)\n", {
			agoMs: SILENT_AGE_FLOOR_MS + 1000,
		});
		read("--notify");
		read("--notify");
		read("--notify");
		expect(read("--notify").out).toContain(
			"issue-labels has not finished a run for 3",
		);
	});

	it("still replays its last report once, while that report is fresh", () => {
		unwire();
		report("ghost-jobs", "WARN: 2 ghost job(s)\n");
		expect(read("--notify").out).toContain("WARN: 2 ghost job(s)");
		expect(read("--notify").out).toBe("");
	});

	it("is not counted among the reports dropped as stale", () => {
		unwire();
		report("ghost-jobs", "WARN: 2 ghost job(s)\n", {
			agoMs: DEFAULT_STALE_MS + 60_000,
		});
		expect(read("--notify").out).not.toContain("dropped as stale");
	});

	it("is not named cut off mid-run by a run record left behind", () => {
		unwire();
		deadRun("ghost-jobs", "2026-08-31T09:00:00.000Z");
		expect(read("--notify").out).not.toContain("was cut off mid-run");
	});

	it("is not named UNREADABLE for a report file that will not parse", () => {
		unwire();
		fs.writeFileSync(reportFile("ghost-jobs"), "{ half-writ");
		expect(read("--notify").out).not.toContain("will not parse");
	});

	it("is named on a hand run, and carried in the --json envelope", () => {
		unwire();
		report("ghost-jobs", "WARN: 2 ghost job(s)\n");

		expect(read().out).toContain(
			"do not wire as a persisting SessionStart producer: ghost-jobs",
		);

		const doc = JSON.parse(read("--json").out);
		expect(doc.unwired).toEqual(["ghost-jobs"]);
	});

	it("never names a repo-checks report", () => {
		unwire();
		report("repo-checks.o.r", "REPO-CHECKS (1) — drift gained\n");
		const { out } = read("--json");
		expect(JSON.parse(out).unwired).toEqual([]);
	});

	it("is counted from a leftover run record alone, with no report at all", () => {
		unwire();
		deadRun("ghost-jobs", "2026-08-31T09:00:00.000Z");
		expect(JSON.parse(read("--json").out).unwired).toEqual(["ghost-jobs"]);
	});
});

describe("a roster that cannot be read at all", () => {
	const breakSettings = () =>
		fs.writeFileSync(
			path.join(
				process.env.CLAUDE_PROJECT_DIR as string,
				".claude",
				"settings.json",
			),
			"{ half-writ",
		);

	it("still names a wedged producer, rather than going quiet", () => {
		breakSettings();
		report("issue-labels", "WARN: 4 label fault(s)\n", {
			agoMs: SILENT_AGE_FLOOR_MS + 1000,
		});
		read("--notify");
		read("--notify");
		read("--notify");
		expect(read("--notify").out).toContain(
			"issue-labels has not finished a run for 3",
		);
	});

	it("still names a producer cut off mid-run", () => {
		breakSettings();
		deadRun("ghost-jobs", "2026-08-31T09:00:00.000Z");
		expect(read("--notify").out).toContain("ghost-jobs was cut off mid-run");
	});

	it("calls nothing unwired, having no roster to say so against", () => {
		breakSettings();
		report("ghost-jobs", "WARN: 2 ghost job(s)\n");
		expect(JSON.parse(read("--json").out).unwired).toEqual([]);
	});
});
