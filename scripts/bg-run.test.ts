// @vitest-environment node

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	BOUNDED,
	bgRunRoot,
	buildEnv,
	check,
	expectMidCommand,
	KILLED_LIFETIME_S,
	QUICK_BEAT,
	root,
	run,
	runFile,
	SCRIPT,
	shWaitFor,
	untilPublished,
	untilVerdict,
} from "./lib/bg-run-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";
import { WAIT_CEILING_MS } from "./lib/wait-for.ts";

bgRunRoot();

describe("a run that finishes", () => {
	it("reports DONE with the command's exit code", () => {
		run(["run", "ok", "sh", "-c", "exit 0"]);
		const got = check("ok");
		expect(got.stdout).toContain("DONE exit=0");
		expect(got.status).toBe(0);
	});

	it("carries a non-zero exit code through rather than flattening it", () => {
		const ran = run(["run", "bad", "sh", "-c", "exit 7"]);
		expect(ran.status).toBe(7);
		expect(check("bad").stdout).toContain("DONE exit=7");
	});

	it("ends a command that returns as soon as the toucher holds the wrapper's TERM trap (#2675)", () => {
		const armed = join(root, "armed");
		const ran = run(
			["run", "instant", "sh", "-c", shWaitFor(`[ -e ${shellQuote(armed)} ]`)],
			{ WFC_BG_TOUCHER_KEEPS_TRAP: armed },
		);
		expect(ran.error).toBeUndefined();
		expect(existsSync(armed)).toBe(true);
		expect(ran.status).toBe(0);
		expect(runFile("instant", "status")).toBe("exit=0");
	});

	it("captures the command's stdout and stderr in one file", () => {
		run(["run", "noisy", "sh", "-c", "echo out; echo err >&2"]);
		const out = readFileSync(join(root, "noisy", "out"), "utf8");
		expect(out).toContain("out");
		expect(out).toContain("err");
	});
});

describe("a run that is killed", () => {
	it("reports KILLED, not DONE, when the wrapper is SIGKILLed mid-command", async () => {
		const child = spawn(SCRIPT, ["run", "doomed", "sleep", KILLED_LIFETIME_S], {
			env: buildEnv(QUICK_BEAT),
		});
		await untilPublished("doomed");
		expectMidCommand("doomed", child.pid);
		child.kill("SIGKILL");

		const got = await untilVerdict("doomed");
		expect(got.stdout).toContain("KILLED");
		expect(got.stdout).not.toContain("DONE");
		expect(got.status).toBe(1);
	});

	it("leaves no status file behind, which is what makes the kill legible", async () => {
		const child = spawn(
			SCRIPT,
			["run", "nostatus", "sleep", KILLED_LIFETIME_S],
			{
				env: buildEnv(QUICK_BEAT),
			},
		);
		await untilPublished("nostatus");
		expectMidCommand("nostatus", child.pid);
		child.kill("SIGKILL");
		expect((await untilVerdict("nostatus")).status).toBe(1);

		expect(existsSync(join(root, "nostatus", "status"))).toBe(false);
		expect(existsSync(join(root, "nostatus", "beat"))).toBe(true);
	});
});

describe("a run still going", () => {
	it("reports RUNNING rather than guessing either way", async () => {
		const child = spawn(SCRIPT, ["run", "live", "sleep", KILLED_LIFETIME_S], {
			env: buildEnv(),
		});
		await untilPublished("live");

		const got = check("live");
		expect(got.stdout).toContain("RUNNING");
		expect(got.status).toBe(2);

		child.kill("SIGKILL");
	});
});

describe("inline output", () => {
	it("prints the file's bytes after the verdict line, not just its path", () => {
		run(["run", "chatty", "sh", "-c", "echo hello there"]);
		const got = check("chatty");
		expect(got.status).toBe(0);
		expect(got.stdout).toContain("out=");
		expect(got.stdout).toContain("bytes=");
		expect(got.stdout).toContain("hello there");
	});

	it("truncates to the cap and says so, showing the tail rather than the head", () => {
		run(["run", "big", "sh", "-c", "printf 'AAAAAAAAAA\\nBBBBBBBBBB\\n'"]);
		const got = run(["check", "big"]);
		const capped = spawnSync(SCRIPT, ["check", "big"], {
			env: buildEnv({ WFC_BG_INLINE_CAP: "5" }),
			encoding: "utf8",
			...BOUNDED,
		});
		expect(got.status).toBe(0);
		expect(capped.status).toBe(0);
		expect(got.stdout).toContain("AAAAAAAAAA");
		expect(capped.stdout).toContain("(last 5 shown)");
		expect(capped.stdout).not.toContain("AAAAAAAAAA");
		expect(capped.stdout).toContain("BBBB");
	});
});

describe("what the toucher must not change about the command (mantahostels#2662)", () => {
	it("still delivers the command's own stdin, unmodified by running under the toucher", async () => {
		const child = spawn(
			SCRIPT,
			["run", "stdin-echo", "sh", "-c", 'read x; echo "[$x]"'],
			{
				env: buildEnv(),
			},
		);
		child.stdin.write("hello\n");
		child.stdin.end();
		await untilPublished("stdin-echo");
		const got = run(["wait", "stdin-echo", "60"]);
		expect(got.stdout).toContain("[hello]");
	});

	it("releases the caller's output pipe when the command returns, not a heartbeat later (#4303)", () => {
		const got = spawnSync(SCRIPT, ["run", "piped", "true"], {
			env: buildEnv({ WFC_BG_HEARTBEAT_S: "600" }),
			encoding: "utf8",
			timeout: WAIT_CEILING_MS,
			killSignal: "SIGKILL",
		});
		expect(got.error).toBeUndefined();
		expect(got.status).toBe(0);
	});
});
