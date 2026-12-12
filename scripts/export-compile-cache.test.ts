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
		env: {
			...base,
			HOME: dir,
			CLAUDE_PLUGIN_ROOT: ROOT,
			GIT_CEILING_DIRECTORIES: path.dirname(dir),
			...env,
		},
		encoding: "utf8",
	});
};

const cacheSeenByBashCall = () =>
	spawnSync(
		"bash",
		["-c", 'source "$1"; printf %s "$NODE_COMPILE_CACHE"', "_", envFile],
		{ encoding: "utf8" },
	).stdout;

const initCheckout = (name = "checkout") => {
	const checkout = path.join(dir, name);
	fs.mkdirSync(checkout);
	spawnSync("git", ["init", "-q", checkout]);
	return checkout;
};

it("hands every Bash call its checkout's own cache, in that checkout's git dir", () => {
	const checkout = initCheckout();

	const r = runHook({ CLAUDE_ENV_FILE: envFile, CLAUDE_PROJECT_DIR: checkout });

	expect(r.status).toBe(0);
	expect(cacheSeenByBashCall()).toBe(
		path.join(fs.realpathSync(checkout), ".git/node-compile-cache"),
	);
});

it("keeps a checkout path's spaces and quotes intact for the Bash call (#7836)", () => {
	const checkout = initCheckout(`it's a "checkout"`);

	const r = runHook({ CLAUDE_ENV_FILE: envFile, CLAUDE_PROJECT_DIR: checkout });

	expect(r.status).toBe(0);
	expect(cacheSeenByBashCall()).toBe(
		path.join(fs.realpathSync(checkout), ".git/node-compile-cache"),
	);
});

it("writes nothing and exits 0 outside a git checkout", () => {
	const r = runHook({ CLAUDE_ENV_FILE: envFile, CLAUDE_PROJECT_DIR: dir });

	expect(r.status).toBe(0);
	expect(fs.existsSync(envFile)).toBe(false);
});

it("writes nothing and exits 0 where the harness gives no env file", () => {
	const r = runHook({ CLAUDE_PROJECT_DIR: initCheckout() });

	expect(r.status).toBe(0);
	expect(fs.existsSync(envFile)).toBe(false);
	expect(r.stdout + r.stderr).toBe("");
});
