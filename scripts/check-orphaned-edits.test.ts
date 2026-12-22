// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { store } from "./lib/arbiter-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import {
	dirty,
	HOUR,
	loggedGit,
	orphanedEditsFixture,
	readFilings,
	run,
	sb,
} from "./lib/orphaned-edits-testkit.ts";

orphanedEditsFixture();

const SCRIPT = path.join(__dirname, "check-orphaned-edits.js");

describe("check-orphaned-edits", () => {
	it("says nothing at session start when there is no orphan", async () => {
		const r = await run([], true);
		expect(r.out).toBe("");
		expect(r.status).toBe(0);
		expect(readFilings()).toEqual([]);
	});

	it("files an orphan at session start but prints nothing, the report being npm run status's (#2038)", async () => {
		dirty("a.txt", 25);
		const r = await run([], true);
		expect(r.out).toBe("");
		expect(readFilings()).toHaveLength(1);
	});

	it("files nothing without --write, and says --write files it, taking no marker (#4449)", async () => {
		dirty("a.txt", 25);
		const r = await run([], false, {}, false);
		expect(r.out).toContain("triage:  not filed: `--write` files it");
		expect(readFilings()).toEqual([]);
		expect((await run()).out).toContain(
			"triage:  https://github.com/o/r/issues/7",
		);
		expect((await run([], false, {}, false)).out).toContain(
			"triage:  already filed: https://github.com/o/r/issues/7",
		);
	});

	it("reports a file unchanged for 24 hours, and not one unchanged for less", async () => {
		dirty("a.txt", 25);
		dirty("docs/b.md", 23);

		const r = await run();

		expect(r.out).toContain("ORPHANED-EDIT (1)");
		expect(r.out).toContain("a.txt — unchanged 25h");
		expect(r.out).not.toContain("docs/b.md");
		expect(r.status).toBe(0);
	});

	it("names the path, its age, the last known writer, and the inspect, commit and revert commands", async () => {
		dirty("a.txt", 72);
		fs.mkdirSync(store.paths.writesDir(), { recursive: true });
		fs.writeFileSync(store.paths.ledger("gone-session"), "a.txt\n");

		const r = await run();

		expect(r.out).toContain("a.txt — unchanged 3d");
		expect(r.out).toContain("last known writer: session gone-session");
		expect(r.out).toContain("inspect: git diff HEAD -- a.txt");
		expect(r.out).toContain(
			'commit:  git commit -m "<why, in plain language>" -- a.txt',
		);
		expect(r.out).toContain(
			"revert:  git restore --source=HEAD --staged --worktree -- a.txt",
		);
		expect(r.out).toContain("triage:  https://github.com/o/r/issues/7");
	});

	it("says the writer is unknown where no ledger names the file", async () => {
		dirty("a.txt", 30);
		expect((await run()).out).toContain("last known writer: unknown");
	});

	it("budgets the timeout hooks/hooks.json gives its SessionStart run (#4542)", () => {
		const hooks = fs.readFileSync(
			path.join(__dirname, "..", "hooks", "hooks.json"),
			"utf8",
		);
		const entry = JSON.parse(hooks)
			.hooks.SessionStart.flatMap((g: { hooks: object[] }) => g.hooks)
			.find((h: { command: string }) =>
				h.command.includes("check-orphaned-edits.js"),
			);
		const budget = /const HOOK_TIMEOUT_MS = ([\d_]+);/.exec(
			fs.readFileSync(SCRIPT, "utf8"),
		)?.[1];
		expect(entry.timeout * 1000).toBe(Number(budget?.replaceAll("_", "")));
		expect(entry.async).toBe(true);
	});

	describe("--hourly, the SessionStart run's throttle (#4367)", () => {
		const buildAt = (minutes: number) => ({
			WFC_NOW: new Date(
				Math.floor(Date.now() / HOUR) * HOUR + (30 + minutes) * 60_000,
			).toISOString(),
		});
		const hourly = (minutes = 0, json = false) =>
			run(["--hourly", ...(json ? ["--json"] : [])], !json, buildAt(minutes));

		it("skips the run inside the clock hour of the last one", async () => {
			await hourly();
			dirty("a.txt", 30);

			const r = await hourly(20, true);
			expect(JSON.parse(r.stdout)).toMatchObject({ walked: false });
			expect(readFilings()).toEqual([]);
		});

		it("runs once the clock hour has passed", async () => {
			await hourly();
			dirty("a.txt", 30);

			await hourly(60);
			expect(readFilings()).toHaveLength(1);
		});

		it("reads the git common dir once in a run that claims the hour and files (#7543)", async () => {
			dirty("a.txt", 30);
			const git = loggedGit();

			await run(["--hourly"], true, { ...buildAt(0), ...git.env });

			expect(readFilings()).toHaveLength(1);
			expect(
				git.calls().filter((c) => c.endsWith("--git-common-dir")),
			).toHaveLength(1);
		});

		it("lets one of two runs started together through", async () => {
			dirty("a.txt", 30);
			const child = () =>
				new Promise<string>((resolve) => {
					const p = keptSpawn("concurrent").spawn(
						process.execPath,
						[SCRIPT, "--hourly", "--json", "--write"],
						{
							cwd: sb.repo,
							env: {
								...process.env,
								...buildAt(0),
								GITHUB_ACTIONS: "",
								WFC_ORACLE_CACHE: "0",
								CLAUDE_PROJECT_DIR: sb.repo,
							},
						},
					);
					let out = "";
					p.stdout.on("data", (d) => {
						out += d;
					});
					p.on("close", () => resolve(out));
				});
			const outs = await Promise.all([child(), child()]);
			expect(outs.map((o) => JSON.parse(o).walked).sort()).toEqual([
				false,
				true,
			]);
		});

		it("never throttles a run without it", async () => {
			await hourly();
			dirty("a.txt", 30);

			await run([], false, buildAt(0));
			expect(readFilings()).toHaveLength(1);
		});
	});

	it("refuses a negative --hours as a bad invocation", async () => {
		const r = await run(["--hours", "-1"], false);
		expect(r.out).toContain("--hours must be a non-negative number");
		expect(r.status).toBe(2);
	});

	it("never writes or reverts the orphaned file", async () => {
		dirty("a.txt", 30, "precious weekend work\n");
		const before = fs.statSync(path.join(sb.repo, "a.txt")).mtimeMs;

		await run();
		await run();

		const file = path.join(sb.repo, "a.txt");
		expect(fs.readFileSync(file, "utf8")).toBe("precious weekend work\n");
		expect(fs.statSync(file).mtimeMs).toBe(before);
	});
});
