// @vitest-environment node
// full-sweep-only: #6064
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildHostCache,
	cacheGits,
	fx,
	hostEnv,
	probeRun,
	ROOTED_DESCRIBE,
	ROOTED_SHARDS,
	rootedScripts,
} from "./lib/host-root-plugin-cache-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { shellQuote } from "./lib/sh-quote.mts";

buildHostCache();

describe("the seam, from a plugin cache outside the host", () => {
	it("resolves the host from the working directory when CLAUDE_PROJECT_DIR is unset", () => {
		const r = keptSpawn("boundary").spawnSync(
			process.execPath,
			[
				"-e",
				`process.stdout.write(require(${JSON.stringify(path.join(fx.cache, "scripts", "lib", "host-root.js"))}).hostRoot())`,
			],
			{ cwd: fx.host, env: hostEnv(), encoding: "utf8" },
		);
		expect(r.stderr).toBe("");
		expect(r.stdout).toBe(fx.host);
	});

	it("does NOT resolve the cache, though the cache is a git repository of its own", () => {
		const r = keptSpawn("boundary").spawnSync(
			process.execPath,
			[
				"-e",
				`process.stdout.write(require(${JSON.stringify(path.join(fx.cache, "scripts", "lib", "host-root.js"))}).hostRoot())`,
			],
			{ cwd: fx.host, env: hostEnv(), encoding: "utf8" },
		);
		expect(r.stdout).not.toContain(fx.cache);
	});

	it("dereferences a symlinked CLAUDE_PROJECT_DIR, trailing slash and all", () => {
		const r = keptSpawn("boundary").spawnSync(
			process.execPath,
			[
				"-e",
				`process.stdout.write(require(${JSON.stringify(path.join(fx.cache, "scripts", "lib", "host-root.js"))}).hostRoot())`,
			],
			{
				cwd: fx.cache,
				env: hostEnv({ CLAUDE_PROJECT_DIR: `${fx.hostLink}/` }),
				encoding: "utf8",
			},
		);
		expect(r.stdout).toBe(fx.host);
	});

	it("falls open to the working directory where no repository answers, never to the cache", () => {
		const nowhere = path.join(fx.tmp, "nowhere");
		fs.mkdirSync(nowhere, { recursive: true });
		const r = keptSpawn("boundary").spawnSync(
			process.execPath,
			[
				"-e",
				`process.stdout.write(require(${JSON.stringify(path.join(fx.cache, "scripts", "lib", "host-root.js"))}).hostRoot())`,
			],
			{
				cwd: nowhere,
				env: hostEnv({ GIT_CEILING_DIRECTORIES: fx.tmp }),
				encoding: "utf8",
			},
		);
		expect(r.stdout).toBe(nowhere);
		expect(r.stdout).not.toContain(fx.cache);
	});

	it("gr_root answers the same, byte for byte", () => {
		const r = spawnSync(
			"bash",
			[
				"-c",
				`source ${shellQuote(path.join(fx.cache, "scripts", "lib", "guard-root.sh"))}; gr_root`,
			],
			{ cwd: fx.host, env: hostEnv(), encoding: "utf8" },
		);
		expect(r.stdout).toBe(fx.host);
	});

	it("host_root() answers the same in Python", () => {
		const r = spawnSync(
			"python3",
			[
				"-c",
				"import sys; sys.path.insert(0, sys.argv[1]); from host_root import host_root; sys.stdout.write(host_root())",
				path.join(fx.cache, "scripts", "lib"),
			],
			{ cwd: fx.host, env: hostEnv(), encoding: "utf8" },
		);
		expect(r.stderr).toBe("");
		expect(r.stdout).toBe(fx.host);
	});
});

describe("the findings the seam closes", () => {
	it("F24 — the rule store is the host's, not the plugin's", () => {
		const r = spawnSync(
			"bash",
			[
				"-c",
				`source ${shellQuote(path.join(fx.cache, "scripts", "lib", "rule-text.sh"))}; rule_text adopter-rule`,
			],
			{ cwd: fx.host, env: hostEnv(), encoding: "utf8" },
		);
		expect(r.stdout).toBe("THE ADOPTER'S OWN RULE.");
	});

	it("F23 — the origin remote is read from the host, not the script's directory", () => {
		const r = spawnSync(
			"bash",
			[path.join(fx.cache, "scripts", "link-sub-issue.sh"), "1", "2"],
			{
				cwd: fx.host,
				env: hostEnv({
					WFC_GH: "true",
					WFC_LINK_RETRIES: "1",
					WFC_LINK_SLEEP: "0",
				}),
				encoding: "utf8",
			},
		);
		expect(r.stderr).not.toContain("could not read owner/name");
	});

	it("F20 — the arbiter files its state under the host, not the cache", () => {
		const r = keptSpawn("boundary").spawnSync(
			process.execPath,
			[
				"-e",
				`const a = require(${JSON.stringify(path.join(fx.cache, "scripts", "lib", "arbiter-core.js"))}); process.stdout.write(JSON.stringify([a.repoRoot(), a.stateDir()]))`,
			],
			{
				cwd: fx.host,
				env: hostEnv({ CLAUDE_CONFIG_DIR: path.join(fx.tmp, "config") }),
				encoding: "utf8",
			},
		);
		const [root, state] = JSON.parse(r.stdout);
		expect(root).toBe(fx.host);
		expect(state).not.toContain(path.basename(fx.cache));
	});
});

describe(ROOTED_DESCRIBE, () => {
	it("finds at least the scripts the conversion touched", () => {
		expect(rootedScripts().length).toBeGreaterThan(20);
	});

	it("has one shard file for each of the ROOTED_SHARDS shards, so no rooted script goes untested", () => {
		const shards = fs
			.readdirSync(__dirname)
			.filter((f) => /^host-root-plugin-cache-rooted-\d+\.test\.ts$/.test(f))
			.sort();
		expect(shards).toEqual(
			Array.from(
				{ length: ROOTED_SHARDS },
				(_, i) => `host-root-plugin-cache-rooted-${i}.test.ts`,
			).sort(),
		);
		for (let i = 0; i < ROOTED_SHARDS; i++)
			expect(
				fs.readFileSync(
					path.join(__dirname, `host-root-plugin-cache-rooted-${i}.test.ts`),
					"utf8",
				),
			).toContain(`rootedScriptCases(${i});`);
	});

	it("catches a git aimed at the cache, by cwd or by -C", () => {
		const planted = path.join(fx.cache, "scripts", "planted-stray-git.js");
		fs.writeFileSync(
			planted,
			`const cp = require("node:child_process");
try { cp.execFileSync("git", ["-C", __dirname, "status"], { stdio: "ignore" }); } catch {}
try { cp.spawnSync("git", ["status"], { cwd: __dirname, stdio: "ignore" }); } catch {}
`,
		);
		try {
			expect(cacheGits(probeRun(planted).gits)).toHaveLength(2);
		} finally {
			fs.rmSync(planted, { force: true });
		}
	});
});
