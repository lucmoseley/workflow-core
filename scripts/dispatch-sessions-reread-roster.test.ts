// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	agentsListing,
	dispatchFixture,
	SELF_SESSION_ID,
} from "./lib/dispatch-sessions-testkit.ts";

const fx = dispatchFixture();
const { stubClaude, buildBaseEnv, runCore } = fx;

describe("the roster remedy on a refusal (mantahostels#2588)", () => {
	it("offers the roster SIGTERM route when the re-read refuses a member", async () => {
		stubClaude({ agentsJson: agentsListing(true) });
		fs.writeFileSync(fx.meminfo, "MemAvailable:    10 kB\n");
		const r = await runCore(["sonnet", "/implement 341"]);
		expect(r.stderr).toContain("check-ghost-jobs.js");
		expect(r.stderr).toContain("replPid");
		expect(r.stderr).toContain("SIGTERM");
		expect(r.stderr).toContain("roster:");
	});

	it("offers it on the already-dispatched refusal too", async () => {
		stubClaude({});
		await runCore(["sonnet", "/implement 341"]);
		const second = await runCore(["sonnet", "/implement 341"]);
		expect(second.code).toBe(4);
		expect(second.stderr).toContain("check-ghost-jobs.js");
		expect(second.stderr).toContain("replPid");
	});

	it("names the ghost-job checker by its plugin-root path in an install (#1289)", async () => {
		stubClaude({});
		const root = path.join(fx.dir, "plugins", "w f c");
		await runCore(["sonnet", "/implement 341"]);
		const second = await runCore(["sonnet", "/implement 341"], {
			WFC_SCRIPT_ROOT: root,
		});
		expect(second.stderr).toContain(
			`    node '${root}/scripts/check-ghost-jobs.js'\n`,
		);
	});

	it("prints it once, however many members a set refuses", async () => {
		stubClaude({ agentsJson: agentsListing(true) });
		fs.writeFileSync(fx.meminfo, "MemAvailable:    10 kB\n");
		const r = await runCore([
			"sonnet",
			"/implement 341",
			"opus",
			"/wayfinder 1114",
		]);
		expect(r.stderr).toContain("REFUSED: /implement 341");
		expect(r.stderr).toContain("REFUSED: /wayfinder 1114");
		expect(r.stderr.split("check-ghost-jobs.js")).toHaveLength(2);
	});

	it("says nothing about a roster on a launch that is not refused", async () => {
		stubClaude({});
		const r = await runCore(["sonnet", "/implement 341"]);
		expect(r.stderr).not.toContain("check-ghost-jobs.js");
	});

	it("names the gap rather than going quiet where no roster file exists", async () => {
		stubClaude({ agentsJson: agentsListing(true) });
		fs.writeFileSync(fx.meminfo, "MemAvailable:    10 kB\n");
		const r = await fx.runCoreUnder(["sonnet", "/implement 341"], {
			cwd: fx.dir,
			env: { ...buildBaseEnv(), HOME: fx.dir },
		});
		expect(r.stderr).toContain("none under");
	});

	it("lists the roster of every plan dir, .claude12 included, and of no other dir (#2580)", async () => {
		stubClaude({ agentsJson: agentsListing(true) });
		fs.writeFileSync(fx.meminfo, "MemAvailable:    10 kB\n");
		const home = path.join(fx.dir, "home");
		const roster = (dir: string) =>
			path.join(home, dir, "daemon", "roster.json");
		for (const dir of [".claude", ".claude3", ".claude12", ".claude-exp-a"]) {
			fs.mkdirSync(path.dirname(roster(dir)), { recursive: true });
			fs.writeFileSync(roster(dir), "{}");
		}
		const r = await runCore(["sonnet", "/implement 341"], { HOME: home });
		expect(r.code).toBe(0);
		expect(r.stderr).toContain("REFUSED: /implement 341");
		for (const dir of [".claude", ".claude3", ".claude12"]) {
			expect(r.stderr).toContain(`    roster: ${roster(dir)}\n`);
		}
		expect(r.stderr).not.toContain(".claude-exp-a");
		expect(r.stderr).not.toContain("none under");
	});

	it("names an unset HOME rather than aborting the refusal (#2580)", async () => {
		stubClaude({ agentsJson: agentsListing(true) });
		fs.writeFileSync(fx.meminfo, "MemAvailable:    10 kB\n");
		const env = buildBaseEnv();
		delete env.HOME;
		const r = await fx.runCoreUnder(["sonnet", "/implement 341"], {
			cwd: fx.dir,
			env,
		});
		expect(r.code).toBe(0);
		expect(r.stderr).toContain("HOME unset or unreadable");
	});

	it("names a HUNG-JOB inline, with its roster path, on a refusal (mantahostels#2598)", async () => {
		const hungSessionId = "hung-0000-0000-0000-000000000000";
		stubClaude({
			agentsJson: JSON.stringify([
				{ sessionId: SELF_SESSION_ID, pid: 1 },
				{ sessionId: hungSessionId, pid: 4242 },
			]),
		});
		fs.writeFileSync(fx.meminfo, "MemAvailable:    10 kB\n");

		const configDir = path.join(fx.dir, "hung-config");
		fs.mkdirSync(path.join(configDir, "jobs", "job1"), { recursive: true });
		const at = new Date(Date.now() - 60 * 60_000).toISOString();
		fs.writeFileSync(
			path.join(configDir, "jobs", "job1", "state.json"),
			JSON.stringify({
				state: "working",
				sessionId: hungSessionId,
				intent: "/implement 9999",
				createdAt: at,
				updatedAt: at,
			}),
		);

		const r = await fx.runCoreUnder(["sonnet", "/implement 341"], {
			cwd: fx.dir,
			env: buildBaseEnv({
				CLAUDE_CONFIG_DIR: configDir,
				WFC_CLAUDE_CONFIG_A: configDir,
				WFC_CLAUDE_CONFIG_B: configDir,
				WFC_CLAUDE_CONFIG_C: configDir,
			}),
		});

		expect(r.stderr).toContain("/implement 9999");
		expect(r.stderr).toContain(`session ${hungSessionId}`);
		expect(r.stderr).toContain("roster:");
		expect(r.stderr).not.toContain("check-ghost-jobs.js");
	});

	it("falls back to the second command where nothing reads as hung", async () => {
		stubClaude({ agentsJson: agentsListing(true) });
		fs.writeFileSync(fx.meminfo, "MemAvailable:    10 kB\n");
		const r = await runCore(["sonnet", "/implement 341"]);
		expect(r.stderr).toContain("check-ghost-jobs.js");
	});
});
