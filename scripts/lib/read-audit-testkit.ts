import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect } from "vitest";
import { defineTemplate, emptyRepoTemplate } from "./git-fixture.ts";
import { keptSpawn } from "./kept-spawn.js";
import { present } from "./present-testkit.ts";
import { type Audit, install, type Reads, readAudits } from "./read-audit.js";
import { findStrace } from "./read-audit-trace.js";

export const doubtOf = (audit: Audit | undefined) => {
	if (!audit) throw new Error("no audit was read");
	return "doubt" in audit ? audit.doubt : undefined;
};

export const readsOf = (audit: Audit | undefined): Reads => {
	if (!audit) throw new Error("no audit was read");
	if ("doubt" in audit) throw new Error(`the audit doubts: ${audit.doubt}`);
	return audit.reads;
};

export const GUARD_DIR = path.join(__dirname, "host-git-guard");

export const STRACE = (() => {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rda-")));
	try {
		return findStrace(dir, process.env);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
})();

export const quoted = JSON.stringify;

export const spawnsNode = (code: string) =>
	`require("node:child_process").execFileSync(process.execPath, ["-e", ${quoted(code)}]);`;

export const childLinks = (target: string, link: string) =>
	spawnsNode(
		`require("node:fs").symlinkSync(${quoted(target)}, ${quoted(link)})`,
	);

export const dirs: string[] = [];

afterEach(() => {
	while (dirs.length > 0)
		fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});

export const git = (dir: string, ...args: string[]) =>
	execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

export function write(dir: string, file: string, text: string) {
	fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
	fs.writeFileSync(path.join(dir, file), text);
}

export const emptyRepo = defineTemplate(emptyRepoTemplate);

const seededCheckout = defineTemplate((dir) => {
	git(dir, "init", "-q", "-b", "main");
	write(dir, ".claude/settings.json", '{"hooks":{}}\n');
	write(dir, ".claude/skills/one/SKILL.md", "one\n");
	write(dir, ".claude/skills/two/SKILL.md", "two\n");
	write(
		dir,
		"scripts/lib/hooks.js",
		[
			'const fs = require("node:fs");',
			'const path = require("node:path");',
			'const coreRoot = () => path.resolve(__dirname, "../..");',
			"module.exports = (root = coreRoot()) =>",
			'\tfs.readFileSync(path.join(root, ".claude/settings.json"), "utf8");',
			"",
		].join("\n"),
	);
});

export function checkout() {
	const dir = seededCheckout.instantiate(
		fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rda-"))),
	);
	dirs.push(dir);
	return dir;
}

const HARNESS_VAR =
	/^(PATH|HOME|TMPDIR|LANG|LC_\w+)$|^(WFC_|GIT_|CLAUDE_|MEMWATCH_)/;

const harnessEnv = () =>
	Object.fromEntries(
		Object.entries(process.env).filter(([name]) => HARNESS_VAR.test(name)),
	);

interface AuditOpts {
	env?: Record<string, string>;
	trace?: boolean;
	settle?: boolean;
}

export const audited = (
	root: string,
	file: string,
	body: string,
	opts?: AuditOpts,
) => runAudited(root, file, body, opts).log;

export function runAudited(
	root: string,
	file: string,
	body: string,
	{ env = {}, trace = true, settle = true }: AuditOpts = {},
) {
	const scope: NodeJS.ProcessEnv = { ...harnessEnv(), ...env };
	delete scope.WFC_READ_AUDIT_OWNER;
	delete scope.NODE_OPTIONS;
	const log = present(install(root, scope, { write: () => true }));
	if (!trace) delete scope.WFC_READ_AUDIT_STRACE;
	dirs.push(log);
	write(
		root,
		file,
		`${settle ? "globalThis.__wfcReadAudit.settle();\n" : ""}globalThis.__wfcReadAudit.claim(${JSON.stringify(path.join(root, file))});\n${body}\n`,
	);
	const r = keptSpawn("boundary").spawnSync(
		process.execPath,
		[path.join(root, file)],
		{
			cwd: os.tmpdir(),
			env: scope,
			encoding: "utf8",
		},
	);
	expect(r.stderr).toBe("");
	expect(r.status).toBe(0);
	return { log: log as string, stdout: r.stdout };
}

export const TEST_FILE = "scripts/x.test.js";

export const fakeClock = () => {
	const c = {
		t: 0,
		now: () => c.t,
		sleep: (ms: number) => {
			c.t += ms;
		},
	};
	return c;
};

export const buildGuarded = (root: string) => ({
	PATH: `${GUARD_DIR}${path.delimiter}${process.env.PATH}`,
	WFC_HOST_GIT_DIR: git(
		root,
		"rev-parse",
		"--path-format=absolute",
		"--git-common-dir",
	),
});

export function stubTool(text: string) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rda-stub-"));
	dirs.push(dir);
	fs.writeFileSync(path.join(dir, "tool"), text, { mode: 0o755 });
	return dir;
}

export const runsTool = (root: string, stub: string) =>
	`require("node:child_process").execFileSync("tool", ["api", "user"], { cwd: ${quoted(root)}, env: { ...process.env, PATH: ${quoted(stub + path.delimiter)} + process.env.PATH } });`;

export const READS_SETTINGS = "#!/bin/sh\ncat .claude/settings.json\n";

export const readsTraced = (root: string, body: string) =>
	readAudits(audited(root, TEST_FILE, body), root).get(TEST_FILE);

export const leftPipes = (log: string) =>
	fs.readdirSync(log).filter((f) => /\.trace\.[12]$/.test(f));

export const outsideDir = () => {
	const dir = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "rda-out-")),
	);
	dirs.push(dir);
	return dir;
};

export const spawns = (
	program: string,
	args: string[],
	cwd: string,
	{ env = {} as Record<string, string>, input = "" } = {},
) =>
	`try { require("node:child_process").execFileSync(${quoted(program)}, ${quoted(args)}, { cwd: ${quoted(cwd)}, env: { ...process.env, ...${quoted(env)} }, input: ${quoted(input)}, stdio: ["pipe", "ignore", "ignore"] }); } catch {}`;

export const untraced = (root: string, body: string) =>
	readAudits(audited(root, TEST_FILE, body, { trace: false }), root).get(
		TEST_FILE,
	);

export const SETTINGS_FILE = ".claude/settings.json";
