// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { writeSeatHelper } from "./lib/auth-status-fake.ts";
import {
	judge,
	judgeFixture,
	judgeLog,
} from "./lib/claude-child-judge-testkit.ts";
import { dir, seat } from "./lib/claude-child-testkit.ts";
import { writeClaudeStub } from "./lib/claude-stub.ts";
import { readJudgeCalls } from "./lib/gate-judge-fake.ts";
import {
	JUDGE_REFUSED_EXIT,
	JUDGE_TIMEOUT_EXIT,
} from "./lib/gate-judge-mode.js";
import { OUT_OF_TIME } from "./lib/launch-auth.js";
import { writeExpiry } from "./lib/seat-credentials-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";
import {
	buildTokenRefreshBranch,
	REFRESH_CALL,
} from "./lib/usage-probe-fake.ts";

const writeFake = judgeFixture();

describe("judge bounds", () => {
	// guess, #8549
	const outlastS = 15;

	it("kills a child still running at the bound, exiting as a timeout does", () => {
		writeFake({ hang: true });
		const r = judge("1500");
		expect(r.status).toBe(JUDGE_TIMEOUT_EXIT);
		expect(r.stderr).toContain("the child was killed at its 1500 ms bound");
	});

	it("exits as a timeout does where the seat's token refresh outlasts its bound, where a billing refusal below exits as one (#8549, #8577)", () => {
		const log = path.join(dir, "refresh-calls");
		writeClaudeStub(path.join(dir, "claude-judge"), [
			buildTokenRefreshBranch(log, { delayS: outlastS }),
		]);
		writeExpiry(seat, Date.now() - 60_000);
		const r = judge("2000");
		expect(r.status).toBe(JUDGE_TIMEOUT_EXIT);
		expect(r.stderr).toContain(OUT_OF_TIME);
		expect(fs.readFileSync(log, "utf8")).toBe(`${REFRESH_CALL}\n`);
	});

	it("kills a login check that hangs and ignores SIGTERM at the bound, exiting as a timeout does, where a billing refusal below exits as one (#8577)", () => {
		const outlived = path.join(dir, "outlived");
		fs.writeFileSync(
			path.join(dir, "claude-judge"),
			`#!/bin/bash\ntrap '' TERM\nsleep ${outlastS}\ntouch ${shellQuote(outlived)}\n`,
			{ mode: 0o755 },
		);
		const r = judge("2000");
		expect(r.status).toBe(JUDGE_TIMEOUT_EXIT);
		expect(r.stderr).toContain(OUT_OF_TIME);
		expect(r.stderr).not.toContain("would not bill the subscription");
		expect(fs.existsSync(outlived)).toBe(false);
	});

	it("refuses an apiKeyHelper in the seat's settings, launching nothing", () => {
		writeSeatHelper(seat);
		const r = judge();
		expect(r.status).toBe(JUDGE_REFUSED_EXIT);
		expect(r.stderr).toContain("apiKeyHelper");
		expect(readJudgeCalls(judgeLog())).toEqual([]);
	});
});
