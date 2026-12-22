import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { buildLoadavgLine } from "./proc-fake.ts";

export const ROOT = path.join(__dirname, "..", "..");
const HOOK_BOUND = "scripts/lib/hook-bound.sh";
export const SOURCE_LINE = `[ ! -r "\${WFC_PLUGIN_ROOT:-$(dirname "$0")/..}/${HOOK_BOUND}" ] || . "\${WFC_PLUGIN_ROOT:-$(dirname "$0")/..}/${HOOK_BOUND}"`;
// guess, #4187
export const HOOK_RUN_TIMEOUT_MS = 60_000;

// guess, #4187
export const SLEEPER_S = 30;
export const LOOP_SOURCE = `const { spawn } = require("node:child_process");
spawn("sleep", ["${SLEEPER_S}"], { stdio: "ignore" });
process.stdout.write(process.pid + "\\n");
for (;;) {}
`;

export let dir = "";
export let loop = "";

export function buildBoundEnv(pluginRoot: string, limitS = "1", load1 = 0) {
	const loadavg = path.join(dir, "loadavg");
	fs.writeFileSync(loadavg, buildLoadavgLine(load1));
	return {
		...process.env,
		WFC_PLUGIN_ROOT: pluginRoot,
		WFC_HOOK_LIMIT_S: limitS,
		WFC_LOADAVG: loadavg,
	};
}

export function runHook(
	name: string,
	body: string,
	{ prelude = "", limitS = "1", load1 = 0 } = {},
) {
	const hook = path.join(dir, name);
	fs.writeFileSync(
		hook,
		`#!/usr/bin/env sh\nset -e\n${prelude}${SOURCE_LINE}\n${body}\n`,
	);
	return spawnSync("sh", ["-e", hook], {
		encoding: "utf8",
		env: buildBoundEnv(ROOT, limitS, load1),
		timeout: HOOK_RUN_TIMEOUT_MS,
	});
}

export function hookBoundSandbox() {
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "hook-bound-"));
		loop = path.join(dir, "loop-checker.js");
		fs.writeFileSync(loop, LOOP_SOURCE);
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
}
