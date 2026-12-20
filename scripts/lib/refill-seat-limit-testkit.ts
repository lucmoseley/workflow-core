import fs from "node:fs";
import path from "node:path";
import { at, repo, seat, stateFile } from "./refill-loop-run-testkit.ts";
import { shellQuote } from "./sh-quote.mts";

export const LIMIT_HELD_JOB = "job7";

export const LIMIT_HELD_RUN = "run with a limit-held launch";

export const jobFile = () =>
	path.join(seat, "jobs", LIMIT_HELD_JOB, "state.json");

const LIMIT_HELD_SESSION = `s-${LIMIT_HELD_JOB}`;

export const seedLimitHeld = (recorded = LIMIT_HELD_SESSION, held = true) => {
	const heldAt = Date.now() - 60 * 60 * 1000;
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
		stateFile(),
		JSON.stringify({
			launches: [
				{
					root: repo,
					issues: [7],
					prompt: "/implement 7",
					seat,
					jobId: LIMIT_HELD_JOB,
					launchedAt: heldAt,
					finishedAt: null,
					parked: true,
					block: { cause: "LIMIT", since: heldAt },
					...(held && {
						limitHeld: {
							at: heldAt,
							sessionId: LIMIT_HELD_SESSION,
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
