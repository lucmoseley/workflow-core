// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { keptSpawn } from "./lib/kept-spawn.js";
import { exitCodeOf } from "./lib/process-fixture.ts";
import {
	buildRunEnv,
	dir,
	HOUR,
	LOUD,
	readHistoryLines,
	readState,
	run,
	SCRIPT,
	setUpThrottleDir,
	stamp,
	state,
	throttled,
	waitForFile,
} from "./lib/self-throttling-testkit.ts";
import { writeSystemdRun } from "./lib/systemd-run-fake.ts";
import { waitUntil } from "./lib/wait-for.ts";

setUpThrottleDir();

describe("--notify", () => {
	it("says nothing and kicks a sweep when there is no state file yet", async () => {
		throttled();
		const r = run(["--notify"], LOUD);
		expect(r.status).toBe(0);
		expect(r.stdout).not.toMatch(/SELF-THROTTLING/);
		await waitForFile(state());
		expect(readState().episodes).toHaveLength(1);
	});

	it("stamps the kick BEFORE spawning, so a concurrent start can see it", () => {
		throttled();
		run(["--notify"]);
		expect(fs.existsSync(stamp())).toBe(true);
	});

	it("kicks its sweep outside the session's scope, as no session, owned by the starter, capped", async () => {
		throttled();
		const fake = writeSystemdRun(fs.mkdtempSync(path.join(dir, "sdr-")));
		run(["--notify"], {
			WFC_SYSTEMD_RUN: fake.bin,
			CLAUDE_CODE_SESSION_ID: "starter",
			CLAUDE_JOB_DIR: "/the/job",
		});
		await waitUntil("one systemd-run call", () =>
			expect(fake.calls()).toHaveLength(1),
		);
		expect(fake.calls()[0]).toMatchObject({
			words: "--user --scope --quiet -p RuntimeMaxSec=2700 --",
			command: expect.stringMatching(/check-self-throttling\.js --refresh$/),
			sid: "",
			job: "",
			owner: "starter",
		});
		await waitForFile(state());
	});

	it("kicks no second sweep while a stamped one is younger than a day", async () => {
		throttled();
		fs.writeFileSync(stamp(), new Date(Date.now() - 2 * HOUR).toISOString());
		const r = run(["--notify"]);
		expect(r.status).toBe(0);
		await new Promise((res) => setTimeout(res, 1500));
		expect(fs.existsSync(state())).toBe(false);
	});

	it("kicks again once the stamped sweep is over a day old", async () => {
		throttled();
		fs.writeFileSync(stamp(), new Date(Date.now() - 30 * HOUR).toISOString());
		run(["--notify"]);
		await waitForFile(state());
		expect(readState().episodes).toHaveLength(1);
	});

	it("sweeps not at all when it cannot write the stamp that throttles it", async () => {
		throttled();
		fs.mkdirSync(stamp(), { recursive: true });
		const r = run(["--notify"]);
		expect(r.status).toBe(0);
		await new Promise((res) => setTimeout(res, 1500));
		expect(fs.existsSync(state())).toBe(false);
	});

	it("kicks nothing while another start holds the kick claim (#2098)", () => {
		throttled();
		fs.writeFileSync(`${stamp()}.claim`, "");
		expect(run(["--notify"]).status).toBe(0);
		expect(fs.existsSync(stamp())).toBe(false);
	});

	it("clears a claim a killed start left behind, without taking it", () => {
		throttled();
		const claim = `${stamp()}.claim`;
		fs.writeFileSync(claim, "");
		const old = new Date(Date.now() - 60_000);
		fs.utimesSync(claim, old, old);
		run(["--notify"]);
		expect(fs.existsSync(claim)).toBe(false);
		expect(fs.existsSync(stamp())).toBe(false);
		run(["--notify"]);
		expect(fs.existsSync(stamp())).toBe(true);
	});

	it("lets exactly one of several simultaneous starts kick", async () => {
		throttled();
		const starts = Array.from({ length: 6 }, () =>
			exitCodeOf(
				keptSpawn("concurrent").spawn(process.execPath, [SCRIPT, "--notify"], {
					env: buildRunEnv(),
				}),
			),
		);
		await Promise.all(starts);
		await waitForFile(state());
		await sleep(1000);
		expect(readHistoryLines()).toHaveLength(1);
	});
});
