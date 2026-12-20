// @vitest-environment node
// full-sweep-only: #5528
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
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
	at,
	buildLoopEnv,
	dir,
	fakeResumeClaude,
	LISTED,
	polled,
	refillSandbox,
	repo,
	scripts,
	stub,
} from "./lib/refill-loop-run-testkit.ts";
import { runInProcessAsync } from "./lib/run-in-process.js";
import { shellQuote } from "./lib/sh-quote.mts";

refillSandbox();

describe("the launches a restart killed (#3880)", () => {
	it("resumes them by session id as far as admission allows, oldest first, the rest on later ticks", async () => {
		writeState([
			buildLaunch("job7", 7, 10),
			buildLaunch("job8", 8, 30),
			buildLaunch("job9", 9, 20),
		]);
		fakeResumeClaude("job8", [LISTED]);
		stub(
			"allowance.js",
			"process.stdout.write(JSON.stringify({ cap: { launch: 9 } }));\n",
		);

		const first = await tickWith(2, () => readCalls().length === 2);

		expect(first.status).toBe(0);
		expect(readCalls()).toEqual([
			buildResumeArgs("job8"),
			buildResumeArgs("job9"),
		]);
		expect(readKilled()).toEqual(["job7"]);
		expect(readState()).not.toHaveProperty("bootedAt");
		expect(fs.existsSync(at("dispatches"))).toBe(false);
		expect(first.stdout).toMatch(/resumed 2 of 3 due/);
		expect(first.stdout).toContain(
			"repo /implement 8, killed by a restart: due back through the resume step",
		);
		expect(first.stdout).toMatch(
			/resumed repo \/implement 8, launched at .*, killed by a restart, by --bg --resume/,
		);

		const last = await tickWith(1, () => readCalls().length === 3);

		expect(last.status).toBe(0);
		expect(readCalls().at(-1)).toBe(buildResumeArgs("job7"));
		expect(readKilled()).toEqual([]);
	});

	it("is set off by boot-resume itself, on the tick of the loop it starts", async () => {
		writeState([buildLaunch("job7", 7, 10)], false);
		const stop = `node ${shellQuote(path.join(scripts, "request-stop.js"))};`;
		fakeResumeClaude("job7", [LISTED], stop);

		const r = await runInProcessAsync(
			path.join(scripts, "refill-loop.js"),
			["boot-resume"],
			{
				cwd: dir,
				env: buildLoopEnv({ FAKE_SLOTS: "1", CLAUDE_PROJECT_DIR: repo }),
			},
		);

		expect(r.status).toBe(0);
		await polled(
			() => !fs.existsSync(at(".refill-loop.pid")) && readCalls().length === 1,
			"the started loop did not resume it",
		);
		expect(readCalls()).toEqual([buildResumeArgs("job7")]);
	});
});
