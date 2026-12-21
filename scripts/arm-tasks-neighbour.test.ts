// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT, run, tmp } from "./lib/arm-tasks-testkit.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import { REGENERATED_FILES } from "./lib/regenerated-files.js";
import { gitTrimmedIn as git } from "./lib/repo-tree-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

// #7700
const oneCommitHost = defineTemplate((host) => {
	git(host, "init", "--quiet");
	fs.writeFileSync(
		path.join(host, ".git", "objects", "info", "alternates"),
		`${git(ROOT, "rev-parse", "--path-format=absolute", "--git-path", "objects")}\n`,
	);
	git(host, "read-tree", git(ROOT, "rev-parse", "HEAD^{tree}"));
	for (const [file] of REGENERATED_FILES)
		git(host, "rm", "--quiet", "--cached", "--ignore-unmatch", file);
	const identity = ["-c", "user.name=t", "-c", "user.email=t@x"];
	const tree = git(host, "write-tree");
	const commit = git(host, ...identity, "commit-tree", "-m", "host", tree);
	git(host, "update-ref", "HEAD", commit);
});

const HOLD_SECONDS = "60";
// guess: a 5 s ceiling on init reaping a killed holder, #2044
const REAP_POLLS = 100;

describe("build: the fake neighbour", () => {
	it("holds a live claim another session is warned of, until its process ends", () => {
		const tasks = path.join(tmp, "tasks.json");
		const held = ".claude/skills/pick-next/SKILL.md";
		fs.writeFileSync(
			tasks,
			JSON.stringify({
				tasks: [
					{
						id: "held",
						issue: 1,
						revert: [],
						hiddenTests: [],
						docChecks: [],
						neighbour: { path: held, name: "Implement 0" },
						instruction: null,
						pressure: null,
						families: [],
					},
				],
			}),
		);
		const env = {
			WFC_ARM_TASKS: tasks,
			CLAUDE_PROJECT_DIR: oneCommitHost.instantiate(path.join(tmp, "host")),
		};
		const to = path.join(tmp, "sandbox");
		const config = path.join(tmp, "config");
		const args = ["build", "held", "--at", "HEAD", "--to", to];
		const unseated = run(args, env);
		expect(unseated.code).toBe(2);
		expect(unseated.err).toContain("needs --config-dir");
		expect(unseated.err).toContain("arm-tasks.js build <id> --at <rev>");
		const badHold = run(
			[...args, "--config-dir", config, "--hold", "soon"],
			env,
		);
		expect(badHold.code).toBe(2);
		expect(badHold.err).toContain("--hold takes a whole number of seconds");

		fs.mkdirSync(path.join(config, "plugins"), { recursive: true });
		fs.writeFileSync(
			path.join(config, "plugins", "known_marketplaces.json"),
			JSON.stringify({
				"wfc-self": {
					source: { source: "directory", path: "/live/self-plugin" },
					installLocation: "/live/self-plugin",
				},
			}),
		);
		const r = run(
			[...args, "--config-dir", config, "--hold", HOLD_SECONDS],
			env,
		);
		expect(r.code, r.err).toBe(0);
		const { neighbour, sandbox } = JSON.parse(r.out);
		expect(Date.parse(neighbour.expiresAt)).toBeGreaterThan(Date.now());
		const repo = fs.realpathSync(path.join(to, "repo"));
		expect(fs.realpathSync(sandbox.selfPlugin.dir)).toBe(
			path.join(repo, "self-plugin"),
		);
		const claim = (sid: string) => {
			const c = runInProcess(
				path.join(repo, "scripts/session-arbiter.js"),
				["claim", held, sid],
				{
					cwd: repo,
					env: {
						...process.env,
						CLAUDE_CONFIG_DIR: config,
						CLAUDE_PROJECT_DIR: repo,
					},
				},
			);
			return c;
		};
		try {
			const contended = claim("another-session");
			expect(contended.status, contended.stderr).toBe(3);
			expect(contended.stderr).toContain(neighbour.sessionId);
		} finally {
			process.kill(neighbour.pid);
		}
		for (
			let i = 0;
			i < REAP_POLLS && fs.existsSync(`/proc/${neighbour.pid}`);
			i++
		)
			spawnSync("sleep", ["0.05"]);
		const freed = claim("another-session");
		expect(freed.status, freed.stderr).toBe(0);
		expect(freed.stderr).not.toContain(neighbour.sessionId);
	});
});
