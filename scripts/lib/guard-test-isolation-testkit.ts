import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { defineTemplate, identityRepoTemplate } from "./git-fixture.ts";
import { runInProcess } from "./run-in-process.js";

export const SCRIPT = path.resolve(
	__dirname,
	"..",
	"check-guard-test-isolation.js",
);

export let dir: string;

export const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: dir, encoding: "utf8" });

export const track = (rel: string, body: string) => {
	fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
	fs.writeFileSync(path.join(dir, rel), body);
	git("add", "--", rel);
};

export const trackGuardLog = () =>
	track("scripts/lib/guard-log.sh", 'gl_log() { : "$CLAUDE_CONFIG_DIR"; }\n');

export const trackGuard = (name: string, via?: string) => {
	trackGuardLog();
	if (via) {
		track(`scripts/lib/${via}`, 'source "$here/lib/guard-log.sh"\n');
		track(`scripts/${name}`, `source "$here/lib/${via}"\n`);
	} else {
		track(`scripts/${name}`, 'source "$here/lib/guard-log.sh"\n');
	}
};

export const trackNodeGuard = (name: string, via?: string) => {
	track("scripts/lib/entry-input.js", "module.exports = { logger() {} };\n");
	track("scripts/lib/guard-entry.js", 'require("./entry-input.js");\n');
	if (via) {
		track(`scripts/lib/${via}`, 'require("./guard-entry.js");\n');
		track(`scripts/${name}`, `require("./lib/${via}");\n`);
	} else {
		track(`scripts/${name}`, 'require("./lib/guard-entry.js").run({});\n');
	}
};

export const run = (...args: string[]) => {
	const r = runInProcess(SCRIPT, args, {
		cwd: dir,
		env: { ...process.env, CLAUDE_CONFIG_DIR: path.join(dir, ".claude-home") },
	});
	return {
		status: r.status,
		stdout: r.stdout,
		out: `${r.stdout}${r.stderr}`,
		json: () => JSON.parse(r.stdout),
	};
};

const repoTemplate = defineTemplate(identityRepoTemplate);

beforeEach(() => {
	dir = repoTemplate.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "guard-test-isolation-")),
	);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
