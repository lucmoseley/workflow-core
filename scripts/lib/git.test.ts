// full-sweep-only: #2734
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { CHILD_MAX_BUFFER } from "./child-buffer.mts";
import { gitRead } from "./dirty-tree.js";
import {
	execGit,
	execGitAsync,
	execProgram,
	gitCommonDir,
	gitCommonDirOrThrow,
	gitOrNull,
	gitSpawnOptions,
	SHA_RE,
	spawnGitSync,
} from "./git.js";

const ROOT = path.resolve(__dirname, "../..");
// guess, #7545
const PAST_PIPE_BUFFER_BYTES = 1024 * 1024;
// guess, #7682
const DEAF_TIMEOUT_MS = 200;

const TRACKED_SCRIPTS = [
	"ls-files",
	"-z",
	"--",
	"scripts/*.js",
	"scripts/*.mts",
	".claude/skills/*/scripts/*.js",
	".claude/skills/*/scripts/*.mts",
];

const readTrackedScripts = (lsFiles: string[], exempt: Set<string>) =>
	execFileSync("git", lsFiles, {
		cwd: ROOT,
		encoding: "utf8",
	})
		.split("\0")
		.filter((f) => f && !exempt.has(f));

const offendersIn = (files: string[], find: (src: string) => number[]) =>
	files.flatMap((f) =>
		find(fs.readFileSync(path.join(ROOT, f), "utf8")).map(
			(line) => `${f}:${line}`,
		),
	);

const uncommentedLines = (src: string, pattern: RegExp) =>
	[...src.matchAll(pattern)]
		.filter((m) => {
			const lineStart = src.lastIndexOf("\n", m.index) + 1;
			return !/^\s*(\*|\/\/|\/\*)/.test(src.slice(lineStart, m.index));
		})
		.map((m) => src.slice(0, m.index).split("\n").length);

describe("the binary at WFC_GIT (#2589, #2636)", () => {
	let dir: string;
	let stub: string;
	beforeAll(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "git-seam-"));
		stub = path.join(dir, "git");
		fs.writeFileSync(
			stub,
			'#!/bin/sh\n[ "$1" = fail ] && exit 3\n[ "$1" = deaf ] && { trap "" TERM; exec sleep 10; }\necho "stub $*"\n',
		);
		fs.chmodSync(stub, 0o755);
	});
	beforeEach(() => {
		vi.stubEnv("WFC_GIT", stub);
	});
	afterAll(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("is what every spawn shape runs", async () => {
		expect(execGit(["a"], { encoding: "utf8" })).toBe("stub a\n");
		expect(spawnGitSync(["b"], { encoding: "utf8" }).stdout).toBe("stub b\n");
		expect((await execGitAsync(["c"])).stdout).toBe("stub c\n");
	});

	it("a timed-out git that ignores SIGTERM is killed at the timeout (#7682)", async () => {
		expect(spawnGitSync(["deaf"], { timeout: DEAF_TIMEOUT_MS })).toMatchObject({
			error: { code: "ETIMEDOUT" },
			signal: "SIGKILL",
		});
		await expect(
			execGitAsync(["deaf"], { timeout: DEAF_TIMEOUT_MS }),
		).rejects.toMatchObject({ signal: "SIGKILL" });
	});

	it("a git that finishes inside its timeout answers as an untimed one (#7682)", () => {
		expect(
			spawnGitSync(["ok"], { timeout: 60_000, encoding: "utf8" }).stdout,
		).toBe("stub ok\n");
	});

	it("gitOrNull returns stdout, or null on a non-zero exit", () => {
		expect(gitOrNull(["e"])).toBe("stub e\n");
		expect(gitOrNull(["fail"])).toBeNull();
	});

	it("execGit throws on a non-zero exit", () => {
		expect(() => execGit(["fail"], { stdio: "ignore" })).toThrow();
	});

	it("execGit, gitRead and execProgram answer from the exit of a child that stops reading its stdin (#7545)", () => {
		const input = "x".repeat(PAST_PIPE_BUFFER_BYTES);
		expect(execGit(["early"], { input, encoding: "utf8" })).toBe(
			"stub early\n",
		);
		expect(gitRead(["early"], dir, undefined, input)).toBe("stub early\n");
		expect(() =>
			execGit(["fail"], { input, stdio: ["pipe", "pipe", "ignore"] }),
		).toThrow(/Command failed/);
		expect(
			execProgram("sh", ["-c", "echo early"], { input, encoding: "utf8" }),
		).toBe("early\n");
		expect(() =>
			execProgram("sh", ["-c", "exit 1"], {
				input,
				stdio: ["pipe", "pipe", "ignore"],
			}),
		).toThrow(/Command failed/);
	});
});

describe("gitCommonDir and gitCommonDirOrThrow (#2737)", () => {
	let dir: string;
	beforeAll(() => {
		dir = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "git-common-")),
		);
		const git = (cwd: string, ...args: string[]) =>
			execFileSync("git", args, { cwd, stdio: "ignore" });
		fs.mkdirSync(path.join(dir, "main"));
		git(path.join(dir, "main"), "init", "-q");
		git(
			path.join(dir, "main"),
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@t",
			"commit",
			"-q",
			"--allow-empty",
			"-m",
			"root",
		);
		git(path.join(dir, "main"), "worktree", "add", "-q", "../wt");
		fs.mkdirSync(path.join(dir, "outside"));
	});
	afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

	it("names the main checkout's .git, from it and from a linked worktree", () => {
		const common = path.join(dir, "main", ".git");
		expect(gitCommonDir(path.join(dir, "main"))).toBe(common);
		expect(gitCommonDir(path.join(dir, "wt"))).toBe(common);
		expect(gitCommonDirOrThrow(path.join(dir, "wt"))).toBe(common);
	});

	it("is null outside a repository, where the throwing form carries git's stderr", () => {
		const outside = path.join(dir, "outside");
		const env = { ...process.env, GIT_CEILING_DIRECTORIES: dir };
		expect(gitCommonDir(outside, { env })).toBeNull();
		expect(() => gitCommonDirOrThrow(outside, { env })).toThrow(
			expect.objectContaining({
				stderr: expect.stringMatching(/not a git repository/i),
			}),
		);
	});
});

describe("gitSpawnOptions, for a git spawn through an injected executor (#2734)", () => {
	it("adds the seam's maxBuffer and keeps the caller's options", () => {
		expect(gitSpawnOptions({ cwd: "/r" }, ["status"])).toEqual({
			cwd: "/r",
			maxBuffer: CHILD_MAX_BUFFER,
		});
		expect(gitSpawnOptions({}, ["status"])).toEqual({
			maxBuffer: CHILD_MAX_BUFFER,
		});
		expect(gitSpawnOptions({ maxBuffer: 5 }, ["status"]).maxBuffer).toBe(5);
	});

	it("kills a timed-out git with SIGKILL unless the caller names a signal (#7682)", () => {
		expect(gitSpawnOptions({ timeout: 5 }, ["status"])).toMatchObject({
			timeout: 5,
			killSignal: "SIGKILL",
		});
		expect(
			gitSpawnOptions({ timeout: 5, killSignal: "SIGINT" }, ["status"])
				.killSignal,
		).toBe("SIGINT");
	});

	it("reaches the executor a caller injects", () => {
		const seen: { maxBuffer?: number }[] = [];
		gitRead(
			["status"],
			ROOT,
			(_file: string, _args: string[], opts: { maxBuffer?: number }) => {
				seen.push(opts);
				return "";
			},
		);
		expect(seen.map((o) => o.maxBuffer)).toEqual([CHILD_MAX_BUFFER]);
	});

	const unwrappedLines = (src: string) =>
		[...src.matchAll(/gitBinary\(\)/g)]
			.filter((m) => {
				const end = src.indexOf(";", m.index);
				return !src.slice(m.index, end).includes("gitSpawnOptions(");
			})
			.map((m) => src.slice(0, m.index).split("\n").length);

	it("flags an executor's gitBinary() with bare options, and passes a wrapped one", () => {
		expect(unwrappedLines("execFn(gitBinary(), args, { cwd });")).toEqual([1]);
		expect(
			unwrappedLines(
				"a(gitBinary(), x, gitSpawnOptions({}));\nb(gitBinary(), y, {});",
			),
		).toEqual([2]);
		expect(
			unwrappedLines(
				"execFn(\n\tgitBinary(),\n\targs,\n\tgitSpawnOptions({ cwd }),\n);",
			),
		).toEqual([]);
	});

	it("finds none in a tracked script", () => {
		const files = readTrackedScripts(
			TRACKED_SCRIPTS,
			new Set(["scripts/lib/git.js"]),
		);
		expect(offendersIn(files, unwrappedLines)).toEqual([]);
	});
});

describe('no literal "git" as a spawn\'s first argument (#2636)', () => {
	const exempt = new Set([
		"scripts/lib/precommit-gate-harness.js",
		"scripts/lib/resolve-core.js",
	]);

	const gitLiteral =
		/(?<!Set)\(\s*(?:[\w.]+\s*,\s*\[|\[)?\s*(["'`])git\1\s*[,)]/g;

	const gitLiteralLines = (src: string) => uncommentedLines(src, gitLiteral);

	it("catches each spawn shape, and passes a comment or a plain list", () => {
		expect(gitLiteralLines('execFileSync("git", ["log"]);')).toEqual([1]);
		expect(gitLiteralLines('spawnSync(\n\t"git",\n\t["log"],\n);')).toEqual([
			1,
		]);
		expect(gitLiteralLines('run(dir, ["git", "tag"]);')).toEqual([1]);
		expect(gitLiteralLines("execFileSync('git', ['log']);")).toEqual([1]);
		expect(gitLiteralLines("spawnSync(`git`, args);")).toEqual([1]);
		expect(gitLiteralLines('spawn("git");')).toEqual([1]);
		expect(gitLiteralLines(' * execFileSync("git", args)')).toEqual([]);
		expect(gitLiteralLines('const tools = ["git", "gh"];')).toEqual([]);
		expect(gitLiteralLines('add(hook, "git");')).toEqual([]);
		expect(gitLiteralLines('new Set([\n\t"git",\n]);')).toEqual([]);
	});

	it("finds none in a tracked script under scripts/, inline node in a hook included", () => {
		const files = readTrackedScripts(
			[...TRACKED_SCRIPTS, "scripts/*.sh"],
			exempt,
		);
		expect(offendersIn(files, gitLiteralLines)).toEqual([]);
	});
});

describe("no `--git-common-dir` read outside gitCommonDir (#2737, #3066)", () => {
	const exempt = new Set([
		"scripts/lib/git.js",
		"scripts/commit-paths.js",
		"scripts/lib/resolve-core.js",
	]);

	const commonDirLines = (src: string) =>
		uncommentedLines(src, /(["'`])--git-common-dir\1/g);

	it("catches a quoted flag, and passes one in a comment", () => {
		expect(
			commonDirLines('gitOrNull(["rev-parse", "--git-common-dir"]);'),
		).toEqual([1]);
		expect(commonDirLines("x(\n\t'--git-common-dir',\n);")).toEqual([2]);
		expect(commonDirLines(" * `git rev-parse --git-common-dir`")).toEqual([]);
		expect(commonDirLines('// "--git-common-dir"')).toEqual([]);
	});

	it("finds none in a tracked script", () => {
		const files = readTrackedScripts(TRACKED_SCRIPTS, exempt);
		expect(offendersIn(files, commonDirLines)).toEqual([]);
	});
});

describe("no `rev-parse … ^{commit}` probe outside readCommit (#3068, #3396)", () => {
	const exempt = new Set(["scripts/lib/commit-sha.js"]);

	const probeLines = (src: string) =>
		uncommentedLines(src, /(["'`])rev-parse\1[^;]*?\^\{commit\}["'`]/g);

	it("catches a quoted probe, and passes another command or a comment", () => {
		expect(probeLines('read(["rev-parse", "-q", `HEAD^{commit}`]);')).toEqual([
			1,
		]);
		expect(
			probeLines('git(\n\t"rev-parse",\n\t"--verify",\n\t"HEAD^{commit}",\n);'),
		).toEqual([2]);
		expect(
			probeLines('succeeds(["cat-file", "-e", "HEAD^{commit}"]);'),
		).toEqual([]);
		expect(probeLines(" * `git rev-parse x^{commit}` resolves")).toEqual([]);
		expect(probeLines('// ["rev-parse", "HEAD^{commit}"]')).toEqual([]);
	});

	it("finds none in a tracked script", () => {
		const files = readTrackedScripts(TRACKED_SCRIPTS, exempt);
		expect(offendersIn(files, probeLines)).toEqual([]);
	});
});

describe("one sha shape, git.js's SHA_SHAPE (#6905)", () => {
	it("takes git's default 7-hex abbreviation up to a full SHA-256 name", () => {
		expect(SHA_RE.test("a".repeat(6))).toBe(false);
		expect(SHA_RE.test("a".repeat(7))).toBe(true);
		expect(SHA_RE.test("a".repeat(40))).toBe(true);
		expect(SHA_RE.test("a".repeat(64))).toBe(true);
		expect(SHA_RE.test("a".repeat(65))).toBe(false);
		expect(SHA_RE.test("ABCDEF1")).toBe(true);
	});

	const shapeLines = (src: string) =>
		uncommentedLines(src, /\[(?:0-9a-f|a-f0-9|\\da-f)(?:A-F)?\]\{7[,}]/g);

	it("catches a spelt-out shape, and passes one in a comment", () => {
		expect(shapeLines("const SHA = /^[0-9a-f]{7,40}$/;")).toEqual([1]);
		expect(shapeLines("x(\n\t/[0-9a-fA-F]{7,}/,\n);")).toEqual([2]);
		expect(shapeLines("/^[a-f0-9]{7}$/")).toEqual([1]);
		expect(shapeLines("/[\\da-f]{7,}/")).toEqual([1]);
		expect(shapeLines("// [0-9a-f]{7,40}")).toEqual([]);
	});

	it("finds none in a tracked script outside git.js", () => {
		const files = readTrackedScripts(
			[...TRACKED_SCRIPTS, "scripts/*.ts", ":!scripts/*.test.ts"],
			new Set(["scripts/lib/git.js"]),
		);
		expect(offendersIn(files, shapeLines)).toEqual([]);
	});
});
