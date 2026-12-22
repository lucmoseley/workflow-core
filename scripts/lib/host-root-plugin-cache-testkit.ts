import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keptSpawn } from "./kept-spawn.js";
import { isApparatus } from "./suite-apparatus.js";
import { isJsPath } from "./test-kind.mts";

export const REPO = path.resolve(__dirname, "..", "..");

export const fx = {
	tmp: "",
	cache: "",
	host: "",
	hostLink: "",
	probe: "",
};

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });

export const hostEnv = (extra: NodeJS.ProcessEnv = {}) => {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		HOME: path.join(fx.tmp, "home"),
		...extra,
	};
	if (!("CLAUDE_PROJECT_DIR" in extra)) delete env.CLAUDE_PROJECT_DIR;
	delete env.WFC_REPO_ROOT;
	delete env.WFC_RULES_DIR;
	return env;
};

export const buildHostCache = () => {
	beforeAll(() => {
		const tmp = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "wfc-plugin-")),
		);
		fx.tmp = tmp;
		fs.mkdirSync(path.join(tmp, "home"), { recursive: true });

		const cache = path.join(tmp, "plugins", "cache", "workflow-core@1.0.0");
		fx.cache = cache;
		fs.mkdirSync(cache, { recursive: true });
		fs.cpSync(path.join(REPO, "scripts"), path.join(cache, "scripts"), {
			recursive: true,
			filter: (src) => !src.includes("__pycache__"),
		});
		git(cache, "init", "-q");
		git(cache, "config", "user.email", "cache@example.invalid");
		git(cache, "config", "user.name", "Cache");
		fs.symlinkSync(
			path.join(REPO, "node_modules"),
			path.join(cache, "node_modules"),
		);

		const host = path.join(tmp, "adopter");
		fx.host = host;
		fs.mkdirSync(path.join(host, "docs", "agents", "rules"), {
			recursive: true,
		});
		fs.mkdirSync(path.join(host, ".claude"), { recursive: true });
		fs.writeFileSync(path.join(host, "CLAUDE.md"), "# Adopter\n");
		fs.writeFileSync(
			path.join(host, ".claude", "workflow-core.json"),
			JSON.stringify({
				contract: 1,
				login: "owner",
				tracker: "owner/repo",
				name: "adopter",
			}),
		);
		fs.writeFileSync(
			path.join(host, "docs", "agents", "rules", "adopter-rule.txt"),
			"THE ADOPTER'S OWN RULE.\n",
		);
		git(host, "init", "-q");
		git(host, "config", "user.email", "adopter@example.invalid");
		git(host, "config", "user.name", "Adopter");
		git(host, "remote", "add", "origin", "git@github.com:owner/repo.git");
		git(host, "add", "-A");
		git(host, "commit", "-qm", "first");

		fx.hostLink = path.join(tmp, "adopter-link");
		fs.symlinkSync(host, fx.hostLink);

		fx.probe = path.join(tmp, "probe.cjs");
		fs.writeFileSync(
			fx.probe,
			`const fs = require("node:fs");
const cp = require("node:child_process");
const reads = [];
const gits = [];
for (const fn of ["readFileSync", "existsSync", "readdirSync", "statSync", "realpathSync"]) {
	const orig = fs[fn];
	fs[fn] = (p, ...rest) => {
		if (typeof p === "string") reads.push(p);
		return orig.call(fs, p, ...rest);
	};
}
/* Where each git subprocess asks from: its cwd, and every -C argument. */
for (const fn of ["spawnSync", "execFileSync", "spawn", "execFile", "execSync", "exec"]) {
	const orig = cp[fn];
	cp[fn] = (cmd, ...rest) => {
		const args = Array.isArray(rest[0]) ? rest[0] : [];
		const opts = rest.find((r) => r && typeof r === "object" && !Array.isArray(r)) || {};
		const words = typeof cmd === "string" && !args.length ? cmd.split(" ").filter(Boolean) : [cmd, ...args];
		if (String(words[0]).split("/").pop() === "git") {
			gits.push(typeof opts.cwd === "string" ? opts.cwd : process.cwd());
			words.forEach((w, i) => {
				if (w === "-C" && typeof words[i + 1] === "string") gits.push(words[i + 1]);
			});
		}
		return orig.call(cp, cmd, ...rest);
	};
}
let error = null;
let written = false;
const record = () => {
	if (written) return;
	written = true;
	fs.writeFileSync(process.argv[3], JSON.stringify({ error, reads, gits }));
};
/* Most of these scripts are checkers that RUN on require and exit on their own
 * verdict, so the record is written from the exit hook rather than after the
 * require that never returns. */
process.on("exit", record);
try {
	require(process.argv[2]);
} catch (e) {
	error = e && e.message ? e.message : String(e);
}
record();
`,
		);
	});

	afterAll(() => {
		if (fx.tmp) fs.rmSync(fx.tmp, { recursive: true, force: true });
	});
};

const isSeamCaller = (rel: string): boolean => {
	if (!isJsPath(rel) || isApparatus(rel)) return false;
	const text = fs.readFileSync(path.join(REPO, rel), "utf8");
	return /(?:require\(|from )["']\.(?:\/lib)?\/host-root(?:\.js)?["']/.test(
		text,
	);
};

export const rootedScripts = (): string[] => {
	const out: string[] = [];
	const walk = (dir: string) => {
		for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, e.name);
			if (e.isDirectory()) {
				if (e.name === "node_modules" || e.name === "__pycache__") continue;
				walk(full);
			} else if (e.isFile() && isSeamCaller(path.relative(REPO, full))) {
				out.push(path.relative(REPO, full));
			}
		}
	};
	walk(path.join(REPO, "scripts"));
	return out.sort();
};

// measured: at 7 shards the slowest took 8.2 to 11.9 s on CI, 2.7 s of it building the cache, #8184
export const ROOTED_SHARDS = 10;

const rootedShard = (shard: number): string[] =>
	rootedScripts().filter((_, k) => k % ROOTED_SHARDS === shard);

export const probeRun = (script: string) => {
	const record = path.join(
		fx.tmp,
		`probe-${path.relative(fx.cache, script).replace(/\W/g, "_")}.json`,
	);
	const r = keptSpawn("timeout").spawnSync(
		process.execPath,
		[fx.probe, script, record],
		{
			cwd: fx.host,
			env: hostEnv({ CLAUDE_CONFIG_DIR: path.join(fx.tmp, "config") }),
			encoding: "utf8",
			timeout: 20_000,
		},
	);
	expect(
		fs.existsSync(record),
		`${script} left no probe record; it exited ${r.status}: ${r.stderr}`,
	).toBe(true);
	return JSON.parse(fs.readFileSync(record, "utf8")) as {
		reads: string[];
		gits: string[];
	};
};

const within = (p: string, dir: string) =>
	p === dir || p.startsWith(`${dir}${path.sep}`);

const strayReads = (reads: string[]) => {
	const { cache, host } = fx;
	return reads
		.map((p) => path.resolve(host, p))
		.filter((p) => p.startsWith(`${cache}${path.sep}`))
		.filter(
			(p) =>
				!within(p, path.join(cache, "scripts")) &&
				!within(p, path.join(cache, "node_modules")) &&
				p !== path.join(cache, "hooks", "hooks.json") &&
				p !== path.join(cache, ".claude-plugin", "plugin.json") &&
				p !== path.join(cache, "docs", "code-standards-base.md") &&
				!within(p, path.join(cache, "docs", "agents", "rules")) &&
				p !== path.join(cache, "package.json"),
		);
};

export const cacheGits = (gits: string[]) =>
	gits.map((p) => path.resolve(fx.host, p)).filter((p) => within(p, fx.cache));

export const ROOTED_DESCRIBE =
	"every rooted script, loaded from the cache against the host";

export const rootedScriptCases = (shard: number) =>
	describe(ROOTED_DESCRIBE, () => {
		it.each(rootedShard(shard))(
			"%s reads no host content from inside the plugin cache",
			(rel) => {
				const { reads, gits } = probeRun(path.join(fx.cache, rel));
				expect(
					reads.length,
					`${rel} recorded no reads, so the case that follows proves nothing`,
				).toBeGreaterThan(0);
				expect(
					strayReads(reads),
					`${rel} read host content from the plugin cache`,
				).toEqual([]);
				expect(
					cacheGits(gits),
					`${rel} ran git against the plugin cache`,
				).toEqual([]);
			},
		);
	});
