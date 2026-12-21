// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { writeCostTable } from "./lib/cost-table-testkit.ts";
import {
	KEY_VAR,
	overflowFixture,
} from "./lib/dispatch-sessions-overflow-testkit.ts";

const {
	fx,
	seat,
	label,
	secrets,
	overflowEnv,
	stub,
	dispatch,
	throughLoop,
	readStoredJobIds,
	readHeadlessLaunches,
	readBgLaunches,
	readAnyLaunches,
	helperOf,
} = overflowFixture();
const { buildBaseEnv, readArgvLines } = fx;

describe("an overflow seat (#2610)", () => {
	it("skips the probe and the cap, launching claude -p under the plan dir with the key's helper, its name, its budget, and no key in its environment (#4580)", async () => {
		stub({ session: "100", week: "100" });
		const r = throughLoop(1, {
			...overflowEnv(200),
			[KEY_VAR]: "sk-in-the-caller",
			ANTHROPIC_API_KEY: "sk-in-the-shell",
		});
		expect(r.failed).toBeNull();
		expect(r.out).toContain(`Budget OK: ${label()} fits 20; headroom $200.00.`);
		expect(r.out).not.toMatch(/Allowance OK|Advisor/);
		expect(readArgvLines().some((l) => l.includes("--debug-file"))).toBe(false);
		const [launch, ...more] = await readHeadlessLaunches(1);
		expect(more).toEqual([]);
		expect(readBgLaunches()).toEqual([]);
		const helper = helperOf(launch);
		expect(launch?.flags["--name"]).toBe("Overflow · /implement 341");
		expect(launch?.flags["--max-budget-usd"]).toBe("200");
		expect(helper).toMatch(
			/\/lib\/overflow-key\.js'? '?WFC_TEST_OVERFLOW_KEY'? /,
		);
		expect(helper).toContain(secrets());
		const env = launch?.env ?? {};
		expect(env.CLAUDE_CONFIG_DIR).toBe(seat());
		expect(env).not.toHaveProperty(KEY_VAR);
		expect(env).not.toHaveProperty("ANTHROPIC_API_KEY");
		expect(env).not.toHaveProperty("CLAUDE_CODE_SESSION_ID");
		expect(r.launched.map((l) => l.jobId)).toEqual(readStoredJobIds());
	});

	it("starts the session in a fresh worktree detached at origin/main, as a plan launch does (#4245)", async () => {
		const { main } = fx;
		stub();
		const r = await dispatch(1, overflowEnv(200));
		expect(r.failed).toBeNull();
		expect(await readHeadlessLaunches(1)).toHaveLength(1);
		const [cwd = ""] = fx.launchCwds();
		expect(path.dirname(cwd)).toBe(
			fs.realpathSync(path.join(fx.dir, ".claude", "worktrees")),
		);
		expect(
			spawnSync("git", ["rev-parse", "HEAD"], {
				cwd,
				encoding: "utf8",
			}).stdout.trim(),
		).toBe(main);
	});

	it("sizes the set from the batch's checkout's table, whichever checkout the loop's env names (#3700)", async () => {
		stub();
		const elsewhere = path.join(fx.dir, "elsewhere");
		writeCostTable(elsewhere, { meanUsd: 100, quantilesUsd: [1, 100] });
		const r = await dispatch(1, {
			...overflowEnv(200),
			CLAUDE_PROJECT_DIR: elsewhere,
		});
		expect(r.failed).toBeNull();
		expect(r.out).toContain(`Budget OK: ${label()} fits 20; headroom $200.00.`);
	});

	it("prints the overflow launch on a dry run, run on its own Node", async () => {
		stub();
		const r = await fx.runCoreUnder(["--dry-run", "opus", "/implement 341"], {
			cwd: process.cwd(),
			env: buildBaseEnv(overflowEnv(200)),
		});
		expect(r.code).toBe(0);
		expect(r.stdout).toContain(` ${process.execPath} `);
		expect(r.stdout).toMatch(
			/^would launch: env -u WFC_REPO_ROOT -u CLAUDE_PROJECT_DIR -u WFC_DISPATCH_ROOT -u ANTHROPIC_API_KEY -u WFC_TEST_OVERFLOW_KEY -u CLAUDE_CODE_SESSION_ID \S+ \S+\/lib\/headless-sessions\.js launch --key WFC_TEST_OVERFLOW_KEY --cwd \. --budget 200 '--name=\/implement 341' -- '\/implement 341'$/m,
		);
		expect(readAnyLaunches()).toEqual([]);
	});
});
