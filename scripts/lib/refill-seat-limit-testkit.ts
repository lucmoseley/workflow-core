import fs from "node:fs";
import path from "node:path";
import { at, repo, seat } from "./refill-loop-run-testkit.ts";
import { shellQuote } from "./sh-quote.mts";

export const LIMIT_HELD_JOB = "job7";

export const LIMIT_HELD_RUN = "run with a limit-held launch";

export const jobFile = () =>
	path.join(seat, "jobs", LIMIT_HELD_JOB, "state.json");

export const seedLimitHeld = (recorded = "s-job7", held = true) => {
	fs.writeFileSync(
		path.join(repo, ".claude", "workflow-core.json"),
		JSON.stringify({ tracker: "o/r" }),
	);
	fs.mkdirSync(path.dirname(jobFile()), { recursive: true });
	fs.writeFileSync(
		jobFile(),
		JSON.stringify({ state: "stopped", sessionId: recorded, cwd: repo }),
	);
	fs.writeFileSync(
		at(".refill-loop-state.json"),
		JSON.stringify({
			launches: [
				{
					root: repo,
					issues: [7],
					prompt: "/implement 7",
					seat,
					jobId: LIMIT_HELD_JOB,
					launchedAt: Date.now() - 60 * 60 * 1000,
					finishedAt: null,
					parked: true,
					block: { cause: "LIMIT", since: Date.now() - 60 * 60 * 1000 },
					...(held && {
						limitHeld: {
							at: Date.now() - 60 * 60 * 1000,
							sessionId: "s-job7",
							cwd: repo,
							limit: { bar: "weekly", resets: "2026-11-01T00:00:00.000Z" },
						},
					}),
				},
			],
		}),
	);
	fs.writeFileSync(
		at("gh"),
		`#!/bin/bash\nprintf '%s\\n' "$*" >> ${shellQuote(at("gh-calls"))}\n`,
		{ mode: 0o755 },
	);
};
