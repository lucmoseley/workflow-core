// @vitest-environment node
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import vitestConfig from "../vitest.config.ts";
import { readProjectRuns } from "./lib/commit-runs-testkit.ts";
import { coreFile } from "./lib/core-path-testkit.ts";
import { defineTemplate, mkDirOutsideRepo } from "./lib/git-fixture.ts";
import { isUnder } from "./lib/is-under.mts";
import {
	buildBashPayload,
	dispatchCoreOutput,
} from "./lib/pretool-guard-testkit.ts";
import { exitCodeOf } from "./lib/process-fixture.ts";
import { escapeRe } from "./lib/regex-group.mts";
import { buildEntry } from "./lib/rulings-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";
import {
	breakCanaryPath,
	editSettings,
	seedCanary,
} from "./lib/settings-lockout-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";
import { waitUntil } from "./lib/wait-for.ts";

const SCRIPT = path.resolve(__dirname, "session-checkout.js");

let tmp: string;
let origin: string;
let main: string;
let npmCalls: string;
let npmStub: string;

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const commitIn = (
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

const DRIVER = path.resolve(__dirname, "merge-registry-anchors.js");

/* #5501 */
const buildEnv = (): NodeJS.ProcessEnv => ({
	...process.env,
	CLAUDE_CONFIG_DIR: path.join(tmp, "config"),
	CLAUDE_PROJECT_DIR: main,
	WFC_NPM: npmStub,
	WFC_MODULES: "",
});

const run = (cwd: string, ...args: string[]) =>
	runInProcess(SCRIPT, args, { cwd, env: buildEnv() });
const core = (name: string) => coreFile(`scripts/${name}`);
const checkoutRe = () => escapeRe(core("session-checkout.js"));

const cutDir = (name: string) => {
	const r = run(main, "cut", name);
	expect(r.status, r.stderr).toBe(0);
	return r.stdout.trim();
};

const readInstalls = () =>
	fs.existsSync(npmCalls)
		? fs.readFileSync(npmCalls, "utf8").split("\n").filter(Boolean)
		: [];

const worktree = (name: string) =>
	path.join(main, ".claude", "worktrees", name);
const listWorktrees = () =>
	fs
		.readdirSync(path.join(main, ".claude", "worktrees"))
		.filter((d) => !d.startsWith("."));
const stores = () => path.join(main, ".claude", "worktrees", ".dep-stores");
const storeOf = (name: string) =>
	fs.realpathSync(path.join(worktree(name), "node_modules"));

const removeTree = (dir: string) => {
	if (fs.existsSync(dir)) execFileSync("chmod", ["-R", "u+w", dir]);
	fs.rmSync(dir, { recursive: true, force: true });
};

const landOnOrigin = (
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

let landerHolder: ReturnType<typeof spawn> | undefined;

const markers = () => path.join(main, ".claude", "tmp", "markers");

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

it("cuts a worktree detached at a freshly fetched origin/main under the worktrees folder", () => {
	const ahead = landOnOrigin({ "elsewhere.txt": "y" });

	const r = run(main, "cut", "brisk-otter");

	expect(r.status, r.stderr).toBe(0);
	const dir = worktree("brisk-otter");
	expect(r.stdout).toBe(`${dir}\n`);
	expect(git(dir, "rev-parse", "HEAD")).toBe(ahead);
	expect(git(dir, "rev-parse", "origin/main")).toBe(ahead);
	expect(() => git(dir, "symbolic-ref", "-q", "HEAD")).toThrow();
	expect(git(main, "worktree", "list", "--porcelain")).toContain(
		`worktree ${dir}\n`,
	);
});

it("gives a launch a worktree named for its prompt where the repository lands through queue refs (#4245)", () => {
	const ahead = landOnOrigin({ "elsewhere.txt": "y" });

	const first = run(main, "launch-dir", "/implement 4245");
	const second = run(main, "launch-dir", "/implement 4245");

	const dirs = [first, second].map((r) => {
		expect(r.status, r.stderr).toBe(0);
		const dir = r.stdout.trim();
		expect(path.dirname(dir)).toBe(path.join(main, ".claude", "worktrees"));
		expect(path.basename(dir)).toMatch(/^implement-4245-[0-9a-f]{6}$/);
		expect(git(dir, "rev-parse", "HEAD")).toBe(ahead);
		return dir;
	});
	expect(dirs[1]).not.toBe(dirs[0]);
});

it("gives a launch --into an existing session worktree that worktree, uncut and its work kept (#4385)", () => {
	const dead = cutDir("dead-one");
	fs.writeFileSync(path.join(dead, "half-done.txt"), "uncommitted");

	const r = run(main, "launch-dir", "--into", dead, "/implement 4385");

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toBe(`${dead}\n`);
	expect(fs.readFileSync(path.join(dead, "half-done.txt"), "utf8")).toBe(
		"uncommitted",
	);
	expect(listWorktrees()).toEqual(["dead-one"]);
});

it("refuses a launch --into a worktree a live process still works in, naming its pid (#4385)", () => {
	const dead = cutDir("still-held");
	const holder = spawn("sh", ["-c", "sleep 60"], {
		cwd: dead,
		stdio: "ignore",
	});
	try {
		const r = run(main, "launch-dir", "--into", dead, "/implement 4385");

		expect(r.status).toBe(1);
		expect(r.stdout).toBe("");
		expect(r.stderr).toContain(
			`session checkout: a live process still works in ${dead} (pid ${holder.pid}`,
		);
	} finally {
		holder.kill();
	}
});

it("refuses a launch --into a worktree whose own canary line cannot start, naming the line and its restore, and admits it restored (#4752)", () => {
	git(main, "merge", "-q", "--ff-only", "origin/main");
	git(main, "add", ...seedCanary(main));
	git(main, "commit", "-qm", "canary");
	git(main, "push", "-q", "origin", "HEAD:main");
	const dead = cutDir("broke-its-canary");
	editSettings(dead, breakCanaryPath);

	const r = run(main, "launch-dir", "--into", dead, "/implement 4752");

	expect(r.status).toBe(1);
	expect(r.stdout).toBe("");
	expect(r.stderr).toContain("self-plugin-canray.sh");
	expect(r.stderr).toContain(
		`\`git -C ${dead} checkout origin/main -- .claude/settings.json\``,
	);
	git(dead, "checkout", "origin/main", "--", ".claude/settings.json");
	const restored = run(main, "launch-dir", "--into", dead, "/implement 4752");
	expect(restored.status, restored.stderr).toBe(0);
	expect(restored.stdout).toBe(`${dead}\n`);
});

it("refuses a launch --into a directory that is no session worktree, naming the directory (#4385)", () => {
	for (const into of [main, path.join(tmp, "elsewhere")]) {
		const r = run(main, "launch-dir", "--into", into, "/implement 4385");

		expect(r.status).toBe(1);
		expect(r.stderr).toContain(`${into} is no session worktree of ${main}`);
	}
});

it("cuts from inside a linked worktree into the main checkout's worktrees folder", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	fs.mkdirSync(path.join(worktree("one"), "sub"));

	const r = run(path.join(worktree("one"), "sub"), "cut", "two");

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toBe(`${worktree("two")}\n`);
	expect(storeOf("two")).toBe(storeOf("one"));
});

it("shares one store between cuts with the same lockfile, and builds a second for a differing one", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	expect(run(main, "cut", "two").status).toBe(0);

	expect(storeOf("one")).toBe(storeOf("two"));
	expect(readInstalls()).toHaveLength(1);

	landOnOrigin({ "package-lock.json": "lock-2\n" });
	expect(run(main, "cut", "three").status).toBe(0);

	expect(storeOf("three")).not.toBe(storeOf("one"));
	expect(fs.readFileSync(path.join(storeOf("three"), "lock"), "utf8")).toBe(
		"lock-2\n",
	);
	expect(readInstalls()).toHaveLength(2);
});

it("warms the store for origin/main's lockfile, so a no-build launch then cuts with no install of its own (#4318)", () => {
	landOnOrigin({ "package-lock.json": "lock-3\n" });

	const warmed = run(main, "warm");
	const again = run(main, "warm");
	const launched = run(main, "launch-dir", "--no-build", "/implement 4318");

	expect(warmed.status, warmed.stderr).toBe(0);
	expect(again.status, again.stderr).toBe(0);
	expect(launched.status, launched.stderr).toBe(0);
	const dir = launched.stdout.trim();
	const store = path.dirname(fs.realpathSync(path.join(dir, "node_modules")));
	expect(warmed.stderr).toBe(
		`session checkout: origin/main's lockfile uses ${store}, built now\n`,
	);
	expect(
		fs.readFileSync(path.join(store, "node_modules", "lock"), "utf8"),
	).toBe("lock-3\n");
	expect(readInstalls()).toHaveLength(1);
});

it("keeps a loop-launched warm pass silent while its store stands, still printing a build (#7438)", () => {
	landOnOrigin({ "package-lock.json": "lock-3\n" });

	const built = run(main, "warm", "--changes-only");
	const standing = run(main, "warm", "--changes-only");
	const manual = run(main, "warm");

	expect(built.status, built.stderr).toBe(0);
	expect(built.stderr).toMatch(
		/^session checkout: origin\/main's lockfile uses \S+, built now\n$/,
	);
	expect(standing.status, standing.stderr).toBe(0);
	expect(standing.stderr).toBe("");
	expect(manual.stderr).toMatch(
		/^session checkout: origin\/main's lockfile uses \S+\n$/,
	);
});

it("refuses a no-build launch that meets no store at once, naming the warm route, with no install and no worktree left (#4318)", () => {
	const r = run(main, "launch-dir", "--no-build", "/implement 4318");

	expect(r.status).toBe(1);
	expect(r.stdout).toBe("");
	expect(r.stderr).toMatch(
		new RegExp(
			`^session checkout: no dependency store stands for this lockfile yet \\([0-9a-f]{16}\\), and this cut builds none; the refill tick's warm pass \\(\`node ${checkoutRe()} warm\`\\) builds it, and the next tick launches this member\n$`,
		),
	);
	expect(readInstalls()).toEqual([]);
	expect(listWorktrees()).toEqual([]);
});

it("names a failed warm build in each no-build refusal until a build succeeds, which clears it (#4318)", () => {
	fs.writeFileSync(
		npmStub,
		"#!/bin/sh\necho registry unreachable >&2\nexit 7\n",
	);

	const failed = run(main, "warm");
	const refused = run(main, "launch-dir", "--no-build", "/implement 4318");

	expect(failed.status).toBe(1);
	expect(refused.status).toBe(1);
	expect(refused.stderr).toMatch(
		new RegExp(
			`^session checkout: no dependency store stands for this lockfile yet \\([0-9a-f]{16}\\), and this cut builds none; its last build failed — npm ci exited 7 in \\S+ — its output is above; fix the lockfile or the network, then attach again — so no tick launches this member until a warm pass \\(\`node ${checkoutRe()} warm\`\\) builds it\n$`,
		),
	);

	fs.writeFileSync(
		npmStub,
		`#!/bin/sh\nmkdir node_modules && cp package-lock.json node_modules/lock && pwd >> ${shellQuote(npmCalls)}\n`,
	);
	expect(run(main, "warm").status).toBe(0);
	expect(run(main, "launch-dir", "--no-build", "/implement 4318").status).toBe(
		0,
	);
	expect(fs.readdirSync(stores()).filter((n) => n.endsWith(".failed"))).toEqual(
		[],
	);
});

it("names a warm pass that failed before any build in each no-build refusal until a warm pass succeeds (#5908)", () => {
	const url = git(main, "remote", "get-url", "origin");
	git(main, "remote", "set-url", "origin", path.join(tmp, "no-such-origin"));
	const failed = run(main, "warm");
	git(main, "remote", "set-url", "origin", url);
	const refused = run(main, "launch-dir", "--no-build", "/implement 5908");

	expect(failed.status).toBe(1);
	expect(refused.status).toBe(1);
	expect(refused.stderr).toMatch(
		new RegExp(
			`^session checkout: no dependency store stands for this lockfile yet \\([0-9a-f]{16}\\), and this cut builds none; its last warm pass failed — [^\\n]*no-such-origin[^\\n]* — so no tick launches this member until a warm pass \\(\`node ${checkoutRe()} warm\`\\) builds it\n$`,
		),
	);

	expect(run(main, "warm").status).toBe(0);
	expect(run(main, "launch-dir", "--no-build", "/implement 5908").status).toBe(
		0,
	);
	expect(fs.existsSync(path.join(stores(), ".warm.failed"))).toBe(false);
});

it("leaves a live builder of origin/main's store to finish when warming, running no install of its own", () => {
	expect(run(main, "warm").status).toBe(0);
	const key = String(fs.readdirSync(stores()).find((n) => !n.startsWith(".")));
	removeTree(path.join(stores(), key));
	fs.writeFileSync(npmCalls, "");
	const holder = spawn("sleep", ["60"], { stdio: "ignore" });
	fs.writeFileSync(
		path.join(stores(), `.build-${key}.lock`),
		`${holder.pid}\n`,
	);

	const r = run(main, "warm");
	holder.kill();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toBe(
		`session checkout: origin/main's lockfile uses ${path.join(stores(), key)}, which another process is building\n`,
	);
	expect(readInstalls()).toEqual([]);
});

it("re-attaches a worktree whose work changed the lockfile to a store built for it, from any directory in it, leaving the old store as it was", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	const before = storeOf("one");
	fs.writeFileSync(path.join(dir, "package-lock.json"), "lock-3\n");
	fs.mkdirSync(path.join(dir, "sub"));

	const r = run(path.join(dir, "sub"), "attach");

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toContain(`${dir} uses `);
	const after = storeOf("one");
	expect(after).not.toBe(before);
	expect(fs.readFileSync(path.join(after, "lock"), "utf8")).toBe("lock-3\n");
	expect(fs.readFileSync(path.join(before, "lock"), "utf8")).toBe("lock-1\n");
	expect(git(dir, "status", "--porcelain")).toBe("M package-lock.json");
});

it("leaves a built store read-only, so nothing run in a worktree writes under it", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const link = path.join(worktree("one"), "node_modules");

	expect(() => fs.mkdirSync(path.join(link, ".vite-temp"))).toThrow(/EACCES/);
	expect(() => fs.writeFileSync(path.join(link, "lock"), "x")).toThrow(
		/EACCES/,
	);
	expect(fs.readFileSync(path.join(link, "lock"), "utf8")).toBe("lock-1\n");
	expect(vitestConfig.cacheDir).toBeTypeOf("string");
	const treeRoot = path.resolve(__dirname, "..");
	const cache = path.resolve(treeRoot, String(vitestConfig.cacheDir));
	expect(isUnder(cache, [treeRoot], path.sep)).toBe(true);
	expect(path.relative(treeRoot, cache).split(path.sep)).not.toContain(
		"node_modules",
	);
});

it("refuses an install aimed at a cut worktree with the re-attach route, and lets the lockfile-only change through", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const config = path.join(tmp, "config");
	fs.mkdirSync(config);
	const guard = (command: string) =>
		dispatchCoreOutput(
			"guard-npm-install",
			{ ...buildBashPayload(command, "test"), cwd: worktree("one") },
			{ project: main, config, cwd: main, env: { WFC_NPM: npmStub } },
		);

	const refused = guard("npm install");

	expect(refused?.permissionDecision).toBe("deny");
	expect(refused?.permissionDecisionReason).toContain(
		`would write through ${worktree("one")}/node_modules, a link to ${storeOf("one")}`,
	);
	expect(refused?.permissionDecisionReason).toMatch(
		/--package-lock-only`.*then `node \S*session-checkout\.js attach`/,
	);
	expect(guard("npm install --package-lock-only")).toBeNull();
});

it("attaches a worktree named on the command line", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	fs.writeFileSync(path.join(worktree("one"), "package-lock.json"), "lock-4\n");

	const r = run(main, "attach", worktree("one"));

	expect(r.status, r.stderr).toBe(0);
	expect(fs.readFileSync(path.join(storeOf("one"), "lock"), "utf8")).toBe(
		"lock-4\n",
	);
});

it("waits on a live builder of the same store and reuses what it built, running no second install", async () => {
	expect(run(main, "cut", "one").status).toBe(0);
	fs.writeFileSync(path.join(worktree("one"), "package-lock.json"), "lock-5\n");
	const key = String(fs.readdirSync(stores()).find((n) => !n.startsWith(".")));
	removeTree(path.join(stores(), key));
	const lock = path.join(stores(), `.build-${key}.lock`);
	const built = path.join(stores(), key, "node_modules");
	const holder = spawn(
		"sh",
		[
			"-c",
			`echo $$ > ${shellQuote(lock)}; sleep 1; mkdir -p ${shellQuote(built)}; rm ${shellQuote(lock)}`,
		],
		{ stdio: "ignore" },
	);
	const exited = exitCodeOf(holder);
	await waitUntil("the holder to take the lock", () => fs.existsSync(lock));
	fs.writeFileSync(npmCalls, "");
	fs.writeFileSync(path.join(worktree("one"), "package-lock.json"), "lock-1\n");

	const r = run(worktree("one"), "attach");
	await exited;

	expect(r.status, r.stderr).toBe(0);
	expect(storeOf("one")).toBe(fs.realpathSync(built));
	expect(readInstalls()).toEqual([]);
});

it("takes over a build lock whose holder is dead", () => {
	expect(run(main, "cut", "probe").status).toBe(0);
	const key = String(fs.readdirSync(stores()).find((n) => !n.startsWith(".")));
	removeTree(path.join(stores(), key));
	const lock = path.join(stores(), `.build-${key}.lock`);
	const dead = spawnSync("sh", ["-c", "echo $$"], { encoding: "utf8" });
	fs.writeFileSync(lock, dead.stdout);
	fs.writeFileSync(npmCalls, "");

	const r = run(main, "cut", "one");

	expect(r.status, r.stderr).toBe(0);
	expect(readInstalls()).toHaveLength(1);
	expect(fs.existsSync(lock)).toBe(false);
});

it("refuses a name a worktree already holds, and a name that is no session name, each with its way out", () => {
	expect(run(main, "cut", "one").status).toBe(0);

	const again = run(main, "cut", "one");
	const dotted = run(main, "cut", ".dep-stores");

	expect(again.status).toBe(1);
	expect(again.stderr).toContain("already exists — pick another session name");
	expect(dotted.status).toBe(1);
	expect(dotted.stderr).toContain("is no session name: letters, digits");
});

it("refuses to attach the main checkout, and a worktree whose node_modules is a real directory", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const link = path.join(worktree("one"), "node_modules");
	fs.rmSync(link);
	fs.mkdirSync(link);

	const onMain = run(main, "attach");
	const onDir = run(worktree("one"), "attach");

	expect(onMain.status).toBe(1);
	expect(onMain.stderr).toContain("run attach from a session worktree");
	expect(onDir.status).toBe(1);
	expect(onDir.stderr).toContain("move it aside, then attach again");
});

it("attaches nothing to a worktree with no lockfile", () => {
	landOnOrigin({ "package-lock.json": "" });
	git(path.join(tmp, "other"), "rm", "-q", "package-lock.json");
	git(path.join(tmp, "other"), "commit", "-qm", "drop lock");
	git(path.join(tmp, "other"), "push", "-q", "origin", "HEAD:main");

	const r = run(main, "cut", "one");

	expect(r.status, r.stderr).toBe(0);
	expect(fs.existsSync(path.join(worktree("one"), "node_modules"))).toBe(false);
	expect(readInstalls()).toEqual([]);
});

it("exits 2 on a usage error", () => {
	expect(run(main, "cut").status).toBe(2);
	expect(run(main, "attach", "a", "b").status).toBe(2);
});

it("names the program, not the lockfile or the network, where an install exits 0 but builds nothing (#4261)", () => {
	fs.writeFileSync(npmStub, "#!/bin/sh\nexit 0\n");

	const r = run(main, "cut", "one");

	expect(r.status).toBe(1);
	expect(r.stderr).toMatch(
		/the install left no node_modules in \S+ — check what WFC_NPM or npm names, then attach again/,
	);
	expect(r.stderr).not.toContain("the network");
});

it("leaves no worktree and no store behind where the install fails, only the failure's record, and says how to retry", () => {
	fs.writeFileSync(npmStub, "#!/bin/sh\nexit 7\n");

	const r = run(main, "cut", "one");

	expect(r.status).toBe(1);
	expect(r.stderr).toContain("npm ci exited 7");
	expect(r.stderr).toContain("then attach again");
	expect(fs.existsSync(worktree("one"))).toBe(false);
	const left = fs.readdirSync(stores());
	expect(left).toEqual([
		expect.stringMatching(/^\.build-[0-9a-f]{16}\.failed$/),
	]);
	expect(
		fs.readFileSync(path.join(stores(), String(left[0])), "utf8"),
	).toContain("npm ci exited 7");
	expect(git(main, "worktree", "list")).not.toContain("one");
});

const installHooks = (hooks: Record<string, string>) => {
	const dir = path.join(tmp, "hooks");
	fs.mkdirSync(dir, { recursive: true });
	for (const [name, body] of Object.entries(hooks)) {
		fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`);
		fs.chmodSync(path.join(dir, name), 0o755);
	}
	git(main, "config", "core.hooksPath", dir);
};

const ROOT = path.resolve(__dirname, "..");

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

const installRealHooks = (...hooks: string[]) => {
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

const gitAsSession = (cwd: string, ...args: string[]) =>
	spawnSync("git", args, { cwd, encoding: "utf8", env: buildEnv() });

const readStoreLock = (name: string) =>
	fs.readFileSync(path.join(storeOf(name), "lock"), "utf8");

const parents = (cwd: string, rev: string) =>
	git(cwd, "rev-list", "--parents", "-n1", rev).split(" ").slice(1);

const mainTip = () => git(origin, "rev-parse", "main");
const queueTip = (name = "one") =>
	spawnSync("git", ["rev-parse", "--verify", "--quiet", `queue/${name}`], {
		cwd: origin,
		encoding: "utf8",
	}).stdout.trim();

it("lands a worktree: merges the moved origin/main, the merge commit running the per-commit set and the range run the content set, and pushes its queue ref, leaving main to the lander", () => {
	const ran = path.join(tmp, "merge-hook-ran");
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	const mine = commitIn(dir, { "mine.txt": "m" }, "mine");
	const theirs = landOnOrigin({ "theirs.txt": "t" });
	installHooks({
		"pre-commit": `case "$*" in --gates=range) echo range >> ${shellQuote(ran)} ;; *) echo commit >> ${shellQuote(ran)} ;; esac`,
	});

	const r = run(dir, "land");

	expect(r.status, r.stderr).toBe(0);
	const head = git(dir, "rev-parse", "HEAD");
	expect(queueTip()).toBe(head);
	expect(mainTip()).toBe(theirs);
	expect(git(origin, "branch", "--list", "landing")).toBe("");
	expect(parents(dir, head)).toEqual([mine, theirs]);
	expect(fs.readFileSync(ran, "utf8")).toBe("commit\nrange\n");
	expect(r.stderr).toMatch(
		new RegExp(
			`pushed ${escapeRe(head)} to queue/one, origin/main merged in first; the range run passed in \\d+ s`,
		),
	);
	expect(r.stderr).toContain(
		`It has not landed: the queue lander moves main to it once the full suite passes. Wait on its outcome with \`node ${core("landing-status.js")} --wait\`, run in the background (\`run_in_background\`): it exits the moment the lander lands or drops it, so no timer is guessed.`,
	);
	const started = `SKIP: a lander is already running (pid ${landerHolder?.pid})`;
	expect(r.stderr).toContain(started);
	expect(fs.readFileSync(path.join(markers(), ".lander.log"), "utf8")).toBe(
		`${started}\n`,
	);
});

it("tells a background job to end on `result:` naming its pushed commits as queued, not to wait (#5501)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");

	const r = runInProcess(SCRIPT, ["land"], {
		cwd: dir,
		env: { ...buildEnv(), CLAUDE_JOB_DIR: path.join(tmp, "job") },
	});

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toContain(
		`It has not landed: the queue lander moves main to it once the full suite passes. In a background job, end on \`result:\`, naming these commits as queued for the lander, not on main; a drop goes to the lander's own \`Fix queue/<name>\` ticket. Wait with \`node ${core("landing-status.js")} --wait\` only where your next step needs them on main.`,
	);
	expect(r.stderr).not.toContain("Wait on its outcome");
});

it("pushes a worktree already ahead of origin/main with no merge, and lands nothing where HEAD is on main or its queue ref", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");

	const idle = run(dir, "land");
	const mine = commitIn(dir, { "mine.txt": "m" }, "mine");
	const ahead = run(dir, "land");
	const again = run(dir, "land");

	expect(idle.status, idle.stderr).toBe(0);
	expect(idle.stderr).toContain("nothing to land");
	expect(ahead.status, ahead.stderr).toBe(0);
	expect(ahead.stderr).toContain(`pushed ${mine} to queue/one\n`);
	expect(queueTip()).toBe(mine);
	expect(git(dir, "rev-parse", "HEAD")).toBe(mine);
	expect(again.status, again.stderr).toBe(0);
	expect(again.stderr).toContain("on origin/main or origin/queue/one already");
});

it("reports a push refused as no fast-forward of its queue ref with the merge route, records its row, and lands once merged", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	const first = commitIn(dir, { "mine.txt": "m" }, "mine");
	expect(run(dir, "land").status).toBe(0);
	git(dir, "reset", "-q", "--hard", "HEAD~1");
	commitIn(dir, { "redone.txt": "r" }, "redone");

	const refused = run(dir, "land");

	expect(refused.status).toBe(1);
	expect(refused.stderr).toContain(
		"the push is no fast-forward: your queue ref holds a commit HEAD lacks, so HEAD was rewritten after a push — merge `origin/queue/one` into HEAD, then land again",
	);
	expect(queueTip()).toBe(first);
	const projects = path.join(tmp, "config", "projects");
	const rows = fs
		.readdirSync(projects)
		.flatMap((d) => {
			const log = path.join(projects, d, "divergence.log");
			return fs.existsSync(log)
				? fs.readFileSync(log, "utf8").split("\n").filter(Boolean)
				: [];
		})
		.map((line) => line.split("\t"));
	expect(rows.map((r) => [...r.slice(2, 6), r[7]])).toEqual([
		["land", "1", "1", "diverged", "origin/queue/one"],
	]);

	git(dir, "merge", "-q", "--no-edit", "origin/queue/one");
	const second = run(dir, "land");

	expect(second.status, second.stderr).toBe(0);
	const head = git(dir, "rev-parse", "HEAD");
	expect(queueTip()).toBe(head);
	expect(parents(dir, head)[1]).toBe(first);
});

it("writes one land row per land: pushed with its merge, range run and the hooks git timed, even under a parent trace2 session, a no-op, and a push refused (#8054, #8106, #8155)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	landOnOrigin({ "theirs.txt": "t" });
	const routes = path.join(tmp, "hook-routes");
	installHooks({
		"pre-commit": `echo "$WFC_HOOK_ROUTE" >> ${shellQuote(routes)}`,
		"pre-push": "true",
	});

	expect(
		runInProcess(SCRIPT, ["land"], {
			cwd: dir,
			env: { ...buildEnv(), GIT_TRACE2_PARENT_SID: "outer-land" },
		}).status,
	).toBe(0);
	expect(fs.readFileSync(routes, "utf8")).toBe("land-merge\nrange-run\n");
	const landed = git(dir, "rev-parse", "HEAD");
	const mainAt = git(dir, "rev-parse", "HEAD^2");
	expect(run(dir, "land").status).toBe(0);
	git(dir, "reset", "-q", "--hard", "HEAD~1");
	commitIn(dir, { "redone.txt": "r" }, "redone");
	expect(run(dir, "land").status).toBe(1);

	const rows = readProjectRuns(path.join(tmp, "config")).filter(
		(r): r is Extract<typeof r, { kind: "land" }> => r.kind === "land",
	);
	expect(rows.map((r) => [r.outcome, r.merged, r.conflict])).toEqual([
		["pushed", true, false],
		["noop", false, false],
		["refused:push", true, false],
	]);
	const [pushed, noop] = rows;
	for (const field of [
		"fetch_ms",
		"merge_ms",
		"merge_hook_ms",
		"range_ms",
		"push_ms",
		"pre_push_ms",
	] as const)
		expect(typeof pushed?.[field], field).toBe("number");
	expect(pushed).toMatchObject({
		range_outcome: "passed",
		range_skipped: false,
		range_base: mainAt,
		range_head: landed,
	});
	expect(noop).toMatchObject({
		merge_ms: null,
		push_ms: null,
		pre_push_ms: null,
		range_outcome: null,
		range_skipped: true,
		worktree: dir,
	});
});

it("refuses to land from a linked worktree outside the worktrees folder, which has no queue ref, pushing nothing", () => {
	const stray = path.join(tmp, "stray");
	git(main, "worktree", "add", "-q", "--detach", stray, "origin/main");
	git(stray, "config", "user.email", "t@t");
	git(stray, "config", "user.name", "t");
	commitIn(stray, { "mine.txt": "m" }, "mine");

	const r = run(stray, "land");

	expect(r.status).toBe(1);
	expect(r.stderr).toContain(
		`${stray} is no session worktree under ${path.join(main, ".claude", "worktrees")}/, so it has no queue ref to land through`,
	);
	expect(
		git(origin, "for-each-ref", "--format=%(refname)", "refs/heads/queue/"),
	).toBe("");
});

it("re-points a landed worktree at the store for the lockfile its merge brought in, and a checkout back at the old one's (#4702)", () => {
	installRealHooks(".husky/post-commit", ".husky/post-checkout");
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	const mine = commitIn(dir, { "mine.txt": "m" }, "mine");
	landOnOrigin({ "package-lock.json": "lock-2\n" });
	expect(run(main, "warm").status).toBe(0);

	const landed = run(dir, "land");

	expect(landed.status, landed.stderr).toBe(0);
	expect(readStoreLock("one")).toBe("lock-2\n");
	expect(landed.stderr).toContain(
		`session checkout: ${dir}'s lockfile changed, so it now uses ${path.dirname(storeOf("one"))}\n`,
	);

	const back = gitAsSession(dir, "checkout", "-q", "--detach", mine);

	expect(back.status, back.stderr).toBe(0);
	expect(readStoreLock("one")).toBe("lock-1\n");
	expect(back.stderr).toContain("lockfile changed, so it now uses");
	const again = run(dir, "relink");
	expect(again.status, again.stderr).toBe(0);
	expect(again.stderr).toBe("");
});

it("names the attach route where a merge brings in a lockfile no store stands for, leaving the old link, which attach then replaces (#4702)", () => {
	installRealHooks(".husky/post-merge");
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	landOnOrigin({ "package-lock.json": "lock-2\n" });
	git(dir, "fetch", "-q", "origin");

	const merged = gitAsSession(dir, "merge", "--no-edit", "origin/main");

	const refusal = new RegExp(
		`lockfile changed, and no dependency store stands for it yet \\([0-9a-f]{16}\\), so its node_modules still links the store built for the old one \\([0-9a-f]{16}\\) — run \`node ${checkoutRe()} attach\` to build that store, up to 15 min`,
	);
	expect(merged.status, merged.stderr).toBe(0);
	expect(merged.stderr).toMatch(refusal);
	expect(readStoreLock("one")).toBe("lock-1\n");
	const relinked = run(dir, "relink");
	expect(relinked.status).toBe(1);
	expect(relinked.stderr).toMatch(refusal);

	expect(run(dir, "attach").status).toBe(0);
	expect(readStoreLock("one")).toBe("lock-2\n");
});

it("leaves a rebased worktree on the store for the lockfile its own replayed commit carries (#4702)", () => {
	installRealHooks(".husky/post-checkout", ".husky/post-commit");
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "package-lock.json": "lock-3\n" }, "mine");
	expect(run(dir, "attach").status).toBe(0);
	landOnOrigin({ "theirs.txt": "t" });
	git(dir, "fetch", "-q", "origin");

	const rebased = gitAsSession(dir, "rebase", "-q", "origin/main");

	expect(rebased.status, rebased.stderr).toBe(0);
	expect(readStoreLock("one")).toBe("lock-3\n");
});

it("re-points a worktree when a conflicted merge bringing in a lockfile is committed (#4702)", () => {
	installRealHooks(".husky/post-commit");
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "shared.txt": "mine\n" }, "mine");
	landOnOrigin({ "shared.txt": "theirs\n", "package-lock.json": "lock-2\n" });
	expect(run(main, "warm").status).toBe(0);
	git(dir, "fetch", "-q", "origin");
	expect(gitAsSession(dir, "merge", "--no-edit", "origin/main").status).toBe(1);
	fs.writeFileSync(path.join(dir, "shared.txt"), "both\n");
	git(dir, "add", "shared.txt");

	const committed = gitAsSession(dir, "commit", "-q", "--no-edit");

	expect(committed.status, committed.stderr).toBe(0);
	expect(readStoreLock("one")).toBe("lock-2\n");
	expect(committed.stderr).toContain("lockfile changed, so it now uses");
});

it("settles a registry-anchor conflict through the per-row merge driver, with no hand merge", () => {
	const anchors = ".claude/guard-registry-anchors.json";
	const write = (rows: Record<string, string>) =>
		`${JSON.stringify(rows, null, "\t")}\n`;
	landOnOrigin({
		".gitattributes": `${anchors} merge=registry-anchors\n`,
	});
	fs.mkdirSync(path.join(tmp, "other", ".claude"), { recursive: true });
	landOnOrigin({ [anchors]: write({ a: "a0", b: "b0" }) });
	git(
		main,
		"config",
		"merge.registry-anchors.driver",
		`node ${shellQuote(DRIVER)} %O %A %B`,
	);
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { [anchors]: write({ a: "a1", b: "b0" }) }, "mine");
	landOnOrigin({ [anchors]: write({ a: "a0", b: "b2" }) });

	const r = run(dir, "land");

	expect(r.status, r.stderr).toBe(0);
	expect(git(origin, "show", `queue/one:${anchors}`)).toBe(
		write({ a: "a1", b: "b2" }).trim(),
	);
});

const buildRegisterFiles = (...ids: string[]) => ({
	".claude/rulings/register.jsonl": ids
		.map((id) => `${JSON.stringify(buildEntry(id))}\n`)
		.join(""),
});
const registerIds = (rev: string) =>
	git(origin, "show", `${rev}:.claude/rulings/register.jsonl`)
		.split("\n")
		.map((l) => JSON.parse(l).id);

const GUARD = "scripts/guard-pair.sh";
const LIB = "scripts/lib/a.sh";
const libBody = (first: string, last: string) =>
	[first, "", "", "", "", "", last, ""].join("\n");

const reviewIn = (cwd: string) => {
	const r = runInProcess(core("check-guard-registry.js"), ["--review", GUARD], {
		cwd,
		env: { ...buildEnv(), CLAUDE_PROJECT_DIR: cwd },
	});
	expect(r.status, r.stdout).toBe(0);
};

const isFresh = (cwd: string) => {
	const r = runInProcess(core("check-guard-registry.js"), ["--json"], {
		cwd,
		env: { ...buildEnv(), CLAUDE_PROJECT_DIR: cwd },
	});
	const { warnings } = JSON.parse(r.stdout) as {
		warnings: { guard: string }[];
	};
	return !warnings.some((w) => w.guard === GUARD);
};

it("lands with --review: merges the named main sha, not origin/main past it, re-anchoring the named guard whose library both sides changed and settling a register both sides recorded in (#6504, #7822)", () => {
	const anchors = ".claude/guard-registry-anchors.json";
	landOnOrigin({ ".gitattributes": `${anchors} merge=registry-anchors\n` });
	git(
		main,
		"config",
		"merge.registry-anchors.driver",
		`node ${shellQuote(DRIVER)} %O %A %B`,
	);
	landOnOrigin(
		{
			"CLAUDE.md": `<!-- guard-registry:begin -->\n\n- Pairs hold. **Enforced** (#4514): \`${GUARD}\` denies it.\n\n<!-- guard-registry:end -->\n`,
			[GUARD]: '#!/bin/sh\nsource "$(dirname "$0")/lib/a.sh"\nexit 2\n',
			[LIB]: libBody("a1() { :; }", "a2() { :; }"),
		},
		{ review: true },
	);
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	fs.writeFileSync(
		path.join(dir, LIB),
		libBody("a1() { :; }", "mine() { :; }"),
	);
	reviewIn(dir);
	const mine = commitIn(dir, buildRegisterFiles("R10-1"), "mine");
	const read = landOnOrigin(
		{
			[LIB]: libBody("theirs() { :; }", "a2() { :; }"),
			...buildRegisterFiles("R11-1"),
		},
		{ review: true },
	);
	const past = landOnOrigin({
		[LIB]: libBody("later() { :; }", "a2() { :; }"),
	});

	const r = run(dir, "land", "--review", read, GUARD);

	expect(r.status, r.stderr).toBe(0);
	const head = git(dir, "rev-parse", "HEAD");
	expect(parents(dir, head)).toEqual([mine, read]);
	expect(queueTip()).toBe(head);
	expect(mainTip()).toBe(past);
	expect(r.stderr).toContain("1 path(s) re-anchored");
	expect(git(dir, "status", "--porcelain")).toBe("");
	expect(isFresh(dir)).toBe(true);
	expect(registerIds("queue/one")).toEqual(["R11-1", "R10-1"]);
});

it("refuses a --review land naming no guard, a guard without --review, a sha off main, no commit at all, or one HEAD holds", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	const mine = commitIn(dir, { "mine.txt": "m" }, "mine");
	const held = git(dir, "rev-parse", "HEAD~1");

	const bare = run(dir, "land", "--review", held);
	const unflagged = run(dir, "land", GUARD);
	const off = run(dir, "land", "--review", mine, GUARD);
	const tree = git(dir, "rev-parse", "HEAD^{tree}");
	const notCommit = run(dir, "land", "--review", tree, GUARD);
	const holds = run(dir, "land", "--review", held, GUARD);

	for (const r of [bare, unflagged]) {
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"land takes guards only with --review <main-sha>, and --review needs at least one guard",
		);
	}
	expect(off.stderr).toContain(
		`--review names ${mine}, which is no commit of origin/main`,
	);
	expect(notCommit.stderr).toContain(
		`--review names ${tree}, which is no commit of origin/main`,
	);
	expect(holds.stderr).toContain(
		`HEAD holds ${held.slice(0, 9)} already, so no merge of it is left to re-anchor in`,
	);
	for (const r of [off, notCommit, holds]) expect(r.status).toBe(1);
	expect(queueTip()).toBe("");
});

it("settles a register both sides recorded a ruling in, main's entry first, and lands (#7822)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, buildRegisterFiles("R10-1"), "mine");
	landOnOrigin(buildRegisterFiles("R11-1"));

	const r = run(dir, "land");

	expect(r.status, r.stderr).toBe(0);
	expect(registerIds("queue/one")).toEqual(["R11-1", "R10-1"]);
});

it("leaves any other conflict for the session to resolve and commit, naming the files, then lands", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "shared.txt": "mine\n" }, "mine");
	landOnOrigin({ "shared.txt": "theirs\n" });

	const r = run(dir, "land");
	const again = run(dir, "land");

	expect(r.status).toBe(1);
	expect(r.stderr).toContain(
		"merging origin/main conflicts in shared.txt — resolve them and `git commit`",
	);
	expect(again.status).toBe(1);
	expect(again.stderr).toContain("a merge is in progress in this worktree");

	fs.writeFileSync(path.join(dir, "shared.txt"), "both\n");
	git(dir, "add", "shared.txt");
	git(dir, "commit", "-q", "--no-edit");
	const landed = run(dir, "land");

	expect(landed.status, landed.stderr).toBe(0);
	expect(git(origin, "show", "queue/one:shared.txt")).toBe("both");
});

it("refuses to land from the main checkout, naming the cut route, and refuses a land given an argument", () => {
	const r = run(main, "land");
	const extra = run(main, "land", "extra");

	expect(r.status).toBe(1);
	expect(r.stderr).toContain(
		`the main checkout is never landed from — land from your session worktree, or cut one with \`node ${core("session-checkout.js")} cut <session-name>\``,
	);
	expect(extra.status).toBe(2);
	expect(extra.stderr).toContain(
		`usage: node ${core("session-checkout.js")} land`,
	);
});

it("refuses to land a worktree with uncommitted changes, naming them, and pushes nothing", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	fs.writeFileSync(path.join(dir, "mine.txt"), "edited");
	const r = run(dir, "land");

	expect(r.status).toBe(1);
	expect(r.stderr).toContain(
		"uncommitted changes to mine.txt would not land — commit them",
	);
	expect(queueTip()).toBe("");
});

it("refuses to land a worktree on a spike/* branch, naming it, and neither merges nor pushes (#7893)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	git(dir, "checkout", "-q", "-b", "spike/data");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	landOnOrigin({ "theirs.txt": "t" });
	const before = git(dir, "rev-parse", "HEAD");
	const r = run(dir, "land");

	expect(r.status).toBe(1);
	expect(r.stderr).toContain(
		"spike/data is a spike branch, which is never merged, so it is never landed — push it with `git push origin spike/data` instead",
	);
	expect(git(dir, "rev-parse", "HEAD")).toBe(before);
	expect(queueTip()).toBe("");
});

it("lands the index a merge's gate restaged, as `git commit` on that merge would, without refusing it, where a gate that refuses still leaves the merge in progress (#6422)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	landOnOrigin({ "theirs.txt": "t" });
	installHooks({
		"pre-commit": "echo carried > carried.txt && git add carried.txt",
	});

	const r = run(dir, "land");

	expect(r.status, r.stderr).toBe(0);
	expect(git(origin, "show", "queue/one:carried.txt")).toBe("carried");
});

it("leaves a merge a gate refused in progress, saying to fix the finding and commit, and pushes nothing", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	const theirs = landOnOrigin({ "theirs.txt": "t" });
	installHooks({ "pre-commit": "echo gate says no >&2; exit 1" });

	const r = run(dir, "land");

	expect(r.status).toBe(1);
	expect(r.stderr).toContain("gate says no");
	expect(r.stderr).toContain(
		"the merge of origin/main was refused, its output above — fix the finding and `git commit`",
	);
	expect(git(dir, "rev-parse", "MERGE_HEAD")).toBe(theirs);
	expect(queueTip()).toBe("");
});

it("retries a push GitHub refused on its own internal fault, never calling it a finding, and lands (#4497)", () => {
	const tries = path.join(tmp, "push-tries");
	installHooks({
		"pre-push": `echo x >> ${shellQuote(tries)}; [ "$(wc -l < ${shellQuote(tries)})" -gt 1 ] && exit 0; echo ' ! [remote rejected] HEAD -> queue/one (fatal error in commit_refs_rules)' >&2; exit 1`,
	});
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	const mine = commitIn(dir, { "mine.txt": "m" }, "mine");

	const r = runInProcess(SCRIPT, ["land"], {
		cwd: dir,
		env: { ...buildEnv(), WFC_REMOTE_BACKOFF_MS: "1" },
	});

	expect(r.status).toBe(0);
	expect(r.stderr).toContain("met a remote fault, retrying in");
	expect(r.stderr).not.toContain("fix the finding");
	expect(queueTip()).toBe(mine);
});

it("reports a push GitHub faulted on every try as a fault to land again later, never a finding (#4497)", () => {
	const tries = path.join(tmp, "push-tries");
	installHooks({
		"pre-push": `echo x >> ${shellQuote(tries)}; echo ' ! [remote rejected] HEAD -> queue/one (fatal error in commit_refs_rules)' >&2; exit 1`,
	});
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");

	const r = runInProcess(SCRIPT, ["land"], {
		cwd: dir,
		env: { ...buildEnv(), WFC_REMOTE_BACKOFF_MS: "1" },
	});

	expect(r.status).toBe(1);
	expect(
		fs.readFileSync(tries, "utf8").split("\n").filter(Boolean),
	).toHaveLength(5);
	expect(r.stderr).toContain(
		"the push to queue/one met a remote fault on all 5 tries, its output above — nothing in the worktree causes it, so land again later",
	);
	expect(r.stderr).not.toContain("fix the finding");
	expect(queueTip()).toBe("");
});

it("reports a push a hook refused quoting a network fault as a finding, trying it once (#4497)", () => {
	const tries = path.join(tmp, "push-tries");
	installHooks({
		"pre-push": `echo x >> ${shellQuote(tries)}; echo 'test said: Connection reset' >&2; exit 1`,
	});
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");

	const r = run(dir, "land");

	expect(r.status).toBe(1);
	expect(
		fs.readFileSync(tries, "utf8").split("\n").filter(Boolean),
	).toHaveLength(1);
	expect(r.stderr).toContain("fix the finding, then land again");
});

it("reports a push a hook refused as a finding to fix, not a race", () => {
	installHooks({ "pre-push": "echo push gate says no >&2; exit 1" });
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	const r = run(dir, "land");

	expect(r.status).toBe(1);
	expect(r.stderr).toContain("push gate says no");
	expect(r.stderr).toContain(
		"the push to queue/one was refused, its output above — fix the finding, then land again",
	);
	expect(queueTip()).toBe("");
});

it("reports a queue push as pushed where the lander will not start, naming the start to run", () => {
	fs.rmSync(path.join(markers(), ".lander.log"), { force: true });
	fs.mkdirSync(path.join(markers(), ".lander.log"));
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	const mine = commitIn(dir, { "mine.txt": "m" }, "mine");

	const r = run(dir, "land");

	expect(r.status, r.stderr).toBe(0);
	expect(queueTip()).toBe(mine);
	expect(r.stderr).toContain(`pushed ${mine} to queue/one`);
	expect(r.stderr).toMatch(
		/the lander did not start \(.*EISDIR.*\) — run `node \S*start-lander\.js`/,
	);
});

const RANGE_GATE =
	'case "$*" in --gates=range) ! git grep -q --cached BAD || { echo "range gate: BAD staged" >&2; exit 1; } ;; esac';

const isolatedLeft = (dir: string) => [
	...git(dir, "worktree", "list")
		.split("\n")
		.filter((l) => l.includes("isolated-")),
	...(fs.existsSync(path.join(dir, ".claude", "worktrees"))
		? fs
				.readdirSync(path.join(dir, ".claude", "worktrees"))
				.filter((n) => n.startsWith("isolated-"))
		: []),
];

it("lands a ticket whose second commit fixes the finding its first carried, judging only the final tree (#8106)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	installHooks({ "pre-commit": RANGE_GATE });
	commitIn(dir, { "mine.txt": "BAD" }, "first");
	commitIn(dir, { "mine.txt": "fixed" }, "second");
	landOnOrigin({ "theirs.txt": "t" });

	const r = run(dir, "land");

	expect(r.status, r.stderr).toBe(0);
	expect(queueTip()).toBe(git(dir, "rev-parse", "HEAD"));
	expect(isolatedLeft(dir)).toEqual([]);
});

it("refuses a final tree the range run refuses, printing the gate's output first and pushing nothing, the merge commit kept (#8106)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	installHooks({ "pre-commit": RANGE_GATE });
	commitIn(dir, { "mine.txt": "BAD" }, "mine");
	const theirs = landOnOrigin({ "theirs.txt": "t" });

	const r = run(dir, "land");

	expect(r.status).toBe(1);
	const gate = r.stderr.indexOf("range gate: BAD staged");
	expect(gate).toBeGreaterThan(-1);
	expect(
		r.stderr.indexOf("the range run refused this ticket's merged tree"),
	).toBeGreaterThan(gate);
	expect(r.stderr).toContain(
		"nothing was pushed, and any merge commit stays — fix the finding, commit, then land again",
	);
	expect(queueTip()).toBe("");
	expect(parents(dir, "HEAD")).toContain(theirs);
	expect(isolatedLeft(dir)).toEqual([]);
});

it("logs the range run's own hook row and copies its refusing row and file count onto land's row (#8106)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	landOnOrigin({ "theirs.txt": "t" });
	const hookRow = JSON.stringify({
		kind: "hook",
		route: "range-run",
		gate_set: "range",
		refusing_row: "eslint",
		files: 3,
	});
	installHooks({
		"pre-commit": `case "$*" in --gates=range) printf '%s' ${shellQuote(hookRow)} > "$WFC_HOOK_ROW_INTO"; exit 1 ;; esac`,
	});

	expect(run(dir, "land").status).toBe(1);

	const rows = readProjectRuns(path.join(tmp, "config"));
	expect(rows.find((r) => r.kind === "hook")).toMatchObject({
		route: "range-run",
		gate_set: "range",
		worktree: dir,
	});
	expect(rows.find((r) => r.kind === "land")).toMatchObject({
		outcome: "refused:range",
		range_outcome: "refused",
		range_refusing_row: "eslint",
		range_files: 3,
		range_skipped: false,
	});
});

it("refuses a conflict resolved with content the range run refuses (#8106)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "shared.txt": "mine" }, "mine");
	landOnOrigin({ "shared.txt": "theirs" });
	expect(run(dir, "land").status).toBe(1);
	installHooks({ "pre-commit": RANGE_GATE });
	fs.writeFileSync(path.join(dir, "shared.txt"), "BAD");
	git(dir, "add", "--", "shared.txt");
	git(dir, "commit", "-q", "--no-edit");

	const r = run(dir, "land");

	expect(r.status).toBe(1);
	expect(r.stderr).toContain("range gate: BAD staged");
	expect(queueTip()).toBe("");
});

it("skips the range run where HEAD already sits on its pushed queue ref (#8106)", () => {
	const ran = path.join(tmp, "range-ran");
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	expect(run(dir, "land").status).toBe(0);
	installHooks({
		"pre-commit": `case "$*" in --gates=range) echo range >> ${shellQuote(ran)} ;; esac`,
	});

	const r = run(dir, "land");

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toContain("nothing to land");
	expect(fs.existsSync(ran)).toBe(false);
});

it("skips the range run where HEAD already sits on main (#8106)", () => {
	const ran = path.join(tmp, "range-ran");
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	installHooks({
		"pre-commit": `case "$*" in --gates=range) echo range >> ${shellQuote(ran)} ;; esac`,
	});

	const r = run(dir, "land");

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toContain("nothing to land");
	expect(fs.existsSync(ran)).toBe(false);
	expect(queueTip()).toBe("");
});

it("lands, saying the range run judged nothing, where no pre-commit hook is installed, as a commit there runs none (#8106)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	landOnOrigin({ "theirs.txt": "t" });
	installHooks({});

	const r = run(dir, "land");

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toContain("so the range run judged nothing");
	expect(queueTip()).toBe(git(dir, "rev-parse", "HEAD"));
	expect(isolatedLeft(dir)).toEqual([]);
});

it("refuses the land, pushing nothing, where the range run's hook is killed before its verdict (#8106)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	installHooks({
		"pre-commit": 'case "$*" in --gates=range) kill -KILL $$ ;; esac',
	});

	const r = run(dir, "land");

	expect(r.status).toBe(1);
	expect(r.stderr).toContain("the range run refused: its hook");
	expect(r.stderr).toContain("did not run to a verdict");
	expect(queueTip()).toBe("");
	expect(isolatedLeft(dir)).toEqual([]);
});

it("refuses the land, pushing nothing, where the range run's worktree cannot be built (#8106)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	installHooks({ "pre-commit": RANGE_GATE });
	fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
	fs.writeFileSync(path.join(dir, ".claude", "worktrees"), "in the way\n");

	const r = run(dir, "land");

	expect(r.status).toBe(1);
	expect(r.stderr).toContain(
		"the range run refused: it could not build its worktree",
	);
	expect(r.stderr).toContain("nothing was pushed");
	expect(queueTip()).toBe("");
});
