import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { keptSpawn } from "./kept-spawn.js";
import { writeCheckout } from "./refill-loop-fixture.ts";
import { runInProcessAsync } from "./run-in-process.js";

export const SCRIPT = path.resolve(__dirname, "..", "refill-loop.js");

export let dir: string;
export let fakeLoop: ChildProcess | null = null;
let lockHolder: ChildProcess | null = null;

export function refillCommandSandbox(): void {
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "refill-loop-"));
	});

	afterEach(() => {
		fakeLoop?.kill();
		fakeLoop = null;
		lockHolder?.kill();
		lockHolder = null;
		fs.rmSync(dir, { recursive: true, force: true });
	});
}

export const buildCommandEnv = (extra: Record<string, string> = {}) => ({
	...process.env,
	WFC_REFILL_DIR: dir,
	CLAUDE_PROJECT_DIR: dir,
	HOME: dir,
	CLAUDE_CONFIG_DIR: path.join(dir, ".claude3"),
	WFC_CLAUDE_BIN: path.join(dir, "no-claude"),
	...extra,
});
export const runEnv = (extra: Record<string, string>, ...argv: string[]) =>
	runInProcessAsync(SCRIPT, argv, { cwd: dir, env: buildCommandEnv(extra) });
export const run = (...argv: string[]) => runEnv({}, ...argv);
export const AT = "2026-11-10T09:00:00.000Z";
export const AT_MS = Date.parse(AT);
export const LATER = new Date(AT_MS + 60 * 60_000).toISOString();
export const runAt = (at: string, ...argv: string[]) =>
	runEnv({ WFC_NOW: at }, ...argv);

export const readControl = () =>
	JSON.parse(
		fs.readFileSync(path.join(dir, ".refill-loop-control.json"), "utf8"),
	);

export const spawnIdle = (name = "refill-loop.js") =>
	keptSpawn("concurrent").spawn(
		process.execPath,
		["-e", "setInterval(() => {}, 1000)", name],
		{
			stdio: "ignore",
		},
	);

export function holdPidfile(name = "refill-loop.js") {
	fakeLoop = spawnIdle(name);
	fs.writeFileSync(path.join(dir, ".refill-loop.pid"), String(fakeLoop.pid));
	return fakeLoop.pid;
}

export const checkout = (name: string, config: Record<string, unknown> = {}) =>
	writeCheckout(dir, name, config);

export function holdLock(lockFile: string) {
	lockHolder = spawnIdle();
	fs.writeFileSync(lockFile, String(lockHolder.pid));
	return lockHolder;
}
