// @vitest-environment node

import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	bgRunRoot,
	buildEnv,
	expectMidCommand,
	KILLED_LIFETIME_S,
	parseFirstLine,
	QUICK_BEAT,
	readPolls,
	root,
	run,
	runsUntilFile,
	SCRIPT,
	TIGHT_MISSING,
	untilPublished,
} from "./lib/bg-run-testkit.ts";
import { waitUntil } from "./lib/wait-for.ts";

bgRunRoot();

function expectPolledUntil(verdict: string) {
	const seen = readPolls().wait;
	expect(new Set(seen.slice(0, -1))).toEqual(new Set(["2"]));
	expect(seen.at(-1)).toBe(verdict);
}

describe("wait", () => {
	// guess, #5143
	const quickPoll = { WFC_BG_WAIT_POLL_S: "0.2" };

	function wait(
		name: string,
		ceiling: string,
		extra: Record<string, string> = {},
	) {
		return run(["wait", name, ceiling], extra);
	}

	function spawnWait(name: string, ceiling: string) {
		const child = spawn(SCRIPT, ["wait", name, ceiling], {
			env: buildEnv(quickPoll),
		});
		let stdout = "";
		child.stdout.on("data", (d) => {
			stdout += d;
		});
		const done = new Promise<{ status: number | null; stdout: string }>(
			(resolve) => {
				child.on("close", (status) => resolve({ status, stdout }));
			},
		);
		return done;
	}

	it("returns as soon as an already-finished job is found, not at the ceiling", () => {
		run(["run", "quick", "sh", "-c", "echo done-output"]);
		const got = wait("quick", "5");
		expect(got.status).toBe(0);
		expect(parseFirstLine(got.stdout)).toContain("DONE exit=0");
		expect(got.stdout).toContain("done-output");
		expect(readPolls().wait).toEqual(["0"]);
	});

	it("detects a job finishing partway through its own poll loop", async () => {
		const go = join(root, "go");
		spawn(
			SCRIPT,
			[
				"run",
				"midfinish",
				"sh",
				"-c",
				`${runsUntilFile(go)}; echo late-output`,
			],
			{
				env: buildEnv(),
			},
		);
		await untilPublished("midfinish");
		const waiting = spawnWait("midfinish", "60");
		await waitUntil("wait to poll the run RUNNING", () =>
			readPolls().wait.includes("2"),
		);
		writeFileSync(go, "");
		const got = await waiting;
		expect(got.status).toBe(0);
		expect(parseFirstLine(got.stdout)).toContain("DONE exit=0");
		expect(got.stdout).toContain("late-output");
		expectPolledUntil("0");
	});

	it("reports RUNNING once the ceiling expires on a still-live job", async () => {
		const child = spawn(SCRIPT, ["run", "slow", "sleep", KILLED_LIFETIME_S], {
			env: buildEnv(),
		});
		await untilPublished("slow");
		const got = wait("slow", "1", quickPoll);
		expect(got.status).toBe(2);
		expect(parseFirstLine(got.stdout)).toContain("RUNNING");
		child.kill("SIGKILL");
	});

	it("detects a wrapper killed while wait is already blocking on it", async () => {
		const runChild = spawn(
			SCRIPT,
			["run", "midkill", "sleep", KILLED_LIFETIME_S],
			{
				env: buildEnv(QUICK_BEAT),
			},
		);
		await untilPublished("midkill");
		const waiting = spawnWait("midkill", "60");
		await waitUntil("wait to poll the run RUNNING", () =>
			readPolls().wait.includes("2"),
		);
		expectMidCommand("midkill", runChild.pid);
		runChild.kill("SIGKILL");
		const got = await waiting;
		expect(got.status).toBe(1);
		expect(parseFirstLine(got.stdout)).toContain("KILLED");
		expectPolledUntil("1");
	});

	it("refuses a name it has never run, same as check", () => {
		const got = wait("never-waited", "1", TIGHT_MISSING);
		expect(got.status).toBe(3);
		expect(got.stderr).toContain("no run named");
	});
});
