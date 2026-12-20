// @vitest-environment node
// full-sweep-only: #5528
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FAKE_COPY } from "./lib/bg-resume-fake.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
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
	arbiterAs,
	buildLoopEnv,
	dir,
	fakeResumeClaude,
	LISTED,
	refillSandbox,
	repo,
	scripts,
	seat,
} from "./lib/refill-loop-run-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

refillSandbox();

describe("the launches a restart killed (#3880)", () => {
	it("tracks the copy a resume started where a kill beat the state write, its claim handed on, and starts no second (#4157)", async () => {
		writeState([buildLaunch("job8", 8, 30)]);
		arbiterAs("s-job8", "claim-issue", "8");
		const transcript = (session: string) =>
			path.join(seat, "projects", "repo", `${session}.jsonl`);
		const opening = `${JSON.stringify({ type: "user", uuid: "u-first", sessionId: "s-job8" })}\n`;
		fs.mkdirSync(path.dirname(transcript("s-job8")), { recursive: true });
		fs.writeFileSync(transcript("s-job8"), opening);
		const copyDir = path.join(seat, "jobs", FAKE_COPY);
		const copyRecord = JSON.stringify({
			state: "working",
			sessionId: `s-${FAKE_COPY}`,
			cwd: repo,
			createdAt: "$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)",
		});
		fakeResumeClaude(
			"job8",
			[LISTED],
			[
				`mkdir -p ${shellQuote(copyDir)};`,
				`echo "${copyRecord.replaceAll('"', '\\"')}" > ${shellQuote(path.join(copyDir, "state.json"))};`,
				`cp ${shellQuote(transcript("s-job8"))} ${shellQuote(transcript(`s-${FAKE_COPY}`))};`,
				"kill -9 $PPID;",
			].join(" "),
		);
		const killed = keptSpawn("signal").spawn(
			process.execPath,
			[path.join(scripts, "refill-loop.js"), "run"],
			{ cwd: dir, env: buildLoopEnv({ FAKE_SLOTS: "1" }), stdio: "ignore" },
		);
		const signal = await new Promise((done) =>
			killed.on("exit", (_, s) => done(s)),
		);

		expect(signal).toBe("SIGKILL");
		expect(readCalls()).toEqual([buildResumeArgs("job8")]);
		expect(readState().launches[0]).toMatchObject({
			jobId: "job8",
			stepResume: { cause: "bootKilled", resumeStartedAt: expect.any(Number) },
		});
		expect(arbiterAs("s-job8", "issue-claims")).toContain("s-job8");

		fakeResumeClaude("job8", [LISTED]);
		const next = await tickWith(1);

		expect(next.status).toBe(0);
		expect(readCalls()).toEqual([buildResumeArgs("job8")]);
		expect(readKilled()).toEqual([]);
		expect(readState().launches[0]).toMatchObject({
			jobId: FAKE_COPY,
			sessionId: `s-${FAKE_COPY}`,
			copiedFrom: "job8",
			bootResumedAt: expect.any(Number),
		});
		expect(readState().launches[0]).not.toHaveProperty("stepResume");
		expect(next.stdout).toMatch(
			/as its copy c0de7a11 \(found after a kill, the harness's reason lost with it\), which a kill left out of the state: tracking it, not resuming again/,
		);
		const claims = arbiterAs(`s-${FAKE_COPY}`, "issue-claims");
		expect(claims).toContain(`s-${FAKE_COPY}`);
		expect(claims).not.toContain("s-job8");
	});
});
