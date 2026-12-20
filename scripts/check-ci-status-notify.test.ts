// @vitest-environment node
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
	buildCiRun,
	check,
	SCRIPT,
	sb,
	setRuns,
	stampPath,
} from "./lib/check-ci-status-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { readReport } from "./lib/notify-report.js";

describe("--notify reports each failure once (mantahostels#143)", () => {
	it("stays silent about a failure it has already reported", () => {
		setRuns([buildCiRun({ databaseId: 200, conclusion: "failure" })]);

		expect(check(["--notify"]).stdout).toContain("CI is red");
		expect(check(["--notify"]).stdout.trim()).toBe("");
	});

	it("speaks up again for a failure newer than the one it reported", () => {
		setRuns([buildCiRun({ databaseId: 200, conclusion: "failure" })]);
		expect(check(["--notify"]).stdout).toContain("CI is red");

		setRuns([
			buildCiRun({
				databaseId: 400,
				conclusion: "failure",
				createdAt: "2026-08-04T15:00:00Z",
			}),
		]);
		expect(check(["--notify"]).stdout).toContain("CI is red");
	});

	it("stamps only after the report is out, so a lost report is not suppressed", () => {
		setRuns([buildCiRun({ databaseId: 200, conclusion: "failure" })]);
		expect(fs.existsSync(stampPath())).toBe(false);

		check(["--notify"]);
		expect(fs.readFileSync(stampPath(), "utf8")).toBe("max:200");
	});

	it("writes no stamp when the report itself could not be written", () => {
		setRuns([buildCiRun({ databaseId: 200, conclusion: "failure" })]);
		const full = fs.openSync("/dev/full", "w");

		const r = keptSpawn("fd").spawnSync(
			process.execPath,
			[SCRIPT, "--notify"],
			{
				encoding: "utf8",
				env: { ...process.env, CLAUDE_PROJECT_DIR: sb.repo },
				cwd: sb.repo,
				stdio: ["ignore", full, "pipe"],
			},
		);
		fs.closeSync(full);

		expect(r.status).not.toBe(0);
		expect(fs.existsSync(stampPath())).toBe(false);
	});

	it("writes no stamp at all when there was nothing to report", () => {
		setRuns([buildCiRun({ databaseId: 200 })]);

		check(["--notify"]);
		expect(fs.existsSync(stampPath())).toBe(false);
	});

	describe("under persist mode", () => {
		const persist = () => check(["--notify"], { WFC_NOTIFY_PERSIST: "1" });

		it("writes a fresh report on every run, however stamped", () => {
			setRuns([buildCiRun({ databaseId: 200, conclusion: "failure" })]);
			check(["--notify"]);
			expect(fs.readFileSync(stampPath(), "utf8")).toBe("max:200");

			for (const _ of [1, 2]) {
				expect(persist().status).toBe(0);
				const report = readReport("ci-status");
				expect(report?.outcome).toBe("FAIL");
				expect(report?.text).toContain("CI is red");
			}
		});

		it("carries the run id instead of stamping with it", () => {
			setRuns([buildCiRun({ databaseId: 200, conclusion: "failure" })]);

			persist();

			expect(fs.existsSync(stampPath())).toBe(false);
			expect(readReport("ci-status")?.stamp).toBe("max:200");
		});
	});

	describe("under --recheck (#856)", () => {
		it("reports a red the stamp says was already delivered", () => {
			setRuns([buildCiRun({ databaseId: 200, conclusion: "failure" })]);
			check(["--notify"]);

			expect(check(["--notify", "--recheck"]).stdout).toContain("CI is red");
		});

		it("writes no stamp, so the session-start route still reports it", () => {
			setRuns([buildCiRun({ databaseId: 200, conclusion: "failure" })]);
			check(["--notify", "--recheck"]);

			expect(fs.existsSync(stampPath())).toBe(false);
			expect(check(["--notify"]).stdout).toContain("CI is red");
		});
	});
});
