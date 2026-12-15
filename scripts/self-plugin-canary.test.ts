// @vitest-environment node

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFailOpenLog } from "./guard-log-fixture.ts";
import { sweepMarkers } from "./lib/arbiter-testkit.ts";
import { AS_ROOT } from "./lib/as-root-testkit.ts";
import { defineTemplate, initGitRepo } from "./lib/git-fixture.ts";
import { shellQuote } from "./lib/sh-quote.mts";

const CANARY = path.resolve(__dirname, "self-plugin-canary.sh");
const WRITER = path.resolve(__dirname, "write-self-plugin-marker.sh");
const ROOT = path.resolve(__dirname, "..");
const SID = "aaaaaaaa-1111-2222-3333-444444444444";

let dir: string;
let base: string;
const checkoutTemplate = defineTemplate((at) =>
	initGitRepo(at, path.join(at, "no-hooks")),
);
let repo: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "self-plugin-canary-"));
	base = fs.realpathSync(dir);
	repo = checkout("repo");
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function run(script: string, input: string, env: NodeJS.ProcessEnv) {
	return spawnSync(script, [], {
		cwd: repo,
		encoding: "utf8",
		input,
		env: {
			...process.env,
			CLAUDE_PROJECT_DIR: repo,
			CLAUDE_PLUGIN_ROOT: path.join(repo, "self-plugin"),
			CLAUDE_CONFIG_DIR: path.join(repo, "config"),
			...env,
		},
	});
}

function startSession(
	source: string,
	session = SID,
	env: NodeJS.ProcessEnv = {},
) {
	const r = run(
		WRITER,
		JSON.stringify({
			session_id: session,
			hook_event_name: "SessionStart",
			source,
		}),
		env,
	);
	expect(r.status).toBe(0);
	expect(r.stdout + r.stderr).toBe("");
}

function call(payload: object | string, env: NodeJS.ProcessEnv = {}) {
	return run(
		CANARY,
		typeof payload === "string" ? payload : JSON.stringify(payload),
		env,
	);
}

const buildBash = (session: string, extra: object = {}) => ({
	session_id: session,
	hook_event_name: "PreToolUse",
	tool_name: "Bash",
	tool_input: { command: "ls" },
	...extra,
});

const PLACEHOLDER = "<absolute path to the main checkout>";

function pastedArgs(stderr: string) {
	const line = stderr.split("\n").find((l) => l.startsWith("! "));
	expect(line).toBeDefined();
	const r = spawnSync(
		"bash",
		["-c", `set -- ${line?.slice(2)}; printf '%s\\0' "$@"`],
		{ encoding: "utf8" },
	);
	expect(r.status).toBe(0);
	return r.stdout.split("\0").slice(0, -1);
}

function expectRefused(r: ReturnType<typeof call>, main = repo) {
	expect(r.status).toBe(2);
	expect(r.stderr).toContain("the wfc-self self-plugin did not load");
	expect(pastedArgs(r.stderr)).toEqual([
		"claude",
		"plugin",
		"marketplace",
		"add",
		`${main}/self-plugin`,
		"--scope",
		"user",
	]);
	expect(r.stderr).toContain("Then restart the session");
	expect(r.stderr).toContain("A cloud session cannot load the self-plugin");
}

describe("a session the self-plugin loaded", () => {
	it.each(["startup", "resume", "clear", "compact"])(
		"is allowed once the writer has run on a %s start",
		(source) => {
			startSession(source);
			const r = call(buildBash(SID));
			expect(r.status).toBe(0);
			expect(r.stdout + r.stderr).toBe("");
		},
	);

	it("covers a subagent's call under its parent's session id", () => {
		startSession("startup");
		expect(call(buildBash(SID, { agent_id: "a1b2c3" })).status).toBe(0);
	});

	it("reads the marker from CLAUDE_PROJECT_DIR, not the cwd", () => {
		startSession("startup");
		const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "canary-cwd-"));
		try {
			const r = spawnSync(CANARY, [], {
				cwd: elsewhere,
				encoding: "utf8",
				input: JSON.stringify(buildBash(SID)),
				env: { ...process.env, CLAUDE_PROJECT_DIR: repo },
			});
			expect(r.status).toBe(0);
		} finally {
			fs.rmSync(elsewhere, { recursive: true, force: true });
		}
	});
});

describe("a session the self-plugin did not load", () => {
	it("is refused with no marker, naming the setup line and the restart", () => {
		const r = call(buildBash(SID));
		expectRefused(r);
		expect(r.stderr).not.toContain("could not check this session");
	});

	it("is refused where only another session has a marker", () => {
		startSession("startup", "bbbbbbbb-5555-6666-7777-888888888888");
		expectRefused(call(buildBash(SID)));
	});

	it("is refused in a cloud session too: no CLAUDE_CODE_REMOTE exemption", () => {
		expectRefused(call(buildBash(SID), { CLAUDE_CODE_REMOTE: "true" }));
	});
});

describe("a session whose marker writer timed out at start (#7880)", () => {
	const writerCommand = "self-plugin/../scripts/write-self-plugin-marker.sh";

	const writerAttachmentLine = (attachment: object = {}) =>
		JSON.stringify({
			type: "attachment",
			attachment: {
				type: "hook_cancelled",
				hookName: "SessionStart:startup",
				hookEvent: "SessionStart",
				command: writerCommand,
				durationMs: 11_856,
				timedOut: true,
				timeoutMs: 10_000,
				...attachment,
			},
		});

	function transcriptOf(...lines: string[]) {
		const file = path.join(base, "transcript.jsonl");
		fs.writeFileSync(file, `${lines.join("\n")}\n`);
		return file;
	}

	const withTranscript = (transcript: string) =>
		call(buildBash(SID, { transcript_path: transcript }));

	it("is refused naming the timeout and the restart, with no setup line", () => {
		const r = withTranscript(
			transcriptOf(
				'{"type":"user"}',
				"{torn write-self-plugin-marker.sh",
				'{"attachment":"write-self-plugin-marker.sh"}',
				"5",
				writerAttachmentLine(),
			),
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(
			/^Refused: the wfc-self self-plugin loaded in this session, but its start hooks timed out/,
		);
		expect(r.stderr).toContain("cancelled at 11856 ms against its 10000 ms");
		expect(r.stderr).toContain("Restart the session");
		expect(r.stderr).toContain("relaunches it");
		expect(r.stderr).not.toContain("claude plugin marketplace add");
		expect(r.stderr).not.toContain("did not load");
	});

	it.each([
		[
			"another hook was cancelled",
			writerAttachmentLine({ command: "other-hook.sh" }),
		],
		[
			"the writer was cancelled at another event",
			writerAttachmentLine({ hookEvent: "PreToolUse" }),
		],
		["the writer only ran", writerAttachmentLine({ type: "hook_success" })],
		["the writer's line is torn", "{write-self-plugin-marker.sh"],
		[
			"the writer's attachment is not an object",
			'{"attachment":"write-self-plugin-marker.sh"}',
		],
	])("keeps the did-not-load refusal where %s", (_, line) => {
		const r = withTranscript(transcriptOf(line));
		expectRefused(r);
		expect(r.stderr).not.toContain("timed out");
	});

	it.each([
		["names no transcript", buildBash(SID)],
		[
			"names a transcript that does not exist",
			buildBash(SID, { transcript_path: "/nonexistent/t.jsonl" }),
		],
	])("keeps the did-not-load refusal where the input %s", (_, payload) => {
		expectRefused(call(payload));
	});

	it.skipIf(AS_ROOT)(
		"keeps the did-not-load refusal where the transcript is unreadable",
		() => {
			const file = transcriptOf(writerAttachmentLine());
			fs.chmodSync(file, 0o000);
			expectRefused(withTranscript(file));
		},
	);

	it("is allowed where the marker exists, whatever the transcript holds", () => {
		startSession("startup");
		expect(withTranscript(transcriptOf(writerAttachmentLine())).status).toBe(0);
	});
});

function checkout(name: string) {
	const at = path.join(base, name);
	const hooks = path.join(base, "no-hooks");
	fs.mkdirSync(hooks, { recursive: true });
	checkoutTemplate.instantiate(at);
	execFileSync("git", ["-C", at, "config", "core.hooksPath", hooks]);
	return at;
}

const markerOf = (projectDir: string) =>
	path.join(
		projectDir,
		".claude",
		"tmp",
		"markers",
		`.self-plugin-loaded-${SID}`,
	);

function worktreeOf(main: string) {
	const worktree = path.join(main, ".claude", "worktrees", "wt");
	spawnSync("git", ["-C", main, "worktree", "add", "-q", worktree], {
		encoding: "utf8",
	});
	expect(fs.existsSync(path.join(worktree, ".git"))).toBe(true);
	return worktree;
}

describe("the setup line", () => {
	it("names the checkout the session runs in, quoted as sh-quote.mts quotes it", () => {
		const main = checkout("main");
		const r = call(buildBash(SID), { CLAUDE_PROJECT_DIR: main });
		expectRefused(r, main);
		expect(r.stderr).toContain(
			`\n! claude plugin marketplace add ${shellQuote(`${main}/self-plugin`)} --scope user\n`,
		);
	});

	it("names the main checkout from a worktree session (#2461)", () => {
		const main = checkout("main");
		const worktree = worktreeOf(main);
		expectRefused(call(buildBash(SID), { CLAUDE_PROJECT_DIR: worktree }), main);
	});

	it("lets a worktree session through on the marker its start wrote there (#4487)", () => {
		const main = checkout("main");
		const worktree = worktreeOf(main);
		const env = {
			CLAUDE_PROJECT_DIR: worktree,
			CLAUDE_PLUGIN_ROOT: path.join(main, "self-plugin"),
		};
		const start = run(
			WRITER,
			JSON.stringify({
				session_id: SID,
				hook_event_name: "SessionStart",
				source: "startup",
			}),
			env,
		);
		expect(start.status).toBe(0);
		expect(fs.existsSync(markerOf(worktree))).toBe(true);
		const r = call(buildBash(SID), env);
		expect(r.status).toBe(0);
		expect(r.stderr).toBe("");
	});

	it("pastes a path with a space and a quote as one argument", () => {
		const main = checkout("the founder's checkout");
		expectRefused(call(buildBash(SID), { CLAUDE_PROJECT_DIR: main }), main);
	});

	it("carries the placeholder where the common dir is not named .git", () => {
		const sep = path.join(base, "sep");
		const r = spawnSync(
			"git",
			["init", "-q", "--separate-git-dir", path.join(base, "sep.git"), sep],
			{ encoding: "utf8" },
		);
		expect(r.status).toBe(0);
		expectRefused(
			call(buildBash(SID), { CLAUDE_PROJECT_DIR: sep }),
			PLACEHOLDER,
		);
	});

	it("carries the placeholder where the root is no git checkout", () => {
		const plain = path.join(base, "plain");
		fs.mkdirSync(plain);
		const r = call(buildBash(SID), { CLAUDE_PROJECT_DIR: plain });
		expectRefused(r, PLACEHOLDER);
		expect(r.stderr).toContain(`'${PLACEHOLDER}/self-plugin'`);
	});
});

describe("failing closed", () => {
	it("refuses an empty session id, even beside a marker", () => {
		startSession("startup");
		const r = call(buildBash(""));
		expectRefused(r);
		expect(r.stderr).toContain(
			"could not check this session (the hook input carried no session id)",
		);
	});

	it("refuses input that is not JSON", () => {
		startSession("startup");
		const r = call("{not json");
		expectRefused(r);
		expect(r.stderr).toContain("(the hook input did not parse as JSON)");
	});

	it("refuses an empty input", () => {
		expectRefused(call(""));
	});
});

describe("with lib/script-path.sh not loading (#3798)", () => {
	function canaryWithQuoter(quoter: string | null) {
		const scripts = path.join(base, "core", "scripts");
		const lib = path.join(scripts, "lib");
		fs.mkdirSync(lib, { recursive: true });
		for (const from of [
			path.join(__dirname, "lib/self-plugin-marker.sh"),
			path.join(__dirname, "lib/marker-root.sh"),
			path.join(__dirname, "lib/guard-root.sh"),
		])
			fs.copyFileSync(from, path.join(lib, path.basename(from)));
		if (quoter !== null)
			fs.writeFileSync(path.join(lib, "script-path.sh"), quoter);
		const canary = path.join(scripts, "self-plugin-canary.sh");
		fs.copyFileSync(CANARY, canary);
		return canary;
	}

	it.each([
		["where script-path.sh is absent", null, "main"],
		[
			"where script-path.sh is absent, for a checkout whose path holds a quote",
			null,
			"the founder's checkout",
		],
		["where script-path.sh is empty", "", "main"],
		["where script-path.sh is a syntax error", "if\n", "main"],
	])("prints a pasteable setup line %s", (_, quoter, name) => {
		const main = checkout(name);
		const r = run(canaryWithQuoter(quoter), JSON.stringify(buildBash(SID)), {
			CLAUDE_PROJECT_DIR: main,
		});
		expectRefused(r, main);
		expect(r.stderr).toMatch(/^Refused: /);
		expect(r.stderr).toContain("lib/script-path.sh did not load");
	});
});

describe("a session the self-plugin loaded from another root (#4712)", () => {
	function expectMismatch(r: ReturnType<typeof call>, loaded: string) {
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			`the wfc-self self-plugin loaded in this session from ${loaded}, not from the main checkout's ${repo}/self-plugin`,
		);
		expect(r.stderr).toContain("running another tree's scripts");
		expect(r.stderr).not.toContain("did not load");
		expect(pastedArgs(r.stderr)).toContain(`${repo}/self-plugin`);
		expect(r.stderr).toContain("Then restart the session");
	}

	it("records the plugin root it was handed in the marker", () => {
		const root = path.join(base, "elsewhere", "self-plugin");
		startSession("startup", SID, { CLAUDE_PLUGIN_ROOT: root });
		expect(fs.readFileSync(markerOf(repo), "utf8")).toBe(root);
	});

	it("is refused where the plugin root is inside a linked worktree, naming both trees", () => {
		const worktree = worktreeOf(repo);
		const root = path.join(worktree, "self-plugin");
		const env = { CLAUDE_PROJECT_DIR: worktree, CLAUDE_PLUGIN_ROOT: root };
		startSession("startup", SID, env);
		expectMismatch(call(buildBash(SID), env), root);
	});

	it("is allowed from a worktree where the plugin root is the main checkout's self-plugin", () => {
		const env = {
			CLAUDE_PROJECT_DIR: worktreeOf(repo),
			CLAUDE_PLUGIN_ROOT: `${repo}/self-plugin/`,
		};
		startSession("startup", SID, env);
		expect(call(buildBash(SID), env).status).toBe(0);
	});

	it("is allowed where the plugin root reaches the main checkout through a symlink", () => {
		const link = path.join(base, "link");
		fs.symlinkSync(repo, link);
		startSession("startup", SID, {
			CLAUDE_PLUGIN_ROOT: path.join(link, "self-plugin"),
		});
		expect(call(buildBash(SID)).status).toBe(0);
	});

	it("is refused where the root's last part is not self-plugin", () => {
		startSession("startup", SID, { CLAUDE_PLUGIN_ROOT: repo });
		expectMismatch(call(buildBash(SID)), repo);
	});

	it("is refused on an empty marker, however old, naming the restart first", () => {
		startSession("startup", SID, { CLAUDE_PLUGIN_ROOT: "" });
		expect(fs.readFileSync(markerOf(repo), "utf8")).toBe("");
		const before = fs.statSync(CANARY).mtime.getTime() / 1000 - 60;
		fs.utimesSync(markerOf(repo), before, before);
		const r = call(buildBash(SID));
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(
			/^Refused: this session's self-plugin marker records no plugin root/,
		);
		expect(r.stderr).toContain("Restart the session first.");
		expect(pastedArgs(r.stderr)).toContain(`${repo}/self-plugin`);
	});

	it.skipIf(AS_ROOT)(
		"refuses an unreadable marker with no stray error line (#2626)",
		() => {
			startSession("startup");
			fs.chmodSync(markerOf(repo), 0o000);
			const r = call(buildBash(SID));
			expect(r.status).toBe(2);
			expect(r.stderr).toMatch(
				/^The self-plugin canary could not check this session \(\S+ unreadable\)/,
			);
		},
	);
});

describe("the marker", () => {
	it("is written under .claude/tmp/markers, keyed on the sanitised id", () => {
		startSession("startup", "odd/id");
		expect(
			fs.existsSync(
				path.join(
					repo,
					".claude",
					"tmp",
					"markers",
					".self-plugin-loaded-odd_id",
				),
			),
		).toBe(true);
		expect(call(buildBash("odd/id")).status).toBe(0);
	});

	function expectUnwrittenLogged() {
		startSession("startup");
		expect(readFailOpenLog(path.join(repo, "config"), repo)).toContain(
			"no self-plugin marker written",
		);
	}

	it("records a marker it cannot write in the guard error log, printing nothing (#2626)", () => {
		fs.mkdirSync(path.join(repo, ".claude", "tmp"), { recursive: true });
		fs.writeFileSync(path.join(repo, ".claude", "tmp", "markers"), "");
		expectUnwrittenLogged();
	});

	it.skipIf(AS_ROOT)(
		"does the same where the markers directory is read-only (#2626)",
		() => {
			const markers = path.join(repo, ".claude", "tmp", "markers");
			fs.mkdirSync(markers, { recursive: true });
			fs.chmodSync(markers, 0o555);
			try {
				expectUnwrittenLogged();
			} finally {
				fs.chmodSync(markers, 0o755);
			}
		},
	);

	it("is a marker family the markers sweep knows, so it does not pile up", () => {
		const markers = [
			`.self-plugin-loaded-${SID}`,
			".self-plugin-loaded-running",
		];
		expect(sweepMarkers(markers)).toEqual([markers[0]]);
	});
});

describe("the writer's registration", () => {
	const readCommandsOf = (file: string) =>
		JSON.stringify(JSON.parse(fs.readFileSync(path.join(ROOT, file), "utf8")));

	it("is in the self-plugin's hooks file and not in the adopters' render", () => {
		expect(readCommandsOf("self-plugin/hooks/hooks.json")).toContain(
			"/scripts/write-self-plugin-marker.sh",
		);
		expect(readCommandsOf("hooks/hooks.json")).not.toContain(
			"write-self-plugin-marker.sh",
		);
	});
});
