import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach } from "vitest";
import { defineTemplate } from "./git-fixture.ts";
import { runInProcessAsync } from "./run-in-process.js";
import { DEADLINE_ENV } from "./suite-ceiling.js";

export const CEILING_ENV = "WFC_SUITE_CEILING_MS";

export const SCRIPT = path.join(__dirname, "..", "run-pytest.js");

export const dirs: string[] = [];

// #3520 guess: 100 polls span half the 10 s test timeout
export const POLL_MS = 50;
export const POLL_TRIES = 100;

const rootedRepo = defineTemplate((dir) => {
	for (const args of [
		["init", "-q"],
		["config", "user.email", "t@example.com"],
		["config", "user.name", "t"],
		["commit", "-q", "--allow-empty", "-m", "root"],
	])
		execFileSync("git", args, { cwd: dir, stdio: "ignore" });
});

export function repo(at?: string) {
	const dir =
		at ?? fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "runpy-")));
	if (!at) dirs.push(dir);
	return rootedRepo.instantiate(dir);
}

export const buildScope = (over: Record<string, unknown> = {}) => ({
	modulesRun: 20,
	modulesTotal: 20,
	tests: 616,
	passed: 616,
	skipped: 0,
	failed: 0,
	nameFilter: null,
	fileFilters: [],
	...over,
});

export interface PytestCall {
	args: string[];
	env: { PYTHONPATH: string; WFC_PYTEST_SCOPE_OUT?: string };
	stdout: { dev: number; ino: number };
	pid: number;
	deadline: string | null;
	grandchild?: number;
}

interface Hang {
	inflight?: unknown;
	grandchild?: boolean;
}

export function fakePytest(
	result: unknown,
	status: number | null,
	hang?: Hang,
): [string, () => PytestCall[]] {
	const dir = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "fakepy-")),
	);
	dirs.push(dir);
	const callsFile = path.join(dir, "calls.jsonl");
	const bin = path.join(dir, "python3");
	let scopeOut: string | null = null;
	if (result !== undefined)
		scopeOut = typeof result === "string" ? result : JSON.stringify(result);
	fs.writeFileSync(
		bin,
		`#!${process.execPath}
const fs = require("node:fs");
const { dev, ino } = fs.fstatSync(1);
const hang = ${JSON.stringify(hang ?? null)};
const deadlineFile = process.env.${DEADLINE_ENV};
const result = ${JSON.stringify(scopeOut)};
if (result !== null) fs.writeFileSync(process.env.WFC_PYTEST_SCOPE_OUT, result);
if (hang?.inflight !== undefined)
	fs.writeFileSync(process.env.WFC_PYTEST_INFLIGHT_OUT, JSON.stringify(hang.inflight));
// The wrapper writes the deadline once pytest has a pid; wait on that write
// rather than on the order of two processes starting (#3516). A hanging fake
// skips it, as it would spend the ceiling.
for (let i = 0; !hang && deadlineFile && !fs.existsSync(deadlineFile) && i < ${POLL_TRIES}; i++)
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${POLL_MS});
const grandchild = hang?.grandchild
	? require("node:child_process").spawn("sleep", ["60"], { stdio: "ignore" }).pid
	: undefined;
fs.appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify({
	args: process.argv.slice(2),
	env: { PYTHONPATH: process.env.PYTHONPATH, WFC_PYTEST_SCOPE_OUT: process.env.WFC_PYTEST_SCOPE_OUT },
	stdout: { dev, ino },
	pid: process.pid,
	deadline: deadlineFile && fs.existsSync(deadlineFile) ? fs.readFileSync(deadlineFile, "utf8") : null,
	grandchild,
}) + "\\n");
if (hang) setInterval(() => {}, 1000);
else ${status === null ? 'process.kill(process.pid, "SIGKILL");' : `process.exitCode = ${status};`}
`,
		{ mode: 0o755 },
	);
	const readCalls = (): PytestCall[] =>
		fs.existsSync(callsFile)
			? fs
					.readFileSync(callsFile, "utf8")
					.split("\n")
					.filter(Boolean)
					.map((l) => JSON.parse(l))
			: [];
	return [bin, readCalls];
}

export function wrap(
	python: string,
	root: string,
	args: string[] = ["--full"],
	env: Record<string, string> = {},
) {
	return runInProcessAsync(SCRIPT, args, {
		cwd: root,
		env: {
			...process.env,
			WFC_PYTHON: python,
			CLAUDE_PROJECT_DIR: root,
			...env,
		},
	});
}

export const BARE = { WFC_MODULES: "", CLAUDE_CODE_SESSION_ID: "" };

export function pyRepo(at?: string) {
	const root = repo(at);
	fs.mkdirSync(path.join(root, "scripts"));
	for (const [f, text] of Object.entries({
		"scripts/scan.py": "X = 1\n",
		"scripts/test_scan.py": "import scan\n",
		"scripts/test_other.py": "import os\n",
		"README.md": "# r\n",
	}))
		fs.writeFileSync(path.join(root, f), text);
	for (const args of [
		["add", "."],
		["commit", "-qm", "files"],
	])
		execFileSync("git", args, { cwd: root, stdio: "ignore" });
	return root;
}

export function runPytestSandbox() {
	afterEach(() => {
		while (dirs.length > 0)
			fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
	});
}
