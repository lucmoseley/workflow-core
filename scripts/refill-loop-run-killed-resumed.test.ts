// @vitest-environment node
// full-sweep-only: #5528
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildJobRow, type Row } from "./lib/agents-stop-fake.ts";
import { MINUTE_MS } from "./lib/concurrency-tick.mts";
import { IDLE_PROMPT } from "./lib/loop-prompts.js";
import {
	buildLaunch,
	readCalls,
	readState,
	tickWith,
	writeState,
} from "./lib/refill-killed-launch-testkit.ts";
import {
	at,
	fakeResumeClaude,
	LISTED,
	readLines,
	refillSandbox,
	repo,
	seat,
	stub,
} from "./lib/refill-loop-run-testkit.ts";

refillSandbox();

describe("the launches a restart killed (#3880)", () => {
	const stubHandOff = () => {
		stub(
			"rescue-sessions.js",
			`require("node:fs").appendFileSync(${JSON.stringify(at("hand-offs"))}, process.argv.slice(2).join(" ") + "\\n");\nprocess.stdout.write("commented\\n");\n`,
		);
	};

	describe("a resumed session", () => {
		const jobDir = () => path.join(seat, "jobs", "job7");
		const PastWait = 6;

		const seedResumed = (
			minutes: number,
			listing: Row[] = [LISTED, buildJobRow("job7", "working")],
		) => {
			stubHandOff();
			fs.writeFileSync(
				path.join(repo, ".claude", "workflow-core.json"),
				JSON.stringify({ tracker: "o/r" }),
			);
			const resumedAt = Date.now() - minutes * MINUTE_MS;
			const transcript = at("transcript.jsonl");
			fs.writeFileSync(
				transcript,
				`${JSON.stringify({
					type: "assistant",
					isSidechain: false,
					timestamp: new Date(resumedAt - MINUTE_MS).toISOString(),
					message: { content: [{ type: "text", text: "Working." }] },
				})}\n`,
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
					linkScanPath: transcript,
				}),
			);
			writeState(
				[
					{
						...buildLaunch("job7", 7, 30),
						relaunchedAt: resumedAt,
						bootResumedAt: resumedAt,
					},
				],
				false,
			);
			fakeResumeClaude("job7", listing);
		};

		it("is typed at once it stays idle past the wait, as a host's restart is", async () => {
			seedResumed(PastWait);
			const r = await tickWith(0);
			expect(r.status).toBe(0);
			expect(readCalls()).toEqual(["attach job7", `typed ${IDLE_PROMPT}`]);
			expect(readState().launches[0].idleResumes.tries).toBe(1);
		});

		it("is handed off gone from the listing with no turn, the resume having taken and then died", async () => {
			seedResumed(PastWait, [LISTED]);
			const r = await tickWith(0);
			expect(r.status).toBe(0);
			expect(readLines(at("hand-offs"))).toEqual([
				`hand-off --from ${seat} --job job7 --session s-job7 --issue 7`,
			]);
			expect(readState().launches[0].handedOff).toEqual(expect.any(Number));
		});
	});
});
