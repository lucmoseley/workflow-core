// @vitest-environment node
// full-sweep-only: #5528
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { ADMISSION_VERDICT } from "./lib/admission-verdict-fake.ts";
import { FAKE_COPY } from "./lib/bg-resume-fake.ts";
import { MINUTE_MS } from "./lib/concurrency-tick.mts";
import { IDLE_PROMPT } from "./lib/loop-prompts.js";
import { buildMeminfo } from "./lib/meminfo-fake.ts";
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
	oneTick,
	polled,
	readLines,
	refillSandbox,
	repo,
	requestStop,
	run,
	settled,
	stub,
} from "./lib/refill-loop-run-testkit.ts";

refillSandbox();

const MEMINFO_HOLD = buildMeminfo({
	availableMb: 1024,
	swapTotalMb: 2048,
	swapFreeMb: 256,
});

describe("a session its host restarted that never takes a turn (#2707, #2978)", () => {
	it("stops and holds the restarted session under the swap hold instead of typing into it (#3093)", async () => {
		seedRestarted(1);
		fs.writeFileSync(at("meminfo"), MEMINFO_HOLD);
		fakeResumeClaude(RESTARTED_JOB, [LISTED, workingRow]);
		const r = await oneTick(IDLE_RUN);
		expect(r.status).toBe(0);
		const calls = readLines(at("calls"));
		expect(calls.length).toBeGreaterThan(0);
		expect(new Set(calls)).toEqual(new Set([`stop ${RESTARTED_JOB}`]));
		expect(launchState().stepResume).toEqual({
			cause: "swapHeld",
			at: expect.any(Number),
			sessionId: "s-job7",
			cwd: repo,
			tries: 0,
		});
		expect(r.stdout).toMatch(
			/stopped repo \/implement 7, restarted by its host, under the swap hold \(swap is 256 of 2048 MB free and 1024 MB available\), until the hold clears/,
		);
	});

	describe("a swap hold that has cleared (#3093, #3855)", () => {
		const resumeOf = (session: string) =>
			`--bg --resume ${session} ${IDLE_PROMPT}`;
		const readState = () =>
			JSON.parse(fs.readFileSync(at(".refill-loop-state.json"), "utf8"));
		const readStillHeld = () =>
			readState().launches.filter(
				(l: { stepResume?: { cause: string } }) =>
					l.stepResume?.cause === "swapHeld",
			);

		const seedHeld = (ages: number[], more: string[] = []) => {
			seedRestarted(30);
			const state = readState();
			const [first] = state.launches;
			state.launches = ["job7", ...more].map((jobId, i) => ({
				...first,
				jobId,
				issues: [7 + i],
				prompt: `/implement ${7 + i}`,
				stepResume: {
					cause: "swapHeld",
					at: Date.now() - ages[i] * MINUTE_MS,
					sessionId: `s-${jobId}`,
					cwd: repo,
					tries: 0,
				},
			}));
			fs.writeFileSync(at(".refill-loop-state.json"), JSON.stringify(state));
			fakeResumeClaude(RESTARTED_JOB, [LISTED]);
		};

		const tickUntil = async (slots: number, isDone: () => boolean) => {
			const control = at(".refill-loop-control.json");
			fs.writeFileSync(
				control,
				JSON.stringify({
					...JSON.parse(fs.readFileSync(control, "utf8")),
					stopRequested: false,
				}),
			);
			const running = run(slots, {
				WFC_GH: at("gh"),
				WFC_DISPATCH_STAGGER_SECONDS: "0",
			});
			await polled(isDone, "the tick never got there");
			requestStop();
			return settled(running, IDLE_RUN);
		};
		const readResumedCount = () => readLines(at("calls")).length;

		it("resumes one through the real call, its target read back from the state file", async () => {
			seedHeld([10]);
			const r = await tickUntil(1, () => readResumedCount() === 1);
			expect(r.status).toBe(0);
			expect(r.stdout).toMatch(
				/resumed repo \/implement 7, stopped under the swap hold at .*, as its copy/,
			);
			expect(readLines(at("calls"))).toEqual([resumeOf("s-job7")]);
			expect(launchState()).not.toHaveProperty("stepResume");
			expect(launchState()).toMatchObject({
				finishedAt: null,
				jobId: FAKE_COPY,
			});
		});

		it("waits on a resume the per-member re-read refuses, its tries untouched", async () => {
			seedHeld([10]);
			stub(
				"admission.js",
				`const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(at("ticks"))}, "tick\\n");
const reads = fs.readFileSync(${JSON.stringify(at("ticks"))}, "utf8").split("\\n").length - 1;
process.stdout.write(JSON.stringify({ ...${JSON.stringify(ADMISSION_VERDICT)}, slots: reads === 1 ? 2 : 0 }));\n`,
			);
			const r = await tickUntil(1, () => readLines(at("ticks")).length >= 2);
			expect(r.status).toBe(0);
			expect(readLines(at("calls"))).toEqual([]);
			expect(fs.existsSync(at("dispatches"))).toBe(false);
			expect(readStillHeld()).toEqual([
				expect.objectContaining({
					stepResume: expect.objectContaining({ cause: "swapHeld", tries: 0 }),
				}),
			]);
			expect(r.stdout).toMatch(
				/not resuming job7 .*for a later tick: admission's re-read/,
			);
		});
	});
});
