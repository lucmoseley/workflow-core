import fs from "node:fs";
import path from "node:path";
import { buildJobRow } from "./agents-stop-fake.ts";
import { MINUTE_MS } from "./concurrency-tick.mts";
import { at, repo, seat, stateFile, stub } from "./refill-loop-run-testkit.ts";
import { shellQuote } from "./sh-quote.mts";

export const RESTARTED_JOB = "job7";

export const IDLE_RUN = "run with a resumed-idle launch";

export const workingRow = buildJobRow(RESTARTED_JOB, "working");

export const jobDir = () => path.join(seat, "jobs", RESTARTED_JOB);

export const transcript = () => at("transcript.jsonl");

export const seedRestarted = (
	minutes: number,
	idleResumes?: object,
	handOffExit = 0,
) => {
	fs.writeFileSync(
		path.join(repo, ".claude", "workflow-core.json"),
		JSON.stringify({ tracker: "o/r" }),
	);
	const entry = Date.now() - minutes * MINUTE_MS;
	fs.writeFileSync(
		transcript(),
		`${[
			{
				type: "assistant",
				isSidechain: false,
				timestamp: new Date(entry - MINUTE_MS).toISOString(),
				message: { content: [{ type: "text", text: "Waiting on it." }] },
			},
			{
				type: "user",
				isSidechain: false,
				timestamp: new Date(entry).toISOString(),
				origin: { kind: "task-notification" },
				message: {
					role: "user",
					content:
						"<task-notification>\n<status>stopped</status>\n<summary>Background shell command didn't finish before the previous session ended</summary>\n</task-notification>",
				},
			},
			{
				type: "attachment",
				isSidechain: false,
				timestamp: new Date().toISOString(),
			},
			{ type: "cost-state", totalCostUSD: 1 },
		]
			.map((r) => JSON.stringify(r))
			.join("\n")}\n`,
	);
	fs.mkdirSync(jobDir(), { recursive: true });
	fs.writeFileSync(
		path.join(jobDir(), "state.json"),
		JSON.stringify({
			state: "working",
			tempo: "idle",
			detail: "",
			cliVersion: "2.1.309",
			sessionId: "s-job7",
			cwd: repo,
			linkScanPath: transcript(),
		}),
	);
	fs.writeFileSync(
		stateFile(),
		JSON.stringify({
			launches: [
				{
					root: repo,
					issues: [7],
					prompt: "/implement 7",
					seat,
					jobId: RESTARTED_JOB,
					launchedAt: Date.now() - 30 * MINUTE_MS,
					finishedAt: null,
					...(idleResumes ? { idleResumes } : {}),
				},
			],
		}),
	);
	fs.writeFileSync(
		at("gh"),
		`#!/bin/bash\nprintf '%s\\n' "$*" >> ${shellQuote(at("gh-calls"))}\n`,
		{ mode: 0o755 },
	);
	stub(
		"rescue-sessions.js",
		`require("node:fs").appendFileSync(${JSON.stringify(at("hand-offs"))}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + "\\n");
process.stdout.write("commented: #7\\n");
process.exit(${handOffExit});\n`,
	);
};
