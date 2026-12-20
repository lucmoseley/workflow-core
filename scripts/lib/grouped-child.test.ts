// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runGrouped } from "./grouped-child.js";
import { keptSpawn } from "./kept-spawn.js";
import { sleepSync } from "./sleep-sync.mts";
import { WAIT_CEILING_MS, WAIT_POLL_MS, waitUntil } from "./wait-for.ts";

const LIB = path.resolve(__dirname, "grouped-child.js");

// guess, #2677
const HUNG_CAP_MS = 15_000;
// guess, #2677
const REAP_WAIT_MS = 20_000;

let home: string;
beforeEach(() => {
	home = fs.mkdtempSync(path.join(os.tmpdir(), "grouped-child-"));
});
afterEach(() => {
	vi.useRealTimers();
	fs.rmSync(home, { recursive: true, force: true });
});

const hungStub = (pgidFile: string) => {
	const stub = path.join(home, "hung.js");
	fs.writeFileSync(
		stub,
		`const { spawn } = require("node:child_process");
spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)"], { stdio: "ignore" });
require("node:fs").writeFileSync(${JSON.stringify(pgidFile)}, String(process.pid));
setTimeout(() => {}, 120000);
`,
	);
	return stub;
};

const groupAlive = (pgid: number) => {
	try {
		process.kill(-pgid, 0);
		return true;
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ESRCH") return false;
		throw e;
	}
};

const untilGroupGone = (pgid: number) =>
	waitUntil(`group ${pgid} to be reaped`, () => !groupAlive(pgid), {
		timeoutMs: REAP_WAIT_MS,
	});

const readPgidOnceWritten = (pgidFile: string) => {
	for (let left = WAIT_CEILING_MS; left > 0; left -= WAIT_POLL_MS) {
		if (fs.existsSync(pgidFile) && fs.statSync(pgidFile).size > 0)
			return Number(fs.readFileSync(pgidFile, "utf8"));
		sleepSync(WAIT_POLL_MS);
	}
	throw new Error("the hung stub never wrote its pgid");
};

const buildOpts = (over: Record<string, unknown> = {}) => ({
	cwd: home,
	env: process.env,
	timeoutMs: HUNG_CAP_MS,
	maxBuffer: 1e6,
	...over,
});

describe("a grouped child", () => {
	it("returns what a run that finishes printed, and its exit", async () => {
		const run = await runGrouped(
			process.execPath,
			["-e", "process.stdout.write('ok'); process.stderr.write('e\\n')"],
			buildOpts(),
		);
		expect(run).toEqual({
			code: 0,
			signal: null,
			stdout: "ok",
			stderr: "e\n",
			killedFor: null,
			killedCode: null,
			unkilled: null,
			spawnCode: null,
		});
	});

	it("names the spawn code of a file that will not start", async () => {
		const run = await runGrouped(
			path.join(home, "no-such-file"),
			[],
			buildOpts(),
		);
		expect(run.spawnCode).toBe("ENOENT");
		expect(run.code).toBeNull();
	});

	it("past its cap, settles timed out and kills the whole group, the grandchild with it", async () => {
		const pgidFile = path.join(home, "pgid");
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const running = runGrouped(
			process.execPath,
			[hungStub(pgidFile)],
			buildOpts(),
		);
		vi.advanceTimersByTime(HUNG_CAP_MS - 1);
		const pgid = readPgidOnceWritten(pgidFile);
		vi.advanceTimersByTime(1);
		const run = await running;
		vi.useRealTimers();
		expect(run.killedFor).toBe(`timed out after ${HUNG_CAP_MS / 1000} s`);
		await untilGroupGone(pgid);
	});

	it("past its output cap, is killed rather than read on", async () => {
		const run = await runGrouped(
			process.execPath,
			[
				"-e",
				"process.stdout.write('x'.repeat(1000)); setTimeout(() => {}, 120000)",
			],
			buildOpts({ maxBuffer: 100 }),
		);
		expect(run.killedFor).toBe("stdout past 100 bytes");
	});

	it("dies with a caller that exits while it runs", async () => {
		const pgidFile = path.join(home, "pgid");
		const caller = path.join(home, "caller.js");
		fs.writeFileSync(
			caller,
			`const { runGrouped } = require(${JSON.stringify(LIB)});
runGrouped(process.execPath, [${JSON.stringify(hungStub(pgidFile))}], {
	cwd: ${JSON.stringify(home)}, env: process.env, timeoutMs: 600000, maxBuffer: 1e6,
});
const wait = setInterval(() => {
	if (require("node:fs").existsSync(${JSON.stringify(pgidFile)})) process.exit(0);
}, 50);
`,
		);
		keptSpawn("concurrent").execFileSync(process.execPath, [caller], {
			stdio: "ignore",
		});
		await untilGroupGone(Number(fs.readFileSync(pgidFile, "utf8")));
	});
});
