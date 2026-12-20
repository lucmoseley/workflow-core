import fs from "node:fs";
import { BOOT_PROMPT } from "./loop-prompts.js";
import { MODEL } from "./refill-decide.js";
import {
	at,
	polled,
	readLines,
	repo,
	requestStop,
	run,
	scripts,
	seat,
	settled,
} from "./refill-loop-run-testkit.ts";

export const MINUTE_MS = 60 * 1000;

export const stateFile = () => at(".refill-loop-state.json");

export const readState = () => JSON.parse(fs.readFileSync(stateFile(), "utf8"));

export const readCalls = () => readLines(at("calls"));

export const buildResumeArgs = (job: string) =>
	`--bg --resume s-${job} --model ${MODEL} ${BOOT_PROMPT.replace("scripts/claim-issue.js", `${scripts}/claim-issue.js`)}`;

export const readKilled = () =>
	readState()
		.launches.filter(
			(l: { stepResume?: { cause: string } }) =>
				l.stepResume?.cause === "bootKilled",
		)
		.map((l: { jobId: string }) => l.jobId);

export const buildLaunch = (jobId: string, issue: number, age: number) => ({
	root: repo,
	issues: [issue],
	prompt: `/implement ${issue}`,
	seat,
	jobId,
	sessionId: `s-${jobId}`,
	launchedAt: Date.now() - age * MINUTE_MS,
	finishedAt: null,
});

export const writeState = (launches: object[], booted = true) =>
	fs.writeFileSync(
		stateFile(),
		JSON.stringify({ launches, ...(booted ? { bootedAt: Date.now() } : {}) }),
	);

export const tickWith = async (
	slots: number,
	isDone: () => boolean = () => true,
	over: NodeJS.ProcessEnv = {},
) => {
	const control = at(".refill-loop-control.json");
	fs.writeFileSync(
		control,
		JSON.stringify({
			...JSON.parse(fs.readFileSync(control, "utf8")),
			stopRequested: false,
		}),
	);
	const before = readState().lastTick?.at ?? 0;
	const running = run(slots, over);
	await polled(
		() => (readState().lastTick?.at ?? 0) > before && isDone(),
		"the tick never got there",
	);
	requestStop();
	return settled(running, "a run with launches a restart killed");
};
