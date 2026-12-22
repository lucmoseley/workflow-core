import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
// code-edges loads: ../../self-plugin/hooks/hooks.json
// code-edges loads: ../../hooks/hooks.json
// code-edges loads: ../../.claude/settings.json
// code-edges loads: ../guard-fire-needles.json
import { runInProcess } from "./run-in-process.js";

export const ROOT = path.resolve(__dirname, "../..");
const SCRIPT = path.join(ROOT, "scripts", "count-guard-fires.js");
export const run = (
	args: string[],
	host?: string,
	extraEnv: Record<string, string> = {},
) => {
	const r = runInProcess(SCRIPT, args, {
		cwd: host ?? ROOT,
		env: {
			...process.env,
			CLAUDE_CONFIG_DIR: corpus,
			CLAUDE_PROJECT_DIR: host ?? ROOT,
			...extraEnv,
		},
	});
	return { out: r.stdout, err: r.stderr, code: r.status };
};
export let corpus: string;

export function setUpFireCorpus(): void {
	beforeEach(() => {
		corpus = fs.mkdtempSync(path.join(os.tmpdir(), "guard-fires-"));
	});
	afterEach(() => {
		fs.rmSync(corpus, { recursive: true, force: true });
	});
}
