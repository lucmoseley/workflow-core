// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { failOpenLogPath, readFailOpenLog } from "./guard-log-fixture.ts";
import { SELF_PLUGIN_DIR } from "./lib/core-hooks.js";
import { defineTemplate } from "./lib/git-fixture.ts";
import { readManifestRows } from "./lib/guard-cores.js";
import {
	buildBash,
	config,
	dir,
	ENTRY,
	emission,
	type Payload,
	seenRule,
} from "./lib/guard-dispatch-testkit.ts";
import {
	expectShellHooks,
	readHookLines,
	runNodeGuard,
	spawnGuard,
} from "./lib/pretool-guard-testkit.ts";
import { gitIn, gitTrimmedIn } from "./lib/repo-tree-testkit.ts";
import { readRuleText } from "./lib/rule-text.js";
import { CONTRACT } from "./lib/workflow-core-config.js";

const HOOKS = "self-plugin/hooks/hooks.json" as const;
const LINES = readHookLines(HOOKS, "scripts/guard-dispatch.js");
const cite = (n: number) => `${"mantahostels"}#${n}`;

const citedRepo = defineTemplate((root) => {
	const git = (...args: string[]) => gitIn(root, ...args);
	git("init", "-q", ".");
	git("config", "user.email", "t@t");
	git("config", "user.name", "t");
	fs.writeFileSync(path.join(root, "a.test.ts"), `// ${cite(900)}\n`);
	git("add", "--", ".");
	git("commit", "-qm", "seed");
});

const lineEnvAt = (project: string) => {
	const code = path.join(project, ".guard-code");
	if (!fs.existsSync(`${code}.current`))
		fs.symlinkSync(project, `${code}.current`);
	const pluginRoot = path.join(project, SELF_PLUGIN_DIR);
	fs.mkdirSync(pluginRoot, { recursive: true });
	return { WFC_GUARD_CODE_DIR: code, CLAUDE_PLUGIN_ROOT: pluginRoot };
};

const spawnLine = (
	payload: Payload,
	{
		project = dir,
		env = {},
		stdin,
	}: { project?: string; env?: NodeJS.ProcessEnv; stdin?: string },
) =>
	spawnGuard("/bin/bash", payload, {
		project,
		config,
		cwd: project,
		args: ["-c", LINES[0] ?? ""],
		env: { ...lineEnvAt(project), ...env },
		stdin,
	});

const readRegistered = (event: string) =>
	(
		JSON.parse(fs.readFileSync(path.resolve(__dirname, "..", HOOKS), "utf8"))
			.hooks[event] as {
			matcher: string;
			hooks: { command: string; timeout: number; onFailure?: string }[];
		}[]
	).filter((g) =>
		g.hooks.some((h) => h.command.includes("scripts/guard-dispatch.js")),
	);

describe("the registration", () => {
	it("is one hook line, run on PreToolUse and PostToolUse alike", () => {
		expect(new Set(LINES).size).toBe(1);
	});

	it("is shell form, carrying no `args` key, in the plugin and the self-plugin alike (mantahostels#2059)", () => {
		expectShellHooks("scripts/guard-dispatch.js", () => ({}), 2);
	});

	it("is one PreToolUse entry over its cores' tools, fail-closed at 60 s (#3226)", () => {
		const groups = readRegistered("PreToolUse");
		expect(groups.map((g) => g.matcher)).toEqual([
			"Bash|Write|Edit|NotebookEdit|Skill|Read|Glob|ListAgents|Agent|Task",
		]);
		expect(groups[0]?.hooks.find((h) => h.command === LINES[0])).toMatchObject({
			timeout: 60,
			onFailure: "block",
		});
	});

	it("records every core's tree: the session's, the host root's or both", () => {
		const unrecorded = readManifestRows()
			.filter((r) => !["session", "host", "both"].includes(r.tree ?? ""))
			.map((r) => r.name);
		expect(unrecorded).toEqual([]);
	});

	it("is one PostToolUse entry over its cores' tools, open at 15 s", () => {
		const groups = readRegistered("PostToolUse");
		expect(groups.map((g) => g.matcher)).toEqual([
			"Bash|Read|Write|Edit|NotebookEdit|WebFetch|WebSearch",
		]);
		const entry = groups[0]?.hooks.find((h) => h.command === LINES[0]);
		expect(entry?.timeout).toBe(15);
		expect(entry?.onFailure).toBeUndefined();
	});
});

describe("each exit path", () => {
	it("hands a backgrounded Bash call its rule as context on exit 0, latched under the project", () => {
		const call = buildBash({ command: "ls -la", run_in_background: true });
		expect(emission(call)).toEqual({
			hookEventName: "PreToolUse",
			additionalContext: seenRule("killed-background-job"),
		});
		expect(
			fs.existsSync(
				path.join(
					dir,
					".claude/tmp/markers/.rule-injected-killed-background-job-main-s1",
				),
			),
		).toBe(true);
		expect(emission(call)).toBeNull();
	});

	it("is silent on exit 0, and writes no record, on a call no core speaks to", () => {
		expect(emission(buildBash({ command: "ls" }))).toBeNull();
		expect(fs.existsSync(failOpenLogPath(config, dir))).toBe(false);
	});

	it("refuses as permissionDecision JSON on exit 0 where a rule cannot be read (mantahostels#1762)", () => {
		const empty = fs.mkdtempSync(path.join(dir, "store-"));
		const out = emission(
			buildBash({ command: "ls", run_in_background: true }),
			{
				WFC_RULES_DIR: empty,
			},
		);
		expect(out.permissionDecision).toBe("deny");
		expect(out.permissionDecisionReason).toMatch(/^guard-bg-job: /);
		expect(out.permissionDecisionReason).toContain("killed-background-job");
	});

	describe("over a planted manifest", () => {
		const plantKit = (files: Record<string, string>) => {
			const at = path.join(dir, "planted");
			const lib = path.join(at, "scripts", "lib");
			fs.mkdirSync(lib, { recursive: true });
			const copy = (rel: string, own: string[]) =>
				fs.writeFileSync(
					path.join(at, "scripts", rel),
					fs
						.readFileSync(path.join(__dirname, rel), "utf8")
						.replace(
							/require\("\.\/(lib\/)?([^"]+)"\)/g,
							(whole, _lib: string, f: string) =>
								own.includes(f)
									? whole
									: `require(${JSON.stringify(path.join(__dirname, "lib", f))})`,
						),
				);
			fs.copyFileSync(
				path.join(__dirname, "run-pinned-guards.js"),
				path.join(at, "scripts", "run-pinned-guards.js"),
			);
			copy("guard-dispatch.js", ["guard-dispatch.js"]);
			copy("lib/guard-dispatch.js", ["guard-cores.js", "guard-core-load.js"]);
			copy("lib/guard-core-load.js", ["guard-cores.js"]);
			copy("lib/guard-cores.js", []);
			for (const [name, text] of Object.entries(files))
				fs.writeFileSync(path.join(lib, name), text);
			return at;
		};

		it("refuses through the shim where the kit crashes on a malformed manifest", () => {
			const at = plantKit({ "guard-cores.json": "{ not json" });
			const r = spawnLine(buildBash({ command: "ls" }), { project: at });
			expect(r.status).toBe(2);
			expect(r.stdout).toBe("");
			expect(r.stderr).toMatch(/^Guard code failed .*JSON/);
		});

		it("refuses through the shim where an open row names no file: the manifest's fault, not a core's (#4125)", () => {
			const at = plantKit({
				"guard-cores.json": JSON.stringify({
					PreToolUse: [
						{
							name: "ghost-core",
							core: "ghost.js",
							tools: "Bash",
							failure: "open",
						},
					],
				}),
			});
			const r = spawnLine(buildBash({ command: "ls" }), { project: at });
			expect(r.status).toBe(2);
			expect(r.stdout).toBe("");
			expect(r.stderr).toMatch(/^Guard code failed .*ghost\.js/);
		});

		it.each([
			["open", ""],
			["closed", "deny"],
		] as const)(
			"exits 0 past a %s core's load fault, the next core still deciding (#4125)",
			(failure, permission) => {
				const buildRow = (name: string, core: string, over = {}) => ({
					name,
					core,
					tools: "Bash",
					failure: "open",
					...over,
				});
				const at = plantKit({
					"guard-cores.json": JSON.stringify({
						PreToolUse: [
							buildRow("broken-core", "broken.js", { failure }),
							buildRow("next-core", "next.js"),
						],
					}),
					"broken.js": 'throw new Error("load broke");',
					"next.js": `module.exports = { field: "command", noun: "command",
						decide: () => { throw new Error("next ran"); } };`,
				});
				const r = runNodeGuard(
					path.join(at, "scripts", "guard-dispatch.js"),
					buildBash({ command: "ls" }),
					{ project: at, config, cwd: at },
				);
				expect(r.status).toBe(0);
				const log = readFailOpenLog(config, at);
				expect(log).toContain("broken-core");
				expect(log).toContain(
					"scripts/lib/broken.js failed to load — fix that module: load broke",
				);
				expect(log).toContain("next ran");
				if (!permission) {
					expect(r.stdout).toBe("");
					return;
				}
				const out = JSON.parse(r.stdout).hookSpecificOutput;
				expect(out.permissionDecision).toBe(permission);
				expect(out.permissionDecisionReason).toContain(
					"broken-core could not judge this call",
				);
				expect(out.permissionDecisionReason).toContain("fix that module");
			},
		);

		it("runs a passing core's steps, logging one that throws and running the next (#8280)", () => {
			const at = plantKit({
				"guard-cores.json": JSON.stringify({
					PreToolUse: [
						{
							name: "steps-core",
							core: "steps.js",
							tools: "Bash",
							failure: "open",
						},
					],
				}),
				"steps.js": `module.exports = { field: "command", noun: "command",
					decide: () => ({ passSteps: [
						() => { throw new Error("step broke"); },
						() => require("node:fs").writeFileSync("stepped", ""),
					] }) };`,
			});
			const r = runNodeGuard(
				path.join(at, "scripts", "guard-dispatch.js"),
				buildBash({ command: "ls" }),
				{ project: at, config, cwd: at },
			);
			expect([r.status, r.stdout]).toEqual([0, ""]);
			expect(fs.existsSync(path.join(at, "stepped"))).toBe(true);
			const log = readFailOpenLog(config, at);
			expect(log).toContain("steps-core");
			expect(log).toContain("step broke");
		});
	});
});

describe("each input channel", () => {
	const fed = (stdin: string) =>
		runNodeGuard(ENTRY, {}, { project: dir, config, cwd: dir, stdin });

	it("allows an empty stdin unrecorded", () => {
		const r = fed("");
		expect([r.status, r.stdout]).toEqual([0, ""]);
		expect(fs.existsSync(failOpenLogPath(config, dir))).toBe(false);
	});

	it("allows a payload that is not JSON, logged in the dispatcher's own name (#4134)", () => {
		const r = fed("{not json");
		expect([r.status, r.stdout]).toEqual([0, ""]);
		const log = readFailOpenLog(config, dir);
		expect(log).toMatch(/payload did not parse as JSON/);
		const [when, where, ...rest] = (log.trim().split("\n")[0] ?? "").split(
			"\t",
		);
		expect(rest).toHaveLength(1);
		expect(Number.isNaN(Date.parse(when ?? ""))).toBe(false);
		expect(where).toMatch(/guard-dispatch\.js/);
	});

	it("allows a JSON payload that is not an object, logged", () => {
		const r = fed("[]");
		expect([r.status, r.stdout]).toEqual([0, ""]);
		expect(readFailOpenLog(config, dir)).toMatch(
			/payload is not a JSON object/,
		);
	});

	it("refuses through the shim where stdin will not read, logged (#4132)", () => {
		const fd = fs.openSync(dir, "r");
		try {
			const r = spawnSync("/bin/bash", ["-c", LINES[0] ?? ""], {
				cwd: dir,
				encoding: "utf8",
				stdio: [fd, "pipe", "pipe"],
				env: {
					...process.env,
					CLAUDE_PROJECT_DIR: dir,
					CLAUDE_CONFIG_DIR: config,
					...lineEnvAt(dir),
				},
			});
			expect(r.status).toBe(2);
			expect(r.stderr).toMatch(/^Guard code failed .*EISDIR/);
			expect(r.stdout).toBe("");
			expect(readFailOpenLog(config, dir)).toMatch(
				/stdin unreadable: .*EISDIR.* — the entry exits non-zero/,
			);
		} finally {
			fs.closeSync(fd);
		}
	});

	it("fails open, exit 0 and silent, where node is not on PATH", () => {
		const r = spawnLine(buildBash({ command: "ls", run_in_background: true }), {
			env: { PATH: "/nonexistent" },
		});
		expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
	});
});

describe("the real adapters, crossed once", () => {
	it("joins a test write's rules and a citation's notice, read through git and the file on disk", () => {
		const repo = citedRepo.instantiate(path.join(dir, "repo"));
		fs.symlinkSync(path.resolve(__dirname), path.join(repo, "scripts"));
		const link = path.join(dir, "link");
		fs.symlinkSync(repo, link);
		const out = emission(
			{
				session_id: "s1",
				hook_event_name: "PreToolUse",
				tool_name: "Write",
				tool_input: {
					file_path: `${link}/a.test.ts`,
					content: `// ${cite(900)}\n// ${cite(2015)}\n`,
				},
			},
			{ WFC_CITATION_BASELINE: gitTrimmedIn(repo, "rev-parse", "HEAD") },
			{ project: link },
		);
		expect(out.additionalContext).toBe(
			[
				seenRule("test-run-cost", link),
				seenRule("test-time-seam", link),
				seenRule("test-reads-visible", link),
				`a.test.ts adds ${cite(2015)} (write #2015) — the inherited tracker never used that number, so the citation means this repo's own issue.`,
				seenRule("citation-tracker", link),
			].join("\n\n"),
		);
	});
});

describe("the host's disabled list, read off its config (#2786)", () => {
	const listing = (disabled: string[]) => {
		fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(dir, ".claude", "workflow-core.json"),
			JSON.stringify({ contract: CONTRACT, disabled }),
		);
	};
	const call = (session: string) =>
		buildBash(
			{ command: "gh issue close 1 --comment x", run_in_background: true },
			session,
		);

	it("silences a core it lists by name, and only that one", () => {
		listing(["guard-bg-job"]);
		const said = emission(call("s1")).additionalContext;
		expect(said).not.toContain(readRuleText("killed-background-job"));
		expect(said).toContain(readRuleText("close-outstanding-line"));
	});

	it("silences nothing for a file name that is no core's row name", () => {
		listing(["guard-bg-job.sh"]);
		expect(emission(call("s2")).additionalContext).toContain(
			seenRule("killed-background-job"),
		);
	});
});
