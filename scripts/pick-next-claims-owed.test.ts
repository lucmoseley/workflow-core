// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	installPickNextHarness,
	kit,
	kitHome,
	roots,
	run,
	stubBrokenRepo,
	stubRepo,
	writeJobState,
} from "./lib/pick-next-testkit.ts";

installPickNextHarness();

describe("owed work (mantahostels#1206)", () => {
	it("reports the stranded-claim count, never as a filter or sort input", async () => {
		kit.oracleSessions = ["self"];
		const r = await run({
			issues: [{ number: 1 }, { number: 2 }],
			staleFiles: {
				a: { path: "scripts/a.js", sessionId: "dead-1", hoursAgo: 24 },
			},
		});
		expect(r.out).toMatch(/stranded claims\s+1/);
		expect(r.order()).toEqual([1, 2]);
	});

	it("does not count a claim held by a listed session as stranded", async () => {
		kit.oracleSessions = ["self", "live"];
		const r = await run({
			issues: [{ number: 1 }],
			staleFiles: {
				a: { path: "scripts/a.js", sessionId: "live", hoursAgo: 24 },
			},
		});
		expect(r.out).toMatch(/stranded claims\s+0/);
	});

	it("counts a claim held by a listed-but-finished session, past the threshold", async () => {
		kit.oracleSessions = ["self", "done-1"];
		kit.oracleFinished = ["done-1"];
		const r = await run({
			issues: [{ number: 1 }],
			staleFiles: {
				a: { path: "scripts/a.js", sessionId: "done-1", hoursAgo: 24 },
			},
		});
		expect(r.out).toMatch(/stranded claims\s+1/);
	});

	it("prints unknown for stranded claims, as for live sessions, when this run's own session is not listed", async () => {
		kit.oracleSessions = ["other"];
		const r = await run({
			issues: [{ number: 1 }],
			staleFiles: {
				a: { path: "scripts/a.js", sessionId: "dead-1", hoursAgo: 24 },
			},
		});
		expect(r.out).toMatch(/stranded claims\s+unknown/);
		expect(r.out).toMatch(/live sessions\s+unknown/);
	});

	it("carries the same counts in --json under owedWork", async () => {
		kit.oracleSessions = ["self"];
		const r = await run(
			{
				issues: [{ number: 1 }],
				staleFiles: {
					a: { path: "scripts/a.js", sessionId: "dead-1", hoursAgo: 24 },
				},
			},
			["--json"],
		);
		const j = r.json();
		expect(j.owedWork).toEqual({
			strandedClaims: 1,
			strandedClaimsUnknown: null,
			strandedClaimsCarrying: 0,
			strandedClaimsCarryingUnknown: null,
			strandedWorktrees: 0,
		});
	});

	it("says in --json that git would not name the dirty files, rather than zero", async () => {
		kit.oracleSessions = ["self"];
		stubBrokenRepo();
		const r = await run(
			{
				issues: [{ number: 1 }],
				staleFiles: {
					a: { path: "scripts/a.js", sessionId: "dead-1", hoursAgo: 24 },
				},
			},
			["--json"],
		);
		const j = r.json();
		expect(j.owedWork.strandedClaims).toBe(1);
		expect(j.owedWork.strandedClaimsCarrying).toBeNull();
		expect(j.owedWork.strandedClaimsCarryingUnknown).toMatch(
			/would not report/,
		);
		expect(j.owedWork.strandedClaimsUnknown).toBeNull();
	});

	it("blames the oracle, not git, when the stranded count itself is unknown", async () => {
		kit.oracleFails = true;
		const j = (await run({ issues: [{ number: 1 }] }, ["--json"])).json();
		expect(j.owedWork.strandedClaims).toBeNull();
		expect(j.owedWork.strandedClaimsUnknown).toMatch(/oracle/);
		expect(j.owedWork.strandedClaimsCarryingUnknown).toBeNull();
	});

	it("names how many stranded claims carry uncommitted work", async () => {
		kit.oracleSessions = ["self"];
		stubRepo(["scripts/dirty.js"]);
		const r = await run({
			issues: [{ number: 1 }],
			staleFiles: {
				a: { path: "scripts/dirty.js", sessionId: "dead-1", hoursAgo: 24 },
				b: { path: "scripts/absent.js", sessionId: "dead-2", hoursAgo: 24 },
			},
		});
		expect(r.out).toMatch(/stranded claims\s+2, 1 carrying uncommitted work/);
	});

	it("says how many carry uncommitted work is unknown when git will not answer", async () => {
		kit.oracleSessions = ["self"];
		stubBrokenRepo();
		const r = await run({
			issues: [{ number: 1 }],
			staleFiles: {
				a: { path: "scripts/a.js", sessionId: "dead-1", hoursAgo: 24 },
			},
		});
		expect(r.out).toMatch(/stranded claims\s+1, unknown how many carrying/);
	});

	it("renders the counts with the worktree count unknown where a job store will not read", async () => {
		kit.oracleSessions = ["self"];
		const repo = kit.repoRoot as string;
		const git = (...args: string[]) =>
			spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], {
				cwd: repo,
			});
		git("commit", "-q", "--allow-empty", "-m", "base");
		const wt = path.join(kit.dir, "dirty-worktree");
		git("worktree", "add", "-q", "--detach", wt, "HEAD");
		fs.writeFileSync(path.join(wt, "half.txt"), "half done");
		writeJobState("j1", { state: "stopped", sessionId: "dead-1" });
		const store = path.join(kitHome(), ".claude", "jobs");
		fs.chmodSync(store, 0o000);
		let r: Awaited<ReturnType<typeof run>>;
		try {
			r = await run({
				issues: [{ number: 1 }],
				staleFiles: {
					a: { path: "scripts/a.js", sessionId: "dead-1", hoursAgo: 24 },
				},
			});
		} finally {
			fs.chmodSync(store, 0o755);
		}
		expect(r.out).toMatch(
			/stranded claims\s+1, \d+ carrying uncommitted work; unknown how many \(a job store would not read\) finished session worktree/,
		);
	});
});

describe("which tree the claims came from (mantahostels#703)", () => {
	const elsewhere = () => {
		kit.claimsRepo = fs.mkdtempSync(
			path.join(os.tmpdir(), "pick-next-worktree-"),
		);
		roots.push(kit.claimsRepo);
	};

	it("says so when the claim store resolves outside the pinned repo root", async () => {
		elsewhere();
		const r = await run({ issues: [{ number: 1, assignees: ["owner"] }] });
		expect(r.out).toMatch(/CLAIMS DEGRADED/);
		expect(r.out).toMatch(/not the tree this run's claims are filed under/);
		expect(r.out).toMatch(/Claims filed against .* are invisible/);
	});

	const linkedWorktree = () => {
		const canonical = kit.repoRoot as string;
		spawnSync(
			"git",
			[
				"-c",
				"user.email=t@example",
				"-c",
				"user.name=t",
				"commit",
				"-q",
				"--allow-empty",
				"-m",
				"base",
			],
			{ cwd: canonical },
		);
		const wt = path.join(kit.dir, "linked-worktree");
		spawnSync("git", ["worktree", "add", "-q", "--detach", wt, "HEAD"], {
			cwd: canonical,
		});
		kit.repoRoot = wt;
		kit.noProjectDir = true;
		kit.runCwd = wt;
		kit.claimsRepo = canonical;
		return { canonical: fs.realpathSync(canonical), wt: fs.realpathSync(wt) };
	};

	it("reads the canonical checkout's claims from inside a linked worktree", async () => {
		linkedWorktree();
		kit.oracleSessions = ["self", "alice"];
		const r = await run({
			issues: [{ number: 1, assignees: ["owner"] }, { number: 2 }],
			claims: { 1: "alice" },
		});
		expect(r.order()).not.toContain(1);
		expect(r.out).not.toMatch(/CLAIMS DEGRADED/);
	});

	it("says nothing from the canonical checkout with neither variable set", async () => {
		kit.noProjectDir = true;
		kit.runCwd = kit.repoRoot;
		const r = await run({ issues: [{ number: 1, assignees: ["owner"] }] });
		expect(r.out).not.toMatch(/CLAIMS DEGRADED/);
	});

	it("carries the divergence into --json", async () => {
		elsewhere();
		const j = (await run({ issues: [{ number: 1 }] }, ["--json"])).json();
		expect(j.claimsDegraded.storeElsewhere).toBe(true);
		expect(j.claimsDegraded.why).toMatch(/claim store resolves to/);
	});
});
