// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dispatchFixture, SCRIPT } from "./lib/dispatch-sessions-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { shellQuote } from "./lib/sh-quote.mts";

const fx = dispatchFixture();
const {
	stubClaude,

	buildBaseEnv,

	launchCwds,
	readArgvLines,

	runCore,
} = fx;

describe("the session's directory (#4245)", () => {
	const git = (cwd: string, ...args: string[]) =>
		execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

	it("starts each member in a fresh worktree detached at origin/main", async () => {
		const { main } = fx;
		stubClaude({});
		const r = await runCore([
			"sonnet",
			"/implement 341",
			"opus",
			"/wayfinder 1114",
		]);
		expect(r.code).toBe(0);
		const cwds = launchCwds();
		expect(cwds).toHaveLength(2);
		expect(new Set(cwds).size).toBe(2);
		const worktrees = fs.realpathSync(
			path.join(fx.dir, ".claude", "worktrees"),
		);
		for (const [cwd, name] of [
			[cwds[0], /^implement-341-[0-9a-f]{6}$/],
			[cwds[1], /^wayfinder-1114-[0-9a-f]{6}$/],
		] as const) {
			expect(path.dirname(cwd)).toBe(worktrees);
			expect(path.basename(cwd)).toMatch(name);
			expect(git(cwd, "rev-parse", "HEAD")).toBe(main);
			expect(() => git(cwd, "symbolic-ref", "-q", "HEAD")).toThrow();
		}
		expect(git(fx.dir, "status", "--porcelain", "-uno")).toBe("");
	});

	it("starts a one-member set --into an existing session worktree, cutting none (#4385)", async () => {
		stubClaude({});
		const cut = runInProcess(
			path.join(path.dirname(SCRIPT), "session-checkout.js"),
			["cut", "dead-341"],
			{ cwd: fx.dir, env: buildBaseEnv() },
		);
		expect(cut.status, cut.stderr).toBe(0);
		const dead = cut.stdout.trim();

		const r = await runCore(["--into", dead, "opus", "/implement 343"]);

		expect(r.code, r.stderr).toBe(0);
		expect(launchCwds()).toEqual([dead]);
		expect(
			fs
				.readdirSync(path.join(fx.dir, ".claude", "worktrees"))
				.filter((d) => !d.startsWith(".")),
		).toEqual([path.basename(dead)]);
	});

	it("refuses --into for a set of more than one member, naming the member count", async () => {
		stubClaude({});
		const r = await runCore([
			"--into",
			fx.dir,
			"sonnet",
			"/implement 341",
			"opus",
			"/implement 342",
		]);
		expect(r.code).toBe(2);
		expect(r.stderr).toContain(
			"--into starts one session in one worktree; this set has 2 members",
		);
		expect(launchCwds()).toEqual([]);
	});

	it("refuses a refill-loop member whose lockfile has no store at once, running no install, then launches it once warmed (#4318)", async () => {
		git(fx.dir, "checkout", "-q", "--detach", "origin/main");
		fs.writeFileSync(path.join(fx.dir, "package-lock.json"), "lock-1\n");
		git(fx.dir, "add", "package-lock.json");
		git(fx.dir, "commit", "-qm", "lockfile");
		git(fx.dir, "push", "-q", "origin", "HEAD:main");
		const installs = path.join(fx.dir, "npm-installs");
		const npm = path.join(fx.dir, "npm-stub");
		fs.writeFileSync(
			npm,
			`#!/bin/sh\nmkdir node_modules && pwd >> ${shellQuote(installs)}\n`,
		);
		fs.chmodSync(npm, 0o755);
		const env = {
			WFC_NPM: npm,
			WFC_DISPATCH_NO_BUILD: "1",
		};
		const readInstalls = () => readArgvLines(installs);
		stubClaude({});

		const cold = await runCore(["sonnet", "/implement 341"], env);

		expect(cold.code).toBe(0);
		expect(cold.stderr).toContain(
			"REFUSED: /implement 341 — not launching this member.\n  session checkout: no dependency store stands for this lockfile yet",
		);
		expect(readInstalls()).toEqual([]);
		expect(launchCwds()).toEqual([]);

		const warm = runInProcess(
			path.join(path.dirname(SCRIPT), "session-checkout.js"),
			["warm"],
			{ cwd: fx.dir, env: buildBaseEnv(env) },
		);
		expect(warm.status, warm.stderr).toBe(0);
		expect(readInstalls()).toHaveLength(1);

		const warmed = await runCore(["sonnet", "/implement 341"], env);

		expect(warmed.code).toBe(0);
		expect(launchCwds()).toHaveLength(1);
		expect(readInstalls()).toHaveLength(1);
	});

	it("leaves the loop's no-build switch out of a launched session's environment (#4318)", async () => {
		const envLog = path.join(fx.dir, "launch-env");
		stubClaude({ envLog });
		await runCore(["sonnet", "/implement 342"], { WFC_DISPATCH_NO_BUILD: "1" });
		const env = fs.readFileSync(envLog, "utf8");
		expect(env).toContain("WFC_CLAUDE_BIN=");
		expect(env).not.toContain("WFC_DISPATCH_NO_BUILD");
	});

	it("leaves the dispatcher's root out of a launched session's environment, so a daemon it starts cannot hand that root to jobs in other repositories (#4595)", async () => {
		const envLog = path.join(fx.dir, "launch-env");
		stubClaude({ envLog });
		await runCore(["sonnet", "/implement 342"], {
			WFC_REPO_ROOT: fx.dir,
			CLAUDE_PROJECT_DIR: fx.dir,
			WFC_DISPATCH_ROOT: fx.dir,
		});
		const env = fs.readFileSync(envLog, "utf8");
		expect(env).toContain("WFC_CLAUDE_BIN=");
		for (const v of [
			"WFC_REPO_ROOT",
			"CLAUDE_PROJECT_DIR",
			"WFC_DISPATCH_ROOT",
		])
			expect(env).not.toMatch(new RegExp(`^${v}=`, "m"));
	});

	it("refuses a member it finds no directory for, naming why", async () => {
		const outside = fs.mkdtempSync(path.join(os.tmpdir(), "not-a-repo-"));
		stubClaude({});
		const r = await fx.runCoreUnder(["sonnet", "/implement 341"], {
			cwd: outside,
			env: buildBaseEnv(),
		});
		fs.rmSync(outside, { recursive: true });
		expect(r.code).toBe(0);
		expect(r.stderr).toContain(
			`REFUSED: /implement 341 — not launching this member.\n  session checkout: ${outside} is in no main checkout git can name — run this from inside the repository\n`,
		);
		expect(launchCwds()).toEqual([]);
	});
});
