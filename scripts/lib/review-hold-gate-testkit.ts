import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { recordLedgerHead } from "./arbiter-testkit.ts";
import { readShellConst } from "./const-testkit.ts";
import {
	defineTemplate,
	identityRepoTemplate,
	mkScratchDir,
} from "./git-fixture.ts";
import { ENTRY_BUDGET_MS } from "./hook-deadline.js";
import { runOnRealFds } from "./real-fd-run-testkit.ts";
import { runHold } from "./review-hold.js";
import { buildHoldPorts } from "./review-hold-host.js";
import { reviewSuffix } from "./review-suffix.js";
import { reviewTierStamp } from "./review-tier-stamp.js";
import { runTrailer as trailerCore } from "./review-tier-trailer.js";
import { buildTrailerPorts } from "./review-tier-trailer-host.js";
import { runInProcess } from "./run-in-process.js";
import { shellQuote } from "./sh-quote.mts";
import { trimEndRun } from "./trim-run.mts";

export const GATE = path.resolve(__dirname, "..", "review-hold-gate.js");
export const HOOK_ROOT = path.resolve(__dirname, "hook-root.sh");
const COMMIT_PATHS = path.resolve(__dirname, "..", "commit-paths.js");
const MARKER_LIB = path.resolve(__dirname, "concision-marker.sh");
const BACKSTOP = path.resolve(__dirname, "..", "concision-backstop.sh");
const DISPATCH = path.resolve(__dirname, "..", "guard-dispatch.js");
const ARBITER = path.resolve(__dirname, "..", "session-arbiter.js");
export const WRITE_MARKER = path.resolve(
	__dirname,
	"..",
	"write-review-marker.js",
);
export const SID = "session-under-test";
const CODE_THRESHOLD = readShellConst(
	path.join(__dirname, "code-signal.sh"),
	"CODE_THRESHOLD",
);
export const SECRET = "lib/secret.js";
export const PRICE = "lib/pricing/quote.ts";
export const PLAIN = "app/page.tsx";
export const ALL_AREAS = "money, rewards, secrets";

export let scratch: string;
export let repo: string;
export let hooks: string;

export const marker = () =>
	path.join(repo, ".claude", "tmp", "markers", `.codereview-pass-${SID}`);

export const quietEnv = (configDir = scratch) => {
	const env: Record<string, string | undefined> = {
		...process.env,
		CLAUDE_CODE_SESSION_ID: "",
		CLAUDE_CONFIG_DIR: configDir,
		WFC_MODULES: process.env.WFC_MODULES?.split(",")
			.filter((m) => m !== "mutation")
			.join(","),
	};
	delete env.CLAUDE_PROJECT_DIR;
	delete env.GIT_INDEX_FILE;
	return env;
};

const gitIn =
	(at: string, configDir: string) =>
	(...args: string[]) => {
		const r = spawnSync("git", args, {
			cwd: at,
			encoding: "utf8",
			env: quietEnv(configDir),
		});
		if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
		return r.stdout.trim();
	};
export const git = (...args: string[]) => gitIn(repo, scratch)(...args);
export const write = (rel: string, text: string, root = repo) => {
	fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
	fs.writeFileSync(path.join(root, rel), text);
};
export const runMarkerLib = (
	call: string,
	args: string[],
	opts: { input?: string; env?: NodeJS.ProcessEnv } = {},
) =>
	spawnSync(
		"bash",
		["-c", `source ${shellQuote(MARKER_LIB)} && ${call}`, "_", ...args],
		{
			cwd: repo,
			encoding: "utf8",
			input: opts.input,
			env: { ...quietEnv(), ...opts.env },
		},
	);

export const hookedGit = (
	args: string[],
	{
		sid = SID,
		cwd = repo,
		projectDir = "",
		env: extra = {} as Record<string, string>,
	} = {},
) => {
	const env: Record<string, string | undefined> = {
		...quietEnv(),
		CLAUDE_CODE_SESSION_ID: sid,
		...(projectDir ? { CLAUDE_PROJECT_DIR: projectDir } : {}),
	};
	delete env.GIT_REFLOG_ACTION;
	Object.assign(env, extra);
	return spawnSync("git", ["-c", `core.hooksPath=${hooks}`, ...args], {
		cwd,
		encoding: "utf8",
		env,
	});
};

export const commit = (
	paths: string[],
	opts: Parameters<typeof hookedGit>[1] = {},
) =>
	hookedGit(
		["commit", "-qm", "land", ...(paths.length > 0 ? ["--", ...paths] : [])],
		opts,
	);

export const inProcess = <T>(call: () => T, projectDir?: string): T => {
	vi.stubEnv("CLAUDE_PROJECT_DIR", projectDir);
	vi.stubEnv("CLAUDE_CONFIG_DIR", scratch);
	try {
		return call();
	} finally {
		vi.unstubAllEnvs();
	}
};

export const hold = (
	paths: string[],
	{
		sid = SID,
		cwd = repo,
		projectDir = undefined as string | undefined,
		env: extra = {} as Record<string, string>,
	} = {},
) => {
	if (paths.length > 0) git("-C", cwd, "add", "-A", "--", ...paths);
	const env: Record<string, string | undefined> = {
		...quietEnv(),
		CLAUDE_CODE_SESSION_ID: sid,
		...(projectDir ? { CLAUDE_PROJECT_DIR: projectDir } : {}),
	};
	delete env.GIT_REFLOG_ACTION;
	Object.assign(env, extra);
	return inProcess(() => runHold(buildHoldPorts({ cwd, env })), projectDir);
};

export const treeOf = (args: string[], cwd = repo) => {
	const r = runInProcess(COMMIT_PATHS, ["--tree", ...args], {
		cwd,
		env: quietEnv(),
	});
	expect(r.stderr).toBe("");
	expect(r.status).toBe(0);
	return r.stdout.trim();
};

export const mark = (
	lines: Record<string, string>,
	base = git("rev-parse", "HEAD"),
) => {
	fs.mkdirSync(path.dirname(marker()), { recursive: true });
	fs.writeFileSync(
		marker(),
		`base=${base}\nfindings=2\n${Object.entries(lines)
			.map(([k, v]) => `${k}=${v}\n`)
			.join("")}`,
	);
};

export const halfPatch = () => {
	write(SECRET, "line 1\nline 2\nline 3\nline 4\nline 5\n");
	git("commit", "-qam", "five lines");
	write(SECRET, "line 1 mine\nline 2\nline 3\nline 4\nline 5 theirs\n");
	const patch = path.join(scratch, "mine.patch");
	const full = git("diff", "HEAD", "-U0", "--", SECRET);
	fs.writeFileSync(patch, `${full.split("\n@@ -5")[0]}\n`);
	return patch;
};

export const commitPatch = (patch: string, whole: string[]) =>
	runOnRealFds(
		COMMIT_PATHS,
		[
			"-m",
			"mine",
			"--patch",
			patch,
			...(whole.length > 0 ? ["--", ...whole] : []),
		],
		{
			cwd: repo,
			configDir: scratch,
			env: {
				...quietEnv(),
				CLAUDE_CODE_SESSION_ID: SID,
				GIT_CONFIG_COUNT: "1",
				GIT_CONFIG_KEY_0: "core.hooksPath",
				GIT_CONFIG_VALUE_0: hooks,
			},
		},
	);

export const writeMarker = (patch: string) => {
	leaveArtefacts();
	return runInProcess(
		WRITE_MARKER,
		[
			"--base",
			"HEAD",
			"--findings",
			"0",
			"--tier",
			"escalated",
			"--areas",
			"money,secrets",
			"--paths",
			`${SECRET},${PRICE}`,
			"--patch",
			patch,
		],
		{ cwd: repo, env: { ...quietEnv(), CLAUDE_CODE_SESSION_ID: SID } },
	);
};

export const commitCount = () => git("rev-list", "--count", "HEAD");

export const leaveArtefacts = (dir = path.join(repo, ".claude", "tmp")) => {
	fs.mkdirSync(dir, { recursive: true });
	for (const axis of ["standards", "spec", "reach", "focus"])
		fs.writeFileSync(
			path.join(dir, `review-${axis}${reviewSuffix(SID)}.md`),
			"- none\n",
		);
};

export const refusedIn = (
	r: { status: number | null; stderr: string },
	cwd: string,
	before: string,
	areas = "secrets",
) => {
	expect(r.status).not.toBe(0);
	expect(r.stderr).toContain(`Areas touched: ${areas}.`);
	expect(r.stderr).toContain("rule:review-hold");
	expect(git("-C", cwd, "rev-list", "--count", "HEAD")).toBe(before);
};

export const expectRefused = (
	r: { status: number | null; stderr: string },
	fault: string,
	commits = "1",
) => {
	expect(r.status).toBe(1);
	expect(r.stderr).toContain(fault);
	expect(r.stderr).toContain("A COMMIT ON A DECLARED SENSITIVE PATH IS HELD");
	expect(r.stderr).toContain("rule:review-hold");
	expect(commitCount()).toBe(commits);
};

const RULE = trimEndRun(
	fs.readFileSync(
		path.resolve(__dirname, "..", "..", "docs/agents/rules/review-hold.txt"),
		"utf8",
	),
	"\n",
);

export const expectHeld = (
	r: { status: number | null; stderr: string },
	{
		fault,
		areas = "secrets",
		offSides = "",
		stagedFault = "",
	}: { fault: string; areas?: string; offSides?: string; stagedFault?: string },
) => {
	expect(r).toEqual({
		status: 1,
		stderr: [
			"pre-commit: this commit changes a declared sensitive path, and no escalated review of exactly this change is recorded (#1622).",
			`  Areas touched: ${areas}.`,
			...(offSides
				? [
						`  This merge's paths no merged-in side carries, the ones to review: ${offSides}.`,
					]
				: []),
			`  The marker ${marker()} does not clear it: ${fault}.`,
			...(stagedFault
				? [
						`  The staged .claude/workflow-core.json will not read, and a review would land it broken, so correct it first: ${stagedFault}`,
					]
				: []),
			"",
			RULE,
			"",
			"pre-commit: the review hold refused this commit (rule:review-hold). Nothing was committed.\n",
		].join("\n"),
	});
};

const fixture = defineTemplate((root) => {
	const at = path.join(root, "repo");
	fs.mkdirSync(at);
	identityRepoTemplate(at);
	write(
		".claude/workflow-core.json",
		JSON.stringify({
			sensitivePaths: [
				{
					name: "secrets",
					description: "credentials",
					globs: ["lib/secret.js"],
				},
				{
					name: "money",
					description: "what a guest pays",
					globs: ["lib/pricing/**"],
				},
				{ name: "rewards", description: "reward-code redemption" },
			],
		}),
		at,
	);
	write(SECRET, "old\n", at);
	write(PRICE, "old\n", at);
	write(PLAIN, "old\n", at);
	const gitAt = gitIn(at, root);
	gitAt("add", "-A");
	gitAt("commit", "-qm", "seed");
	fs.mkdirSync(path.join(root, "hooks"));
	fs.writeFileSync(
		path.join(root, "hooks", "pre-commit"),
		`#!/bin/sh\nexec node ${shellQuote(GATE)}\n`,
		{ mode: 0o755 },
	);
});

export const holdRepoPerCase = () => {
	beforeEach(() => {
		scratch = mkScratchDir("review-hold-gate-");
		fixture.instantiate(scratch);
		repo = path.join(scratch, "repo");
		hooks = path.join(scratch, "hooks");
	});

	afterEach(() => {
		fs.rmSync(scratch, { recursive: true, force: true });
	});
};

const OVER_THRESHOLD_CODE = Array.from(
	{ length: CODE_THRESHOLD + 1 },
	(_, i) => `export const x${i} = ${i};\n`,
).join("");
const buildHookEnv = (root = repo) => ({
	...quietEnv(),
	CLAUDE_PROJECT_DIR: root,
	TMPDIR: scratch,
});
const authored = (rel: string, body: string, root = repo) => {
	write(rel, body, root);
	const r = runInProcess(ARBITER, ["record", rel, SID], {
		env: buildHookEnv(root),
	});
	expect(r.stderr).toBe("");
	expect(r.status).toBe(0);
};
type Author = "this session" | "a neighbour";
const writeAs = (by: Author, rel: string, body: string) =>
	by === "this session" ? authored(rel, body) : write(rel, body);
export const stopNag = (root = repo) => {
	const r = spawnSync(BACKSTOP, ["stop"], {
		cwd: root,
		encoding: "utf8",
		input: JSON.stringify({ session_id: SID }),
		env: buildHookEnv(root),
	});
	return r.stdout.trim() ? (JSON.parse(r.stdout).reason as string) : "";
};
export const expectStopClear = () => {
	const reason = stopNag();
	expect(reason).not.toContain("without a review");
	expect(reason).not.toContain("was rejected");
};
export const pushWarn = () => {
	const r = runInProcess(DISPATCH, ["--only", "guard-push-rules"], {
		cwd: repo,
		stdin: JSON.stringify({
			hook_event_name: "PreToolUse",
			session_id: SID,
			tool_name: "Bash",
			tool_input: { command: "git push origin main" },
		}),
		env: {
			...buildHookEnv(),
			WFC_PUSH_REVIEW_TIMEOUT_MS: String(ENTRY_BUDGET_MS.PreToolUse),
		},
	});
	return r.stdout.trim()
		? (JSON.parse(r.stdout).hookSpecificOutput?.additionalContext ?? "")
		: "";
};
const startHere = () => {
	const start = git("rev-parse", "HEAD");
	fs.mkdirSync(path.dirname(marker()), { recursive: true });
	fs.writeFileSync(
		path.join(path.dirname(marker()), `.concision-base-${SID}`),
		start,
	);
	return start;
};
export const markWith = (base: string, paths = PRICE) =>
	mark(
		{
			tier: "escalated",
			areas: "money",
			tree: treeOf(["--", PRICE]),
			paths,
		},
		base,
	);

export const afterEarlierCommit = (earlierBy: Author) => {
	const start = startHere();
	writeAs(earlierBy, "lib/earlier.ts", OVER_THRESHOLD_CODE);
	git("add", "-N", "lib/earlier.ts");
	expect(commit(["lib/earlier.ts"]).status).toBe(0);
	if (earlierBy === "this session")
		recordLedgerHead(repo, {
			...buildHookEnv(),
			CLAUDE_CODE_SESSION_ID: SID,
		});
	authored(PRICE, OVER_THRESHOLD_CODE);
	return start;
};

export const OTHER_FILE = "lib/other.ts";
export const holdThenCommit = (otherBy: Author, { nagFirst = false } = {}) => {
	startHere();
	writeAs(otherBy, OTHER_FILE, OVER_THRESHOLD_CODE);
	authored(PRICE, OVER_THRESHOLD_CODE);
	if (nagFirst) expect(stopNag()).toContain("`escalated` review tier is owed");
	markWith(git("rev-parse", "HEAD"));
	const r = commit([PRICE]);
	expect(r.stderr).toBe("");
	expect(r.status).toBe(0);
};

export const TRAILER = path.resolve(__dirname, "..", "review-tier-trailer.js");
export const stamp = (sid = SID) =>
	reviewTierStamp(path.join(repo, ".git"), sid) as string;
export const trailers = () =>
	git("log", "-1", "--format=%(trailers:key=Review-Tier,valueonly)");

export const trailerHookPerCase = () => {
	beforeEach(() => {
		fs.writeFileSync(
			path.join(hooks, "prepare-commit-msg"),
			`#!/bin/sh\nexec node ${shellQuote(TRAILER)} "$1"\n`,
			{ mode: 0o755 },
		);
	});
};

export const trailOn = (
	paths: string[],
	text: string,
	{ sid = SID, holding = true, env = {} as Record<string, string> } = {},
) => {
	if (paths.length > 0) git("add", "-A", "--", ...paths);
	const msg = path.join(scratch, "msg");
	fs.writeFileSync(msg, text);
	const runEnv = { ...quietEnv(), CLAUDE_CODE_SESSION_ID: sid, ...env };
	const r = inProcess(() => {
		const held = holding
			? runHold(buildHoldPorts({ cwd: repo, env: runEnv }))
			: { status: 0, stderr: "" };
		if (held.status !== 0) return held;
		const trailed = trailerCore(
			msg,
			buildTrailerPorts({ cwd: repo, env: runEnv }),
		);
		return {
			status: trailed.status,
			stderr: held.stderr + trailed.stderr,
		};
	});
	return { ...r, text: () => fs.readFileSync(msg, "utf8") };
};
