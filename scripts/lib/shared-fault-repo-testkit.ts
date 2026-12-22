import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach } from "vitest";
import {
	defineTemplate,
	identityRepoTemplate,
	mkScratchDir,
} from "./git-fixture.ts";
import { registerTempCleanup } from "./precommit-gate-harness.js";
import { SCRIPT } from "./report-new-shared-faults-testkit.ts";
import { runInProcess } from "./run-in-process.js";

export const temps = registerTempCleanup();

interface Repo {
	root: string;
	git: (...args: string[]) => Buffer;
}

const identityRepo = defineTemplate(identityRepoTemplate);

export let repo: Repo;

export function copyIdentityRepoBeforeEach() {
	beforeEach(() => {
		const root = mkScratchDir("report-new-shared-faults-");
		temps.push(root);
		identityRepo.instantiate(root);
		repo = { root, git: (...args) => execFileSync("git", args, { cwd: root }) };
	});
}

export const REPO_ROOT = path.join(__dirname, "..", "..");

// isolation-exempt: #160
export function runCli(...args: string[]) {
	const r = runInProcess(SCRIPT, args, {
		cwd: REPO_ROOT,
		env: { ...process.env, CLAUDE_PROJECT_DIR: REPO_ROOT },
	});
	return { code: r.status, out: r.stdout, err: r.stderr };
}

export function writeStubChecker(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "report-stub-checker-"));
	temps.push(dir);
	const script = path.join(dir, "checker.js");
	fs.writeFileSync(
		script,
		`
const fs = require("node:fs");
const path = require("node:path");
const rootIdx = process.argv.indexOf("--root");
const root = process.argv[rootIdx + 1];
const envPath = path.join(root, "envelope.json");
process.stdout.write(fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : '{"findings":[]}');
process.exit(0);
`,
	);
	return script;
}

export function writeBrokenChecker(mode: "throw" | "garbage"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "report-stub-broken-"));
	temps.push(dir);
	const script = path.join(dir, "checker.js");
	fs.writeFileSync(
		script,
		mode === "throw"
			? `throw new Error("stub checker exploded");\n`
			: `process.stdout.write("not json {");\nprocess.exit(0);\n`,
	);
	return script;
}

export const buildFail = (over: Record<string, unknown> = {}) => ({
	severity: "FAIL",
	tag: "UNPRINTED-RULE",
	message: `${over.file ?? "x.txt"}:1 — no wired emitter prints this fragment.`,
	kind: "UNPRINTED-RULE",
	file: "x.txt",
	rule: 'rule id "x"',
	...over,
});

export function commitEnvelope(envelope: unknown, message: string): string {
	fs.writeFileSync(
		path.join(repo.root, "envelope.json"),
		JSON.stringify(envelope),
	);
	repo.git("add", "-A");
	repo.git("commit", "-q", "-m", message);
	return repo.git("rev-parse", "HEAD").toString().trim();
}
