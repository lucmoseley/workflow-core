import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, expect } from "vitest";
import {
	buildTempRepo,
	registerTempCleanup,
} from "./precommit-gate-harness.js";
import { HOOK, LIB, ROOT } from "./precommit-gate-testkit.ts";
import {
	copyRequireClosure,
	launchedScripts,
} from "./require-closure-testkit.ts";

export const temps = registerTempCleanup();

function cut(anchor: string, last = anchor): string {
	const lines = HOOK.split("\n");
	const at = (needle: string) =>
		lines.findIndex(
			(l) => l.includes(needle) && !l.trimStart().startsWith("#"),
		);
	const found = at(anchor);
	expect(found, `no ${anchor} in .husky/pre-commit`).toBeGreaterThan(-1);
	const start = lines.findLastIndex(
		(l, i) => i <= found && l.startsWith("if "),
	);
	const end = lines.findIndex((l, i) => i > at(last) && l === "fi");
	return lines.slice(start, end + 1).join("\n");
}

export const GATES = {
	check_staged: cut("command check_staged"),
	lint: cut("command lint"),
	test: cut("test-gate.js commit"),
};

const CLOSURE = [
	"scripts/lib/workflow-core-config.js",
	"scripts/lib/host-root.js",
	"scripts/lib/caught.js",
	"scripts/lib/test-gate.js",
	"scripts/lib/commit-key.js",
	"scripts/lib/isolated-worktree.js",
	"scripts/queue-run.js",
	"scripts/biome-staged.js",
	"scripts/lib/infer-commands.js",
	...launchedScripts(`${LIB}\n${Object.values(GATES).join("\n")}`),
];

const copies: string[] = [];
afterAll(() => {
	for (const dir of copies) fs.rmSync(dir, { recursive: true, force: true });
});

// #6250
export function pluginCopy(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	copies.push(dir);
	copyRequireClosure(dir, ROOT, CLOSURE);
	return dir;
}

const PLUGIN_ROOT = pluginCopy("declared-commands-plugin-");

export function fixture(config: object | null, staged = "app/x.ts"): string {
	const { root, git } = buildTempRepo("declared-commands-", temps);
	if (config) {
		fs.mkdirSync(path.join(root, ".claude"));
		fs.writeFileSync(
			path.join(root, ".claude/workflow-core.json"),
			JSON.stringify(config),
		);
	}
	fs.mkdirSync(path.join(root, "bin"));
	fs.writeFileSync(
		path.join(root, "bin/eslint"),
		"#!/bin/sh\ntouch RAN-lint\n",
		{
			mode: 0o755,
		},
	);
	fs.mkdirSync(path.dirname(path.join(root, staged)), { recursive: true });
	fs.writeFileSync(path.join(root, staged), "export {};\n");
	git("add", staged);
	return root;
}

export function run(
	root: string,
	gate: string,
	searchPath = `${path.join(root, "bin")}:${process.env.PATH}`,
	extra: NodeJS.ProcessEnv = {},
) {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		PATH: searchPath,
		RAN_DIR: root,
		WFC_PLUGIN_ROOT: PLUGIN_ROOT,
	};
	delete env.CLAUDE_PROJECT_DIR;
	delete env.CLAUDE_CODE_SESSION_ID;
	Object.assign(env, extra);
	const r = spawnSync("sh", ["-ec", `{\n${LIB}\n${gate}\n:\n} 2>&1`], {
		cwd: root,
		env,
		encoding: "utf8",
	});
	return {
		code: r.status,
		out: r.stdout,
		ran: (name: string) => fs.existsSync(path.join(root, `RAN-${name}`)),
	};
}

export const declared = {
	check_staged: "touch RAN-check_staged",
	lint: "switches the gate on; it runs eslint itself",
	test: 'touch "$RAN_DIR/RAN-test"',
};
