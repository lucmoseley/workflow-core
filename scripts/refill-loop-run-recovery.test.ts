// @vitest-environment node
// full-sweep-only: #5528
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { MINUTE_MS } from "./lib/concurrency-tick.mts";
import { IDLE_PROMPT } from "./lib/loop-prompts.js";
import {
	IDLE_RUN,
	RESTARTED_JOB,
	seedRestarted,
	workingRow,
} from "./lib/refill-host-restart-testkit.ts";
import {
	at,
	fakeResumeClaude,
	LISTED,
	launchState,
	ledgerLaunch,
	oneTick,
	readGhActs,
	readHeldIssues,
	readLines,
	refillSandbox,
	repo,
	seat,
} from "./lib/refill-loop-run-testkit.ts";

refillSandbox();

describe("a session its host restarted that never takes a turn (#2707, #2978)", () => {
	const readHandOffs = () =>
		readLines(at("hand-offs")).map((l) => JSON.parse(l));

	it("types the resume once the restart row has waited 5 min, aged by the row, not the file", async () => {
		seedRestarted(6);
		fakeResumeClaude(RESTARTED_JOB, [LISTED, workingRow]);
		const r = await oneTick(IDLE_RUN);
		expect(r.status).toBe(0);
		expect(readLines(at("calls"))).toEqual([
			`attach ${RESTARTED_JOB}`,
			`typed ${IDLE_PROMPT}`,
		]);
		expect(launchState().idleResumes).toEqual({
			tries: 1,
			triedAt: expect.any(Number),
		});
		expect(r.stdout).toMatch(
			/resumed repo \/implement 7, idle since its host's restart, by typing into the live session, try 1 of 2/,
		);
		expect(readGhActs()).toEqual([
			expect.stringMatching(
				/^issue comment 7 --repo o\/r --body Refill loop: resumed repo \/implement 7/,
			),
		]);
	});

	it("hands off a session still idle after its two typed resumes: stop, snapshot comment, claim released, launch finished", async () => {
		seedRestarted(6, { tries: 2, triedAt: Date.now() - 6 * MINUTE_MS });
		ledgerLaunch(RESTARTED_JOB);
		fakeResumeClaude(RESTARTED_JOB, [LISTED, workingRow]);
		const r = await oneTick(IDLE_RUN);
		expect(r.status).toBe(0);
		expect(readLines(at("calls"))).toEqual([`stop ${RESTARTED_JOB}`]);
		expect(readHeldIssues()).toEqual([]);
		expect(readHandOffs()).toEqual([
			{
				args: [
					"hand-off",
					"--from",
					seat,
					"--job",
					RESTARTED_JOB,
					"--session",
					"s-job7",
					"--issue",
					"7",
				],
				cwd: fs.realpathSync(repo),
			},
		]);
		expect(launchState()).toMatchObject({
			finishedAt: expect.any(Number),
			handedOff: expect.any(Number),
		});
		expect(r.stdout).toMatch(
			/stopped repo \/implement 7, idle after its resume, and handed it off: exit 0\n {2}commented: #7/,
		);
	});
});
