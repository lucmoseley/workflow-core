import { type ChildProcess, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect } from "vitest";
import { copyLibs, readProgramLibs } from "../lib-closure-fixture.js";
import { defineTemplate } from "./git-fixture.ts";
import { keptSpawn } from "./kept-spawn.js";
import { launchProgram } from "./refill-code.js";
import { waitUntil } from "./wait-for.ts";

const CODE_LIB = path.resolve(__dirname, "refill-code.js");
const LOOP = path.resolve(__dirname, "..", "refill-loop.js");
const PID_LOCK_LIB = path.resolve(__dirname, "pid-lock.js");

export const CHILD = `const fs = require("node:fs");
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

export let dir: string;
export let origin: string;
export let checkout: string;
export let dev: string;
export let codeDir: string;
export let loopProc: ChildProcess | null = null;

export const setLoopProc = (proc: ChildProcess) => {
	loopProc = proc;
	return proc;
};

export const gitEnv = {
	...process.env,
	GIT_AUTHOR_NAME: "t",
	GIT_AUTHOR_EMAIL: "t@example.com",
	GIT_COMMITTER_NAME: "t",
	GIT_COMMITTER_EMAIL: "t@example.com",
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
};

export const short = (sha: string) => sha.slice(0, 9);

export const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8" }).trim();

export function push(files: Record<string, string>) {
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

export const refillCodeFixture = () => {
	beforeEach(() => {
		atRoot(
			pushed.instantiate(
				fs.mkdtempSync(path.join(os.tmpdir(), "refill-code-")),
			),
		);
	});

	afterEach(() => {
		loopProc?.kill("SIGKILL");
		loopProc = null;
		fs.rmSync(dir, { recursive: true, force: true });
	});
};

export const readLogLines = () => {
	try {
		return fs.readFileSync(path.join(dir, "log"), "utf8").split("\n");
	} catch {
		return [];
	}
};

export const until = (test: () => boolean, what: string) =>
	waitUntil(what, () =>
		expect(test(), `the log:\n${readLogLines().join("\n")}`).toBe(true),
	);

export const readTicks = () =>
	readLogLines().filter((l) => l.startsWith("tick "));

export async function startLoop(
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

export async function moreTicks(n: number) {
	const seen = readTicks().length;
	await until(() => readTicks().length >= seen + n, `${n} more ticks`);
}

export const bootLink = () => `${codeDir}.current`;

export const checkoutScriptsDir = () => path.join(checkout, "scripts");

export function pushRealLoop() {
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
