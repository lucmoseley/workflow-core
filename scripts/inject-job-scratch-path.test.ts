// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineTemplate, trioTemplate } from "./lib/git-fixture.ts";
import { buildToolCall, runCore } from "./lib/guard-core-testkit.ts";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";

const HOOK = path.join(__dirname, "inject-job-scratch-path.mts");
const SID = "abcdef12-3456-7890-abcd-ef1234567890";
// guess, #6217: the spec's notice ceiling, untraced
const CEILING_BYTES = 600;
// guess, #6217: the root length the spec measures that ceiling at
const ROOT_CHARS = 100;

const template = defineTemplate(trioTemplate());

let tmp: string;
let main: string;
let linked: string;
let jobDir: string;
let config: string;

beforeEach(() => {
	tmp = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "job-scratch-path-")),
	);
	template.instantiate(path.join(tmp, "trio"));
	main = path.join(tmp, "trio", "shared");
	linked = path.join(tmp, "trio", "wt");
	jobDir = path.join(tmp, "seat", "jobs", "5565a780");
	config = path.join(tmp, "config");
	fs.mkdirSync(path.join(jobDir, "tmp"), { recursive: true });
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const run = (
	stdin: string,
	env: Record<string, string | undefined> = { CLAUDE_JOB_DIR: jobDir },
	cwd = tmp,
) => {
	const r = keptSpawn("boundary").spawnSync(process.execPath, [HOOK], {
		input: stdin,
		encoding: "utf8",
		cwd,
		env: {
			...process.env,
			CLAUDE_JOB_DIR: undefined,
			CLAUDE_PROJECT_DIR: undefined,
			WFC_REPO_ROOT: undefined,
			GIT_CEILING_DIRECTORIES: tmp,
			CLAUDE_CONFIG_DIR: config,
			...env,
		},
	});
	expect(r.stderr).toBe("");
	expect(r.status).toBe(0);
	return r.stdout;
};

const buildPayload = (extra: object = {}) =>
	JSON.stringify({
		hook_event_name: "SessionStart",
		source: "startup",
		session_id: SID,
		cwd: main,
		...extra,
	});

const parseContext = (stdout: string): string =>
	JSON.parse(stdout).hookSpecificOutput.additionalContext;

describe("in a background job", () => {
	it.each(["startup", "resume", "compact"])(
		"at %s, names the job's tmp/ as not for scratch, the tree's .claude/tmp/ as the place, and the session's own name suffix",
		(source) => {
			const out = JSON.parse(run(buildPayload({ source })));
			expect(out.hookSpecificOutput.hookEventName).toBe("SessionStart");
			const told: string = out.hookSpecificOutput.additionalContext;
			expect(told).toContain(
				`your preamble names ${jobDir}/tmp/, but a write straight into it is refused`,
			);
			expect(told).toContain(`Write scratch to ${main}/.claude/tmp/ instead`);
			expect(told).toContain(
				`ending in "-" and the session id's first 8 characters before the extension: notes-abcdef12.md.`,
			);
			expect(told).toContain("may use a subfolder of that tmp/ (tmp/<name>/)");
		},
	);

	it("from a linked worktree, names that worktree's .claude/tmp/, not the main checkout's", () => {
		const told = parseContext(run(buildPayload({ cwd: linked })));
		expect(told).toContain(`Write scratch to ${linked}/.claude/tmp/ instead`);
		expect(told).not.toContain(`${main}/.claude/tmp/`);
	});

	it("names the job folder as the preamble spells it, not a resolved form", () => {
		const spelled = `${tmp}/seat/../seat/jobs/5565a780/`;
		const told = parseContext(run(buildPayload(), { CLAUDE_JOB_DIR: spelled }));
		expect(told).toContain(
			`your preamble names ${tmp}/seat/../seat/jobs/5565a780/tmp/,`,
		);
	});

	it("after a compaction inside a subagent, gives a name the scratch guard accepts, where it refuses the session's (#8490)", () => {
		const agent = { agent_id: "a1", agent_type: "general-purpose" };
		const told = parseContext(
			run(buildPayload({ source: "compact", ...agent })),
		);
		const [, name = ""] = /before the extension: (\S+\.md)\./.exec(told) ?? [];
		const writeOver = (base: string) => {
			const file = path.join(main, ".claude", "tmp", base);
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(file, "x");
			return runCore(
				"guard-scratch-overwrite",
				buildToolCall(
					"Write",
					{ file_path: file, content: "y" },
					{ session_id: SID, cwd: main, ...agent },
				),
				{ root: main },
			).output;
		};
		expect(name).toMatch(/^notes-abcdef12-/);
		expect(writeOver(name)).toBeNull();
		expect(writeOver("notes-abcdef12.md")?.permissionDecision).toBe("deny");
	});

	it("with no session id in the payload, gives the general placeholder", () => {
		const told = parseContext(run(buildPayload({ session_id: undefined })));
		expect(told).toContain("notes-<first 8 characters of your session id>.md");
	});

	it(`stays within ${CEILING_BYTES} bytes at a ${ROOT_CHARS}-character root, placeholder and subagent stem included`, () => {
		const pad = ROOT_CHARS - `${tmp}//shared`.length;
		const dest = path.join(tmp, "r".repeat(pad));
		template.instantiate(dest);
		const root = path.join(dest, "shared");
		expect(root).toHaveLength(ROOT_CHARS);
		for (const extra of [{}, { session_id: undefined }, { agent_id: "a1" }]) {
			const told = parseContext(run(buildPayload({ cwd: root, ...extra })));
			expect(told).toContain(`${root}/.claude/tmp/`);
			expect(Buffer.byteLength(told)).toBeLessThanOrEqual(CEILING_BYTES);
		}
	});
});

describe("silent", () => {
	it("with CLAUDE_JOB_DIR unset (an interactive or print-mode session)", () => {
		expect(run(buildPayload(), {})).toBe("");
	});

	it("with CLAUDE_JOB_DIR empty", () => {
		expect(run(buildPayload(), { CLAUDE_JOB_DIR: "" })).toBe("");
	});

	it.each([
		["malformed JSON", "{not json"],
		["a JSON array", "[]"],
	])("on %s, logging it", (_name, stdin) => {
		expect(run(stdin)).toBe("");
		expect(readGuardErrorsLog(config)).toContain(
			"inject-job-scratch-path payload unreadable",
		);
	});

	it("where the job directory cannot be read, logging it", () => {
		const gone = path.join(tmp, "seat", "jobs", "gone");
		expect(run(buildPayload(), { CLAUDE_JOB_DIR: gone })).toBe("");
		expect(readGuardErrorsLog(config)).toContain(
			"inject-job-scratch-path job directory unreadable",
		);
	});

	it("where no tree root resolves, logging it", () => {
		const loose = path.join(tmp, "loose");
		fs.mkdirSync(loose);
		expect(run(buildPayload({ cwd: loose }), undefined, loose)).toBe("");
		expect(readGuardErrorsLog(config)).toContain(
			"inject-job-scratch-path tree root unresolved",
		);
	});
});
