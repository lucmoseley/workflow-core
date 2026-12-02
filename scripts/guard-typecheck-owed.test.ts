// @vitest-environment node

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { notePid, noteRan, openLedger } from "./lib/after-commit-ledger.mts";
import { recordRed, TYPECHECK_ROW } from "./lib/after-commit-notice-host.mts";
import { CHILD_KILL_MS, HANG_TIMEOUT_MS } from "./lib/child-work-testkit.ts";
import { deadPid } from "./lib/dead-pid-testkit.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import { MAX_BLOCKS } from "./lib/hook-block.js";
import {
	readStopGuardBlock,
	readStopGuardBlockWithin,
} from "./lib/stop-guard-testkit.ts";

const GUARD = path.join(__dirname, "guard-typecheck-owed.js");
const SID = "11111111-2222-3333-4444-555555555555";
const OTHER = "99999999-2222-3333-4444-555555555555";

const mainRepo = defineTemplate((dir) => {
	execFileSync("git", ["init", "-q", "-b", "main", dir]);
});

let root: string;

const run = () =>
	readStopGuardBlock(GUARD, {
		dir: root,
		sid: SID,
		message: "result: done.",
		env: { WFC_TYPECHECK_WAIT_MS: "0" },
	});

const runners: ChildProcess[] = [];

// guess, #6270: outlives the longest guard run a case allows
const RUNNER_LIFE_S = CHILD_KILL_MS / 1000;

const startRunner = (): number => {
	const child = spawn("sh", ["-c", `sleep ${RUNNER_LIFE_S}; :`], {
		stdio: "ignore",
	});
	runners.push(child);
	return child.pid ?? 0;
};

const openRun = (pid: number, sid = SID) => {
	const file = openLedger(root, sid, {
		commit: "abcdef1234567890",
		armed: [TYPECHECK_ROW],
	});
	notePid(file, pid);
	return file;
};

const red = (sid = SID) =>
	recordRed(root, sid, {
		command: "npm run typecheck",
		output: "a.ts(1,1): error TS1",
	});

beforeEach(() => {
	root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tc-owed-")));
	mainRepo.instantiate(root);
});

afterEach(() => {
	for (const child of runners.splice(0)) child.kill("SIGKILL");
	fs.rmSync(root, { recursive: true, force: true });
});

describe("guard-typecheck-owed", () => {
	it("takes a RED try still unheard, once", () => {
		red();
		const reason = run()?.reason;
		expect(reason).toContain("a.ts(1,1): error TS1");
		expect(reason).toContain("this block discarded it");
		expect(run()).toBeNull();
	});

	it("never takes a neighbour's RED try", () => {
		red(OTHER);
		expect(run()).toBeNull();
	});

	it("is silent with no record", () => {
		expect(run()).toBeNull();
	});

	it("holds Stop on its own run while its type-check is unran (#6270)", () => {
		const pid = startRunner();
		openRun(pid);
		const reason = run()?.reason ?? "";
		expect(reason).toContain(
			"abcdef123's after-commit type-check is still running",
		);
		expect(reason).toContain(`process.kill(${pid},0)`);
	});

	it("owes a RED already on disk without waiting on a newer run (#6270)", () => {
		red();
		openRun(startRunner());
		const reason = readStopGuardBlockWithin(GUARD, {
			dir: root,
			sid: SID,
			message: "result: done.",
			env: { WFC_TYPECHECK_WAIT_MS: String(2 * HANG_TIMEOUT_MS) },
		})?.reason;
		expect(reason).toContain("a.ts(1,1): error TS1");
	});

	it("never holds Stop on a neighbour's run (#6270)", () => {
		openRun(startRunner(), OTHER);
		expect(run()).toBeNull();
	});

	it("never holds Stop once its run's type-check has ran (#6270)", () => {
		noteRan(openRun(startRunner()), TYPECHECK_ROW);
		expect(run()).toBeNull();
	});

	it("never holds Stop on a run whose process is gone (#6270)", () => {
		openRun(deadPid());
		expect(run()).toBeNull();
	});

	it("stops blocking at the cap", () => {
		for (let i = 0; i < MAX_BLOCKS; i++) {
			red();
			expect(run()).not.toBeNull();
		}
		red();
		expect(run()).toBeNull();
	});
});
