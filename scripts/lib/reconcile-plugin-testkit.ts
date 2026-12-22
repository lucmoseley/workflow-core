import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect } from "vitest";
import { readPendingConsent } from "./adopter-consent.js";
import { defineTemplate, identityRepoTemplate } from "./git-fixture.ts";
import { writePsStub } from "./ps-stub.ts";
import { runInProcess } from "./run-in-process.js";
import { shellQuote } from "./sh-quote.mts";

export const SCRIPT = path.join(__dirname, "../reconcile-plugin.js");

let made: string[] = [];

function mkTmp(prefix: string) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	made.push(dir);
	return dir;
}

export function writeJson(at: string, doc: unknown) {
	fs.mkdirSync(path.dirname(at), { recursive: true });
	fs.writeFileSync(at, JSON.stringify(doc));
}

export const PLUGIN = "workflow-core";

export const MARKET = "wc";

const repos = defineTemplate({
	clone: (dir) => {
		execSync("git init -q -b main", { cwd: dir });
		execSync(
			"git -c user.email=t@t -c user.name=t commit -q --allow-empty -m x",
			{ cwd: dir },
		);
	},
	adopter: identityRepoTemplate,
});

export function fixture({
	pinRef,
	installedVersion,
	supplyRef = installedVersion ? `v${installedVersion}` : "main",
	url = "https://example.invalid/wc.git",
	configName = "config",
}: {
	pinRef: string;
	installedVersion: string;
	supplyRef?: string;
	url?: string;
	configName?: string;
}) {
	const tmp = mkTmp("wfc-reconcile-plugin-");
	const root = path.join(tmp, "adopter");
	const pluginRoot = path.join(tmp, "plugin");
	const configDir = path.join(tmp, configName);

	writeJson(path.join(pluginRoot, ".claude-plugin", "plugin.json"), {
		name: PLUGIN,
		version: installedVersion,
	});
	repos.instantiate(root, "adopter");
	writeJson(path.join(root, ".claude", "settings.json"), {
		enabledPlugins: { [`${PLUGIN}@${MARKET}`]: true },
		extraKnownMarketplaces: {
			[MARKET]: { source: { source: "url", url, ref: pinRef } },
		},
	});
	const installPath = path.join(
		configDir,
		"plugins/cache",
		MARKET,
		installedVersion,
	);
	writeJson(path.join(configDir, "plugins", "installed_plugins.json"), {
		plugins: {
			[`${PLUGIN}@${MARKET}`]: [
				{ projectPath: root, installPath, version: installedVersion },
			],
		},
	});
	writeJson(path.join(installPath, ".claude-plugin", "plugin.json"), {
		name: PLUGIN,
		version: installedVersion,
	});

	const clone = path.join(configDir, "plugins/marketplaces", MARKET);
	writeJson(path.join(configDir, "plugins", "known_marketplaces.json"), {
		[MARKET]: { source: { source: "url", url }, installLocation: clone },
	});
	repos.instantiate(clone, "clone");
	if (supplyRef !== "main")
		execSync(`git tag ${shellQuote(supplyRef)}`, { cwd: clone });

	execSync("git add -A", { cwd: root });
	execSync("git commit -q -m x", { cwd: root });

	return { tmp, root, pluginRoot, configDir };
}

export type Fixture = ReturnType<typeof fixture>;

let stubs = 0;

export function claudeStub(
	at: Fixture,
	{
		fail,
		log = path.join(at.tmp, "claude.log"),
	}: { fail?: { on: string; said: string }; log?: string } = {},
) {
	const stub = path.join(at.tmp, `claude-stub-${++stubs}.sh`);
	fs.writeFileSync(
		stub,
		[
			"#!/bin/sh",
			`echo "$PWD :: $CLAUDE_CONFIG_DIR :: $*" >> ${shellQuote(log)}`,
			...(fail
				? [
						`case "$*" in *${shellQuote(fail.on)}*) echo ${shellQuote(fail.said)} >&2; exit 1;; esac`,
					]
				: []),
			"exit 0",
			"",
		].join("\n"),
		{ mode: 0o755 },
	);
	return stub;
}

export function readClaudeCalls(at: Fixture) {
	const log = path.join(at.tmp, "claude.log");
	return fs.existsSync(log)
		? fs.readFileSync(log, "utf8").trim().split("\n")
		: [];
}

export const readRotations = (at: Fixture) =>
	readClaudeCalls(at).filter((c) =>
		/plugin (?:marketplace add|install|update) /.test(c),
	);

export function sessionEnv(at: Fixture, extra: Record<string, string> = {}) {
	const env: Record<string, string | undefined> = {
		...process.env,
		CLAUDE_PROJECT_DIR: at.root,
		CLAUDE_PLUGIN_ROOT: at.pluginRoot,
		CLAUDE_CONFIG_DIR: at.configDir,
		WFC_CLAUDE_CONFIG_A: at.configDir,
		WFC_CLAUDE_CONFIG_B: at.configDir,
		WFC_CLAUDE_CONFIG_C: at.configDir,
		HOME: at.tmp,
		WFC_PS: writePsStub(at.tmp, [], { name: "ps-none.sh" }),
		WFC_PROC: path.join(at.tmp, "no-proc"),
		WFC_CLAUDE_BIN: undefined,
		...extra,
	};
	env.WFC_CLAUDE_BIN ??= claudeStub(at);
	delete env.CLAUDE_PID;
	return env as NodeJS.ProcessEnv;
}

export function sessionEnd(at: Fixture, extra: Record<string, string> = {}) {
	const r = runInProcess(SCRIPT, ["--session-end"], {
		env: sessionEnv(at, extra),
	});
	expect(r.status, `reconcile-plugin.js exits 0:\n${r.stderr}`).toBe(0);
	return { ...r, text: r.stdout };
}

export function readReportOutcome(at: Fixture) {
	const hit = (
		fs.readdirSync(at.configDir, { recursive: true }) as string[]
	).find((f) => f.endsWith("reconcile-plugin.report.json"));
	return hit
		? JSON.parse(fs.readFileSync(path.join(at.configDir, hit), "utf8")).outcome
		: null;
}

export const readConsentOf = (at: Fixture, tag: string) =>
	readPendingConsent(at.root, tag, { configDir: at.configDir });

export function procFixture(
	at: Fixture,
	rows: {
		pid: string;
		args: string;
		configDir?: string;
		ppid?: string;
		cwd?: string;
	}[],
) {
	const proc = path.join(at.tmp, "proc");
	const ps = writePsStub(
		at.tmp,
		rows.map((r) => `${r.pid} ${r.args}`),
		{ name: "ps.sh" },
	);
	for (const r of rows) {
		const dir = path.join(proc, r.pid);
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(
			path.join(dir, "environ"),
			r.configDir
				? `PATH=/bin\0CLAUDE_CONFIG_DIR=${r.configDir}\0`
				: "PATH=/bin\0",
		);
		fs.writeFileSync(
			path.join(dir, "stat"),
			`${r.pid} (claude) S ${r.ppid ?? "1"} ${"0 ".repeat(50).trim()}\n`,
		);
		if (r.cwd) fs.symlinkSync(r.cwd, path.join(dir, "cwd"));
	}
	return { WFC_PS: ps, WFC_PROC: proc };
}

export function setUpReconcileCleanup(): void {
	afterEach(() => {
		for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
		made = [];
	});
}
