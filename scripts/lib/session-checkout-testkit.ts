import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect } from "vitest";
import { coreFile } from "./core-path-testkit.ts";
import { defineTemplate, mkDirOutsideRepo } from "./git-fixture.ts";
import { runOnRealFds } from "./real-fd-run-testkit.ts";
import { escapeRe } from "./regex-group.mts";
import { buildEntry } from "./rulings-testkit.ts";
import { runInProcess } from "./run-in-process.js";
import { shellQuote } from "./sh-quote.mts";

export const SCRIPT = path.resolve(__dirname, "..", "session-checkout.js");
export let tmp: string;
export let origin: string;
export let main: string;
export let npmCalls: string;
export let npmStub: string;

export const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

export const commitIn = (
	cwd: string,
	files: Record<string, string>,
	message: string,
) => {
	for (const [name, text] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
		fs.writeFileSync(path.join(cwd, name), text);
	}
	git(cwd, "add", "-A");
	git(cwd, "commit", "-qm", message);
	return git(cwd, "rev-parse", "HEAD");
};

export const DRIVER = path.resolve(
	__dirname,
	"..",
	"merge-registry-anchors.js",
);

/* #5501 */
export const buildEnv = (): NodeJS.ProcessEnv => ({
	...process.env,
	CLAUDE_CONFIG_DIR: path.join(tmp, "config"),
	CLAUDE_PROJECT_DIR: main,
	WFC_NPM: npmStub,
	WFC_MODULES: "",
});

export const run = (cwd: string, ...args: string[]) =>
	runInProcess(SCRIPT, args, { cwd, env: buildEnv() });

export const runShowingHooks = (
	cwd: string,
	args: string[],
	stderrTo?: string,
) =>
	runOnRealFds(SCRIPT, args, {
		cwd,
		env: buildEnv(),
		configDir: path.join(tmp, "config"),
		stderrTo,
	});

export const core = (name: string) => coreFile(`scripts/${name}`);

export const checkoutRe = () => escapeRe(core("session-checkout.js"));

export const cutDir = (name: string) => {
	const r = run(main, "cut", name);
	expect(r.status, r.stderr).toBe(0);
	return r.stdout.trim();
};

export const readInstalls = () =>
	fs.existsSync(npmCalls)
		? fs.readFileSync(npmCalls, "utf8").split("\n").filter(Boolean)
		: [];

export const worktree = (name: string) =>
	path.join(main, ".claude", "worktrees", name);

export const listWorktrees = () =>
	fs
		.readdirSync(path.join(main, ".claude", "worktrees"))
		.filter((d) => !d.startsWith("."));

export const stores = () =>
	path.join(main, ".claude", "worktrees", ".dep-stores");

export const storeOf = (name: string) =>
	fs.realpathSync(path.join(worktree(name), "node_modules"));

export const removeTree = (dir: string) => {
	if (fs.existsSync(dir)) execFileSync("chmod", ["-R", "u+w", dir]);
	fs.rmSync(dir, { recursive: true, force: true });
};

export const landOnOrigin = (
	files: Record<string, string>,
	{ review = false } = {},
) => {
	const other = path.join(tmp, "other");
	if (fs.existsSync(other)) {
		git(other, "fetch", "-q", "origin");
		git(other, "reset", "-q", "--hard", "origin/main");
	} else {
		git(tmp, "clone", "-q", "-b", "main", origin, other);
		git(other, "config", "user.email", "t@t");
		git(other, "config", "user.name", "t");
	}
	if (review) {
		for (const [name, text] of Object.entries(files)) {
			fs.mkdirSync(path.dirname(path.join(other, name)), { recursive: true });
			fs.writeFileSync(path.join(other, name), text);
		}
		reviewIn(other);
	}
	const sha = commitIn(other, files, "landed elsewhere");
	git(other, "push", "-q", "origin", "HEAD:main");
	return sha;
};
export let landerHolder: ReturnType<typeof spawn> | undefined;

export const markers = () => path.join(main, ".claude", "tmp", "markers");

const holdLanderLock = () => {
	landerHolder = spawn("sh", ["-c", "sleep 60", "queue-lander.js"], {
		stdio: "ignore",
	});
	fs.mkdirSync(markers(), { recursive: true });
	fs.writeFileSync(
		path.join(markers(), ".lander.pid"),
		`${landerHolder.pid}\n`,
	);
	return landerHolder.pid;
};

// git-identity-exempt: #5540
const template = defineTemplate((dir) => {
	const bare = path.join(dir, "origin.git");
	const clone = path.join(dir, "main");
	git(dir, "init", "-q", "--bare", "-b", "main", bare);
	git(dir, "clone", "-q", bare, clone);
	git(clone, "config", "user.email", "t@t");
	git(clone, "config", "user.name", "t");
	commitIn(
		clone,
		{
			".gitignore": "/node_modules\n.claude/worktrees/\n",
			"package.json": "{}\n",
			"package-lock.json": "lock-1\n",
		},
		"seed",
	);
	git(clone, "push", "-q", "origin", "HEAD:main");
	commitIn(clone, { "landed.txt": "x" }, "landed");
	git(clone, "push", "-q", "origin", "HEAD:main");
	git(clone, "reset", "-q", "--hard", "HEAD~1");
});

export const installHooks = (hooks: Record<string, string>) => {
	const dir = path.join(tmp, "hooks");
	fs.mkdirSync(dir, { recursive: true });
	for (const [name, body] of Object.entries(hooks)) {
		fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`);
		fs.chmodSync(path.join(dir, name), 0o755);
	}
	git(main, "config", "core.hooksPath", dir);
};

const ROOT = path.resolve(__dirname, "..", "..");

/* #7318 */
const buildDispatcherStubbedRoot = () => {
	const root = path.join(tmp, "plugin");
	const scripts = path.join(root, "scripts");
	fs.mkdirSync(scripts, { recursive: true });
	fs.symlinkSync(path.join(ROOT, "scripts", "lib"), path.join(scripts, "lib"));
	for (const name of ["session-checkout.js", "keep-hook-shims.js"])
		fs.symlinkSync(path.join(ROOT, "scripts", name), path.join(scripts, name));
	fs.writeFileSync(path.join(scripts, "post-commit-dispatch.js"), "");
	return root;
};

export const installRealHooks = (...hooks: string[]) => {
	const root = buildDispatcherStubbedRoot();
	installHooks(
		Object.fromEntries(
			hooks.map((hook) => {
				const real = path.join(ROOT, hook);
				return [
					path.basename(hook),
					`WFC_PLUGIN_ROOT=${shellQuote(root)} exec sh ${shellQuote(real)} "$@"`,
				];
			}),
		),
	);
};

export const gitAsSession = (cwd: string, ...args: string[]) =>
	spawnSync("git", args, { cwd, encoding: "utf8", env: buildEnv() });

export const readStoreLock = (name: string) =>
	fs.readFileSync(path.join(storeOf(name), "lock"), "utf8");

export const parents = (cwd: string, rev: string) =>
	git(cwd, "rev-list", "--parents", "-n1", rev).split(" ").slice(1);

export const mainTip = () => git(origin, "rev-parse", "main");

export const queueTip = (name = "one") =>
	spawnSync("git", ["rev-parse", "--verify", "--quiet", `queue/${name}`], {
		cwd: origin,
		encoding: "utf8",
	}).stdout.trim();

export const buildRegisterFiles = (...ids: string[]) => ({
	".claude/rulings/register.jsonl": ids
		.map((id) => `${JSON.stringify(buildEntry(id))}\n`)
		.join(""),
});

export const registerIds = (rev: string) =>
	git(origin, "show", `${rev}:.claude/rulings/register.jsonl`)
		.split("\n")
		.map((l) => JSON.parse(l).id);

export const GUARD = "scripts/guard-pair.sh";

export const LIB = "scripts/lib/a.sh";

export const libBody = (first: string, last: string) =>
	[first, "", "", "", "", "", last, ""].join("\n");

export const reviewIn = (cwd: string) => {
	const r = runInProcess(core("check-guard-registry.js"), ["--review", GUARD], {
		cwd,
		env: { ...buildEnv(), CLAUDE_PROJECT_DIR: cwd },
	});
	expect(r.status, r.stdout).toBe(0);
};

export const isFresh = (cwd: string) => {
	const r = runInProcess(core("check-guard-registry.js"), ["--json"], {
		cwd,
		env: { ...buildEnv(), CLAUDE_PROJECT_DIR: cwd },
	});
	const { warnings } = JSON.parse(r.stdout) as {
		warnings: { guard: string }[];
	};
	return !warnings.some((w) => w.guard === GUARD);
};

export const RANGE_GATE =
	'case "$*" in --gates=range) ! git grep -q --cached BAD || { echo "range gate: BAD staged" >&2; exit 1; } ;; esac';

export const isolatedLeft = (dir: string) => [
	...git(dir, "worktree", "list")
		.split("\n")
		.filter((l) => l.includes("isolated-")),
	...(fs.existsSync(path.join(dir, ".claude", "worktrees"))
		? fs
				.readdirSync(path.join(dir, ".claude", "worktrees"))
				.filter((n) => n.startsWith("isolated-"))
		: []),
];

export const checkoutPerCase = () => {
	beforeEach(() => {
		tmp = mkDirOutsideRepo("checkout-");
		template.instantiate(tmp);
		origin = path.join(tmp, "origin.git");
		main = path.join(tmp, "main");
		npmCalls = path.join(tmp, "npm-calls");
		npmStub = path.join(tmp, "npm");
		fs.writeFileSync(
			npmStub,
			`#!/bin/sh\nmkdir node_modules && cp package-lock.json node_modules/lock && pwd >> ${shellQuote(npmCalls)}\n`,
		);
		fs.chmodSync(npmStub, 0o755);
		holdLanderLock();
	});

	afterEach(() => {
		landerHolder?.kill();
		landerHolder = undefined;
		removeTree(tmp);
	});
};
