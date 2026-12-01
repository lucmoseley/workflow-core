// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readGuardErrorsLog } from "./lib/guard-errors-log";
import { gitIn } from "./lib/repo-tree-testkit";
import { runInProcess } from "./lib/run-in-process.js";

const HOOK = path.join(__dirname, "inject-job-scratch-path.js");
const SID = "abcdef12-3456-7890-abcd-ef1234567890";

let scratch: string;
let main: string;
let linked: string;
let jobDir: string;
let config: string;

beforeAll(() => {
	scratch = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "job-scratch-path-")),
	);
	main = path.join(scratch, "main");
	linked = path.join(scratch, "linked");
	jobDir = path.join(scratch, "seat", "jobs", "5565a780");
	config = path.join(scratch, "config");
	fs.mkdirSync(main);
	fs.mkdirSync(path.join(jobDir, "tmp"), { recursive: true });
	gitIn(main, "init", "-q", "-b", "main");
	gitIn(
		main,
		"-c",
		"user.name=t",
		"-c",
		"user.email=t@t",
		"commit",
		"-q",
		"--allow-empty",
		"-m",
		"seed",
	);
	gitIn(main, "worktree", "add", "-q", linked);
});
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const run = (
	stdin: string,
	env: Record<string, string | undefined> = { CLAUDE_JOB_DIR: jobDir },
	cwd = scratch,
) => {
	const r = runInProcess(HOOK, [], {
		stdin,
		cwd,
		env: {
			...process.env,
			CLAUDE_JOB_DIR: undefined,
			CLAUDE_PROJECT_DIR: undefined,
			WFC_REPO_ROOT: undefined,
			GIT_CEILING_DIRECTORIES: scratch,
			CLAUDE_CONFIG_DIR: config,
			...env,
		},
	});
	expect(r.status).toBe(0);
	return r.stdout;
};

const payload = (extra: object = {}) =>
	JSON.stringify({
		hook_event_name: "SessionStart",
		source: "startup",
		session_id: SID,
		cwd: main,
		...extra,
	});

const contextOf = (stdout: string): string =>
	JSON.parse(stdout).hookSpecificOutput.additionalContext;

describe("in a background job", () => {
	it.each(["startup", "resume", "compact"])(
		"at %s, names the job's tmp/ as not for scratch, the tree's .claude/tmp/ as the place, and the session's own name suffix",
		(source) => {
			const out = JSON.parse(run(payload({ source })));
			expect(out.hookSpecificOutput.hookEventName).toBe("SessionStart");
			const told: string = out.hookSpecificOutput.additionalContext;
			expect(told).toContain(
				`your preamble names ${jobDir}/tmp/, but a write straight into it is refused`,
			);
			expect(told).toContain(`Write scratch to ${main}/.claude/tmp/ instead`);
			expect(told).toContain("before the extension: notes-abcdef12.md.");
			expect(told).toContain("may use a subfolder of that tmp/ (tmp/<name>/)");
		},
	);

	it("from a linked worktree, names that worktree's .claude/tmp/, not the main checkout's", () => {
		const told = contextOf(run(payload({ cwd: linked })));
		expect(told).toContain(`Write scratch to ${linked}/.claude/tmp/ instead`);
		expect(told).not.toContain(`${main}/.claude/tmp/`);
	});

	it("with no session id in the payload, gives the general placeholder", () => {
		const told = contextOf(run(payload({ session_id: undefined })));
		expect(told).toContain(
			"notes-<first eight characters of your session id>.md",
		);
	});

	it("stays within 600 bytes at a 100-character root, placeholder included", () => {
		const deep = path.join(scratch, "r".repeat(97 - scratch.length));
		const root = path.join(deep, "x");
		expect(root).toHaveLength(100);
		fs.mkdirSync(root, { recursive: true });
		gitIn(root, "init", "-q");
		for (const extra of [{}, { session_id: undefined }]) {
			const told = contextOf(run(payload({ cwd: root, ...extra })));
			expect(told).toContain(`${root}/.claude/tmp/`);
			expect(Buffer.byteLength(told)).toBeLessThanOrEqual(600);
		}
	});
});

describe("silent", () => {
	it.each([
		["CLAUDE_JOB_DIR unset (an interactive or print-mode session)", undefined],
		["CLAUDE_JOB_DIR empty", ""],
	])("with %s", (_name, value) => {
		expect(run(payload(), { CLAUDE_JOB_DIR: value })).toBe("");
	});

	it.each([
		["malformed JSON", "{not json", "payload unreadable"],
		["a JSON array", "[]", "payload unreadable"],
	])("on %s, logging it", (_name, stdin, logged) => {
		expect(run(stdin)).toBe("");
		expect(readGuardErrorsLog(config)).toContain(
			`inject-job-scratch-path ${logged}`,
		);
	});

	it("where the job directory cannot be read, logging it", () => {
		const gone = path.join(scratch, "seat", "jobs", "gone");
		expect(run(payload(), { CLAUDE_JOB_DIR: gone })).toBe("");
		expect(readGuardErrorsLog(config)).toContain(
			"inject-job-scratch-path job directory unreadable",
		);
	});

	it("where no tree root resolves, logging it", () => {
		const loose = path.join(scratch, "loose");
		fs.mkdirSync(loose, { recursive: true });
		expect(run(payload({ cwd: loose }), undefined, loose)).toBe("");
		expect(readGuardErrorsLog(config)).toContain(
			"inject-job-scratch-path tree root unresolved",
		);
	});
});
