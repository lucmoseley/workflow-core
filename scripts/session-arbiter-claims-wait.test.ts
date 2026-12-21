// @vitest-environment node
// #7725

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	freshSandbox,
	live,
	registerSession,
	SCRIPT,
	store,
	writeOracle,
} from "./lib/arbiter-testkit.ts";
import { throughFullPipe } from "./lib/full-pipe-testkit.ts";
import { buildWaiters } from "./lib/session-arbiter-claims-testkit.ts";

const sb = freshSandbox();

describe("wait: one call waits on an issue claim (#540)", () => {
	const { waitAs, wantOf, started, aliceHolds } = buildWaiters(sb);

	it("waits out a full non-blocking stdout pipe, keeping its verdict and its exit code (#1635)", () => {
		live(sb, "bob");
		const preload = path.join(sb.dir, "touch-stdout.js");
		fs.writeFileSync(preload, "process.stdout;\n");
		const seen = throughFullPipe(
			1,
			["--require", preload, SCRIPT, "wait", "540", "30"],
			{ cwd: sb.repo, env: { ...process.env, CLAUDE_CODE_SESSION_ID: "bob" } },
		);
		expect(seen).toMatch(/^NOT-HELD {2}issue #540 .*\nexit 4\n$/s);
	});

	it("exits CEILING naming the holder, and drops its want", async () => {
		aliceHolds();
		const r = await waitAs("bob", ["540", "0.3"]).done;
		expect(r.stdout).toMatch(/^CEILING {2}issue #540 — still held by alice/);
		expect(r.status).toBe(5);
		expect(wantOf("bob")).toBeNull();
	});

	it("names the holder at CEILING from the sessions registry when the oracle cannot be read (#3557)", async () => {
		aliceHolds();
		registerSession(sb, "alice", process.ppid, { name: "Wayfinder 1162" });
		const bin = writeOracle(path.join(sb.dir, "bin", "claude"), { exit: 3 });
		const r = await waitAs("bob", ["540", "0.3"], {
			WFC_CLAUDE_BIN: bin,
		}).done;
		expect(r.stdout).toMatch(
			/^CEILING .*still held by Wayfinder 1162 \(id alice/m,
		);
	});

	it("shows its want under `list` while it runs, and drops it when killed", async () => {
		aliceHolds();
		const w = waitAs("bob", ["540", "30"]);
		await started("bob");
		expect(wantOf("bob")).toMatch(/wants issue #540, claimed by alice/);
		w.child.kill("SIGTERM");
		expect((await w.done).status).toBe(143);
		expect(wantOf("bob")).toBeNull();
	});

	it("waits on the issue-claim register for a bare issue number", async () => {
		const alice = live(sb, "alice");
		store.claimIssue(540, alice);
		const bob = live(sb, "bob");
		store.claimIssue(540, bob);
		const w = waitAs("bob", ["540", "30"]);
		await started("bob");
		expect(wantOf("bob")).toMatch(/wants issue #540, claimed by alice/);
		store.releaseIssue(540, alice);
		const r = await w.done;
		expect(r.stdout).toMatch(/^RELEASED {2}issue #540/);
		expect(r.status).toBe(0);
		expect(wantOf("bob")).toBeNull();
	});

	it("exits NOT-HELD for an issue nobody else claims", async () => {
		live(sb, "bob");
		const r = await waitAs("bob", ["540", "30"]).done;
		expect(r.stdout).toMatch(/^NOT-HELD {2}issue #540/);
		expect(r.status).toBe(4);
	});

	it.each(["soon", "0", "Infinity"])(
		"refuses a ceiling of %s, which would not bound the wait, printing the wait usage",
		async (ceiling) => {
			live(sb, "bob");
			const r = await waitAs("bob", ["540", ceiling]).done;
			expect(r.stderr).toContain("usage: session-arbiter.js wait");
			expect(r.stdout).toBe("");
			expect(r.status).toBe(2);
		},
	);
});
