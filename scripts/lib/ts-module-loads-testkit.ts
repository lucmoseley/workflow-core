import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import { inProcess } from "./check-in-process-testkit.ts";
import { defineTemplate, identityRepoTemplate } from "./git-fixture.ts";

export const SCRIPT = path.resolve(__dirname, "../check-ts-module-loads.mts");
export let root: string;
let hooks: string;
export const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: root, stdio: "pipe" });
export const track = (rel: string, body: string) => {
	fs.mkdirSync(path.join(root, path.dirname(rel)), { recursive: true });
	fs.writeFileSync(path.join(root, rel), body);
	git("add", "--", rel);
};
export const seed = (files: Record<string, string>) => {
	fs.writeFileSync(path.join(root, "seed"), "x");
	git("add", "seed");
	for (const [rel, body] of Object.entries(files)) track(rel, body);
	git("commit", "-qm", "seed");
};
export const buildOutcome = (r: Awaited<ReturnType<typeof inProcess>>) => ({
	status: r.exit ?? -1,
	out: `${r.stdout}${r.stderr}`,
});
export const run = async (...args: string[]) =>
	buildOutcome(await inProcess(SCRIPT, args, root));
export const gate = () => run("--against", "HEAD");
const repoTemplate = defineTemplate(identityRepoTemplate);

export function setUpModuleLoadsRepo(): void {
	beforeEach(() => {
		vi.stubEnv("GITHUB_ACTIONS", "");
		root = repoTemplate.instantiate(
			fs.mkdtempSync(path.join(os.tmpdir(), "ts-module-loads-")),
		);
		vi.stubEnv("CLAUDE_PROJECT_DIR", root);
		hooks = fs.mkdtempSync(path.join(os.tmpdir(), "ts-module-loads-hooks-"));
		git("config", "core.hooksPath", hooks);
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		fs.rmSync(root, { recursive: true, force: true });
		fs.rmSync(hooks, { recursive: true, force: true });
	});
}
