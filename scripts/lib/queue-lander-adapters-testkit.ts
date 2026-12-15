import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect } from "vitest";
import { work } from "./lander-testkit.ts";
import { queueGit } from "./queue-lander-adapters.js";

export const stubCoreScript = (core: string, rel: string, body: string) => {
	fs.mkdirSync(path.dirname(path.join(core, rel)), { recursive: true });
	fs.writeFileSync(path.join(core, rel), body);
};

export const mergedSha = (r: { kind: string; sha?: string }) => {
	expect(r.kind).toBe("merged");
	return r.sha ?? "";
};

// #7156
const runHookUnbudgeted = (
	hook: string,
	set: string,
	{ dir, limitMs }: { dir: string; limitMs: number },
) => {
	const config = fs.mkdtempSync(path.join(os.tmpdir(), "lander-gates-config-"));
	try {
		execFileSync(hook, set === "all" ? [] : [`--gates=${set}`], {
			cwd: dir,
			encoding: "utf8",
			env: { ...process.env, CLAUDE_CONFIG_DIR: config },
			stdio: ["ignore", "pipe", "pipe"],
			timeout: limitMs,
		});
	} finally {
		fs.rmSync(config, { recursive: true, force: true });
	}
};

export const realRegistryGit = (options: Parameters<typeof queueGit>[1] = {}) =>
	queueGit(work, { runGates: runHookUnbudgeted, ...options });

// #7522
export const stubGatedGit = (options: Parameters<typeof queueGit>[1] = {}) =>
	realRegistryGit({
		readRegistry: () => ({ outcome: "PASS", findings: [] }),
		...options,
	});

export const onBatchPass = (body: string) =>
	`case "$*" in --gates=*) ;; *) ${body} ;; esac\n`;

export const PAIR_GUARD = "scripts/guard-pair.sh";
export const buildMember = (name: string, sha: string) => ({
	name,
	sha,
	pushedAt: 1,
});
export const STALE_ROW = {
	severity: "FAIL",
	tag: "stale",
	file: PAIR_GUARD,
	match: PAIR_GUARD,
	message: `${PAIR_GUARD}'s row is stale`,
};
