// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..");
const MANIFEST = path.join(ROOT, "hooks/hooks.json");

let dir: string;
let envFile: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "export-compile-cache-"));
	envFile = path.join(dir, "sessionstart-hook-0.sh");
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const shippedHookCommand = (): string => {
	const { hooks } = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
	const command = hooks.SessionStart.flatMap(
		(g: { hooks: { command: string }[] }) => g.hooks,
	)
		.map((h: { command: string }) => h.command)
		.find((c: string) => c.includes("scripts/export-compile-cache.sh"));
	expect(command).toBeDefined();
	return command;
};

const runHook = (env: Record<string, string>) => {
	const { NODE_COMPILE_CACHE: _, XDG_CACHE_HOME: __, ...base } = process.env;
	return spawnSync("sh", ["-c", shippedHookCommand()], {
		env: { ...base, HOME: dir, CLAUDE_PLUGIN_ROOT: ROOT, ...env },
		encoding: "utf8",
	});
};

const cacheSeenByBashCall = () =>
	spawnSync(
		"bash",
		["-c", 'source "$1"; printf %s "$NODE_COMPILE_CACHE"', "_", envFile],
		{ encoding: "utf8" },
	).stdout;

it("hands every Bash call the per-user cache the hook lines use", () => {
	const r = runHook({ CLAUDE_ENV_FILE: envFile });

	expect(r.status).toBe(0);
	expect(cacheSeenByBashCall()).toBe(
		path.join(dir, ".cache/node-compile-cache"),
	);
});

it("keeps a cache the session already set, its quotes and spaces intact", () => {
	const own = path.join(dir, `it's a "cache" $HOME`);

	runHook({ CLAUDE_ENV_FILE: envFile, NODE_COMPILE_CACHE: own });

	expect(cacheSeenByBashCall()).toBe(own);
});

it("writes nothing and exits 0 where the harness gives no env file", () => {
	const r = runHook({});

	expect(r.status).toBe(0);
	expect(fs.existsSync(envFile)).toBe(false);
	expect(r.stdout + r.stderr).toBe("");
});
