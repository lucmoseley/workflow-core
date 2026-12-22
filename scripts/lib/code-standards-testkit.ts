import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { defineTemplate, identityRepoTemplate } from "./git-fixture.ts";
import { runInProcess } from "./run-in-process.js";

const SCRIPT = path.resolve(__dirname, "..", "check-code-standards.js");
export const DOC = "docs/code-standards.md";
export const ANCHORS = "scripts/code-standards-anchors.json";

export let repo: string;

export const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: repo, encoding: "utf8" });

const identityRepo = defineTemplate(identityRepoTemplate);

export const track = (file: string, body: string) => {
	fs.mkdirSync(path.join(repo, path.dirname(file)), { recursive: true });
	fs.writeFileSync(path.join(repo, file), body);
	git("add", "--", file);
};

export const doc = (body: string) => track(DOC, body);

export const runAt = (dir: string, ...args: string[]) => {
	const r = runInProcess(SCRIPT, args, {
		cwd: dir,
		env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

export const run = (...args: string[]) => runAt(repo, ...args);

export const readAnchors = (): Record<string, string> =>
	JSON.parse(fs.readFileSync(path.join(repo, ANCHORS), "utf8"));

export const SUBJECT = [
	"/*",
	" * a header line",
	" * the quoted sentence lives here",
	" */",
	"const x = 1;",
	"const y = 2;",
	"",
].join("\n");

export function codeStandardsSandbox() {
	beforeEach(() => {
		repo = identityRepo.instantiate(
			fs.mkdtempSync(path.join(os.tmpdir(), "code-standards-")),
		);
	});

	afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));
}
