// @vitest-environment node
// full-sweep-only: #5528
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MINUTE_MS } from "./lib/concurrency-tick.mts";
import {
	buildLaunch,
	buildResumeArgs,
	readCalls,
	readKilled,
	readState,
	tickWith,
	writeState,
} from "./lib/refill-killed-launch-testkit.ts";
import {
	fakeResumeClaude,
	LISTED,
	refillSandbox,
	repo,
	seat,
	writesWokenRecord,
} from "./lib/refill-loop-run-testkit.ts";

refillSandbox();

describe("the launches a restart killed (#3880)", () => {
	describe("a job no transcript backs (#3983)", () => {
		const writeNeverStarted = (job: string) => {
			const store = path.join(seat, "jobs", job);
			fs.mkdirSync(store, { recursive: true });
			fs.writeFileSync(
				path.join(store, "state.json"),
				JSON.stringify({
					state: "working",
					sessionId: `s-${job}`,
					cwd: repo,
					createdAt: new Date(Date.now() - 60 * MINUTE_MS).toISOString(),
				}),
			);
			fs.mkdirSync(path.join(seat, "sessions"), { recursive: true });
		};
		const readStops = (job: string) =>
			readCalls().filter((c) => c === `stop ${job}`);

		it("is stopped once queued, and still resumed", async () => {
			writeNeverStarted("job7");
			const stepResume = {
				cause: "bootKilled",
				at: Date.now() - 60 * MINUTE_MS,
				sessionId: "s-job7",
				cwd: repo,
				tries: 0,
			};
			writeState([{ ...buildLaunch("job7", 7, 60), stepResume }], false);
			fakeResumeClaude("job7", [LISTED]);

			const stopped = await tickWith(0, () => readStops("job7").length > 0);

			expect(stopped.status).toBe(0);
			expect(stopped.stdout).toMatch(/stopped never-started job job7 on /);
			expect(readKilled()).toEqual(["job7"]);

			const record = path.join(seat, "jobs", "job7", "state.json");
			fs.writeFileSync(
				record,
				JSON.stringify({ state: "stopped", sessionId: "s-job7", cwd: repo }),
			);
			fakeResumeClaude("job7", [LISTED], writesWokenRecord(record, "s-job7"), {
				resumeAs: "woke",
			});

			const later = await tickWith(1, () =>
				readCalls().includes(buildResumeArgs("job7")),
			);

			expect(later.status).toBe(0);
			expect(later.stdout).toMatch(
				/killed by a restart, by --bg --resume, woken in place/,
			);
			expect(readKilled()).toEqual([]);
			expect(readState().launches[0]).toMatchObject({
				jobId: "job7",
				finishedAt: null,
			});
		});
	});
});
