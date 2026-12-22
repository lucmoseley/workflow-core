import fs from "node:fs";
import path from "node:path";
import { beforeEach } from "vitest";
import {
	buildAgentsBranch,
	buildStopBranch,
	type Row,
} from "./agents-stop-fake.ts";
import { writeClaudeStub } from "./claude-stub.ts";
import {
	at,
	repo,
	requestStop,
	run,
	seat,
	settled,
	ticked,
} from "./refill-loop-run-testkit.ts";
import { shellQuote } from "./sh-quote.mts";

export const JOB = "job7";
const SEEDED_JOB = {
	state: "blocked",
	detail: "needs your decision",
	tempo: "blocked",
	inFlight: { tasks: 0, queued: 0, kinds: [], drainableMonitors: 0 },
	needs: "Which key should it use?",
	cliVersion: "2.1.309",
	sessionId: "s-job7",
};
export const job7Dir = () => path.join(seat, "jobs", JOB);
const jobFile = () => path.join(job7Dir(), "state.json");
export const fakeClaude = (listing: Row[] | null) =>
	writeClaudeStub(at("claude"), [
		buildAgentsBranch(listing),
		buildStopBranch(at("stops")),
	]);
const startRun = (gh = at("gh")) => run(0, { WFC_GH: gh });
export const twoTicks = async (gh?: string) => {
	const running = startRun(gh);
	await ticked(1);
	requestStop();
	return settled(running, "run with a parked launch");
};

export function setUpParkedLaunch(): void {
	beforeEach(() => {
		const control = JSON.parse(
			fs.readFileSync(at(".refill-loop-control.json"), "utf8"),
		);
		fs.writeFileSync(
			at(".refill-loop-control.json"),
			JSON.stringify({
				...control,
				scope: { mode: "away", repos: [repo], goal: null },
			}),
		);
		fs.writeFileSync(
			path.join(repo, ".claude", "workflow-core.json"),
			JSON.stringify({ tracker: "o/r" }),
		);
		const transcript = at("transcript.jsonl");
		fs.writeFileSync(
			transcript,
			`${[
				{
					type: "assistant",
					message: { content: [{ type: "text", text: "Which key?" }] },
				},
			]
				.map((r) => JSON.stringify(r))
				.join("\n")}\n`,
		);
		fs.mkdirSync(path.dirname(jobFile()), { recursive: true });
		fs.writeFileSync(
			jobFile(),
			JSON.stringify({ ...SEEDED_JOB, cwd: repo, linkScanPath: transcript }),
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
						jobId: JOB,
						launchedAt: Date.now() - 10 * 60 * 1000,
						finishedAt: null,
					},
				],
			}),
		);
		fs.writeFileSync(
			at("gh"),
			`#!/bin/bash\nprintf '%s\\n' "$*" >> ${shellQuote(at("gh-calls"))}\n`,
			{ mode: 0o755 },
		);
	});
}
