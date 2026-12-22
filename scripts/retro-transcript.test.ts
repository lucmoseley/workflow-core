// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { keptSpawn } from "./lib/kept-spawn.js";
import { API_PROMPT, IDLE_PROMPT, scriptPrompt } from "./lib/loop-prompts.js";
import { noop } from "./lib/noop.js";
import {
	buildAssistant,
	buildUser,
	logs,
	readTranscript,
	repo,
	run,
	SCRIPT,
	SID,
	sessionLog,
	T,
	toolResult,
	toolUse,
	writeLog,
} from "./lib/retro-transcript-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { buildBashCall } from "./lib/transcript-testkit.ts";

const buildAttachment = (payload: Record<string, unknown>) => ({
	type: "attachment",
	timestamp: T,
	attachment: payload,
});

const buildSystem = (subtype: string, extra: Record<string, unknown>) => ({
	type: "system",
	subtype,
	timestamp: T,
	...extra,
});

const KEPT = [
	buildUser("please fix the guard", { origin: { kind: "human" } }),
	buildAssistant([
		{ type: "thinking", thinking: "DROPPED-THINKING" },
		{ type: "text", text: "Reading the guard." },
	]),
	buildBashCall("npm run lint", "t1", { timestamp: T }),
	toolResult("lint clean"),
	toolResult([{ type: "text", text: "boom: no such file" }], true),
	buildAttachment({
		type: "hook_blocking_error",
		hookName: "PreToolUse:Bash",
		blockingError: { blockingError: "guard refused the push" },
	}),
	buildAttachment({
		type: "hook_additional_context",
		hookName: "PreToolUse:Write",
		content: ["claim the file first"],
	}),
	buildUser("Stop hook feedback:\nanswer the question", { isMeta: true }),
	buildSystem("stop_hook_summary", {
		hookErrors: ["refused a bare marker"],
		preventedContinuation: false,
	}),
	buildSystem("compact_boundary", { compactMetadata: { trigger: "auto" } }),
	buildAssistant([{ type: "text", text: "API Error: stream stalled" }], {
		isApiErrorMessage: true,
		error: "server_error",
	}),
	buildSystem("api_error", { error: { formatted: "No response from API" } }),
	buildAttachment({
		type: "queued_command",
		commandMode: "prompt",
		prompt: "short beard only",
		origin: { kind: "human" },
	}),
];

const DROPPED = [
	buildUser("DROPPED-SUMMARY of the compacted turns", {
		isCompactSummary: true,
	}),
	buildUser("<task-notification>DROPPED-NOTIFICATION</task-notification>", {
		origin: { kind: "task-notification" },
	}),
	buildUser("DROPPED-PEER message", { isMeta: true, origin: { kind: "peer" } }),
	buildUser([{ type: "text", text: "DROPPED-SKILL body" }], { isMeta: true }),
	buildAttachment({ type: "hook_success", content: "DROPPED-HOOK-SUCCESS" }),
	buildAttachment({
		type: "queued_command",
		commandMode: "prompt",
		prompt: "DROPPED-PEER queued",
		origin: { kind: "peer" },
	}),
	buildAttachment({
		type: "queued_command",
		commandMode: "task-notification",
		prompt: "DROPPED-QUEUED-NOTIFICATION",
	}),
	buildAttachment({
		type: "total_tokens_reminder",
		content: "DROPPED-REMINDER",
	}),
	buildSystem("stop_hook_summary", {
		hookErrors: [],
		stopReason: "DROPPED-QUIET",
	}),
	buildSystem("turn_duration", { durationMs: 1 }),
	{ type: "custom-title", customTitle: "DROPPED-TITLE" },
	{ ...buildUser("DROPPED-SIDECHAIN inline"), isSidechain: true },
];

describe("reduction", () => {
	it("keeps every kept kind, each opening with its source line number", () => {
		const log = sessionLog([...KEPT, ...DROPPED]);
		const r = run([log]);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(readTranscript(r.stdout)).toEqual([
			"L1 09:00:00 FOUNDER: please fix the guard",
			"L2 09:00:00 ASSISTANT: Reading the guard.",
			"L3 09:00:00 TOOL Bash: npm run lint",
			"L4 09:00:00 RESULT: lint clean",
			"L5 09:00:00 RESULT ERROR: boom: no such file",
			"L6 09:00:00 HOOK BLOCK PreToolUse:Bash: guard refused the push",
			"L7 09:00:00 HOOK PreToolUse:Write: claim the file first",
			"L8 09:00:00 HOOK Stop: Stop hook feedback: | answer the question",
			"L9 09:00:00 HOOK Stop summary: refused a bare marker",
			'L10 09:00:00 ===== COMPACTION: {"trigger":"auto"}',
			"L11 09:00:00 API-ERROR server_error: API Error: stream stalled",
			"L12 09:00:00 API-ERROR: No response from API",
			"L13 09:00:00 FOUNDER queued: short beard only",
		]);
	});

	it("drops every dropped kind", () => {
		const log = sessionLog([
			...DROPPED,
			buildUser("only me", { origin: { kind: "human" } }),
		]);
		const r = run([log]);
		expect(r.status).toBe(0);
		const out = readTranscript(r.stdout).join("\n");
		expect(out).not.toMatch(/DROPPED/);
		expect(out).toBe(`L${DROPPED.length + 1} 09:00:00 FOUNDER: only me`);
	});

	it("labels a refill-loop resume prompt LOOP, never FOUNDER, though its origin is human (#3381)", () => {
		const log = sessionLog([
			buildUser(API_PROMPT, { origin: { kind: "human" } }),
			buildAttachment({
				type: "queued_command",
				commandMode: "prompt",
				prompt: IDLE_PROMPT,
				origin: { kind: "human" },
			}),
		]);
		const r = run([log]);
		expect(r.status).toBe(0);
		const out = readTranscript(r.stdout);
		expect(out).toEqual([
			`L1 09:00:00 LOOP: ${API_PROMPT}`,
			`L2 09:00:00 LOOP queued: ${IDLE_PROMPT}`,
		]);
	});

	it("labels a script's typed prompt SCRIPT, never FOUNDER, though its origin is human (#4844)", () => {
		const typed = scriptPrompt("carry on");
		const log = sessionLog([
			buildUser(typed, { origin: { kind: "human" } }),
			buildAttachment({
				type: "queued_command",
				commandMode: "prompt",
				prompt: typed,
				origin: { kind: "human" },
			}),
		]);
		const r = run([log]);
		expect(r.status).toBe(0);
		expect(readTranscript(r.stdout)).toEqual([
			`L1 09:00:00 SCRIPT: ${typed}`,
			`L2 09:00:00 SCRIPT queued: ${typed}`,
		]);
	});

	it("cuts a long tool result to 300 characters and marks the cut", () => {
		const log = sessionLog([toolResult(`${"a".repeat(300)}TAIL`)]);
		const r = run([log]);
		expect(r.status).toBe(0);
		const [line] = readTranscript(r.stdout);
		expect(line).toBe(`L1 09:00:00 RESULT: ${"a".repeat(300)}…`);
	});

	it("skips an unparseable line, counts it, and keeps numbering by the file", () => {
		const log = sessionLog(['{"type":"user", half-writ', KEPT[0]]);
		const r = run([log]);
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/1 unparseable log lines skipped/);
		expect(readTranscript(r.stdout)).toEqual([
			"L2 09:00:00 FOUNDER: please fix the guard",
		]);
	});

	it("counts a record a crash zeroed apart from an unparseable line, keeping the record after the zeros (#5775)", () => {
		const log = sessionLog([`\0\0\0${JSON.stringify(KEPT[0])}`, "\0\0\0\0"]);
		const r = run([log]);
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/2 log records zeroed by a crash/);
		expect(r.stdout).not.toMatch(/unparseable/);
		expect(readTranscript(r.stdout)).toEqual([
			"L1 09:00:00 FOUNDER: please fix the guard",
		]);
	});
});

describe("subagent folding", () => {
	it("exits 1 on a dangling subagent log, leaving a prior --out as it was (#4047)", () => {
		const log = sessionLog([buildUser("go", { origin: { kind: "human" } })]);
		const dir = path.join(logs, SID, "subagents");
		fs.mkdirSync(dir, { recursive: true });
		const dangling = path.join(dir, "agent-a.jsonl");
		fs.symlinkSync(path.join(repo, "gone.jsonl"), dangling);
		const out = path.join(repo, ".claude/tmp/prior.txt");
		fs.mkdirSync(path.dirname(out), { recursive: true });
		fs.writeFileSync(out, "prior\n");
		const r = run([log, "--out", out]);
		expect(r.status).toBe(1);
		expect(r.stderr).toBe(
			`retro-transcript: cannot read ${dangling} (ENOENT). ${out} is as it was. Repair or remove that log, then rerun.\n`,
		);
		expect(fs.readFileSync(out, "utf8")).toBe("prior\n");
		expect(fs.readdirSync(path.dirname(out))).toEqual(["prior.txt"]);
	});

	const subDir = (sid: string) => path.join(logs, sid, "subagents");
	const writeSub = (
		agent: string,
		meta: Record<string, unknown> | null,
		records: unknown[],
	) => {
		fs.mkdirSync(subDir(SID), { recursive: true });
		writeLog(path.join(subDir(SID), `agent-${agent}.jsonl`), records);
		if (meta)
			fs.writeFileSync(
				path.join(subDir(SID), `agent-${agent}.meta.json`),
				JSON.stringify(meta),
			);
	};
	const buildSub = (r: Record<string, unknown>) => ({
		...r,
		isSidechain: true,
	});

	it("folds a subagent under its dispatching call, labelled by its description", () => {
		const log = sessionLog([
			buildUser("review it", { origin: { kind: "human" } }),
			toolUse("toolu_A", "Agent", {
				description: "Review the diff",
				subagent_type: "code-reviewer",
				prompt: "Read the diff",
			}),
			toolResult("review done"),
		]);
		writeSub(
			"abc123",
			{ description: "Review the diff", toolUseId: "toolu_A" },
			[
				buildSub(buildUser("Read the diff")),
				buildSub(toolUse("x", "Read", { file_path: "/repo/a.js" })),
				buildSub(toolResult("ENOENT", true)),
			],
		);
		const r = run([log]);
		expect(r.status).toBe(0);
		expect(readTranscript(r.stdout)).toEqual([
			"L1 09:00:00 FOUNDER: review it",
			"L2 09:00:00 TOOL Agent: Review the diff / code-reviewer / Read the diff",
			'  L2 ┌ subagent abc123 "Review the diff" (agent-abc123.jsonl)',
			"  [abc123] L1 09:00:00 PROMPT: Read the diff",
			"  [abc123] L2 09:00:00 TOOL Read: /repo/a.js",
			"  [abc123] L3 09:00:00 RESULT ERROR: ENOENT",
			"  L2 └ end subagent abc123",
			"L3 09:00:00 RESULT: review done",
		]);
	});

	it("appends a subagent whose dispatching call is in no log, saying so", () => {
		const log = sessionLog([buildUser("hi", { origin: { kind: "human" } })]);
		writeSub("lost1", null, [buildSub(buildUser("orphan prompt"))]);
		const r = run([log]);
		expect(r.status).toBe(0);
		expect(readTranscript(r.stdout)).toEqual([
			"L1 09:00:00 FOUNDER: hi",
			'L1 ┌ subagent lost1 "(no .meta.json description)" (agent-lost1.jsonl) — its dispatching call is in no log read here',
			"[lost1] L1 09:00:00 PROMPT: orphan prompt",
			"L1 └ end subagent lost1",
		]);
	});
});

describe("output path", () => {
	const log = () => {
		const file = path.join(logs, `${SID}.jsonl`);
		writeLog(file, [KEPT[0]]);
		return file;
	};

	it("writes under .claude/tmp/retro-transcripts/ by default", () => {
		const r = run([log()]);
		expect(r.status).toBe(0);
		const out = path.join(repo, ".claude/tmp/retro-transcripts", `${SID}.txt`);
		expect(r.stdout).toBe(`${out}\n1 lines\n`);
		expect(fs.existsSync(out)).toBe(true);
	});

	it("takes an --out under .claude/tmp/", () => {
		const out = path.join(repo, ".claude/tmp/run-1/s1.txt");
		const r = run([log(), "--out", out]);
		expect(r.status).toBe(0);
		expect(fs.readFileSync(out, "utf8")).toMatch(/^L1 /);
	});

	it("refuses an --out outside .claude/tmp/, naming it and the way out, and creates nothing", () => {
		const out = path.join(repo, "docs/new/transcript.txt");
		const r = run([log(), "--out", out]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`refused: ${out} is outside`);
		expect(r.stderr).toContain("or omit --out");
		expect(fs.existsSync(path.join(repo, "docs"))).toBe(false);
	});

	it("refuses a symlink out of .claude/tmp/, offering to omit --out", () => {
		fs.mkdirSync(path.join(repo, ".claude/tmp"), { recursive: true });
		fs.mkdirSync(path.join(repo, "docs"));
		fs.symlinkSync(path.join(repo, "docs"), path.join(repo, ".claude/tmp/out"));
		const r = run([log(), "--out", path.join(repo, ".claude/tmp/out/t.txt")]);
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/is outside/);
		expect(r.stderr).toContain("or omit --out");
	});

	it("refuses when git cannot say whether the path is tracked, offering to omit --out", () => {
		fs.rmSync(path.join(repo, ".git"), { recursive: true });
		const r = run([log()]);
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/refused: git cannot say whether .* is tracked/);
		expect(r.stderr).toContain("or omit --out");
	});

	it("refuses a tracked path even under .claude/tmp/, naming it and leaving it as it was", () => {
		const out = path.join(repo, ".claude/tmp/kept.txt");
		fs.mkdirSync(path.dirname(out), { recursive: true });
		fs.writeFileSync(out, "tracked\n");
		execFileSync("git", ["add", "-f", out], { cwd: repo });
		const r = run([log(), "--out", out]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`refused: ${out} is a tracked file`);
		expect(fs.readFileSync(out, "utf8")).toBe("tracked\n");
	});

	it("refuses a dangling symlink whose target is outside .claude/tmp/, creating nothing (#4047)", () => {
		fs.mkdirSync(path.join(repo, ".claude/tmp"), { recursive: true });
		const leak = path.join(repo, "src/leak.txt");
		fs.mkdirSync(path.dirname(leak));
		const link = path.join(repo, ".claude/tmp/l.txt");
		fs.symlinkSync(leak, link);
		const r = run([log(), "--out", link]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`refused: ${link} is outside`);
		expect(fs.existsSync(leak)).toBe(false);
	});

	it("writes through a dangling symlink whose target is under .claude/tmp/", () => {
		const target = path.join(repo, ".claude/tmp/real.txt");
		fs.mkdirSync(path.dirname(target), { recursive: true });
		const link = path.join(repo, ".claude/tmp/l.txt");
		fs.symlinkSync("real.txt", link);
		const r = run([log(), "--out", link]);
		expect(r.status).toBe(0);
		expect(fs.readFileSync(target, "utf8")).toMatch(/^L1 /);
	});

	it("resolves a dangling link's relative target from its directory's real path", () => {
		fs.mkdirSync(path.join(repo, ".claude/tmp"), { recursive: true });
		const outside = path.join(repo, "outside/a/b");
		fs.mkdirSync(outside, { recursive: true });
		fs.symlinkSync(outside, path.join(repo, ".claude/tmp/sub"));
		fs.symlinkSync("../x.txt", path.join(outside, "l.txt"));
		const link = path.join(repo, ".claude/tmp/sub/l.txt");
		const r = run([log(), "--out", link]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`refused: ${link} is outside`);
		expect(fs.existsSync(path.join(repo, ".claude/tmp/x.txt"))).toBe(false);
		expect(fs.existsSync(path.join(repo, "outside/a/x.txt"))).toBe(false);
	});

	it("keeps a replaced --out's permission bits", () => {
		const out = path.join(repo, ".claude/tmp/private.txt");
		fs.mkdirSync(path.dirname(out), { recursive: true });
		fs.writeFileSync(out, "prior\n", { mode: 0o600 });
		fs.chmodSync(out, 0o600);
		const r = run([log(), "--out", out]);
		expect(r.status).toBe(0);
		expect(fs.statSync(out).mode & 0o777).toBe(0o600);
	});

	it("refuses a symlink loop as --out, naming it", () => {
		fs.mkdirSync(path.join(repo, ".claude/tmp"), { recursive: true });
		const link = path.join(repo, ".claude/tmp/loop.txt");
		fs.symlinkSync("loop.txt", link);
		const r = run([log(), "--out", link]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`refused: ${link} is a symlink loop`);
	});

	it("exits 1 naming a log it cannot read", () => {
		const missing = path.join(logs, "nope.jsonl");
		const r = run([missing]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(`cannot read ${missing}`);
		expect(r.stderr).toContain("Pass a session's <id>.jsonl");
	});

	it("exits 1 on a directory given as the log, naming it and writing no transcript", () => {
		const r = run([logs]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(`cannot read ${logs} as a log file`);
		expect(
			fs.existsSync(path.join(repo, ".claude/tmp/retro-transcripts/logs.txt")),
		).toBe(false);
	});
});

describe("output path from a linked worktree (#5424)", () => {
	let tree: string;

	beforeEach(() => {
		const git = (...args: string[]) =>
			execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
		git(
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@t",
			"commit",
			"-q",
			"--allow-empty",
			"-m",
			"base",
		);
		tree = path.join(repo, "wt");
		git("worktree", "add", "-q", "--detach", tree);
	});

	const log = () => sessionLog([KEPT[0]]);
	const scratch = () => `${path.join(tree, ".claude/tmp")}${path.sep}`;
	const envs = [
		["no CLAUDE_PROJECT_DIR", noop],
		["CLAUDE_PROJECT_DIR naming the worktree", () => tree],
		["CLAUDE_PROJECT_DIR naming the main checkout", () => repo],
	] as const;

	const fromTree = (args: string[], projectDir?: string) => {
		const env: NodeJS.ProcessEnv = {
			...process.env,
			WFC_SECRETS_FILE: path.join(repo, "secrets.env"),
		};
		delete env.CLAUDE_PROJECT_DIR;
		if (projectDir) env.CLAUDE_PROJECT_DIR = projectDir;
		return runInProcess(SCRIPT, args, { cwd: tree, env });
	};

	it.each(envs)(
		"takes an --out under the worktree's .claude/tmp/ with %s",
		(_, dir) => {
			const out = path.join(tree, ".claude/tmp/retro-sweep/x.txt");
			const r = fromTree([log(), "--out", out], dir());
			expect(r.status).toBe(0);
			expect(fs.readFileSync(out, "utf8")).toMatch(/^L1 /);
		},
	);

	it("writes its default output under the worktree's .claude/tmp/", () => {
		const r = fromTree([log()]);
		expect(r.status).toBe(0);
		const out = path.join(tree, ".claude/tmp/retro-transcripts", `${SID}.txt`);
		expect(r.stdout).toBe(`${out}\n1 lines\n`);
	});

	it.each(envs)(
		"refuses an --out under the main checkout's .claude/tmp/, naming the worktree's, with %s",
		(_, dir) => {
			const out = path.join(repo, ".claude/tmp/x.txt");
			const r = fromTree([log(), "--out", out], dir());
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(`refused: ${out} is outside ${scratch()}`);
			expect(r.stderr).toContain(`Write under ${scratch()}, or omit --out.`);
			expect(fs.existsSync(out)).toBe(false);
		},
	);

	it("refuses a tracked file under the worktree's .claude/tmp/", () => {
		const out = path.join(tree, ".claude/tmp/kept.txt");
		fs.mkdirSync(path.dirname(out), { recursive: true });
		fs.writeFileSync(out, "tracked\n");
		execFileSync("git", ["-C", tree, "add", "-f", out]);
		const r = fromTree([log(), "--out", out]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`refused: ${out} is a tracked file`);
		expect(r.stderr).toContain(`Write under ${scratch()}, or omit --out.`);
		expect(fs.readFileSync(out, "utf8")).toBe("tracked\n");
	});

	it("refuses a symlink out of the worktree's .claude/tmp/", () => {
		fs.mkdirSync(path.join(tree, ".claude/tmp"), { recursive: true });
		fs.mkdirSync(path.join(tree, "docs"));
		fs.symlinkSync(path.join(tree, "docs"), path.join(tree, ".claude/tmp/out"));
		const out = path.join(tree, ".claude/tmp/out/t.txt");
		const r = fromTree([log(), "--out", out]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`refused: ${out} is outside ${scratch()}`);
		expect(r.stderr).toContain(`Write under ${scratch()}, or omit --out.`);
		expect(fs.existsSync(path.join(tree, "docs/t.txt"))).toBe(false);
	});
});

describe("memory bound", () => {
	// Linux keeps ru_maxrss across execve: https://man7.org/linux/man-pages/man2/getrusage.2.html
	const peakKb = (args: string[]) => {
		const preload = path.join(repo, "peak.js");
		const record = path.join(repo, "peak.txt");
		fs.writeFileSync(
			preload,
			`process.on("exit", () => { const fs = require("fs"); fs.writeFileSync(${JSON.stringify(record)}, /VmHWM:\\s+(\\d+)/.exec(fs.readFileSync("/proc/self/status", "utf8"))[1]); });`,
		);
		const env: NodeJS.ProcessEnv = {
			...process.env,
			CLAUDE_PROJECT_DIR: repo,
			WFC_SECRETS_FILE: path.join(repo, "secrets.env"),
		};
		delete env.NODE_OPTIONS;
		const r = keptSpawn("boundary").spawnSync(
			process.execPath,
			[
				// #3661 measured 13.7 MB peak heap compiling lib/token-shapes.js's patterns
				"--max-old-space-size=24",
				"--max-semi-space-size=1",
				"--require",
				preload,
				...args,
			],
			{ cwd: repo, env, encoding: "utf8" },
		);
		expect(r.status, r.stderr).toBe(0);
		return Number(fs.readFileSync(record, "utf8"));
	};

	it("reduces a 64 MB log within 32 MB above a tiny log's peak, where a whole read cannot", () => {
		const big = path.join(logs, "big.jsonl");
		const fd = fs.openSync(big, "w");
		const line = `${JSON.stringify(toolResult("x".repeat(16_000)))}\n`;
		for (let i = 0; i < 64e6 / line.length; i++) fs.writeSync(fd, line);
		fs.closeSync(fd);
		const small = path.join(logs, "small.jsonl");
		writeLog(small, [toolResult("x".repeat(16_000))]);

		const bound = 32_000;
		const floor = peakKb([SCRIPT, small]);
		expect(peakKb([SCRIPT, big]) - floor).toBeLessThan(bound);
		const whole = `require("fs").readFileSync(${JSON.stringify(big)}, "utf8").split("\\n").length`;
		expect(peakKb(["-e", whole]) - floor).toBeGreaterThan(bound);
	});
});
