import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
	labelPlan,
	withIgnoreBlock,
} from "../../../../scripts/lib/adopter-skeleton.js";
import { ignoreFailure } from "../../../../scripts/lib/caught.js";
import { commandPath } from "../../../../scripts/lib/command-path-testkit.ts";
import {
	LINK_READ_FAKE,
	LINKS_GRAPHQL_FAKE,
} from "../../../../scripts/lib/gh-fake.ts";
import {
	serveGhServer,
	stubGhScript,
} from "../../../../scripts/lib/gh-stub.ts";
import { isUnder } from "../../../../scripts/lib/is-under.mts";
import { installPathFor } from "../../../../scripts/lib/plugin-state.js";
import { readProcTable } from "../../../../scripts/lib/proc-table.js";
import { requiredGroup } from "../../../../scripts/lib/regex-group.mts";
import { shellQuote } from "../../../../scripts/lib/sh-quote.mts";
import type { StubServer } from "../../../../scripts/lib/stub-server-kit.ts";
import { TEST_TIMEOUT_MS } from "../../../../scripts/lib/test-ceiling.js";
import { waitUntil } from "../../../../scripts/lib/wait-for.ts";

const CHECKOUT = path.resolve(__dirname, "../../../..");
const SCRIPT = ".claude/skills/new-repo/scripts/new-repo.js";
export const IDEA =
	"A tide-table app for surfers.\n\n## It has a heading\n\nAnd a second paragraph, kept as written.";

export const buildLiveBlock = (repo: string, p: string) =>
	[
		`# --- ${repo}, one alias per plan ---`,
		`# Mirrors fb1/fb2/fb3 but pointed at ~/${repo}.`,
		...["", "2", "3"].map(
			(d, i) =>
				`alias ${p}${i + 1}='(cd ~/${repo} && CLAUDE_CONFIG_DIR=$HOME/.claude${d} WFC_CLAUDE_BIN=$_CAU claude agents)'`,
		),
		`# --- end ${repo} block ---`,
	].join("\n");
const EXISTING_BLOCKS = [
	buildLiveBlock("fantasy-books", "fb"),
	buildLiveBlock("workflow-core", "wc"),
	buildLiveBlock("design-vault", "dv"),
].join("\n\n");
export const BASHRC = `# ~/.bashrc\nexport EDITOR=vi\n\n${EXISTING_BLOCKS}\n`;

export const TIDES_BLOCK = [
	"# --- tides, one alias per plan ---",
	"alias td1='(cd ~/tides && CLAUDE_CONFIG_DIR=$HOME/.claude claude agents)'",
	"alias td2='(cd ~/tides && CLAUDE_CONFIG_DIR=$HOME/.claude2 claude agents)'",
	"alias td3='(cd ~/tides && CLAUDE_CONFIG_DIR=$HOME/.claude3 claude agents)'",
	"# --- end tides block ---",
].join("\n");

const made: string[] = [];

// guess: one run commits through the real hook stack, #4297
export const RUN_TIMEOUT_MS = 170_000;

// guess, #7844
const AFTER_COMMIT_SETTLE_MS = 60_000;

if (AFTER_COMMIT_SETTLE_MS >= TEST_TIMEOUT_MS)
	throw new Error("the after-commit wait must sit under the hook timeout");

/* #7844 */
function readAfterCommitPids(sandboxes: string[]): number[] {
	const table = readProcTable("/proc");
	if (table === null) throw new Error("/proc is unreadable");
	return [...table.procs.values()]
		.filter(
			({ argv }) =>
				argv.some((a) => path.basename(a) === "after-commit-run.mts") &&
				argv.some((a) => isUnder(a, sandboxes)),
		)
		.map(({ pid }) => pid);
}

const STUB = String.raw`
${LINK_READ_FAKE}
${LINKS_GRAPHQL_FAKE}
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const SB = env.NEW_REPO_SB;
const a = argv;
fs.appendFileSync(path.join(SB, "gh-calls"), JSON.stringify(a) + "\n");
const joined = a.join(" ");
const failing = (k) => fs.existsSync(path.join(SB, "fail", k));
const flag = (n) => { const i = a.indexOf(n); return i < 0 ? undefined : a[i + 1]; };
const flags = (n) => a.flatMap((x, i) => (x === n ? [a[i + 1]] : []));
const die = (m) => { err(m + "\n"); exit(1); };
const print = (v) => { out(typeof v === "string" ? v + "\n" : JSON.stringify(v) + "\n"); exit(0); };
const statePath = (r) => path.join(SB, "github", r + ".json");
const read = (r) => fs.existsSync(statePath(r)) ? JSON.parse(fs.readFileSync(statePath(r), "utf8")) : null;
const write = (r, s) => fs.writeFileSync(statePath(r), JSON.stringify(s, null, 2));
const need = (r) => read(r) ?? die("GraphQL: Could not resolve to a Repository with the name '" + r + "'. (repository)");
const shape = (i, fields) => Object.fromEntries(fields.split(",").map((f) => [f, f === "labels" ? i.labels.map((name) => ({ name })) : i[f]]));

if (joined === "auth status") failing("auth") ? die("You are not logged into any GitHub hosts.") : print("Logged in");
if (a[0] === "api" && a[1] === "graphql") {
	const graph = answerLinks(a, (repo, n) => {
		const s = read(repo);
		const issue = s?.issues.find((x) => x.number === n);
		if (!issue) return null;
		const kids = s.issues.filter((x) => x.parent === n);
		return { state: issue.state, subIssues: kids.map((k) => ({ number: k.number, state: k.state.toLowerCase() })) };
	});
	serveHandlerAnswer(graph);
}
if (a[0] === "api") {
	const p = a.find((x) => x.startsWith("repos/"));
	const m = /^repos\/([^/]+\/[^/]+)\/(tags|labels)$/.exec(p);
	if (m && m[2] === "tags") print([JSON.parse(fs.readFileSync(path.join(SB, "tags"), "utf8")).map((name) => ({ name }))]);
	if (m && m[2] === "labels") print([need(m[1]).labels.map((name) => ({ name }))]);
	if (/^repos\/[^/]+\/[^/]+\/(actions\/runs|pulls)\?/.test(p)) print({});
	if (/\/dependencies\/blocked_by$/.test(p)) print([]);
	const is = /^repos\/([^/]+\/[^/]+)\/issues\/(\d+)(\/sub_issues)?$/.exec(p);
	if (is) {
		const s = need(is[1]);
		const find = (n) => s.issues.find((x) => x.number === n) ?? die("HTTP 404: Not Found");
		const rest = (i) => ({ id: 1000 + i.number, number: i.number, title: i.title, state: i.state.toLowerCase(), body: i.body, labels: i.labels.map((name) => ({ name })), parent_issue_url: i.parent ? "https://api.github.com/repos/" + is[1] + "/issues/" + i.parent : null });
		const issue = find(Number(is[2]));
		const kids = s.issues.filter((x) => x.parent === issue.number).map(rest);
		const linkRead = answerLinkRead(a, { state: buildJqLines(rest(issue).state), id: buildJqLines(1000 + issue.number), children: buildChildRows(is[1], ...kids.map((k) => k.number)) });
		if (linkRead) serveHandlerAnswer(linkRead);
		if (!is[3]) print(rest(issue));
		if (flag("--method") === "POST") {
			const child = find(Number(flag("-F").split("=")[1]) - 1000);
			if (child.parent) die("HTTP 422: Sub issue may only have one parent");
			child.parent = issue.number;
			write(is[1], s);
			print(rest(child));
		}
		print(a.includes("--slurp") ? [kids] : kids);
	}
	die("HTTP 404: Not Found");
}
if (a[0] === "repo") {
	const r = a[2];
	if (a[1] === "view") {
		const s = need(r);
		let empty = true;
		try { empty = !execFileSync("git", ["-C", path.join(SB, "github", r + ".git"), "for-each-ref"], { cwd, env, encoding: "utf8" }).trim(); } catch {}
		print({ isEmpty: empty, isPrivate: s.private, owner: { login: r.split("/")[0] }, defaultBranchRef: empty ? null : { name: s.defaultBranch ?? "main" }, licenseInfo: s.license ?? null });
	}
	if (a[1] === "create") {
		if (failing("repo-create")) die("HTTP 502: Bad Gateway");
		fs.mkdirSync(path.dirname(statePath(r)), { recursive: true });
		execFileSync("git", ["init", "-q", "--bare", "-b", "main", path.join(SB, "github", r + ".git")], { cwd, env });
		write(r, { private: a.includes("--private"), ...JSON.parse(fs.readFileSync(path.join(SB, "seed-labels"), "utf8")), issues: [] });
		print("https://github.com/" + r);
	}
	if (a[1] === "clone") {
		need(r);
		execFileSync("git", ["clone", "-q", "https://github.com/" + r + ".git", a[3]], { cwd, env, stdio: "ignore" });
		exit(0);
	}
	if (a[1] === "set-default") exit(0);
}
if (a[0] === "label" && a[1] === "create") {
	const r = flag("--repo"), s = need(r);
	if (!s.labels.includes(a[2])) s.labels.push(a[2]);
	s.labelMeta = { ...s.labelMeta, [a[2]]: { color: flag("--color"), description: flag("--description") ?? "" } };
	write(r, s);
	exit(0);
}
if (a[0] === "label" && a[1] === "list") {
	const s = need(flag("--repo"));
	print(s.labels.map((name) => ({ name, color: "", description: "", ...s.labelMeta?.[name] })));
}
if (a[0] === "issue") {
	const r = flag("--repo"), s = need(r);
	if (a[1] === "list") {
		const label = flag("--label"), state = (flag("--state") ?? "open").toUpperCase();
		const listed = s.issues.filter((i) => (!label || i.labels.includes(label)) && (state === "ALL" || i.state === state));
		if (flag("--jq") === ".[0].number") print(String(listed.at(-1)?.number ?? ""));
		print(listed.map((i) => shape(i, flag("--json"))));
	}
	if (a[1] === "create") {
		const file = flag("--body-file");
		const body = file === "-" ? stdin : fs.readFileSync(path.resolve(cwd, file), "utf8");
		const labels = flags("--label");
		const unknown = labels.filter((l) => !s.labels.includes(l));
		if (unknown.length) die("could not add label: '" + unknown[0] + "' not found");
		const number = s.issues.length + 1;
		s.issues.push({ number, title: flag("--title"), body, labels, state: "OPEN", assignees: [], comments: [] });
		write(r, s);
		if (failing("issue-create")) die("HTTP 502: Bad Gateway");
		print("https://github.com/" + r + "/issues/" + number);
	}
	const i = s.issues.find((x) => x.number === Number(a[2])) ?? die("issue " + a[2] + " not found");
	if (a[1] === "view") print(shape(i, flag("--json")));
	if (a[1] === "edit" && flag("--body-file")) { i.body = fs.readFileSync(path.resolve(cwd, flag("--body-file")), "utf8"); write(r, s); exit(0); }
	if (a[1] === "close") { i.state = "CLOSED"; if (flag("--comment")) i.comments.push(flag("--comment")); write(r, s); exit(0); }
}
die("stub gh: unmodelled call: " + joined);
`;

let ghServer: StubServer;

export function newRepoSuite(): void {
	beforeAll(async () => {
		ghServer = await serveGhServer(STUB);
	});
	afterAll(async () => {
		await ghServer?.close();
	});
	afterEach(async () => {
		const sandboxes = made.splice(0);
		const remove = () => {
			for (const dir of sandboxes)
				fs.rmSync(dir, { recursive: true, force: true });
		};
		try {
			await waitUntil(
				"the after-commit runs in this case's sandboxes to end",
				() => {
					const live = readAfterCommitPids(sandboxes);
					if (live.length > 0)
						throw new Error(`pid ${live.join(", ")} still runs`);
					return true;
				},
				{ timeoutMs: AFTER_COMMIT_SETTLE_MS },
			);
		} catch (e) {
			ignoreFailure(remove);
			throw e;
		}
		remove();
	});
}

function setHooks(env: NodeJS.ProcessEnv, hooks: boolean) {
	const n = Number(env.GIT_CONFIG_COUNT ?? 0);
	const off =
		n > 0 &&
		env[`GIT_CONFIG_KEY_${n - 1}`] === "core.hooksPath" &&
		env[`GIT_CONFIG_VALUE_${n - 1}`] === "/dev/null";
	if (hooks && off) {
		delete env[`GIT_CONFIG_KEY_${n - 1}`];
		delete env[`GIT_CONFIG_VALUE_${n - 1}`];
		env.GIT_CONFIG_COUNT = String(n - 1);
	} else if (!hooks && !off) {
		env[`GIT_CONFIG_KEY_${n}`] = "core.hooksPath";
		env[`GIT_CONFIG_VALUE_${n}`] = "/dev/null";
		env.GIT_CONFIG_COUNT = String(n + 1);
	}
}

export const MAINTENANCE_OFF: Record<string, string> = {
	"maintenance.auto": "false",
	"gc.auto": "0",
};

export const HAS_GITLEAKS = (() => {
	try {
		execFileSync(process.env.WFC_GITLEAKS || "gitleaks", ["version"], {
			stdio: "ignore",
		});
		return true;
	} catch {
		return false;
	}
})();

export const SOURCE = "octo/surf-lib";
export const SOURCE_IGNORE = "node_modules/\nCLAUDE.md\n";
export const SOURCE_AGENTS =
	"# surf-lib\n\nOpen a pull request from a feature branch.\n";
export const SOURCE_HOOK = "test -f lib/tide.js\n";
export const SOURCE_HOOK_ROWS = `${JSON.stringify({
	".husky/pre-commit.local": {
		IMPLICIT: "runs surf-lib's own check on every commit",
		JUSTIFIED: "fail-safe — a missing library refuses the commit",
		DEFEAT: "none",
	},
})}\n`;
export const SET_ASIDE_HOOK = `# shellcheck shell=sh\n${SOURCE_HOOK}`;

function makeSource(
	sb: string,
	gitignore: string,
	extra: Record<string, string | { link: string } | null>,
) {
	const bare = path.join(sb, "github", `${SOURCE}.git`);
	fs.mkdirSync(path.dirname(bare), { recursive: true });
	execFileSync("git", ["init", "-q", "--bare", "-b", "trunk", bare]);
	const work = path.join(sb, "source-work");
	execFileSync("git", ["init", "-q", "-b", "trunk", work]);
	const g = (...a: string[]) =>
		execFileSync(
			"git",
			["-C", work, "-c", "user.name=Octo", "-c", "user.email=o@o", ...a],
			{ stdio: "ignore" },
		);
	const files: Record<string, string | { link: string } | null> = {
		".gitignore": gitignore,
		"README.md": "# surf-lib\n",
		"package.json": `${JSON.stringify({ name: "surf-lib", scripts: { test: "node --test" } }, null, 2)}\n`,
		"lib/tide.js": "module.exports = () => 1;\n",
		".github/workflows/ci.yml": "on: push\njobs: {}\n",
		"AGENTS.md": SOURCE_AGENTS,
		".husky/pre-commit": SOURCE_HOOK,
		".claude/implicit-behaviours.json": SOURCE_HOOK_ROWS,
		"docs/tides.md": "# Tides\n\nHow the table is computed.\n",
		...extra,
	};
	for (const [f, body] of Object.entries(files)) {
		if (body === null) continue;
		fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true });
		if (typeof body === "string") fs.writeFileSync(path.join(work, f), body);
		else fs.symlinkSync(body.link, path.join(work, f));
	}
	g("add", "-A");
	g("commit", "-q", "-m", "surf-lib");
	g("tag", "v1");
	fs.writeFileSync(
		path.join(work, "lib/tide.js"),
		"module.exports = () => 2;\n",
	);
	g("commit", "-q", "-am", "tides rise");
	g("tag", "-a", "v2", "-m", "v2");
	g("checkout", "-q", "-b", "stale");
	g("commit", "-q", "--allow-empty", "-m", "stale work");
	g("checkout", "-q", "trunk");
	g("push", "-q", bare, "trunk", "stale", "v1", "v2");
	fs.writeFileSync(
		path.join(sb, "github", `${SOURCE}.json`),
		JSON.stringify({
			private: false,
			labels: [],
			issues: [],
			defaultBranch: "trunk",
			license: { name: "MIT License" },
		}),
	);
}

const SKELETON_LABELS = labelPlan({
	modules: [],
	categories: {},
	ciWorkflow: false,
});

const buildSeedLabels = (labels: ReturnType<typeof labelPlan>) => ({
	labels: labels.map(({ name }) => name),
	labelMeta: Object.fromEntries(
		labels.map(({ name, color, description }) => [
			name,
			{ color, description },
		]),
	),
});

const NPM_STUB = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
fs.appendFileSync(path.join(process.env.NEW_REPO_SB, "npm-calls"), JSON.stringify(args) + "\\n");
if (fs.existsSync(path.join(process.env.NEW_REPO_SB, "fail/npm"))) {
	console.error("npm error code ENOTFOUND");
	process.exit(1);
}
const read = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : {});
const write = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2) + "\\n");
const manifest = read("package.json");
const specs = args.slice(1).filter((a) => !a.startsWith("--"));
for (const spec of specs) {
	const at = spec.lastIndexOf("@");
	manifest.devDependencies = { ...manifest.devDependencies, [spec.slice(0, at)]: spec.slice(at + 1) };
}
if (specs.length > 0) write("package.json", manifest);
const { dependencies, devDependencies } = manifest;
write("package-lock.json", { name: "tides", lockfileVersion: 3, packages: { "": { dependencies, devDependencies } } });
for (const name of Object.keys({ ...dependencies, ...devDependencies })) {
	const at = path.join("node_modules", name);
	fs.mkdirSync(path.dirname(at), { recursive: true });
	fs.rmSync(at, { recursive: true, force: true });
	fs.symlinkSync(path.join(${JSON.stringify(CHECKOUT)}, at), at, "dir");
}
`;

const CORE_DATA = /^docs\/(?:data|research)\//;

function copyCoreWithoutPackages(to: string) {
	const tracked = execFileSync("git", ["ls-files", "-z"], {
		cwd: CHECKOUT,
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	})
		.split("\0")
		.filter((f) => f && !CORE_DATA.test(f));
	for (const f of tracked) {
		const from = path.join(CHECKOUT, f);
		const at = path.join(to, f);
		const stat = fs.lstatSync(from, { throwIfNoEntry: false });
		if (!stat) continue;
		fs.mkdirSync(path.dirname(at), { recursive: true });
		if (stat.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(from), at);
		else fs.copyFileSync(from, at);
	}
	return to;
}

export function sandbox({
	tags = ["v1.9.3", "v1.10.0", "nightly", "v0.99.0"],
	bashrc = BASHRC as string | null,
	failBashN = false,
	source = null as string | null,
	sourceFiles = {} as Record<string, string | { link: string } | null>,
	globalIgnore = null as string | null,
	hooks = true,
	seedLabels = true,
	corePackages = true,
	tmpPrefix = "new-repo-",
} = {}) {
	const sb = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), tmpPrefix)));
	made.push(sb);
	const home = path.join(sb, "home");
	fs.mkdirSync(path.join(sb, "github"), { recursive: true });
	fs.mkdirSync(path.join(sb, "fail"));
	fs.mkdirSync(home);
	const maintenanceOff = Object.entries(MAINTENANCE_OFF)
		.map(([k, v]) => k.replace(/^(\w+)\.(.+)$/, `[$1]\n\t$2 = ${v}\n`))
		.join("");
	fs.writeFileSync(
		path.join(home, ".gitconfig"),
		`[user]\n\tname = Test Founder\n\temail = founder@example.invalid\n[init]\n\tdefaultBranch = main\n${maintenanceOff}[url "${path.join(sb, "github")}/"]\n\tinsteadOf = https://github.com/\n`,
	);
	if (globalIgnore !== null) {
		fs.mkdirSync(path.join(home, ".config/git"), { recursive: true });
		fs.writeFileSync(path.join(home, ".config/git/ignore"), globalIgnore);
	}
	fs.writeFileSync(path.join(sb, "tags"), JSON.stringify(tags));
	fs.writeFileSync(
		path.join(sb, "seed-labels"),
		JSON.stringify(buildSeedLabels(seedLabels ? SKELETON_LABELS : [])),
	);
	const checkout = corePackages
		? CHECKOUT
		: copyCoreWithoutPackages(path.join(sb, "core"));
	const npmStub = path.join(sb, "npm");
	fs.writeFileSync(npmStub, NPM_STUB, { mode: 0o755 });
	const entries = fs
		.readdirSync(CHECKOUT)
		.filter((entry) => fs.existsSync(path.join(checkout, entry)));
	for (const tag of tags.filter((t) => /^v\d+\.\d+\.\d+$/.test(t))) {
		const at = pinned(home, tag);
		fs.mkdirSync(at, { recursive: true });
		for (const entry of entries)
			fs.symlinkSync(path.join(checkout, entry), path.join(at, entry));
	}
	if (source !== null) makeSource(sb, source, sourceFiles);
	fs.mkdirSync(path.join(sb, "tmp"));
	if (bashrc !== null) fs.writeFileSync(path.join(home, ".bashrc"), bashrc);
	const stub = stubGhScript(sb, ghServer.script);
	let searchPath = process.env.PATH ?? "";
	if (failBashN) {
		const realBash = commandPath("bash");
		fs.mkdirSync(path.join(sb, "bash-bin"));
		fs.writeFileSync(
			path.join(sb, "bash-bin/bash"),
			`#!/bin/sh\nif [ "$1" = -n ] && grep -q '^# --- tides, one alias per plan ---$' "$2"; then echo "$2: line 9: syntax error near unexpected token" >&2; exit 2; fi\nexec ${shellQuote(realBash)} "$@"\n`,
			{ mode: 0o755 },
		);
		searchPath = `${path.join(sb, "bash-bin")}${path.delimiter}${searchPath}`;
	}
	const inputs = path.join(sb, "inputs");
	fs.mkdirSync(inputs);
	fs.writeFileSync(path.join(inputs, "idea"), `${IDEA}\n`);
	fs.writeFileSync(
		path.join(inputs, "one-liner"),
		"A tide-table app for surfers, for the founder's own surf trips.\n",
	);
	fs.writeFileSync(path.join(inputs, "title"), "tides: a tide-table app\n");
	const env: NodeJS.ProcessEnv = {
		...process.env,
		...stub.env,
		PATH: searchPath,
		HOME: home,
		NEW_REPO_SB: sb,
		CLAUDE_CONFIG_DIR: path.join(home, ".claude2"),
		TMPDIR: path.join(sb, "tmp"),
		CLAUDE_CODE_SESSION_ID: "new-repo-test-session",
		WFC_PYTHON: "true",
		WFC_NPM: npmStub,
	};
	setHooks(env, hooks);
	for (const k of [
		"WFC_MODULES",
		"GIT_DIR",
		"GIT_WORK_TREE",
		"GIT_INDEX_FILE",
		"XDG_CONFIG_HOME",
	])
		delete env[k];
	const args = (...extra: string[]) => [
		"--name",
		"tides",
		"--prefix",
		"td",
		"--idea-file",
		path.join(inputs, "idea"),
		"--one-liner-file",
		path.join(inputs, "one-liner"),
		"--title-file",
		path.join(inputs, "title"),
		"--no-plugin-install",
		...(source === null ? [] : ["--source", SOURCE]),
		...extra,
	];
	const spawn = (argv: string[]) =>
		spawnSync(process.execPath, [path.join(checkout, SCRIPT), ...argv], {
			cwd: checkout,
			encoding: "utf8",
			env,
			timeout: RUN_TIMEOUT_MS,
		});
	const run = (...extra: string[]) => spawn(args(...extra));
	const resume = (...extra: string[]) =>
		spawn(["--resume", "tides", "--no-plugin-install", ...extra]);
	const readState = (repo = "lucmoseley/tides") => {
		const f = path.join(sb, "github", `${repo}.json`);
		return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : null;
	};
	const readCalls = () =>
		fs.existsSync(path.join(sb, "gh-calls"))
			? fs
					.readFileSync(path.join(sb, "gh-calls"), "utf8")
					.trim()
					.split("\n")
					.map((l) => JSON.parse(l) as string[])
			: [];
	const readNpmCalls = () =>
		fs.existsSync(path.join(sb, "npm-calls"))
			? fs
					.readFileSync(path.join(sb, "npm-calls"), "utf8")
					.trim()
					.split("\n")
					.map((l) => JSON.parse(l) as string[])
			: [];
	const git = (...a: string[]) =>
		execFileSync("git", a, {
			cwd: path.join(home, "tides"),
			encoding: "utf8",
			env,
		}).trim();
	const rc = path.join(home, ".bashrc");
	const readBackups = () =>
		fs.readdirSync(home).filter((f) => f.startsWith(".bashrc.bak-new-repo-"));
	return {
		sb,
		home,
		env,
		inputs,
		clone: path.join(home, "tides"),
		run,
		resume,
		readState,
		readCalls,
		readNpmCalls,
		git,
		rc,
		readBackups,
	};
}

export const pinned = (home: string, tag: string) =>
	installPathFor(
		path.join(home, ".claude2"),
		"workflow-core",
		"workflow-core",
		tag,
	);

export const statusOf = (stdout: string, step: string) =>
	stdout
		.split("\n")
		.find((l) => l.startsWith(`${step.padEnd(14)} `))
		?.slice(15)
		.split(" — ")[0];

export const gitConfig = (env: NodeJS.ProcessEnv) =>
	Object.fromEntries(
		[...Object.keys(MAINTENANCE_OFF), "core.hooksPath"].map((key) => [
			key,
			spawnSync("git", ["config", "--get", key], {
				cwd: os.tmpdir(),
				encoding: "utf8",
				env: { ...env, GIT_CONFIG_GLOBAL: "/dev/null" },
			}).stdout.trim(),
		]),
	);

export const SAVED = {
	name: "tides",
	repo: "lucmoseley/tides",
	prefix: "td",
	idea: IDEA,
	oneLiner: "A tide-table app for surfers, for the founder's own surf trips",
	title: "tides: a tide-table app",
	corpus: [],
	specUrl: null,
	source: null,
};

export interface Golden {
	issue: unknown;
	claude: string;
	local: string;
	ignore: string;
	classes: string;
	docMap: string;
}

export type Sandbox = ReturnType<typeof sandbox>;

function copyByHand(s: Sandbox) {
	s.git("remote", "add", "upstream", `https://github.com/${SOURCE}.git`);
	s.git("remote", "set-url", "--push", "upstream", "no-push");
	s.git(
		"fetch",
		"-q",
		"--no-tags",
		"upstream",
		"+refs/heads/trunk:refs/remotes/upstream/trunk",
	);
	s.git("fetch", "-q", "upstream", "+refs/tags/*:refs/tags/*");
	s.git("checkout", "-q", "--no-track", "-B", "main", "upstream/trunk");
	s.git("push", "-q", "origin", "v1", "v2");
}

function asideByHand(s: Sandbox) {
	fs.mkdirSync(path.join(s.clone, "docs/source"), { recursive: true });
	fs.renameSync(
		path.join(s.clone, "AGENTS.md"),
		path.join(s.clone, "docs/source/AGENTS.source.md"),
	);
	fs.writeFileSync(
		path.join(s.clone, ".husky/pre-commit.local"),
		SET_ASIDE_HOOK,
	);
	fs.rmSync(path.join(s.clone, ".husky/pre-commit"));
}

const { devDependencies } = JSON.parse(
	fs.readFileSync(path.join(CHECKOUT, "package.json"), "utf8"),
) as { devDependencies: Record<string, string> };

export const INSTALL_ARGS = [
	"install",
	"--ignore-scripts",
	"--no-audit",
	"--no-fund",
	"--package-lock",
	"--save-dev",
	"--save-exact",
	...["@wasm-fmt/shfmt", "js-yaml"].map((n) => `${n}@${devDependencies[n]}`),
];

type Step = [string, (s: Sandbox, g: Golden) => void];

const ghOf = (s: Sandbox) => s.env.WFC_GH ?? "";

const steps = (copy: boolean): Step[] => [
	[
		"github repo",
		(s) =>
			execFileSync(
				ghOf(s),
				["repo", "create", "lucmoseley/tides", "--private"],
				{ env: s.env, stdio: "ignore" },
			),
	],
	[
		"clone",
		(s) => {
			execFileSync(ghOf(s), ["repo", "clone", "lucmoseley/tides", s.clone], {
				env: s.env,
				stdio: "ignore",
			});
			fs.writeFileSync(
				path.join(s.clone, ".git/new-repo.json"),
				JSON.stringify({ ...SAVED, source: copy ? SOURCE : null }),
			);
		},
	],
	...(copy ? [["source repo", copyByHand] as Step] : []),
	["bashrc", (s) => fs.appendFileSync(s.rc, `\n${TIDES_BLOCK}\n`)],
	...(copy ? [["set aside", asideByHand] as Step] : []),
	[
		"hook packages",
		(s) => {
			fs.appendFileSync(path.join(s.clone, ".gitignore"), "/node_modules\n");
			execFileSync(s.env.WFC_NPM ?? "", INSTALL_ARGS, {
				cwd: s.clone,
				env: s.env,
				stdio: "ignore",
			});
		},
	],
	[
		"init-adopter",
		(s) =>
			execFileSync(
				process.execPath,
				[
					path.resolve(__dirname, "../../../../scripts/init-adopter.js"),
					"--root",
					s.clone,
					"--founder",
					"Test Founder",
					"--project",
					"tides",
					"--modules",
					"",
					"--marketplace-ref",
					"v1.10.0",
					"--plugin-root",
					pinned(s.home, "v1.10.0"),
					"--no-plugin-install",
				],
				{
					cwd: s.clone,
					env: { ...s.env, CLAUDE_PROJECT_DIR: s.clone },
					stdio: "ignore",
				},
			),
	],
	...(copy
		? [
				[
					"gitignore",
					(s, g) =>
						fs.writeFileSync(path.join(s.clone, ".gitignore"), g.ignore),
				] as Step,
				[
					"source docs",
					(s, g) => {
						fs.writeFileSync(
							path.join(s.clone, "docs/doc-map-classes.json"),
							g.classes,
						);
						fs.writeFileSync(path.join(s.clone, "docs/doc-map.md"), g.docMap);
					},
				] as Step,
			]
		: []),
	[
		"first map",
		(s, g) => {
			const gh = s.readState();
			gh.issues.push(g.issue);
			fs.writeFileSync(
				path.join(s.sb, "github/lucmoseley/tides.json"),
				JSON.stringify(gh),
			);
		},
	],
	[
		"project",
		(s, g) => fs.writeFileSync(path.join(s.clone, "CLAUDE.md"), g.claude),
	],
	[
		"plugin reads",
		(s, g) =>
			fs.writeFileSync(
				path.join(s.clone, ".claude/settings.local.json"),
				g.local.replaceAll("<HOME>", () => s.home),
			),
	],
	[
		"commit",
		(s) => {
			s.git("add", "-A", "--", ".", ":(exclude).claude/settings.local.json");
			s.git("-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "skeleton");
		},
	],
	[
		"push",
		(s) =>
			s.git(
				"-c",
				"core.hooksPath=/dev/null",
				"push",
				"-q",
				"-u",
				"origin",
				"main",
			),
	],
];
const STEPS = steps(false);
const stepIndex = (step: string, copy = false) =>
	steps(copy).findIndex(([n]) => n === step);
export const reported = (copy: boolean) => [
	...steps(copy).map(([step]) => step),
	...(copy ? ["reconcile"] : []),
];

export function builtThrough(
	step: string,
	copy = false,
	opts: Parameters<typeof sandbox>[0] = copy ? { source: SOURCE_IGNORE } : {},
	golden?: Golden,
) {
	const s = sandbox(opts);
	for (const [, build] of steps(copy).slice(0, stepIndex(step, copy) + 1))
		build(s, golden as Golden);
	return s;
}

const ZONE_A_DAY_AHEAD = "Pacific/Kiritimati";
const ZONE_A_DAY_BEHIND = "Etc/GMT+12";

function worlds(golden: Golden, copy: boolean, seedLabels: boolean) {
	const s = sandbox({ ...(copy && { source: SOURCE_IGNORE }), seedLabels });
	s.env.TZ = ZONE_A_DAY_BEHIND;
	const snaps = fs.mkdtempSync(path.join(os.tmpdir(), "new-repo-worlds-"));
	const drop = () => fs.rmSync(snaps, { recursive: true, force: true });
	const cp = {
		recursive: true,
		verbatimSymlinks: true,
		preserveTimestamps: true,
	};
	const snapOf = (i: number) => path.join(snaps, String(i));
	const restore = (i: number) => {
		fs.rmSync(s.sb, { recursive: true, force: true });
		fs.cpSync(snapOf(i), s.sb, cp);
		made.push(s.sb);
	};
	let built = 0;
	fs.cpSync(s.sb, snapOf(built), cp);
	const buildTo = (last: number) => {
		if (built > last) return;
		restore(built);
		setHooks(s.env, true);
		for (const [, build] of steps(copy).slice(built, last + 1)) {
			build(s, golden);
			built++;
			fs.cpSync(s.sb, snapOf(built), cp);
		}
	};
	return {
		at(step: string, { hooks = false } = {}) {
			const i = stepIndex(step, copy);
			buildTo(i);
			restore(i + 1);
			setHooks(s.env, hooks);
			return s;
		},
		drop,
	};
}

const readGolden = (s: Sandbox): Golden => ({
	issue: s.readState().issues[0],
	claude: fs.readFileSync(path.join(s.clone, "CLAUDE.md"), "utf8"),
	local: fs
		.readFileSync(path.join(s.clone, ".claude/settings.local.json"), "utf8")
		.replaceAll(s.home, "<HOME>"),
	ignore: fs.existsSync(path.join(s.clone, ".gitignore"))
		? fs.readFileSync(path.join(s.clone, ".gitignore"), "utf8")
		: "",
	classes: fs.readFileSync(
		path.join(s.clone, "docs/doc-map-classes.json"),
		"utf8",
	),
	docMap: fs.readFileSync(path.join(s.clone, "docs/doc-map.md"), "utf8"),
});

const LS_FILES_LINE = /^(\d{6}) \S+ \d\t(.+)$/;

const DOC_MAP_DATE = /^(v1\.0 · )\d{1,2} [A-Z][a-z]+ \d{4}$/m;

function readMaskedTree(s: Sandbox) {
	const quotedHome = shellQuote(s.home).replace(/^'|'$/g, "");
	const readBody = (rel: string, mode: string) => {
		const at = path.join(s.clone, rel);
		if (mode === "120000") return fs.readlinkSync(at);
		const text = fs.readFileSync(at, "utf8");
		if (rel === ".claude/guard-registry-anchors.json")
			return Object.keys(JSON.parse(text)).join();
		return rel === "docs/doc-map.md"
			? text.replace(DOC_MAP_DATE, "$1<DATE>")
			: text;
	};
	const files = s
		.git("ls-files", "-s")
		.split("\n")
		.map((l) => {
			const m = LS_FILES_LINE.exec(l);
			if (!m) throw new Error(`git ls-files -s printed an unparsed line: ${l}`);
			const mode = requiredGroup(m, 1, LS_FILES_LINE);
			const rel = requiredGroup(m, 2, LS_FILES_LINE);
			const body = readBody(rel, mode)
				.replaceAll(quotedHome, "<HOME>")
				.replaceAll(s.home, "<HOME>");
			return `${mode} ${rel}\n${body}`;
		});
	return createHash("sha1").update(files.join("\0")).digest("hex");
}

export function readEndState(s: Sandbox) {
	const gh = s.readState();
	return {
		private: gh.private,
		labels: [...gh.labels].sort(),
		issues: gh.issues.map((i: { labels: string[] }) => ({
			...i,
			labels: [...i.labels].sort(),
		})),
		bashrc: fs.readFileSync(s.rc, "utf8"),
		tree: readMaskedTree(s),
		commits: s.git("rev-list", "--count", "HEAD"),
		pushed: s.git("rev-parse", "origin/main") === s.git("rev-parse", "HEAD"),
		status: s.git("status", "--porcelain", "--untracked-files=all"),
		remotes: s.git("config", "--get-regexp", "^remote\\."),
		originRefs: s
			.git("ls-remote", "--refs", "origin")
			.split("\n")
			.map((l) => l.split("\t")[1]),
		local: fs
			.readFileSync(path.join(s.clone, ".claude/settings.local.json"), "utf8")
			.replaceAll(s.home, "<HOME>"),
		saved: JSON.parse(
			fs.readFileSync(path.join(s.clone, ".git/new-repo.json"), "utf8"),
		),
	};
}

export function cleanRun(copy: boolean, { hooks = true }) {
	const s = sandbox({ ...(copy && { source: SOURCE_IGNORE }), hooks });
	s.env.TZ = ZONE_A_DAY_AHEAD;
	const r = s.run();
	expect(r.status, r.stdout).toBe(0);
	return { golden: readGolden(s), goldenEnd: readEndState(s) };
}

function readFilesUnder(dir: string, rel = ""): Record<string, string> {
	if (!fs.existsSync(dir)) return {};
	const found: Record<string, string> = {};
	for (const e of fs.readdirSync(path.join(dir, rel), {
		withFileTypes: true,
	})) {
		const at = path.join(rel, e.name);
		if (at === ".git") continue;
		if (e.isDirectory()) Object.assign(found, readFilesUnder(dir, at));
		else
			found[at] = e.isSymbolicLink()
				? fs.readlinkSync(path.join(dir, at))
				: fs.readFileSync(path.join(dir, at), "utf8");
	}
	return found;
}

export function readWorld(s: Sandbox) {
	const cloned = fs.existsSync(s.clone);
	return {
		github: s.readState(),
		bashrc: fs.readFileSync(s.rc, "utf8"),
		backups: s.readBackups(),
		files: readFilesUnder(s.clone),
		refs: cloned ? s.git("for-each-ref") : null,
		index: cloned ? s.git("ls-files", "-s") : null,
		origin: s.readState()
			? execFileSync("git", ["for-each-ref"], {
					cwd: path.join(s.sb, "github/lucmoseley/tides.git"),
					encoding: "utf8",
				})
			: null,
	};
}

export function resumeFinishes(
	s: Sandbox,
	step: string,
	goldenEnd: ReturnType<typeof readEndState>,
	copy: boolean,
) {
	const past = stepIndex(step, copy);
	const again = (...extra: string[]) =>
		past === 0 ? s.run(...extra) : s.resume(...extra);
	const before = readWorld(s);
	const dry = again("--dry-run");
	expect(dry.status, dry.stdout).toBe(0);
	expect(readWorld(s)).toEqual(before);
	const r = again();
	expect(r.status, r.stdout).toBe(0);
	reported(copy).forEach((name, i) => {
		expect(statusOf(r.stdout, name), name).toBe(
			i <= past && name !== "init-adopter" ? "skipped" : "done",
		);
		expect(statusOf(dry.stdout, name), `${name}, dry`).toBe(
			statusOf(r.stdout, name) === "skipped" ? "skipped" : "would",
		);
	});
	expect(r.stdout).not.toContain("warning:");
	expect(readEndState(s)).toEqual(goldenEnd);
	return { s, r, past };
}

export function useWorlds(copy: boolean, { seedLabels = true } = {}) {
	const held = {} as {
		golden: Golden;
		goldenEnd: ReturnType<typeof readEndState>;
		world: ReturnType<typeof worlds>;
	};
	beforeAll(() => {
		const { golden, goldenEnd } = cleanRun(copy, { hooks: false });
		Object.assign(held, {
			golden,
			goldenEnd,
			world: worlds(golden, copy, seedLabels),
		});
	}, 340_000);
	afterAll(() => held.world?.drop());
	return held;
}

const FINISH_GROUPS = {
	repo: ["github repo"],
	clone: ["clone", "bashrc"],
	init: ["hook packages", "init-adopter", "first map"],
	project: ["project", "plugin reads"],
	commit: ["commit"],
	push: ["push"],
};

const COPY_FINISH_STEPS = [
	"clone",
	"source repo",
	"set aside",
	"init-adopter",
	"gitignore",
	"source docs",
	"push",
] as const;

const readFinishCalls = (files: RegExp, call: RegExp) =>
	fs
		.readdirSync(import.meta.dirname)
		.filter((f) => files.test(f))
		.map((f) =>
			fs
				.readFileSync(path.join(import.meta.dirname, f), "utf8")
				.match(call)
				?.at(1),
		)
		.sort();

export const describeFinishGroups = () =>
	describe("the groups the --resume cases run in", () => {
		it("hold every step exactly once, in step order", () => {
			expect(Object.values(FINISH_GROUPS).flat()).toEqual(
				STEPS.map(([step]) => step),
			);
		});

		it("each run in a test file of their own", () => {
			expect(
				readFinishCalls(
					/^new-repo-resume-finish-.+\.test\.ts$/,
					/^describeFinishes\("(.+)"\);$/m,
				),
			).toEqual(Object.keys(FINISH_GROUPS).sort());
		});
	});

export const describeCopyFinishSteps = () =>
	describe("the steps the copy's --resume cases stop after", () => {
		it("each run in a test file of their own", () => {
			expect(
				readFinishCalls(
					/^new-repo-copy-resume-finish-.+\.test\.ts$/,
					/^describeCopyFinish\("(.+)"\);$/m,
				),
			).toEqual([...COPY_FINISH_STEPS].sort());
		});
	});

export const describeFinishes = (group: keyof typeof FINISH_GROUPS) =>
	describe("new-repo.js --resume after a part-way stop", () => {
		const held = useWorlds(false, { seedLabels: group !== "repo" });
		it.each(FINISH_GROUPS[group])(
			"finishes from the world as left after %s, reaching a clean run's end state, as its dry run foretold",
			(step) => {
				const { s, r, past } = resumeFinishes(
					held.world.at(step),
					step,
					held.goldenEnd,
					false,
				);
				expect(r.stdout).toContain("Open a new terminal tab and run: td2\n");
				expect(s.readBackups()).toHaveLength(
					past >= stepIndex("bashrc") ? 0 : 1,
				);
			},
			170_000,
		);
	});

export const describeCopyFinish = (step: (typeof COPY_FINISH_STEPS)[number]) =>
	describe("new-repo.js --resume after a part-way copy", () => {
		const held = useWorlds(true);
		it(`finishes from the world as left after ${step}, reaching a clean copy's end state, as its dry run foretold`, () => {
			resumeFinishes(held.world.at(step), step, held.goldenEnd, true);
		}, 170_000);
	});

export const readScratchLeft = (s: Sandbox) =>
	fs
		.readdirSync(path.join(s.sb, "tmp"))
		.filter((f) => f.startsWith("new-repo-source-"));

export const KEEP_BLOCK =
	"# --- workflow-core: keep the core's files trackable (new-repo.js) ---\n!/CLAUDE.md\n# --- end workflow-core block ---\n";

export const IGNORE_BLOCK = withIgnoreBlock("") as string;

export const readIgnoredScratch = (s: Sandbox) =>
	spawnSync(
		"git",
		["check-ignore", "private/x", ".claude/tmp/x", ".claude/worktrees/x"],
		{
			cwd: s.clone,
			encoding: "utf8",
			env: s.env,
		},
	).stdout;
