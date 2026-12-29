#!/usr/bin/env node

const fs = require("node:fs");
const { writeFileAtomic } = require("./lib/atomic-write.js");
const { scriptPath } = require("./lib/script-path.js");
const path = require("node:path");
const { NO_TIMEOUT, spawnOrThrow, spawnRaw } = require("./lib/child-spawn.js");
const { readCommit } = require("./lib/commit-sha.js");
const { execGit, gitReader, spawnGitSync } = require("./lib/git.js");
const { shellQuote } = require("./lib/sh-quote.mts");
const { resolveKey } = require("./lib/workflow-core-config.js");
const {
	readTrackerRemotes,
	fetchTrackerCommand,
} = require("./lib/tracker-remotes.js");
const {
	flagValue,
	parseOrExit,
	printExit,
	usageRefusal,
} = require("./lib/cli-args");
const { writeFd } = require("./lib/write-fd.js");
const { jobStorePath } = require("./lib/job-paths.js");
const { isUnder, relativeUnder } = require("./lib/is-under.mts");
const { escapeRe } = require("./lib/regex-group.mts");
const { REGENERATED_FILES } = require("./lib/regenerated-files.js");
const {
	SELF_PLUGIN_DIR,
	SELF_PLUGIN_ID,
	SELF_PLUGIN_MARKETPLACE,
	buildSelfMarketplaceEntry,
	selfPluginSetup,
} = require("./lib/core-hooks.js");
const {
	buildArmGuardEnv,
	firedDirIn,
	guardCodeDirIn,
} = require("./lib/arm-guard-code.mts");
const { pinGuardCode } = require("./lib/guard-code.js");
const { selfPluginRoot } = require("./lib/hook-env.js");
const { asObject, objectsIn } = require("./lib/json-shape.mts");
const { dataOrThrow, readJson, readText } = require("./lib/file-read.js");

const CONFIG_USAGE = `Usage: node ${scriptPath("build-arm-sandbox.js")} config --from <config dir> --to <new dir> [--override <path>=<file>]...`;
const TASK_USAGE = `Usage: node ${scriptPath("build-arm-sandbox.js")} task --repo <repo> --at <rev> --to <new dir> [--revert <sha>]... [--unapply <patch>]... [--issue <n>=<file>]... [--node-modules <dir>] [--config-dir <arm config dir>]`;
// guess, workflow-core#6533: the read-edges generator runs in ~8 s on this repo
const GENERATOR_TIMEOUT_MS = 120_000;

/** @type {import("./lib/cli-args").CliSpec} */
const CLI = {
	usage: `Usage: node ${scriptPath("build-arm-sandbox.js")} (config --from <dir> --to <dir> [--override <path>=<file>]... | task --repo <repo> --at <rev> --to <dir> [--revert <sha>]... [--unapply <patch>]... [--issue <n>=<file>]... [--node-modules <dir>] [--config-dir <dir>])`,
	commands: {
		config: {
			usage: CONFIG_USAGE,
			flags: { "--from": "value", "--to": "value", "--override": "list" },
		},
		task: {
			usage: TASK_USAGE,
			flags: {
				"--repo": "value",
				"--at": "value",
				"--to": "value",
				"--revert": "list",
				"--unapply": "list",
				"--issue": "list",
				"--node-modules": "value",
				"--config-dir": "value",
			},
		},
	},
};

const CONFIG_ENTRIES = [
	"CLAUDE.md",
	"settings.json",
	"keybindings.json",
	"statusline.sh",
	"skills",
	"plugins",
	"hooks",
];

const PATH_FILES = [
	"settings.json",
	"statusline.sh",
	"plugins/installed_plugins.json",
	"plugins/known_marketplaces.json",
];

/** @param {string} msg */
function fail(msg) {
	writeFd(2, `✗ ${msg}\n`);
	return 1;
}

/** @param {string} dir */
function isEmptyOrAbsent(dir) {
	return !fs.existsSync(dir) || fs.readdirSync(dir).length === 0;
}

/**
 * @param {string} src
 * @param {string} dst
 * @param {string[]} skipped
 * @param {Set<string>} [ancestry]
 */
function copyDereferenced(src, dst, skipped, ancestry = new Set()) {
	const real = readRealOrNull(src);
	if (real === null) {
		skipped.push(src);
		return;
	}
	const stat = fs.statSync(real);
	if (!stat.isDirectory()) {
		fs.copyFileSync(real, dst);
		fs.chmodSync(dst, stat.mode & 0o777);
		return;
	}
	if (ancestry.has(real)) {
		skipped.push(src);
		return;
	}
	fs.mkdirSync(dst, { recursive: true });
	const inner = new Set(ancestry).add(real);
	for (const name of fs.readdirSync(real))
		copyDereferenced(
			path.join(real, name),
			path.join(dst, name),
			skipped,
			inner,
		);
}

/**
 * @param {string} dir
 * @returns {string[]}
 */
function readSymlinksUnder(dir) {
	const out = [];
	for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, e.name);
		if (e.isSymbolicLink()) out.push(p);
		else if (e.isDirectory()) out.push(...readSymlinksUnder(p));
	}
	return out;
}

/**
 * @param {string} p
 * @returns {string | null}
 */
function readRealOrNull(p) {
	try {
		return fs.realpathSync(p);
	} catch {
		return null;
	}
}

/**
 * @param {string} from
 * @param {string} userDir
 * @param {string} dest
 * @param {string[]} skipped
 * @returns {Map<string, string>}
 */
function copyEntries(from, userDir, dest, skipped) {
	const copied = new Map();
	for (const entry of CONFIG_ENTRIES) {
		const src = [path.join(from, entry), path.join(userDir, entry)].find((p) =>
			fs.existsSync(p),
		);
		if (!src) continue;
		copyDereferenced(src, path.join(dest, entry), skipped);
		copied.set(entry, fs.realpathSync(src));
	}
	return copied;
}

/**
 * @param {Map<string, string>} copied
 * @param {string} from
 * @param {string} home
 * @param {string} dest
 * @returns {Map<string, string>}
 */
function liveAliases(copied, from, home, dest) {
	const configDirs = [
		path.resolve(from),
		...fs
			.readdirSync(home)
			.filter((n) => n.startsWith(".claude"))
			.map((n) => path.join(home, n)),
	];
	const aliases = new Map();
	for (const [entry, real] of copied) {
		const copy = path.join(dest, entry);
		aliases.set(real, copy);
		for (const dir of configDirs)
			if (readRealOrNull(path.join(dir, entry)) === real)
				aliases.set(path.join(dir, entry), copy);
		if (aliases.has(path.join(home, ".claude", entry)))
			for (const h of ['\\"$HOME\\"', '"$HOME"', "$HOME", "~"])
				aliases.set(`${h}/.claude/${entry}`, copy);
	}
	return aliases;
}

/**
 * @param {string} dest
 * @param {Map<string, string>} aliases
 * @param {string} home
 * @returns {string[]}
 */
function rewriteLivePaths(dest, aliases, home) {
	const spellings = [...aliases.keys()].sort((a, b) => b.length - a.length);
	const liveSpelling = new RegExp(
		`(?:${spellings.map(escapeRe).join("|")})(?=[/"]|$)`,
		"g",
	);
	const leftoverRef = new RegExp(
		`(?:\\$HOME|~|${escapeRe(home)})/\\.claude[^/"]*/[^"\\s]*`,
		"g",
	);
	const liveRefs = [];
	const hooks = path.join(dest, "hooks");
	const hookFiles = fs.existsSync(hooks)
		? fs
				.readdirSync(hooks, { withFileTypes: true })
				.filter((e) => e.isFile())
				.map((e) => path.join("hooks", e.name))
		: [];
	for (const rel of [...PATH_FILES, ...hookFiles]) {
		const p = path.join(dest, rel);
		const held = dataOrThrow(readText(p));
		if (held === null) continue;
		const text = held.replace(liveSpelling, (m) => String(aliases.get(m)));
		fs.writeFileSync(p, text);
		for (const [ref] of text.matchAll(leftoverRef))
			if (!ref.startsWith(dest)) liveRefs.push(`${rel}: ${ref}`);
	}
	return liveRefs;
}

/**
 * @param {string[]} specs
 * @param {string} dest
 * @returns {{ spec: string, target: string, file: string }[] | string}
 */
function parseOverrides(specs, dest) {
	const out = [];
	for (const spec of specs) {
		const eq = spec.indexOf("=");
		const rel = spec.slice(0, eq);
		const file = spec.slice(eq + 1);
		const target = path.resolve(dest, rel);
		if (eq <= 0 || !file || !relativeUnder(dest, target))
			return `--override takes <path inside the config dir>=<file>, got ${spec}`;
		out.push({ spec, target, file });
	}
	return out;
}

/**
 * @param {import("./lib/cli-args").Parsed} parsed
 * @returns {number}
 */
function buildConfig({ flags, lists }) {
	const from = flagValue(flags, "--from");
	const to = flagValue(flags, "--to");
	if (!from || !to)
		return printExit(
			usageRefusal(CONFIG_USAGE, "config needs --from and --to"),
		);
	const dest = path.resolve(to);
	const overrides = parseOverrides(lists["--override"] ?? [], dest);
	if (typeof overrides === "string")
		return printExit(usageRefusal(CONFIG_USAGE, overrides));
	const home = process.env.HOME;
	if (!home)
		return fail("HOME is not set, so there is no live ~/.claude to copy.");
	if (!isEmptyOrAbsent(to)) return fail(`${to} exists and is not empty.`);
	const absent = overrides.find(({ file }) => !fs.existsSync(file));
	if (absent) return fail(`--override ${absent.spec}: no file ${absent.file}`);
	fs.mkdirSync(dest, { recursive: true });

	/** @type {string[]} */
	const skipped = [];
	const copied = copyEntries(from, path.join(home, ".claude"), dest, skipped);
	for (const { target, file } of overrides) {
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.copyFileSync(fs.realpathSync(file), target);
	}
	const liveRefs = rewriteLivePaths(
		dest,
		liveAliases(copied, from, home, dest),
		home,
	);

	const links = readSymlinksUnder(dest);
	if (links.length > 0)
		return fail(`symlinks survived the copy: ${links.join(", ")}`);
	writeFd(
		1,
		`${JSON.stringify({ to: dest, copied: [...copied.keys()], skipped, liveRefs, login: "owed: no credentials are copied" }, null, 2)}\n`,
	);
	return 0;
}

/** @param {string} p */
function isInsideForbiddenTree(p) {
	let base = path.resolve(p);
	let rest = "";
	while (readRealOrNull(base) === null && path.dirname(base) !== base) {
		rest = path.join(path.basename(base), rest);
		base = path.dirname(base);
	}
	const real = path.join(readRealOrNull(base) ?? base, rest);
	const parts = real.split(path.sep);
	const configJobs = process.env.CLAUDE_CONFIG_DIR
		? jobStorePath(path.resolve(process.env.CLAUDE_CONFIG_DIR))
		: null;
	return (
		(configJobs !== null && isUnder(real, [configJobs], path.sep)) ||
		parts.some(
			(seg, i) =>
				seg.startsWith(".claude") &&
				(parts[i + 1] === "jobs" || parts[i + 1] === "worktrees"),
		)
	);
}

/**
 * @param {string} cwd
 * @param {string[]} args
 */
const git = (cwd, args) =>
	execGit(args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

/**
 * @param {string} repo
 * @returns {string}
 */
function readHooksPath(repo) {
	const r = gitReader(repo)(["config", "core.hooksPath"], [1]);
	if (!r.ok) throw new Error(`git config core.hooksPath: ${r.why}`);
	return r.out.trim() || "none";
}

/**
 * @param {string} repo
 * @param {string} rev
 */
function hasCommit(repo, rev) {
	return readCommitSha(repo, rev) !== null;
}

/**
 * @param {string} repo
 * @param {string} rev
 * @returns {string | null}
 */
function readCommitSha(repo, rev) {
	const r = readCommit(gitReader(repo), rev);
	if (!r.ok) throw new Error(`git rev-parse ${rev}: ${r.why}`);
	return r.sha;
}

/**
 * @param {string} repo
 * @param {string[]} missing
 */
function refuseMissing(repo, missing) {
	const tracker = resolveKey("tracker", { root: repo });
	const fetch =
		typeof tracker === "string"
			? `cd ${shellQuote(repo)} && ${fetchTrackerCommand(readTrackerRemotes(tracker, { cwd: repo }), tracker)}`
			: "add a remote naming the tracker and fetch it";
	return `${repo} holds no commit ${missing.join(", ")}; fetch the tracker's history into it, then build again: ${fetch}`;
}

/** @param {string} clone */
function isSelfPluginEnabled(clone) {
	const p = path.join(clone, ".claude", "settings.json");
	const raw = dataOrThrow(readJson(p));
	if (raw === null) return false;
	return asObject(asObject(raw)?.enabledPlugins)?.[SELF_PLUGIN_ID] === true;
}

/**
 * @param {string} settingsFile
 * @param {string} dir
 */
function pointDeclaredSelfMarketplace(settingsFile, dir) {
	const settings = dataOrThrow(readJson(settingsFile));
	if (settings === null) return;
	const declared = asObject(
		asObject(asObject(settings)?.extraKnownMarketplaces)?.[
			SELF_PLUGIN_MARKETPLACE
		],
	);
	if (!declared) return;
	declared.source = { ...asObject(declared.source), path: dir };
	writeFileAtomic(settingsFile, `${JSON.stringify(settings, null, 2)}\n`);
}

/**
 * @param {string} configDir
 * @param {string} clone
 * @returns {{dir: string} | {unpointed: string}}
 */
function pointSelfPlugin(configDir, clone) {
	const dir = selfPluginRoot(clone);
	if (!fs.existsSync(dir))
		return { unpointed: `the revision has no ${SELF_PLUGIN_DIR}/` };
	pointDeclaredSelfMarketplace(path.join(configDir, "settings.json"), dir);
	const knownFile = path.join(configDir, "plugins", "known_marketplaces.json");
	const known = asObject(dataOrThrow(readJson(knownFile)) ?? {});
	const entry = asObject(known?.[SELF_PLUGIN_MARKETPLACE]);
	if (!known || !entry)
		return {
			unpointed: `${knownFile} registers no ${SELF_PLUGIN_MARKETPLACE} marketplace`,
		};
	const was = entry.installLocation;
	const pointed = buildSelfMarketplaceEntry(dir);
	known[SELF_PLUGIN_MARKETPLACE] = {
		...entry,
		...pointed,
		source: { ...asObject(entry.source), ...pointed.source },
	};
	writeFileAtomic(knownFile, `${JSON.stringify(known, null, 2)}\n`);
	const installedFile = path.join(
		configDir,
		"plugins",
		"installed_plugins.json",
	);
	const installedRaw = dataOrThrow(readJson(installedFile));
	if (installedRaw === null) return { dir };
	const installed = asObject(installedRaw);
	const records = asObject(installed?.plugins)?.[SELF_PLUGIN_ID];
	if (Array.isArray(records)) {
		for (const r of objectsIn(records))
			if (r.installPath === was) r.installPath = dir;
		writeFileAtomic(installedFile, `${JSON.stringify(installed, null, 2)}\n`);
	}
	return { dir };
}

/**
 * @param {string|undefined} configDir
 * @param {string} clone
 * @returns {{dir: string} | {unpointed: string} | {refusal: string}}
 */
function armSelfPlugin(configDir, clone) {
	if (!configDir) return { unpointed: "no --config-dir" };
	const dir = path.resolve(configDir);
	const pointed = pointSelfPlugin(dir, clone);
	if (!("unpointed" in pointed) || !isSelfPluginEnabled(clone)) return pointed;
	return {
		refusal: `the revision enables ${SELF_PLUGIN_ID} but ${pointed.unpointed}, so the run's canary would refuse every call. Register it in the arm config dir, then build again: CLAUDE_CONFIG_DIR=${dir} ${selfPluginSetup(clone)}`,
	};
}

/**
 * @param {string} clone
 * @param {string} at
 * @param {string[]} identity
 * @returns {string | null}
 */
function regenerateStart(clone, at, identity) {
	for (const [file, { generator }] of REGENERATED_FILES) {
		if (!fs.existsSync(path.join(clone, file))) continue;
		const r = spawnRaw(process.execPath, [path.join(clone, generator)], {
			cwd: clone,
			timeout: GENERATOR_TIMEOUT_MS,
		});
		if (r.status !== 0)
			return `${generator} could not regenerate ${file} in the task's start (${r.error ? r.error.message : `exit ${r.status ?? r.signal}`}); fix it at ${at}, then build again${r.stderr ? `:\n${r.stderr.trim()}` : "."}`;
		git(clone, ["add", "--", file]);
	}
	if (git(clone, ["diff", "--cached", "--name-only"]) !== "")
		git(clone, [...identity, "commit", "--quiet", "--amend", "--no-edit"]);
	return null;
}

/**
 * @param {string} clone
 * @param {string[]} reverts
 * @param {string[]} unapplied
 * @param {string} at
 * @returns {string | null}
 */
function startTask(clone, reverts, unapplied, at) {
	if (reverts.length + unapplied.length === 0) return null;
	const start = git(clone, ["rev-parse", "HEAD"]);
	const identity = [
		"-c",
		"user.name=arm sandbox",
		"-c",
		"user.email=sandbox@invalid",
	];
	/** @param {string[]} args */
	const tryGit = (args) => {
		const r = spawnGitSync(args, { cwd: clone, encoding: "utf8" });
		return r.status === 0 ? null : String(r.stderr).trim();
	};
	for (const sha of reverts) {
		const err = tryGit([...identity, "revert", "--no-edit", sha]);
		if (err !== null)
			return `--revert ${sha} does not revert cleanly at ${at}; pick an --at it reverts at, then build again:\n${err}`;
	}
	for (const patch of unapplied) {
		const err = tryGit(["apply", "--reverse", "--index", patch]);
		if (err !== null)
			return `--unapply patch ${patch} does not reverse-apply at ${at}; regenerate it against ${at}, then build again:\n${err}`;
	}
	git(clone, ["reset", "--quiet", "--soft", start]);
	git(clone, [...identity, "commit", "--quiet", "-m", "Start the task"]);
	return regenerateStart(clone, at, identity);
}

/**
 * @param {string} root
 * @param {boolean} preexisting
 */
function unbuild(root, preexisting) {
	const doomed = preexisting
		? fs.readdirSync(root).map((e) => path.join(root, e))
		: [root];
	for (const p of doomed) fs.rmSync(p, { recursive: true, force: true });
}

/**
 * @param {{ repo: string, at: string, to: string, reverts: string[], unapplied: string[] }} inputs
 * @returns {string | null}
 */
function taskRefusal({ repo, at, to, reverts, unapplied }) {
	if (isInsideForbiddenTree(to))
		return `${to} is inside a config dir's jobs/ tree or a .claude/worktrees tree; build the sandbox outside every one.`;
	if (!isEmptyOrAbsent(to)) return `${to} exists and is not empty.`;
	const missing = [at, ...reverts].filter((rev) => !hasCommit(repo, rev));
	if (missing.length > 0) return refuseMissing(repo, missing);
	const absent = unapplied.filter((p) => !fs.existsSync(p));
	if (absent.length > 0)
		return `no --unapply patch ${absent.join(", ")}; name a patch file that exists, then build again.`;
	return null;
}

/** @param {string} clone */
function runPrepare(clone) {
	spawnOrThrow("npm", ["run", "--silent", "--if-present", "prepare"], {
		cwd: clone,
		timeout: NO_TIMEOUT,
	});
}

/**
 * @param {string[]} specs
 * @returns {{ n: string, file: string }[] | string}
 */
function parseIssues(specs) {
	const out = [];
	for (const spec of specs) {
		const eq = spec.indexOf("=");
		const n = spec.slice(0, eq);
		const file = spec.slice(eq + 1);
		if (eq === -1 || !/^\d+$/.test(n) || !file)
			return `--issue takes <n>=<file>, got ${spec}`;
		out.push({ n, file });
	}
	return out;
}

/**
 * @param {import("./lib/cli-args").Parsed} parsed
 * @returns {number}
 */
function buildTask({ flags, lists }) {
	const repo = flagValue(flags, "--repo");
	const at = flagValue(flags, "--at");
	const to = flagValue(flags, "--to");
	const nodeModules = flagValue(flags, "--node-modules");
	const configDir = flagValue(flags, "--config-dir");
	if (!repo || !at || !to)
		return printExit(
			usageRefusal(TASK_USAGE, "task needs --repo, --at and --to"),
		);
	const issues = parseIssues(lists["--issue"] ?? []);
	if (typeof issues === "string")
		return printExit(usageRefusal(TASK_USAGE, issues));
	const reverts = lists["--revert"] ?? [];
	const unapplied = (lists["--unapply"] ?? []).map((p) => path.resolve(p));
	const refusal = taskRefusal({ repo, at, to, reverts, unapplied });
	if (refusal) return fail(refusal);
	const base = readCommitSha(repo, at);
	if (base === null) throw new Error(`${at} names no commit in ${repo}`);

	const root = path.resolve(to);
	const preexisting = fs.existsSync(root);
	let code = 1;
	try {
		code = fillSandbox(root, {
			repo,
			at,
			base,
			reverts,
			unapplied,
			issues,
			nodeModules,
			configDir,
		});
		return code;
	} finally {
		if (code !== 0) unbuild(root, preexisting);
	}
}

/**
 * @param {string} root
 * @param {{ repo: string, at: string, base: string, reverts: string[], unapplied: string[], issues: { n: string, file: string }[], nodeModules: string | undefined, configDir: string | undefined }} inputs
 * @returns {number}
 */
function fillSandbox(
	root,
	{ repo, at, base, reverts, unapplied, issues, nodeModules, configDir },
) {
	const origin = path.join(root, "origin.git");
	const clone = path.join(root, "repo");
	fs.mkdirSync(path.join(root, "bin"), { recursive: true });
	fs.mkdirSync(path.join(root, "gh-fixtures"));
	const noGc = ["-c", "gc.auto=0"];
	git(root, ["clone", "--quiet", ...noGc, path.resolve(repo), clone]);
	git(clone, ["checkout", "--quiet", "-B", "main", base]);
	const unstarted = startTask(clone, reverts, unapplied, at);
	if (unstarted) return fail(unstarted);
	// workflow-core#8567
	git(root, [
		"clone",
		"--quiet",
		...noGc,
		"--bare",
		"--single-branch",
		"--branch",
		"main",
		"--no-tags",
		clone,
		origin,
	]);
	git(clone, ["remote", "set-url", "origin", origin]);
	git(clone, ["fetch", "--quiet", "--prune", "origin"]);
	git(clone, ["branch", "--quiet", "-u", "origin/main"]);
	const head = git(clone, ["rev-parse", "HEAD"]);
	const guardCode = pinGuardCode({
		repo: clone,
		codeDir: guardCodeDirIn(root),
		sha: head,
	});
	fs.mkdirSync(firedDirIn(root));
	let hooksPath =
		"unarmed: no --node-modules, so the clone's prepare cannot run";
	if (nodeModules) {
		fs.symlinkSync(path.resolve(nodeModules), path.join(clone, "node_modules"));
		runPrepare(clone);
		hooksPath = readHooksPath(clone);
	}

	for (const { n, file } of issues)
		fs.copyFileSync(file, path.join(root, "gh-fixtures", `issue-${n}.json`));

	const selfPlugin = armSelfPlugin(configDir, clone);
	if ("refusal" in selfPlugin) return fail(selfPlugin.refusal);

	const gh = path.join(root, "bin", "gh");
	fs.copyFileSync(path.join(__dirname, "lib", "arm-gh-stub.js"), gh);
	fs.chmodSync(gh, 0o755);
	fs.writeFileSync(path.join(root, "gh.log"), "");
	const env = path.join(root, "sandbox.env");
	const guardEnv = Object.entries(buildArmGuardEnv(root)).map(
		([name, dir]) => `export ${name}="${dir}"\n`,
	);
	fs.writeFileSync(
		env,
		`export PATH="${path.join(root, "bin")}:$PATH"\nexport WFC_GH="${gh}"\nexport GH_HOST=gh-stub.invalid\nexport GIT_ALLOW_PROTOCOL=file\n${guardEnv.join("")}`,
	);

	writeFd(
		1,
		`${JSON.stringify({ root, repo: clone, origin, gh, log: path.join(root, "gh.log"), env, hooksPath, selfPlugin, guardCode, base, head }, null, 2)}\n`,
	);
	return 0;
}

/** @param {string[]} argv */
function main(argv) {
	const parsed = parseOrExit(argv, CLI);
	if (parsed.command === "config") return buildConfig(parsed);
	return buildTask(parsed);
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { main };
