// @vitest-environment node

import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	bgRunRoot,
	buildEnv,
	check,
	createDirLate,
	KILLED_LIFETIME_S,
	parseFirstLine,
	readPolls,
	root,
	run,
	SCRIPT,
	WIDE_MISSING,
} from "./lib/bg-run-testkit.ts";
import { closeCodeOf } from "./lib/process-fixture.ts";
import { waitUntil } from "./lib/wait-for.ts";

bgRunRoot();

describe("the run-directory creation race", () => {
	it("does not report 'no run named' when the directory lands inside the window", () => {
		createDirLate(join(root, "racy"), false);
		const got = check("racy", WIDE_MISSING);
		expect(got.stderr).not.toContain("no run named");
		expect(got.status).not.toBe(3);
		expect(got.stdout).toContain("RUNNING");
		expect(readPolls().missing).toBeGreaterThan(0);
	});

	it("gives an actual 'run' the same grace, not just a fabricated directory", () => {
		const child = spawn(
			SCRIPT,
			["run", "reallive", "sleep", KILLED_LIFETIME_S],
			{ env: buildEnv() },
		);
		const got = check("reallive");
		expect(got.stderr).not.toContain("no run named");
		expect(got.status).not.toBe(3);
		child.kill("SIGKILL");
	});

	it("still refuses a name that was never launched, within a bounded time", () => {
		const windowS = 0.4;
		const pollS = 0.05;
		const tight = {
			WFC_BG_MISSING_S: String(windowS),
			WFC_BG_MISSING_POLL_S: String(pollS),
		};
		const got = check("well-and-truly-never", tight);
		expect(got.status).toBe(3);
		expect(got.stderr).toContain("no run named");
		const { missing } = readPolls();
		expect(missing).toBeGreaterThan(0);
		expect(missing).toBeLessThanOrEqual(Math.round(windowS / pollS));
	});

	it("gives 'wait' the same grace, not just 'check'", () => {
		createDirLate(join(root, "racy-wait"), true);
		const got = run(["wait", "racy-wait", "3"], WIDE_MISSING);
		expect(got.stderr).not.toContain("no run named");
		expect(parseFirstLine(got.stdout)).toContain("DONE exit=0");
	});
});

describe("the beat-write race (mantahostels#2666)", () => {
	it("still reports 'KILLED before the first beat' when beat is genuinely absent", () => {
		const dir = join(root, "no-beat-yet");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "out"), "");
		const got = check("no-beat-yet");
		expect(got.stdout).toContain("KILLED before the first beat");
		expect(got.status).toBe(1);
	});

	it("never reports 'KILLED before the first beat' for a run barely started", async () => {
		const straddler = spawn(SCRIPT, ["check", "beat-race"], {
			env: buildEnv(WIDE_MISSING),
		});
		let out = "";
		straddler.stdout.on("data", (d) => {
			out += d;
		});
		const exited = closeCodeOf(straddler);
		await waitUntil("the check's first miss", () => readPolls().missing > 0);
		const child = spawn(
			SCRIPT,
			["run", "beat-race", "sleep", KILLED_LIFETIME_S],
			{
				env: buildEnv(),
			},
		);
		const status = await exited;
		child.kill("SIGKILL");
		expect(out).not.toContain("KILLED before the first beat");
		expect(status).toBe(2);
	});
});
