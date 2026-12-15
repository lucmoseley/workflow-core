import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { defineTemplate } from "./lib/git-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";

export const SCRIPT = path.resolve(__dirname, "write-secret.js");

export const SECRET = "plain-test-value";

export let host: string;
export let config: string;
export const storeIn = (configDir: string) =>
	path.join(configDir, "workflow-core", "secrets.env");
export const store = () => storeIn(config);
export const refused = (why: string, file = store()) =>
	`write-secret: refused, ${file} untouched — ${why}\n`;

export const buildIsolatedEnv = (
	extra: Record<string, string> = {},
	configDir = config,
) => ({
	PATH: process.env.PATH ?? "",
	HOME: configDir,
	XDG_CONFIG_HOME: configDir,
	GIT_CONFIG_NOSYSTEM: "1",
	...(process.env.WFC_PROC ? { WFC_PROC: process.env.WFC_PROC } : {}),
	...extra,
});

const isolatedInit =
	(...args: string[]) =>
	(dir: string) =>
		execFileSync("git", ["init", "-q", ...args], {
			cwd: dir,
			env: buildIsolatedEnv({}, dir),
		});
export const repoTemplate = defineTemplate({
	work: isolatedInit(),
	bare: isolatedInit("--bare"),
});

export const writeSecretFixture = () => {
	beforeEach(() => {
		host = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "write-secret-")),
		);
		config = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "write-secret-config-")),
		);
		repoTemplate.instantiate(host, "work");
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
		fs.rmSync(host, { recursive: true, force: true });
		fs.rmSync(config, { recursive: true, force: true });
	});
};

export const run = (
	args: string[],
	stdin: string | Buffer,
	extra: Record<string, string> = {},
) => {
	const r = runInProcess(SCRIPT, args, {
		cwd: host,
		env: buildIsolatedEnv({ CLAUDE_PROJECT_DIR: host, ...extra }),
		stdin,
	});
	expect(r.stderr).not.toContain("stale-copy-value");
	const value = String(stdin).trim();
	if (value) {
		expect(r.stdout).not.toContain(value);
		expect(r.stderr).not.toContain(value);
	}
	return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};

export const makeStoreDir = () => {
	fs.mkdirSync(path.dirname(store()), { recursive: true, mode: 0o700 });
	return path.dirname(store());
};
export const read = () => fs.readFileSync(store(), "utf8");
