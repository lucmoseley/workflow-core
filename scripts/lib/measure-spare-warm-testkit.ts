import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { runInProcessAsync } from "./run-in-process.js";

export const SCRIPT = path.join(__dirname, "..", "measure-spare-warm.js");

export const SAMPLE_MS = 250;

export let dir: string;
let procRoot: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "measure-spare-warm-"));
	procRoot = path.join(dir, "proc");
	fs.mkdirSync(procRoot, { recursive: true });
	fs.mkdirSync(path.join(dir, "a"), { recursive: true });
	fs.mkdirSync(path.join(dir, "b"), { recursive: true });
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

export function buildRunEnv(): Record<string, string | undefined> {
	return {
		...process.env,
		WFC_PROC: procRoot,
		CLAUDE_CONFIG_DIR: path.join(dir, "a"),
		WFC_CLAUDE_CONFIG_A: path.join(dir, "a"),
		WFC_CLAUDE_CONFIG_B: path.join(dir, "b"),
		WFC_CLAUDE_CONFIG_C: path.join(dir, "b"),
	};
}

export function statm(pid: number, mb: number) {
	fs.mkdirSync(path.join(procRoot, String(pid)), { recursive: true });
	fs.writeFileSync(
		path.join(procRoot, String(pid), "statm"),
		`999999 ${Math.round((mb * 1024 * 1024) / 4096)} 1 1 0 1 0\n`,
	);
}

export function stat(pid: number, ppid: number) {
	fs.mkdirSync(path.join(procRoot, String(pid)), { recursive: true });
	fs.writeFileSync(
		path.join(procRoot, String(pid), "stat"),
		`${pid} (claude bg-spare (x)) S ${ppid} 1 1 0 -1 4194304\n`,
	);
}

export const logA = () => path.join(dir, "a", "daemon.log");

export const buildSpawnLine = (pid: number, at = new Date().toISOString()) =>
	`[${at}] [bg] bg spare spawned host pid=${pid}\n`;

export async function watch(timeoutSeconds: number) {
	const r = await runInProcessAsync(
		SCRIPT,
		["--watch", "--timeout-seconds", String(timeoutSeconds), "--json"],
		{ env: buildRunEnv() },
	);
	return { ...r, reading: r.stdout ? JSON.parse(r.stdout) : null };
}
