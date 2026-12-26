// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ADMITTED_AUTH,
	buildAuthStatusBranch,
	REFUSED_AUTH,
	writeSeatHelper,
} from "./auth-status-fake.ts";
import { launchAuthRefusal } from "./launch-auth.js";
import { writeExpiry } from "./seat-credentials-testkit.ts";
import { shellQuote } from "./sh-quote.mts";
import { PROBE_TIMEOUT_MS } from "./usage-command.mts";
import { PROBE_CHILD_TIMEOUT_MS, probeUsage } from "./usage-probe.js";
import { buildUsageBranch } from "./usage-probe-fake.ts";

let dir: string;
let hanging: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "usage-probe-lib-"));
	hanging = path.join(dir, "claude");
	fs.writeFileSync(
		hanging,
		[
			"#!/bin/bash",
			buildAuthStatusBranch(),
			buildUsageBranch({ session: 12, week: 3 }),
			"sleep 30",
			`echo ended > ${shellQuote(path.join(dir, "ended"))}`,
		].join("\n"),
		{ mode: 0o755 },
	);
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const seat = () => path.join(dir, "no-cache");
const ended = () => fs.existsSync(path.join(dir, "ended"));

describe("a probe that will not end itself (#2306)", () => {
	it("is killed at its ceiling, keeping what it printed", async () => {
		const r = await probeUsage({
			configDir: seat(),
			claudeBin: hanging,
			timeoutMs: 300,
		});
		expect(r.outcome).toBe("timed-out");
		expect(r.text).toContain("Current session: 12% used");
		expect(ended()).toBe(false);
	});

	it("is stopped when its caller aborts", async () => {
		const abort = new AbortController();
		const pending = probeUsage({
			configDir: seat(),
			claudeBin: hanging,
			signal: abort.signal,
		});
		abort.abort();
		const r = await pending;
		expect(r.outcome).toBe("aborted");
		expect(ended()).toBe(false);
	});

	it("reads as failed where the binary will not start", async () => {
		const vanishing = path.join(dir, "vanishing");
		fs.writeFileSync(
			vanishing,
			`#!/bin/bash\nif [ "$1" = "auth" ]; then rm -- "$0"; fi\n${buildAuthStatusBranch()}\n`,
			{ mode: 0o755 },
		);
		const r = await probeUsage({ configDir: seat(), claudeBin: vanishing });
		expect(r.outcome).toBe("failed");
		expect(r.error).toContain("ENOENT");
		expect(r.error).not.toContain("auth status");
	});
});

describe("the probe's auth (#2236)", () => {
	let quick = "";
	const launched = () => fs.existsSync(path.join(dir, "launched"));

	beforeEach(() => {
		quick = path.join(dir, "claude-quick");
		fs.writeFileSync(
			quick,
			[
				"#!/bin/bash",
				buildAuthStatusBranch(),
				`touch ${shellQuote(path.join(dir, "launched"))}`,
				buildUsageBranch({ session: 12, week: 3 }),
			].join("\n"),
			{ mode: 0o755 },
		);
	});

	async function probeUnder(env: Record<string, string>) {
		for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
		return await probeUsage({ configDir: seat(), claudeBin: quick });
	}

	it.each(REFUSED_AUTH)(
		"fails under %s, launching nothing",
		async (name, env) => {
			const r = await probeUnder(env);
			expect(r.outcome).toBe("failed");
			expect(r.error).toContain(`${name} is set`);
			expect(launched()).toBe(false);
		},
	);

	it("fails under an apiKeyHelper in the seat's settings", async () => {
		writeSeatHelper(seat());
		const r = await probeUnder({});
		expect(r.error).toContain("apiKeyHelper");
		expect(launched()).toBe(false);
	});

	it("reads as logged out where `auth status` reports authMethod none, launching nothing (#5940)", async () => {
		const r = await probeUnder({ WFC_FAKE_AUTH_NO_LOGIN: "1" });
		expect(r.outcome).toBe("logged-out");
		expect(r.error).toContain("the seat is not logged in");
		expect(launched()).toBe(false);
	});

	it.each(ADMITTED_AUTH)("probes on %s", async (_name, env) => {
		const r = await probeUnder(env);
		expect(r.outcome).toBe("finished");
		expect(launched()).toBe(true);
	});
});

it("gives the probe's process longer than its login check and its probe may take together (#8577)", () => {
	fs.mkdirSync(seat());
	writeExpiry(seat(), Date.now() - 60_000);
	const limits: number[] = [];
	launchAuthRefusal({
		bin: hanging,
		env: { CLAUDE_CONFIG_DIR: seat() },
		cwd: dir,
		bg: false,
		spawn: (_file, _args, { timeout }) => {
			limits.push(timeout);
			return {
				status: 0,
				signal: null,
				stdout: "",
				stderr: "",
				error: undefined,
			};
		},
	});
	expect(limits).toHaveLength(2);
	const steps = [...limits, PROBE_TIMEOUT_MS];
	expect(PROBE_CHILD_TIMEOUT_MS).toBeGreaterThan(
		steps.reduce((sum, ms) => sum + ms, 0),
	);
});
