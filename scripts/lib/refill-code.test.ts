// @vitest-environment node
import { type ChildProcess, execFileSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyLibs, readProgramLibs } from "../lib-closure-fixture.js";
import { defineTemplate, emptyRepoTemplate } from "./git-fixture.ts";
import { keptSpawn } from "./kept-spawn.js";
import { makeProcRoot, writeCwd } from "./proc-fake.ts";
import { REAL_PROC } from "./proc-root.mts";
import { FIELD, parentInFields, readStatFields } from "./proc-stat.js";
import {
	bootProgram,
	codeUpdater,
	launchProgram,
	readRunningCode,
} from "./refill-code.js";
import { runInProcessAsync } from "./run-in-process.js";

const CODE_LIB = path.resolve(__dirname, "refill-code.js");
const LOOP = path.resolve(__dirname, "..", "refill-loop.js");
const PID_LOCK_LIB = path.resolve(__dirname, "pid-lock.js");

const CHILD = `const fs = require("node:fs");
// guess, #5668
setInterval(() => fs.existsSync(process.argv[1]) || process.exit(0), 20);`;

const DRIVER = `const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { codeUpdater } = require(${JSON.stringify(CODE_LIB)});
const { pidLock } = require(${JSON.stringify(PID_LOCK_LIB)});
const marker = require("./lib/marker.js");
require("../esm/entry.mts");
const dir = process.env.FIXTURE_DIR;
const log = (line) => fs.appendFileSync(path.join(dir, "log"), line + "\\n");
function main() {
	if (!pidLock(path.join(dir, "pid"), "refill-loop.js").acquire()) {
		log("lock refused");
		return;
	}
	const updater = codeUpdater({ program: __filename, codeDir: path.join(dir, "code"), log });
	let n = 0;
	let spawned = false;
	const tick = () => {
		const flag = path.join(dir, "child");
		if (!spawned && fs.existsSync(flag)) {
			spawned = true;
			const child = spawn(process.execPath, ["-e", ${JSON.stringify(CHILD)}, flag], { stdio: "ignore" });
			log("spawned " + child.pid);
		}
		updater.adoptIfMoved({ hold: fs.existsSync(path.join(dir, "hold")) });
		log("tick " + n++ + " " + marker + " pid " + process.pid);
		updater.afterTick();
		setTimeout(tick, 50);
	};
	tick();
}
if (require.main === module) main();
`;

let dir: string;
let origin: string;
let checkout: string;
let dev: string;
let codeDir: string;
let loopProc: ChildProcess | null = null;

const gitEnv = {
	...process.env,
	GIT_AUTHOR_NAME: "t",
	GIT_AUTHOR_EMAIL: "t@example.com",
	GIT_COMMITTER_NAME: "t",
	GIT_COMMITTER_EMAIL: "t@example.com",
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
};

const short = (sha: string) => sha.slice(0, 9);

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8" }).trim();

function push(files: Record<string, string>) {
	for (const [name, text] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(dev, name)), { recursive: true });
		fs.writeFileSync(path.join(dev, name), text);
	}
	git(dev, "add", "-A");
	git(dev, "commit", "-qm", "change");
	git(dev, "push", "-q", "origin", "main");
	return git(dev, "rev-parse", "HEAD");
}

const atRoot = (root: string) => {
	dir = root;
	origin = path.join(dir, "origin.git");
	checkout = path.join(dir, "checkout");
	dev = path.join(dir, "dev");
	codeDir = path.join(dir, "code");
};

const pushed = defineTemplate((root) => {
	atRoot(root);
	git(dir, "init", "-q", "--bare", "-b", "main", origin);
	git(dir, "clone", "-q", origin, dev);
	git(dev, "checkout", "-q", "-b", "main");
	push({
		"scripts/refill-loop.js": DRIVER,
		"scripts/lib/marker.js": 'module.exports = "one";\n',
		"esm/entry.mts":
			'import { leaf } from "./leaf.mts";\nexport const entry = leaf;\n',
		"esm/leaf.mts": "export const leaf = 1;\n",
		"docs/notes.md": "notes\n",
	});
	git(dir, "clone", "-q", origin, checkout);
});

const emptyRepo = defineTemplate(emptyRepoTemplate);

beforeEach(() => {
	atRoot(
		pushed.instantiate(fs.mkdtempSync(path.join(os.tmpdir(), "refill-code-"))),
	);
});

afterEach(() => {
	loopProc?.kill("SIGKILL");
	loopProc = null;
	fs.rmSync(dir, { recursive: true, force: true });
});

const readLogLines = () => {
	try {
		return fs.readFileSync(path.join(dir, "log"), "utf8").split("\n");
	} catch {
		return [];
	}
};

async function until(test: () => boolean, what: string) {
	const end = Date.now() + 20_000;
	while (!test()) {
		if (Date.now() > end)
			throw new Error(`timed out on ${what}:\n${readLogLines().join("\n")}`);
		await new Promise((r) => setTimeout(r, 50));
	}
}

const readTicks = () => readLogLines().filter((l) => l.startsWith("tick "));

async function startLoop(
	env: Record<string, string> = {},
	{ leadIn = [] as string[] } = {},
) {
	const launch = launchProgram({
		scriptsDir: path.join(checkout, "scripts"),
		codeDir,
	});
	if ("error" in launch) throw new Error(launch.error);
	loopProc = keptSpawn("concurrent").spawn(
		process.execPath,
		[...leadIn, launch.program, "run"],
		{
			env: { ...gitEnv, FIXTURE_DIR: dir, ...env },
			stdio: "ignore",
		},
	);
	await until(() => readTicks().length > 0, "the first tick");
	return launch.program;
}

async function moreTicks(n: number) {
	const seen = readTicks().length;
	await until(() => readTicks().length >= seen + n, `${n} more ticks`);
}

describe("readRunningCode", () => {
	it("reads the loop's command line from a WFC_PROC root, not the real /proc (#3587)", () => {
		const fake = makeProcRoot();
		vi.stubEnv("WFC_PROC", fake.root);
		try {
			fake.proc(4242, { argv: "node scripts/refill-loop.js" });
			writeCwd(fake.root, "4242", fake.root);
			expect(readRunningCode(4242, codeDir)).toEqual({
				code: "a plugin install",
			});
		} finally {
			fake.remove();
		}
	});
});

describe("launchProgram", () => {
	it("launches from a loop-owned worktree at origin's tip, never the checkout's working tree", () => {
		fs.writeFileSync(
			path.join(checkout, "scripts/lib/marker.js"),
			'module.exports = "uncommitted";\n',
		);
		const tip = push({
			"scripts/lib/marker.js": 'module.exports = "pushed";\n',
		});
		const launch = launchProgram({
			scriptsDir: path.join(checkout, "scripts"),
			codeDir,
		});
		expect(launch).toEqual({
			program: path.join(codeDir, tip, "scripts/refill-loop.js"),
			fetchError: null,
		});
		expect(
			fs.readFileSync(path.join(codeDir, tip, "scripts/lib/marker.js"), "utf8"),
		).toContain("pushed");
	});

	it("checks a new tip out in place in a worktree nothing runs from, never in one a live process does (#5426)", () => {
		const scriptsDir = path.join(checkout, "scripts");
		const treeOf = () => {
			const launch = launchProgram({ scriptsDir, codeDir });
			if ("error" in launch) throw new Error(launch.error);
			return path.dirname(path.dirname(launch.program));
		};
		const ino = (tree: string) =>
			fs.statSync(path.join(tree, "scripts/refill-loop.js")).ino;
		const first = treeOf();
		const firstIno = ino(first);
		push({ "scripts/lib/marker.js": 'module.exports = "two";\n' });
		const second = treeOf();
		expect(fs.existsSync(first)).toBe(false);
		expect(ino(second)).toBe(firstIno);
		expect(git(second, "status", "--porcelain", "--ignored")).toBe("");
		const holder = keptSpawn("concurrent").spawn(
			process.execPath,
			["-e", "setInterval(() => {}, 1000)"],
			{
				cwd: second,
				stdio: "ignore",
			},
		);
		try {
			const secondIno = ino(second);
			push({ "scripts/lib/marker.js": 'module.exports = "three";\n' });
			const third = treeOf();
			expect(ino(second)).toBe(secondIno);
			expect(ino(third)).not.toBe(secondIno);
		} finally {
			holder.kill("SIGKILL");
		}
	});

	it("launches a plugin install's own program, its code having no checkout", () => {
		const plugin = path.join(dir, "plugin", "scripts");
		fs.mkdirSync(plugin, { recursive: true });
		expect(launchProgram({ scriptsDir: plugin, codeDir })).toEqual({
			program: path.join(plugin, "refill-loop.js"),
		});
		expect(
			codeUpdater({
				program: path.join(plugin, "refill-loop.js"),
				codeDir,
				log: () => undefined,
			}),
		).toBeNull();
	});
});

function pushRealLoop() {
	const libs = path.join(dir, "libs");
	copyLibs(libs, readProgramLibs("refill-loop.js"));
	const files: Record<string, string> = {
		".claude/workflow-core.json": "{}\n",
		"scripts/refill-loop.js": fs.readFileSync(LOOP, "utf8"),
	};
	for (const f of fs.readdirSync(libs))
		files[`scripts/lib/${f}`] = fs.readFileSync(path.join(libs, f), "utf8");
	const tip = push(files);
	const main = path.join(dir, "main");
	git(dir, "clone", "-q", origin, main);
	return { tip, main };
}

describe("a worktree a kill cut short", () => {
	it("is checked out again, though its program is there", () => {
		const scriptsDir = path.join(checkout, "scripts");
		const launch = launchProgram({ scriptsDir, codeDir });
		if ("error" in launch) throw new Error(launch.error);
		const worktree = path.dirname(path.dirname(launch.program));
		fs.rmSync(
			path.resolve(worktree, git(worktree, "rev-parse", "--git-path", "index")),
		);
		fs.rmSync(path.join(worktree, "scripts/lib/marker.js"));
		expect(launchProgram({ scriptsDir, codeDir })).toEqual(launch);
		expect(fs.existsSync(path.join(worktree, "scripts/lib/marker.js"))).toBe(
			true,
		);
	});
});

describe("start", () => {
	it("spawns run from the loop-owned worktree at origin's tip, never the main checkout's working tree", async () => {
		const { tip, main } = pushRealLoop();
		fs.appendFileSync(
			path.join(main, "scripts", "refill-loop.js"),
			"\n// dirty\n",
		);
		const state = path.join(dir, "state");
		const r = await runInProcessAsync(
			path.join(main, "scripts", "refill-loop.js"),
			["start"],
			{
				cwd: main,
				env: {
					...gitEnv,
					HOME: dir,
					WFC_REFILL_DIR: state,
					CLAUDE_PROJECT_DIR: main,
					CLAUDE_CONFIG_DIR: path.join(dir, ".claude"),
					WFC_CLAUDE_BIN: path.join(dir, "no-claude"),
				},
			},
		);
		const pid = Number(/refill loop started: pid (\d+)/.exec(r.stdout)?.[1]);
		expect(pid, r.stdout + r.stderr).toBeGreaterThan(0);
		try {
			expect(
				fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0")[1],
			).toBe(
				path.join(state, ".refill-loop-code", tip, "scripts", "refill-loop.js"),
			);
		} finally {
			process.kill(-pid, "SIGKILL");
		}
	});
});

describe("control commands from a stale checkout (#4337)", () => {
	let state: string;
	let main: string;
	let pinned: string;

	const controlFile = () => path.join(state, ".refill-loop-control.json");
	const Hold = { holder: "a dispatcher", until: 8.64e15 };
	const readControl = () => JSON.parse(fs.readFileSync(controlFile(), "utf8"));

	function plant(
		install: (where: { scriptsDir: string; codeDir: string }) => string,
	) {
		({ main } = pushRealLoop());
		state = path.join(dir, "state");
		pinned = install({
			scriptsDir: path.join(main, "scripts"),
			codeDir: path.join(state, ".refill-loop-code"),
		});
		fs.appendFileSync(
			path.join(main, "scripts/lib/refill-loop.js"),
			"\n{ const real = module.exports.parseControl; module.exports.parseControl = (raw) => { const c = real(raw); if (c) delete c.launchHold; return c; }; }\n",
		);
		fs.appendFileSync(
			path.join(main, "scripts/lib/refill-commands.js"),
			"\nmodule.exports.buildStatusJson = () => ({ stale: true });\n",
		);
		fs.appendFileSync(
			path.join(main, "scripts/lib/cli-args.js"),
			"\nmodule.exports.parseOrCode = () => 2;\n",
		);
		fs.appendFileSync(
			path.join(main, "scripts/lib/refill-code.js"),
			"\nmodule.exports = {};\n",
		);
		fs.writeFileSync(
			controlFile(),
			JSON.stringify({
				runFrom: 5,
				stopRequested: false,
				launchHold: Hold,
				seats: [],
				scope: { mode: "normal", repos: [], goal: null },
			}),
		);
	}

	const fromStale = (...argv: string[]) =>
		keptSpawn("fd").spawnSync(
			process.execPath,
			[path.join(main, "scripts", "refill-loop.js"), ...argv],
			{
				cwd: main,
				encoding: "utf8",
				env: {
					...gitEnv,
					HOME: dir,
					WFC_REFILL_DIR: state,
					CLAUDE_PROJECT_DIR: main,
					CLAUDE_CONFIG_DIR: path.join(dir, ".claude"),
					WFC_CLAUDE_BIN: path.join(dir, "no-claude"),
				},
			},
		);

	function expectPinnedRan() {
		const status = fromStale("status", "--json");
		expect(status.status, status.stderr).toBe(0);
		expect(JSON.parse(status.stdout)).not.toHaveProperty("stale");
		const set = fromStale("set", "--pause");
		expect(set.status, set.stderr).toBe(0);
		const stop = fromStale("stop");
		expect(stop.status, stop.stderr).toBe(0);
		expect(readControl()).toMatchObject({
			launchHold: Hold,
			paused: { by: "founder" },
			stopRequested: true,
		});
		const refused = fromStale("set", "--no-such-flag");
		expect(refused.status).toBe(2);
		expect(refused.stderr).toContain("usage:");
	}

	it("runs set, stop and status from the running loop's code", async () => {
		plant((where) => {
			const launch = launchProgram(where);
			if ("error" in launch) throw new Error(launch.error);
			return launch.program;
		});
		loopProc = keptSpawn("concurrent").spawn(
			process.execPath,
			[
				"-e",
				'process.stdout.write("up\\n"); setInterval(() => {}, 1000)',
				pinned,
			],
			{ stdio: ["ignore", "pipe", "ignore"] },
		);
		// #5571
		await once(loopProc.stdout as NodeJS.ReadableStream, "data");
		fs.writeFileSync(
			path.join(state, ".refill-loop.pid"),
			String(loopProc.pid),
		);
		expect(
			readRunningCode(
				Number(loopProc.pid),
				path.join(state, ".refill-loop-code"),
			),
		).toEqual({ code: expect.any(String) });
		expectPinnedRan();
	});

	it("runs set, stop and status from the boot link's code where no loop runs", () => {
		plant((where) => {
			const boot = bootProgram(where);
			if ("error" in boot) throw new Error(boot.error);
			return boot.program;
		});
		expectPinnedRan();
	});
});

describe("the boot link (#3891)", () => {
	const link = () => `${codeDir}.current`;
	const scriptsDir = () => path.join(checkout, "scripts");

	it("is made at the verified tip where no loop has made it, and kept once it resolves", () => {
		const tip = git(dev, "rev-parse", "HEAD");
		const program = path.join(link(), "scripts/refill-loop.js");
		expect(bootProgram({ scriptsDir: scriptsDir(), codeDir })).toEqual({
			program,
			fetchError: null,
		});
		expect(fs.readlinkSync(link())).toBe(path.join(codeDir, tip));
		push({ "scripts/lib/marker.js": 'module.exports = "two";\n' });
		expect(bootProgram({ scriptsDir: scriptsDir(), codeDir })).toEqual({
			program,
		});
		expect(fs.readlinkSync(link())).toBe(path.join(codeDir, tip));
	});

	it("is replaced where it names a worktree gone", () => {
		fs.mkdirSync(path.dirname(link()), { recursive: true });
		fs.symlinkSync(path.join(codeDir, "gone"), link());
		bootProgram({ scriptsDir: scriptsDir(), codeDir });
		expect(fs.readlinkSync(link())).toBe(
			path.join(codeDir, git(dev, "rev-parse", "HEAD")),
		);
	});

	it("is not made for a plugin install, nor where the code will not launch", () => {
		const plugin = path.join(dir, "plugin", "scripts");
		fs.mkdirSync(plugin, { recursive: true });
		expect(bootProgram({ scriptsDir: plugin, codeDir })).toEqual({
			program: path.join(plugin, "refill-loop.js"),
		});
		const empty = emptyRepo.instantiate(path.join(dir, "empty"));
		expect(bootProgram({ scriptsDir: empty, codeDir })).toEqual({
			error: expect.stringMatching(/^no \S+ in /),
		});
		expect(fs.existsSync(link())).toBe(false);
	});

	it("is no plugin install's, though another checkout's link resolves on this machine", () => {
		bootProgram({ scriptsDir: scriptsDir(), codeDir });
		const plugin = path.join(dir, "plugin", "scripts");
		fs.mkdirSync(plugin, { recursive: true });
		expect(bootProgram({ scriptsDir: plugin, codeDir })).toEqual({
			program: path.join(plugin, "refill-loop.js"),
		});
	});

	it("is not made at a tip that does not load", () => {
		const bad = push({ "scripts/lib/marker.js": 'throw new Error("boom");\n' });
		expect(bootProgram({ scriptsDir: scriptsDir(), codeDir })).toEqual({
			error: expect.stringContaining(
				`${short(bad)}'s program does not load: exit 1, Error: boom`,
			),
		});
		expect(fs.existsSync(link())).toBe(false);
	});

	it("survives a refused tip that it names", async () => {
		await startLoop();
		await moreTicks(1);
		fs.writeFileSync(path.join(dir, "hold"), "");
		const bad = push({ "scripts/lib/marker.js": 'throw new Error("boom");\n' });
		fs.mkdirSync(path.join(codeDir, bad));
		fs.rmSync(link());
		fs.symlinkSync(path.join(codeDir, bad), link());
		fs.rmSync(path.join(dir, "hold"));
		await until(
			() => readLogLines().some((l) => l.startsWith("not adopting")),
			"the refusal",
		);
		expect(fs.existsSync(path.join(codeDir, bad, "scripts"))).toBe(true);
	});

	it("is followed through a symlinked code directory, pruning all but the image", async () => {
		const real = path.join(dir, "real-code");
		fs.mkdirSync(path.join(real, "stale"), { recursive: true });
		fs.symlinkSync(real, codeDir);
		const first = await startLoop();
		await moreTicks(1);
		const sha = path.basename(path.dirname(path.dirname(first)));
		expect(fs.readlinkSync(link())).toBe(path.join(real, sha));
		expect(fs.readdirSync(real)).toEqual([sha]);
	});

	it("follows the loop's image, so an adoption's pruning never leaves it dangling", async () => {
		const first = await startLoop();
		await moreTicks(1);
		expect(fs.readlinkSync(link())).toBe(path.dirname(path.dirname(first)));
		const tip = push({ "scripts/lib/marker.js": 'module.exports = "two";\n' });
		await until(() => readTicks().some((l) => l.includes(" two ")), "two");
		await moreTicks(2);
		expect(fs.readlinkSync(link())).toBe(path.join(codeDir, tip));
		expect(fs.readdirSync(codeDir).sort()).toEqual(
			[path.basename(path.dirname(path.dirname(first))), tip].sort(),
		);
	});

	it("keeps a worktree a live process runs from until it exits, pruning the rest (#4548)", async () => {
		const held = path.join(codeDir, "held");
		const idle = path.join(codeDir, "idle");
		fs.mkdirSync(path.join(held, "scripts"), { recursive: true });
		fs.mkdirSync(idle, { recursive: true });
		const lander = path.join(held, "scripts", "queue-lander.js");
		fs.writeFileSync(lander, "setInterval(() => {}, 1000);\n");
		const holder = keptSpawn("concurrent").spawn(
			process.execPath,
			[lander, "run"],
			{
				stdio: "ignore",
			},
		);
		try {
			await startLoop();
			await moreTicks(2);
			expect(fs.existsSync(idle)).toBe(false);
			expect(fs.existsSync(held)).toBe(true);
			expect(
				readLogLines().filter((l) => l.startsWith(`keeping ${held} `)),
			).toEqual([`keeping ${held} while pid ${holder.pid} runs from it`]);
		} finally {
			holder.kill("SIGKILL");
		}
		await until(() => !fs.existsSync(held), "the held worktree's removal");
	});

	it("registers its worktree again where the registration goes, and adopts after (#5209)", async () => {
		const tree = path.dirname(path.dirname(await startLoop()));
		await moreTicks(1);
		const registered = () =>
			readLogLines().filter((l) => l.startsWith("registered "));
		expect(registered()).toEqual([]);
		fs.rmSync(git(tree, "rev-parse", "--absolute-git-dir"), {
			recursive: true,
		});
		await until(() => registered().length > 0, "the registration made again");
		expect(registered()[0]).toMatch(new RegExp(`^registered ${tree} `));
		expect(git(tree, "rev-parse", "--git-common-dir")).toBe(
			path.join(checkout, ".git"),
		);
		expect(git(tree, "status", "--porcelain")).toBe("");
		push({ "scripts/lib/marker.js": 'module.exports = "two";\n' });
		await until(() => readTicks().some((l) => l.includes(" two ")), "two");
	});

	it("registers its worktree again before a restart's first tick (#5209)", async () => {
		const program = await startLoop();
		const tree = path.dirname(path.dirname(program));
		loopProc?.kill("SIGKILL");
		fs.rmSync(git(tree, "rev-parse", "--absolute-git-dir"), {
			recursive: true,
		});
		fs.rmSync(path.join(dir, "log"));
		loopProc = keptSpawn("concurrent").spawn(
			process.execPath,
			[program, "run"],
			{
				env: { ...gitEnv, FIXTURE_DIR: dir },
				stdio: "ignore",
			},
		);
		await until(() => readTicks().length > 0, "the first tick");
		expect(readLogLines()[0]).toMatch(
			new RegExp(
				`^registered ${tree} with git again: its registration .* is gone$`,
			),
		);
		push({ "scripts/lib/marker.js": 'module.exports = "two";\n' });
		await until(() => readTicks().some((l) => l.includes(" two ")), "two");
	});

	it("keeps every worktree where /proc will not read, logging it once (#4548)", async () => {
		const idle = path.join(codeDir, "idle");
		fs.mkdirSync(idle, { recursive: true });
		await startLoop({ WFC_PROC: path.join(dir, "no-proc") });
		await moreTicks(2);
		expect(fs.existsSync(idle)).toBe(true);
		expect(
			readLogLines().filter((l) => l.startsWith("keeping every worktree")),
		).toHaveLength(1);
	});

	it("keeps the worktrees where it will not move, logging why", async () => {
		const stale = path.join(codeDir, "stale");
		fs.mkdirSync(stale, { recursive: true });
		fs.mkdirSync(path.join(link(), "x"), { recursive: true });
		await startLoop();
		await moreTicks(1);
		expect(readLogLines().join("\n")).toContain("boot link not moved to ");
		expect(fs.existsSync(stale)).toBe(true);
	});

	it("leaves the link and the worktrees alone for an image outside the code directory", async () => {
		const worktree = path.join(codeDir, "named");
		fs.mkdirSync(worktree, { recursive: true });
		fs.symlinkSync(worktree, link());
		loopProc = keptSpawn("concurrent").spawn(
			process.execPath,
			[path.join(scriptsDir(), "refill-loop.js"), "run"],
			{ env: { ...gitEnv, FIXTURE_DIR: dir }, stdio: "ignore" },
		);
		await until(() => readTicks().length > 1, "two ticks");
		expect(fs.readlinkSync(link())).toBe(worktree);
		expect(fs.existsSync(worktree)).toBe(true);
	});

	it("resumes at boot past a syntax error in the shared checkout's refill-loop.js", () => {
		const { tip, main } = pushRealLoop();
		const state = path.join(dir, "state");
		const env = {
			...gitEnv,
			HOME: dir,
			WFC_REFILL_DIR: state,
			CLAUDE_PROJECT_DIR: main,
			CLAUDE_CONFIG_DIR: path.join(dir, ".claude"),
			WFC_CLAUDE_BIN: path.join(dir, "no-claude"),
		};
		const stateCode = path.join(state, ".refill-loop-code");
		const boot = bootProgram({
			scriptsDir: path.join(main, "scripts"),
			codeDir: stateCode,
		});
		if ("error" in boot) throw new Error(boot.error);
		fs.writeFileSync(
			path.join(state, ".refill-loop-control.json"),
			JSON.stringify({
				runFrom: Date.now(),
				stopRequested: false,
				seats: [],
				scope: { mode: "normal", repos: [main] },
			}),
		);
		fs.appendFileSync(
			path.join(main, "scripts/refill-loop.js"),
			"\nthis is not javascript (\n",
		);
		const r = keptSpawn("concurrent").spawnSync(
			process.execPath,
			[boot.program, "boot-resume"],
			{
				cwd: dir,
				env,
				encoding: "utf8",
			},
		);
		expect(r.status, r.stderr).toBe(0);
		const pid = Number(/resumed .*, pid (\d+)/.exec(r.stdout)?.[1]);
		expect(pid, r.stdout).toBeGreaterThan(0);
		try {
			expect(
				fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0")[1],
			).toBe(path.join(stateCode, tip, "scripts", "refill-loop.js"));
		} finally {
			process.kill(-pid, "SIGKILL");
		}
		expect(
			fs.readFileSync(path.join(state, ".refill-loop.log"), "utf8"),
		).toContain("boot resume: resumed");
	});
});

describe("adoption", () => {
	it("adopts a tip changing its lib at the next tick, under the same pid, holding its lock", async () => {
		const first = await startLoop();
		const pid = loopProc?.pid;
		const kept = ["control.json", "state.json", "gates.json"];
		for (const f of kept)
			fs.writeFileSync(
				path.join(dir, f),
				`{"stopRequested":true,"runFrom":1,"of":"${f}"}\n`,
			);
		const before = kept.map((f) => fs.readFileSync(path.join(dir, f)));
		const tip = push({ "scripts/lib/marker.js": 'module.exports = "two";\n' });
		await until(
			() => readTicks().some((l) => l.includes(" two ")),
			"the new code",
		);
		const lines = readLogLines();
		expect(lines.filter((l) => l.startsWith("adopting "))).toEqual([
			`adopting ${short(path.basename(path.dirname(path.dirname(first))))}..${short(tip)}`,
		]);
		expect(lines).not.toContain("lock refused");
		expect(readTicks().at(-1)).toContain(`pid ${pid}`);
		expect(kept.map((f) => fs.readFileSync(path.join(dir, f)))).toEqual(before);
		expect(readRunningCode(Number(pid), codeDir)).toEqual({
			code: short(tip),
		});
		await moreTicks(2);
		expect(fs.readdirSync(codeDir).sort()).toEqual(
			[path.basename(path.dirname(path.dirname(first))), tip].sort(),
		);
	});

	it("adopts a tip changing an .mts it reaches only through another .mts's import (#6278)", async () => {
		await startLoop();
		const tip = push({ "esm/leaf.mts": "export const leaf = 2;\n" });
		await until(
			() => readLogLines().some((l) => l.startsWith("adopting ")),
			"the adopt",
		);
		expect(readLogLines().filter((l) => l.startsWith("adopting "))).toEqual([
			expect.stringMatching(new RegExp(`\\.\\.${short(tip)}$`)),
		]);
	});

	it("leaves the process alone on a tip changing only docs and tests", async () => {
		await startLoop();
		push({ "docs/notes.md": "more\n", "scripts/lib/marker.test.ts": "//\n" });
		await moreTicks(4);
		expect(readLogLines().some((l) => l.startsWith("adopting "))).toBe(false);
	});

	it("refuses a tip whose program throws on load, once, ticking on the old code", async () => {
		await startLoop();
		const bad = push({ "scripts/lib/marker.js": 'throw new Error("boom");\n' });
		await until(
			() => readLogLines().some((l) => l.startsWith("not adopting")),
			"the refusal",
		);
		await moreTicks(4);
		const refusals = readLogLines().filter((l) => l.startsWith("not adopting"));
		expect(refusals).toHaveLength(1);
		expect(readLogLines().some((l) => l.startsWith("adopting "))).toBe(false);
		expect(refusals[0]).toMatch(
			new RegExp(
				`^not adopting ${short(bad)}: its program does not load: exit 1, Error: boom; running `,
			),
		);
		expect(readTicks().at(-1)).toContain(" one ");
		expect(fs.existsSync(path.join(codeDir, bad))).toBe(false);
	});

	const readZombiesOf = (pid: number) =>
		fs.readdirSync(REAL_PROC).filter((entry) => {
			const fields = /^\d+$/.test(entry)
				? readStatFields(entry, REAL_PROC)
				: null;
			return parentInFields(fields) === pid && fields?.[FIELD.state] === "Z";
		});

	const readSpawned = () =>
		readLogLines().filter((l) => l.startsWith("spawned "));

	async function adoptPastChild(marker: string) {
		const seen = readSpawned().length;
		fs.writeFileSync(path.join(dir, "child"), "");
		await until(() => readSpawned().length > seen, "the child");
		const tip = push({
			"scripts/lib/marker.js": `module.exports = "${marker}";\n`,
		});
		await until(
			() => readLogLines().some((l) => l.startsWith(`holding ${short(tip)}`)),
			"the hold",
		);
		expect(readTicks().at(-1)).not.toContain(` ${marker} `);
		fs.rmSync(path.join(dir, "child"));
		await until(
			() => readTicks().some((l) => l.includes(` ${marker} `)),
			"the new code",
		);
	}

	it("holds an adopt while a child of the image runs, so no exec leaves a zombie, across two adopts (#5668)", async () => {
		await startLoop();
		const pid = Number(loopProc?.pid);
		await adoptPastChild("two");
		await adoptPastChild("three");
		await moreTicks(2);
		expect(readZombiesOf(pid), readLogLines().join("\n")).toEqual([]);
		expect(readTicks().at(-1)).toContain(`pid ${pid}`);
		expect(readLogLines().filter((l) => l.startsWith("holding "))).toHaveLength(
			2,
		);
	});

	it("adopts past a zombie an earlier image left, which no image can reap (#5668)", async () => {
		const flag = path.join(dir, "inherited");
		fs.writeFileSync(flag, "");
		const leadIn = [
			"-e",
			`const { spawn } = require("node:child_process");
spawn(process.execPath, ["-e", ${JSON.stringify(CHILD)}, ${JSON.stringify(flag)}], { stdio: "ignore" });
process.execve(process.execPath, [process.execPath, ...process.argv.slice(1)], process.env);`,
		];
		await startLoop({}, { leadIn });
		fs.rmSync(flag);
		const pid = Number(loopProc?.pid);
		await until(() => readZombiesOf(pid).length === 1, "the inherited zombie");
		push({ "scripts/lib/marker.js": 'module.exports = "two";\n' });
		await until(
			() => readTicks().some((l) => l.includes(" two ")),
			"the new code",
		);
		expect(readLogLines().some((l) => l.startsWith("holding "))).toBe(false);
	});

	it("adopts nothing while held, as by a running gate sweep or a pending stop, then adopts once released", async () => {
		await startLoop();
		fs.writeFileSync(path.join(dir, "hold"), "");
		push({ "scripts/lib/marker.js": 'module.exports = "two";\n' });
		await moreTicks(4);
		expect(readLogLines().some((l) => l.startsWith("adopting "))).toBe(false);
		fs.rmSync(path.join(dir, "hold"));
		await until(
			() => readTicks().some((l) => l.includes(" two ")),
			"the new code",
		);
	});
});
