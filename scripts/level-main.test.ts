// @vitest-environment node
import { type ChildProcess, execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defineTemplate } from "./lib/git-fixture.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { buildReport, level, renderOutcome } from "./lib/level-main.js";
import { runInProcess } from "./lib/run-in-process.js";
import { shellQuote } from "./lib/sh-quote.mts";

const SCRIPT = path.resolve(__dirname, "level-main.js");
const REPO = path.resolve(__dirname, "..");
const MARKER_LIB = "scripts/lib/self-plugin-marker.sh";
const CANARY_FILES = [
	"scripts/self-plugin-canary.sh",
	"scripts/write-self-plugin-marker.sh",
	MARKER_LIB,
	"scripts/lib/marker-root.sh",
	"scripts/lib/guard-root.sh",
	"scripts/lib/guard-log.sh",
	"scripts/lib/script-path.sh",
];
const HOUR = 3_600_000;

let tmp: string;
let main: string;
let worktree: string;
let lander: string;
let npmCalls: string;
let npmStub: string;
let sleeper: ChildProcess | null;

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

const landOnMain = (files: Record<string, string>) => {
	const sha = commitIn(lander, files, "lander-green");
	git(lander, "push", "-q", "origin", "HEAD:main");
	return sha;
};

const installs = () =>
	fs.existsSync(npmCalls)
		? fs.readFileSync(npmCalls, "utf8").trim().split("\n")
		: [];

const stubCi = (dir: string) =>
	execFileSync(npmStub, ["ci"], { cwd: dir, stdio: "ignore" });

const pruneFailed = {
	status: "level" as const,
	head: "a".repeat(40),
	remoteError: { step: "prune" as const, text: "fatal: unreachable" },
	discarded: [],
	install: { installed: false },
};

const pass = (opts: Partial<Parameters<typeof level>[1]> = {}) =>
	level(main, { install: stubCi, now: Date.now(), ...opts });

const run = (cwd: string, ...args: string[]) =>
	runInProcess(SCRIPT, args, {
		cwd,
		env: { ...process.env, WFC_NPM: npmStub },
	});

const builtLock = () =>
	fs.readFileSync(path.join(main, "node_modules", "lock"), "utf8");

const seeded = defineTemplate((root) => {
	const bare = path.join(root, "origin.git");
	const clone = path.join(root, "main");
	const landerClone = path.join(root, "lander");
	git(root, "init", "-q", "--bare", "-b", "main", bare);
	git(root, "clone", "-q", bare, clone);
	git(clone, "config", "user.email", "t@t");
	git(clone, "config", "user.name", "t");
	commitIn(
		clone,
		{
			".gitignore": "/node_modules\n",
			"package.json": "{}\n",
			"package-lock.json": "lock-1\n",
			"hook.js": "v1\n",
			"gone.js": "x\n",
			"staged.js": "x\n",
		},
		"seed",
	);
	git(clone, "push", "-q", "origin", "HEAD:main");
	git(
		clone,
		"worktree",
		"add",
		"-q",
		"--detach",
		path.join(root, "session"),
		"origin/main",
	);
	git(root, "clone", "-q", bare, landerClone);
	git(landerClone, "config", "user.email", "t@t");
	git(landerClone, "config", "user.name", "t");
});

beforeEach(() => {
	sleeper = null;
	tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "level-")));
	seeded.instantiate(tmp);
	main = path.join(tmp, "main");
	worktree = path.join(tmp, "session");
	lander = path.join(tmp, "lander");
	npmCalls = path.join(tmp, "npm-calls");
	npmStub = path.join(tmp, "npm");
	fs.writeFileSync(
		npmStub,
		`#!/bin/sh\nmkdir node_modules && cp package-lock.json node_modules/lock && pwd >> ${shellQuote(npmCalls)}\n`,
	);
	fs.chmodSync(npmStub, 0o755);
	expect(pass().install.installed).toBe(true);
	fs.rmSync(npmCalls, { force: true });
});

afterEach(() => {
	sleeper?.kill();
	fs.rmSync(tmp, { recursive: true, force: true });
});

it("fast-forwards main to a freshly fetched origin/main, run from a session's worktree", () => {
	expect(pass()).toMatchObject({ status: "level", remoteError: null });

	const green = landOnMain({ "hook.js": "v2\n" });
	const r = run(worktree);

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toMatch(/^levelling \S+\nmain fast-forwarded/m);
	expect(git(main, "rev-parse", "HEAD")).toBe(green);
	expect(git(main, "symbolic-ref", "--short", "HEAD")).toBe("main");
	expect(git(worktree, "rev-parse", "HEAD")).not.toBe(green);
	expect(installs()).toEqual([]);
});

it("follows origin/main, never a queue ref", () => {
	const green = landOnMain({ "hook.js": "v2\n" });
	commitIn(lander, { "hook.js": "v3-untested\n" }, "queued only");
	git(lander, "push", "-q", "origin", "HEAD:queue/s1");

	expect(pass()).toMatchObject({ status: "forwarded", head: green });
	expect(git(main, "rev-parse", "HEAD")).toBe(green);
});

it("prunes a branch deleted on origin, keeping every branch origin still holds (#7757)", () => {
	git(
		lander,
		"push",
		"-q",
		"origin",
		"HEAD:refs/heads/queue/gone",
		"HEAD:refs/heads/queue/kept",
	);
	git(main, "fetch", "-q", "origin");
	git(lander, "push", "-q", "origin", ":refs/heads/queue/gone");

	expect(pass()).toMatchObject({ remoteError: null });
	const tracked = git(
		main,
		"for-each-ref",
		"--format=%(refname)",
		"refs/remotes/origin/queue/",
	);
	expect(tracked).toBe("refs/remotes/origin/queue/kept");
});

it("reports a failed prune apart from the fetch (#7757)", () => {
	const lines = renderOutcome(pruneFailed, Date.now());

	expect(lines).toContain(
		"pruning origin's deleted branches failed, so they still resolve here at their old tips until a pass prunes them: fatal: unreachable",
	);
	expect(lines.join("\n")).not.toContain("fetching origin/main failed");
});

it("prunes nothing where the fetch fails (#7757)", () => {
	git(lander, "push", "-q", "origin", "HEAD:refs/heads/queue/gone");
	git(main, "fetch", "-q", "origin");
	git(lander, "push", "-q", "origin", ":refs/heads/queue/gone");
	git(main, "remote", "set-url", "origin", path.join(tmp, "missing.git"));

	expect(pass().remoteError).toMatchObject({ step: "fetch" });
	expect(git(main, "rev-parse", "origin/queue/gone")).toMatch(/^[0-9a-f]{40}$/);
});

it("exits 1 on a failed prune alone (#7757)", () => {
	expect(
		buildReport(main, pruneFailed, { now: Date.now(), quiet: true }).code,
	).toBe(1);
});

it("prunes every other gone branch past one whose delete fails, and reports that one (#7757)", () => {
	git(
		lander,
		"push",
		"-q",
		"origin",
		"HEAD:refs/heads/queue/locked",
		"HEAD:refs/heads/queue/gone",
	);
	git(main, "fetch", "-q", "origin");
	git(
		lander,
		"push",
		"-q",
		"origin",
		":refs/heads/queue/locked",
		":refs/heads/queue/gone",
	);
	const lock = path.join(
		main,
		".git",
		"refs",
		"remotes",
		"origin",
		"queue",
		"locked.lock",
	);
	fs.writeFileSync(lock, "");

	const o = pass();

	expect(o.remoteError).toMatchObject({ step: "prune" });
	expect(o.remoteError?.text).toContain("queue/locked");
	const tracked = git(
		main,
		"for-each-ref",
		"--format=%(refname)",
		"refs/remotes/origin/queue/",
	);
	expect(tracked).toBe("refs/remotes/origin/queue/locked");
});

it("rebuilds node_modules through npm when a fast-forward changes the lockfile, staging nothing in the work tree", () => {
	landOnMain({ "package-lock.json": "lock-2\n" });

	const r = run(main);

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toContain("node_modules rebuilt");
	expect(installs()).toHaveLength(1);
	expect(builtLock()).toBe("lock-2\n");
	expect(git(main, "status", "--porcelain", "-uall")).toBe("");
	expect(fs.existsSync(path.join(main, ".git", "wfc-level"))).toBe(false);

	expect(run(main).status).toBe(0);
	expect(installs()).toHaveLength(1);
});

it("keeps the old tree where npm fails, and retries on the next pass", () => {
	landOnMain({ "package-lock.json": "lock-2\n" });
	const good = fs.readFileSync(npmStub, "utf8");
	fs.writeFileSync(npmStub, "#!/bin/sh\nexit 7\n");

	const r = run(main);

	expect(r.status).toBe(1);
	expect(r.stderr).toContain("npm ci exited 7");
	expect(r.stderr).toContain("the next pass retries it");
	expect(git(main, "rev-parse", "HEAD")).toBe(
		git(main, "rev-parse", "origin/main"),
	);
	expect(builtLock()).toBe("lock-1\n");

	fs.writeFileSync(npmStub, good);
	expect(pass()).toMatchObject({
		status: "level",
		install: { installed: true },
	});
	expect(builtLock()).toBe("lock-2\n");
});

it("installs HEAD's lockfile, never an uncommitted edit of it", () => {
	fs.writeFileSync(path.join(main, "package-lock.json"), "stray\n");

	expect(pass().install.installed).toBe(false);

	fs.rmSync(path.join(main, "node_modules"), { recursive: true });
	expect(pass().install.installed).toBe(true);
	expect(builtLock()).toBe("lock-1\n");
});

it("refuses a fast-forward over edits, naming each blocking file with its age and last writer", () => {
	const before = git(main, "rev-parse", "HEAD");
	landOnMain({
		"hook.js": "v2\n",
		"fresh.js": "new\n",
		"gone.js": "y\n",
		"staged.js": "y\n",
		"dir/inner.js": "z\n",
		"free.js": "x\n",
	});
	const now = Date.now();
	fs.writeFileSync(path.join(main, "hook.js"), "half-written\n");
	const old = (now - 3 * HOUR) / 1000;
	fs.utimesSync(path.join(main, "hook.js"), old, old);
	fs.writeFileSync(path.join(main, "fresh.js"), "untracked clash\n");
	fs.rmSync(path.join(main, "gone.js"));
	fs.writeFileSync(path.join(main, "staged.js"), "staged\n");
	git(main, "add", "staged.js");
	fs.writeFileSync(path.join(main, "dir"), "a file where a directory lands\n");
	fs.writeFileSync(path.join(main, "elsewhere.txt"), "no clash\n");

	const o = pass({
		now,
		lastWriter: (rel) =>
			rel === "hook.js" ? { sessionId: "sess-a", at: now - 2 * HOUR } : null,
	});

	expect(o.status).toBe("blocked");
	expect(git(main, "rev-parse", "HEAD")).toBe(before);
	expect(fs.readFileSync(path.join(main, "hook.js"), "utf8")).toBe(
		"half-written\n",
	);
	const lines = renderOutcome(o, now);
	expect(lines[0]).toContain("refused: 5 edit(s)");
	expect(lines[0]).toContain("move each to its session's own worktree");
	const unknown = "last writer unknown — no surviving write ledger names it";
	expect(lines.slice(1)).toEqual([
		expect.stringMatching(new RegExp(`^ {2}dir — 0m old; ${unknown}$`)),
		expect.stringMatching(new RegExp(`^ {2}fresh\\.js — 0m old; ${unknown}$`)),
		`  gone.js — deleted; ${unknown}`,
		"  hook.js — 3h old; last writer session sess-a, ledger written 2h ago",
		expect.stringMatching(new RegExp(`^ {2}staged\\.js — 0m old; ${unknown}$`)),
	]);
});

it("discards an edit already landed byte for byte on origin/main, then fast-forwards, naming the commit that holds it (#5808)", () => {
	const holds = landOnMain({ "hook.js": "v2\n", "fresh.js": "new\n" });
	const green = landOnMain({ "hook.js": "v3\n" });
	fs.writeFileSync(path.join(main, "hook.js"), "v2\n");
	git(main, "add", "hook.js");
	fs.writeFileSync(path.join(main, "fresh.js"), "new\n");
	const blob = git(main, "hash-object", "hook.js");
	const freshBlob = git(main, "hash-object", "fresh.js");

	const o = pass();

	expect(o).toMatchObject({ status: "forwarded", head: green });
	expect(o.discarded).toEqual([
		{ path: "fresh.js", blob: freshBlob, commit: holds, held: "blob" },
		{ path: "hook.js", blob, commit: holds, held: "blob" },
	]);
	expect(git(main, "status", "--porcelain", "-uall")).toBe("");
	expect(fs.readFileSync(path.join(main, "hook.js"), "utf8")).toBe("v3\n");
	expect(renderOutcome(o, Date.now())).toContain(
		`discarded hook.js from the main checkout: its blob ${blob.slice(0, 9)} is the file at ${holds.slice(0, 9)} on origin/main, so nothing was lost`,
	);
});

it("discards an append-only edit whose every added line origin/main holds among rows of its own, then fast-forwards (#7010)", () => {
	const green = landOnMain({ "hook.js": "v1\nrow-a\nrow-b\nrow-c\n" });
	fs.writeFileSync(path.join(main, "hook.js"), "v1\nrow-b\n");
	const blob = git(main, "hash-object", "hook.js");

	const o = pass();

	expect(o).toMatchObject({ status: "forwarded", head: green });
	expect(o.discarded).toEqual([
		{ path: "hook.js", blob, commit: green, held: "appended" },
	]);
	expect(git(main, "status", "--porcelain", "-uall")).toBe("");
	expect(renderOutcome(o, Date.now())).toContain(
		`discarded hook.js from the main checkout: every line it appended is in the file at ${green.slice(0, 9)} on origin/main, so nothing was lost`,
	);
});

it("discards an untracked file whose every line origin/main holds, then fast-forwards (#7010)", () => {
	const green = landOnMain({ "rows.jsonl": "row-a\nrow-b\n" });
	fs.writeFileSync(path.join(main, "rows.jsonl"), "row-b\n");

	const o = pass();

	expect(o).toMatchObject({ status: "forwarded", head: green });
	expect(o.discarded).toMatchObject([
		{ path: "rows.jsonl", commit: green, held: "appended" },
	]);
	expect(git(main, "status", "--porcelain", "-uall")).toBe("");
	expect(fs.readFileSync(path.join(main, "rows.jsonl"), "utf8")).toBe(
		"row-a\nrow-b\n",
	);
});

it.each([
	["drops a line HEAD holds", "row-b\n"],
	["adds a line more times than origin/main holds it", "v1\nrow-b\nrow-b\n"],
	["adds a line origin/main lacks", "v1\nrow-b\nrow-z\n"],
	["adds a line above HEAD's last", "row-b\nv1\n"],
])("keeps refusing an edit that %s (#7010)", (_why, text) => {
	const before = git(main, "rev-parse", "HEAD");
	landOnMain({ "hook.js": "v1\nrow-a\nrow-b\n" });
	fs.writeFileSync(path.join(main, "hook.js"), text);

	const o = pass();

	expect(o).toMatchObject({ status: "blocked", discarded: [] });
	expect(git(main, "rev-parse", "HEAD")).toBe(before);
	expect(fs.readFileSync(path.join(main, "hook.js"), "utf8")).toBe(text);
});

it("keeps refusing over an edit origin/main never held, discarding not even the landed one beside it (#5808)", () => {
	const before = git(main, "rev-parse", "HEAD");
	landOnMain({ "hook.js": "v2\n", "staged.js": "y\n" });
	fs.writeFileSync(path.join(main, "hook.js"), "v2-and-more\n");
	fs.writeFileSync(path.join(main, "staged.js"), "y\n");

	const o = pass();

	expect(o).toMatchObject({
		status: "blocked",
		blockers: [{ path: "hook.js" }],
	});
	expect(o.discarded).toEqual([]);
	expect(git(main, "rev-parse", "HEAD")).toBe(before);
	expect(fs.readFileSync(path.join(main, "hook.js"), "utf8")).toBe(
		"v2-and-more\n",
	);
	expect(git(main, "status", "--porcelain", "-uall")).toBe(
		"M hook.js\n M staged.js",
	);
});

it("discards a landed path named like a glob, and no path the glob would match (#5808)", () => {
	const green = landOnMain({ "h*.js": "star\n", "hook.js": "v2\n" });
	fs.writeFileSync(path.join(main, "h*.js"), "star\n");
	git(main, "add", "h*.js");

	const o = pass();

	expect(o).toMatchObject({ status: "forwarded", head: green });
	expect(o.discarded.map((d) => d.path)).toEqual(["h*.js"]);
	expect(git(main, "status", "--porcelain", "-uall")).toBe("");
	expect(fs.readFileSync(path.join(main, "hook.js"), "utf8")).toBe("v2\n");
});

it("keeps refusing where the index holds a version of its own beside a landed working copy (#5808)", () => {
	landOnMain({ "hook.js": "v2\n" });
	fs.writeFileSync(path.join(main, "hook.js"), "staged only\n");
	git(main, "add", "hook.js");
	fs.writeFileSync(path.join(main, "hook.js"), "v2\n");

	const o = pass();

	expect(o).toMatchObject({ status: "blocked", discarded: [] });
	expect(git(main, "show", ":hook.js")).toBe("staged only");
});

it("fast-forwards past edits on paths origin/main does not change", () => {
	const green = landOnMain({ "hook.js": "v2\n" });
	fs.writeFileSync(path.join(main, "package.json"), '{"edited":true}\n');

	expect(pass()).toMatchObject({ status: "forwarded", head: green });
	expect(fs.readFileSync(path.join(main, "package.json"), "utf8")).toBe(
		'{"edited":true}\n',
	);
});

it("refuses where main carries a commit of its own, naming it and the way out", () => {
	const own = commitIn(main, { "local.txt": "mine\n" }, "local only");
	landOnMain({ "hook.js": "v2\n" });

	const r = run(main);

	expect(r.status).toBe(1);
	expect(r.stderr).toContain(
		"main carries 1 commit(s) on neither origin/main nor a queue ref",
	);
	expect(r.stderr).toContain("land them from a session worktree");
	expect(r.stderr).toContain(own.slice(0, 9));
	expect(git(main, "rev-parse", "HEAD")).toBe(own);
	expect(installs()).toEqual([]);
});

it("waits where main's own commits are all on a queue ref, for the lander to take them", () => {
	commitIn(main, { "local.txt": "mine\n" }, "local only");
	git(main, "push", "-q", "origin", "HEAD:refs/heads/queue/cutover");
	git(main, "fetch", "-q", "origin");

	const r = run(main);

	expect(r.status).toBe(1);
	expect(r.stderr).toContain(
		"waiting: main carries 1 commit(s) not yet on origin/main, all on a queue ref",
	);
});

it("refuses a main checkout not yet cut over, its main tracking landing (#4248)", () => {
	const before = git(main, "rev-parse", "HEAD");
	landOnMain({ "hook.js": "v2\n" });
	git(main, "config", "branch.main.merge", "refs/heads/landing");

	const r = run(main);

	expect(r.status).toBe(1);
	expect(r.stderr).toContain("has not been cut over");
	expect(r.stderr).toContain("cutover-main-checkout.js");
	expect(git(main, "rev-parse", "HEAD")).toBe(before);
	expect(run(main, "--quiet").stderr).toBe("");
});

it("prints nothing under --quiet where main was already level", () => {
	const r = run(main, "--quiet");
	expect(r.status).toBe(0);
	expect(r.stderr).toBe("");
	landOnMain({ "hook.js": "v2\n" });
	expect(run(main, "--quiet").stderr).toContain("main fast-forwarded");
});

it("refuses where the main checkout is off main", () => {
	landOnMain({ "hook.js": "v2\n" });
	git(main, "checkout", "-q", "--detach");

	const o = pass();

	expect(o).toMatchObject({ status: "off-branch", branch: null });
	expect(renderOutcome(o, Date.now())[0]).toContain(
		"on a detached HEAD, not main, so main was not moved — switch it back to main",
	);
});

it("reports git's own refusal where the fast-forward fails for a reason no edit explains", () => {
	const before = git(main, "rev-parse", "HEAD");
	landOnMain({ "hook.js": "v2\n" });
	fs.writeFileSync(path.join(main, ".git", "index.lock"), "");

	const o = pass();

	expect(o.status).toBe("refused");
	expect(renderOutcome(o, Date.now())[0]).toMatch(
		/^refused: git would not fast-forward .* — clear what git names, .*index\.lock/,
	);
	expect(git(main, "rev-parse", "HEAD")).toBe(before);
});

it("levels against the last fetched origin/main where the fetch fails, and says so", () => {
	const green = landOnMain({ "hook.js": "v2\n" });
	git(main, "fetch", "-q", "origin");
	git(main, "remote", "set-url", "origin", path.join(tmp, "missing.git"));

	const r = run(main);

	expect(r.status).toBe(1);
	expect(r.stderr).toContain("main fast-forwarded");
	expect(r.stderr).toContain("fetching origin/main failed");
	expect(git(main, "rev-parse", "HEAD")).toBe(green);
});

it("does nothing while another pass holds the lock, and sweeps what a killed pass left", () => {
	landOnMain({ "hook.js": "v2\n" });
	const before = git(main, "rev-parse", "HEAD");
	sleeper = keptSpawn("concurrent").spawn(
		process.execPath,
		["-e", "setTimeout(() => {}, 60000)", "level-main.js"],
		{ stdio: "ignore" },
	);
	const pidfile = path.join(main, ".git", "wfc-level.pid");
	fs.writeFileSync(pidfile, `${sleeper.pid}\n`);
	const leftover = path.join(main, ".git", "wfc-level", "install");
	fs.mkdirSync(leftover, { recursive: true });

	const busy = pass();

	expect(busy).toMatchObject({ status: "busy", holder: sleeper.pid });
	expect(renderOutcome(busy, Date.now())[0]).toContain(
		`another levelling pass (pid ${sleeper.pid}) holds the lock`,
	);
	expect(git(main, "rev-parse", "HEAD")).toBe(before);
	expect(fs.existsSync(leftover)).toBe(true);

	sleeper.kill();
	sleeper = null;
	fs.writeFileSync(pidfile, "999999999\n");
	expect(pass()).toMatchObject({ status: "forwarded" });
	expect(fs.existsSync(leftover)).toBe(false);
	expect(fs.existsSync(pidfile)).toBe(false);
});

it("refuses a stray argument, and a directory no main checkout holds", () => {
	const outside = fs.mkdtempSync(path.join(tmp, "bare-dir-"));

	expect(run(main, "extra").status).toBe(2);
	const r = run(outside);
	expect(r.status).toBe(1);
	expect(r.stderr).toContain("no main checkout holds this directory");
});

const writerLog = () => path.join(tmp, "writer-runs");

const seedCanary = () => {
	vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(tmp, "config"));
	const files: Record<string, string> = {};
	for (const f of CANARY_FILES)
		files[f] = fs.readFileSync(path.join(REPO, f), "utf8");
	const writer = "scripts/write-self-plugin-marker.sh";
	files[writer] = (files[writer] ?? "").replace(
		/exit 0\n$/,
		`echo "$CLAUDE_PROJECT_DIR" >> ${shellQuote(writerLog())}\nexit 0\n`,
	);
	landOnMain(files);
	expect(pass({ listSessions: () => ({ sessions: [] }) }).status).toBe(
		"forwarded",
	);
	return files;
};

const buildMovedMarkerFiles = (files: Record<string, string>) => ({
	[MARKER_LIB]: (files[MARKER_LIB] ?? "").replaceAll(
		".self-plugin-loaded-",
		".self-plugin-v2-",
	),
});

const hook = (script: string, sessionId: string) =>
	spawnSync("bash", [path.join(main, "scripts", script)], {
		cwd: worktree,
		input: JSON.stringify({ session_id: sessionId }),
		env: {
			...process.env,
			CLAUDE_CONFIG_DIR: path.join(tmp, "config"),
			CLAUDE_PLUGIN_ROOT: path.join(main, "self-plugin"),
			CLAUDE_PROJECT_DIR: worktree,
		},
		encoding: "utf8",
	});

const startSession = (sessionId: string) => {
	expect(hook("write-self-plugin-marker.sh", sessionId).status).toBe(0);
	fs.rmSync(writerLog(), { force: true });
};

const canaryPasses = (sessionId: string) =>
	hook("self-plugin-canary.sh", sessionId).status === 0;

const live =
	(...ids: string[]) =>
	() => ({
		sessions: ids.map((sessionId) => ({ sessionId, cwd: worktree })),
	});

it("re-marks a live session before a fast-forward that moves its marker path, so its next canary call passes (#4711)", () => {
	const files = seedCanary();
	startSession("s-old");
	const moved = landOnMain(buildMovedMarkerFiles(files));

	expect(pass({ listSessions: live("s-old") })).toMatchObject({
		status: "forwarded",
		head: moved,
	});
	expect(
		fs.readFileSync(
			path.join(worktree, ".claude", "tmp", "markers", ".self-plugin-v2-s-old"),
			"utf8",
		),
	).toBe(path.join(main, "self-plugin"));
	expect(fs.readFileSync(writerLog(), "utf8")).toBe(`${worktree}\n`);
	expect(canaryPasses("s-old")).toBe(true);
});

it("re-marks a session that starts under the old writer after the pass lists sessions, so its next canary call passes (#4734)", () => {
	const files = seedCanary();
	startSession("s-old");
	landOnMain(buildMovedMarkerFiles(files));
	const listings: string[][] = [["s-old"], ["s-old", "s-new", "s-unloaded"]];
	const listSessions = () => {
		const ids = listings.shift() ?? [];
		if (listings.length === 1) startSession("s-new");
		return live(...ids)();
	};

	const o = pass({ listSessions });

	expect(o).toMatchObject({ status: "forwarded", late: null });
	expect(listings).toEqual([]);
	expect(canaryPasses("s-new")).toBe(true);
	expect(canaryPasses("s-unloaded")).toBe(false);
});

it("re-marks a session listed before its writer ran, then marked by the old writer before the fast-forward", () => {
	const files = seedCanary();
	landOnMain(buildMovedMarkerFiles(files));
	const oldMarker = path.join(
		worktree,
		".claude",
		"tmp",
		"markers",
		".self-plugin-loaded-s-slow",
	);
	const refHook = path.resolve(
		main,
		path.join(
			git(main, "rev-parse", "--git-path", "hooks"),
			"reference-transaction",
		),
	);
	fs.mkdirSync(path.dirname(refHook), { recursive: true });
	fs.writeFileSync(
		refHook,
		`#!/bin/sh\n[ "$1" = prepared ] && grep -q ' refs/heads/main$' && printf %s ${shellQuote(path.join(main, "self-plugin"))} > ${shellQuote(oldMarker)}\nexit 0\n`,
		{ mode: 0o755 },
	);
	let listed = 0;
	const listSessions = () => {
		listed += 1;
		return live("s-slow")();
	};

	expect(pass({ listSessions })).toMatchObject({
		status: "forwarded",
		late: null,
	});
	expect(listed).toBe(2);
	expect(fs.existsSync(oldMarker)).toBe(true);
	expect(canaryPasses("s-slow")).toBe(true);
});

it("warns, and exits 1, where the sessions that started during the re-mark could not be listed after the fast-forward", () => {
	const o = {
		status: "forwarded" as const,
		from: "a".repeat(40),
		head: "b".repeat(40),
		late: { why: "the oracle is down" },
		remoteError: null,
		discarded: [],
		install: { installed: false },
	};

	expect(renderOutcome(o, Date.now())[1]).toMatch(
		/^warning: the sessions that started during the canary re-mark could not be re-marked, .*: the oracle is down$/,
	);
	expect(buildReport(main, o, { now: Date.now(), quiet: false }).code).toBe(1);
});

it("names each session that started during the re-mark and is still refused after the fast-forward", () => {
	const lines = renderOutcome(
		{
			status: "forwarded",
			from: "a".repeat(40),
			head: "b".repeat(40),
			late: {
				stranded: [
					{ sessionId: "s-new", projectDir: "/w", refusal: "no marker" },
				],
			},
			remoteError: null,
			discarded: [],
			install: { installed: false },
		},
		Date.now(),
	);

	expect(lines.slice(1)).toEqual([
		"warning: 1 session(s) that started during the canary re-mark are refused by the new canary even after re-marking — end and restart each:",
		"  session s-new in /w — no marker",
	]);
});

it("does not fast-forward where the target canary still refuses a re-marked session, and names the session", () => {
	seedCanary();
	startSession("s-live");
	const before = git(main, "rev-parse", "HEAD");
	landOnMain({
		"scripts/self-plugin-canary.sh":
			"#!/usr/bin/env bash\necho 'cannot start' >&2\nexit 2\n",
	});

	const o = pass({ listSessions: live("s-live") });

	expect(o).toMatchObject({
		status: "stranding",
		stranded: [
			{ sessionId: "s-live", projectDir: worktree, refusal: "cannot start" },
		],
	});
	const lines = renderOutcome(o, Date.now());
	expect(lines[0]).toMatch(
		/^refused: \S+ changes the self-plugin canary, which would still refuse 1 live session\(s\)/,
	);
	expect(lines[1]).toBe(`  session s-live in ${worktree} — cannot start`);
	expect(git(main, "rev-parse", "HEAD")).toBe(before);
	expect(canaryPasses("s-live")).toBe(true);
});

it("does not fast-forward a canary change where the live sessions cannot be listed", () => {
	seedCanary();
	const before = git(main, "rev-parse", "HEAD");
	landOnMain({ "scripts/lib/script-path.sh": "# changed\n" });

	const o = pass({ listSessions: () => ({ why: "the oracle is down" }) });

	expect(o).toMatchObject({ status: "stranding", why: "the oracle is down" });
	expect(renderOutcome(o, Date.now())[0]).toMatch(
		/^refused: .* the re-mark it owes the live sessions could not run, so main was not moved .*: the oracle is down$/,
	);
	expect(git(main, "rev-parse", "HEAD")).toBe(before);
});

it("gives no marker to a session the current canary already refuses", () => {
	const files = seedCanary();
	landOnMain(buildMovedMarkerFiles(files));

	expect(pass({ listSessions: live("s-unloaded") }).status).toBe("forwarded");
	expect(fs.existsSync(writerLog())).toBe(false);
	expect(canaryPasses("s-unloaded")).toBe(false);
});

it("runs no re-mark where the fast-forward changes none of the canary's files", () => {
	seedCanary();
	startSession("s-live");
	landOnMain({ "hook.js": "v2\n" });
	let listed = 0;
	const listSessions = () => {
		listed += 1;
		return { sessions: [] };
	};

	expect(pass({ listSessions }).status).toBe("forwarded");
	expect(listed).toBe(0);
	expect(fs.existsSync(writerLog())).toBe(false);
});

it("does not fast-forward a canary that sources a file in a form the re-mark cannot follow", () => {
	const files = seedCanary();
	const canary = "scripts/self-plugin-canary.sh";
	const before = git(main, "rev-parse", "HEAD");
	landOnMain({
		[canary]: (files[canary] ?? "").replace(
			"set -uo pipefail\n",
			'set -uo pipefail\n. "$here"/lib/extra.sh\n',
		),
	});

	expect(pass({ listSessions: live() })).toMatchObject({
		status: "stranding",
		why: `${canary} sources "$here"/lib/extra.sh, which the re-mark cannot follow`,
	});
	expect(git(main, "rev-parse", "HEAD")).toBe(before);
});
