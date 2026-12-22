import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { readCurrentBootId, readProcStartOf } from "./arbiter-proc.js";
import { buildStartEnv } from "./background-start-testkit.ts";
import { base, type Outcome, writeReport } from "./notify-report.js";
import { runRecordFile } from "./notify-report-testkit.ts";
import { runInProcess } from "./run-in-process.js";
import { useScratchCore } from "./scratch-core-testkit.ts";

export const SCRIPT = path.resolve(__dirname, "..", "replay-notify-reports.js");

export let dir = "";

export const read = (...args: string[]) => readIn("", ...args);

export const readIn = (jobDir: string, ...args: string[]) => {
	const r = runInProcess(SCRIPT, args, {
		env: { ...process.env, ...buildStartEnv(jobDir) },
		cwd: path.resolve(__dirname, "..", ".."),
	});
	expect(r.status).toBe(0);
	return { out: `${r.stdout}${r.stderr}` };
};

export const report = (
	checker: string,
	text: string,
	{
		agoMs = 0,
		outcome = "WARN",
		stamp = null,
		stamps: carriedStamps,
		durationMs = null,
		maxAgeMs = null,
	}: {
		agoMs?: number;
		outcome?: Outcome;
		stamp?: string | null;
		stamps?: Record<string, string>;
		durationMs?: number | null;
		maxAgeMs?: number | null;
	} = {},
) =>
	writeReport(checker, {
		outcome,
		text,
		stamp,
		stamps: carriedStamps,
		durationMs,
		maxAgeMs,
		finishedAt: new Date(Date.now() - agoMs),
	});

export const SILENT_AGE_FLOOR_MS = 2 * 65_300;

export const wireRoster = (checkers: string[]) => {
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
						hooks: checkers.map((name) => ({
							type: "command",
							command:
								"command -v node >/dev/null 2>&1 && WFC_NOTIFY_PERSIST=1 node " +
								`"$CLAUDE_PROJECT_DIR"/scripts/${name}.js --notify || true`,
							timeout: 15,
							async: true,
						})),
					},
				],
			},
		}),
	);
};

export const DEFAULT_ROSTER = [
	"ci-status",
	"check-ghost-jobs",
	"check-hook-liveness",
	"check-issue-labels",
	"check-guard-errors",
	"check-cleared-trackers",
	"reap-finished-sessions",
];

export const deadRun = (
	checker: string,
	startedAt = new Date().toISOString(),
) =>
	fs.writeFileSync(
		runRecordFile(checker),
		JSON.stringify({
			checker,
			startedAt,
			pid: 4_194_303,
			procStart: "1",
			bootId: readCurrentBootId(),
		}),
	);

export const liveRun = (checker: string) =>
	fs.writeFileSync(
		runRecordFile(checker),
		JSON.stringify({
			checker,
			startedAt: new Date().toISOString(),
			pid: process.pid,
			procStart: readProcStartOf(process.pid),
			bootId: readCurrentBootId(),
		}),
	);

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "replay-reports-"));
	vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(dir, "claude"));
	const repo = path.join(dir, "repo");
	vi.stubEnv("CLAUDE_PROJECT_DIR", repo);
	vi.stubEnv("WFC_CLAUDE_CONFIG_A", undefined);
	vi.stubEnv("WFC_CLAUDE_CONFIG_B", undefined);
	vi.stubEnv("WFC_CLAUDE_CONFIG_C", undefined);
	vi.stubEnv("WFC_NOTIFY_PERSIST", undefined);
	fs.mkdirSync(repo, { recursive: true });
	fs.mkdirSync(base(), { recursive: true });
	useScratchCore(dir);
	wireRoster(DEFAULT_ROSTER);
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});
