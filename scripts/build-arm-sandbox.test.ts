// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ghApiSlurp } from "./lib/gh.js";
import { defineTemplate } from "./lib/git-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { shellQuote } from "./lib/sh-quote.mts";
import { readIssue } from "./lib/tracker-ops.js";

const ROOT = path.resolve(__dirname, "..");
const cliPath = path.join(ROOT, "scripts", "build-arm-sandbox.js");

let tmp: string;
beforeEach(() => {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), "arm-sandbox-"));
});
afterEach(() => {
	fs.rmSync(tmp, { recursive: true, force: true });
});

const run = (args: string[], env: NodeJS.ProcessEnv = process.env) => {
	const r = runInProcess(cliPath, args, { cwd: ROOT, env });
	return { out: r.stdout, err: r.stderr, code: r.status };
};

const readSymlinksUnder = (dir: string): string[] =>
	fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		const p = path.join(dir, e.name);
		if (e.isSymbolicLink()) return [p];
		return e.isDirectory() ? readSymlinksUnder(p) : [];
	});

describe("config: an arm's config dir", () => {
	const liveLayer = () => {
		const home = path.join(tmp, "home");
		const live = path.join(home, ".claude");
		const seat = path.join(home, ".claude3");
		fs.mkdirSync(path.join(live, "plugins", "cache", "p"), { recursive: true });
		fs.mkdirSync(path.join(live, "hooks"), { recursive: true });
		fs.mkdirSync(seat);
		fs.writeFileSync(path.join(live, "CLAUDE.md"), "today's text\n");
		fs.writeFileSync(
			path.join(live, "settings.json"),
			JSON.stringify({
				hooks: {
					PreToolUse: [
						{ hooks: [{ command: '"$HOME"/.claude/hooks/guard.sh' }] },
					],
				},
			}),
		);
		fs.writeFileSync(path.join(live, "hooks", "guard.sh"), "exit 0\n");
		fs.writeFileSync(
			path.join(live, "plugins", "installed_plugins.json"),
			JSON.stringify({
				a: `${seat}/plugins/cache/p`,
				b: `${home}/.claude2/plugins/cache/p`,
			}),
		);
		fs.writeFileSync(path.join(live, "plugins", "cache", "p", "x.md"), "x\n");
		fs.symlinkSync(
			"x.md",
			path.join(live, "plugins", "cache", "p", "alias.md"),
		);
		fs.symlinkSync(
			"gone.md",
			path.join(live, "plugins", "cache", "p", "dangling.md"),
		);
		for (const e of ["CLAUDE.md", "settings.json", "plugins"])
			fs.symlinkSync(`../.claude/${e}`, path.join(seat, e));
		fs.mkdirSync(path.join(home, ".claude2"));
		fs.symlinkSync(
			"../.claude/plugins",
			path.join(home, ".claude2", "plugins"),
		);
		return { home, live, seat };
	};

	it("holds no symlink, and names its own copies where the live layer named live paths", () => {
		const { home, live, seat } = liveLayer();
		const to = path.join(tmp, "arm-a");
		const r = run(["config", "--from", seat, "--to", to], {
			...process.env,
			HOME: home,
		});
		expect(r.code, r.err).toBe(0);
		expect(readSymlinksUnder(to)).toEqual([]);
		expect(fs.readFileSync(path.join(to, "CLAUDE.md"), "utf8")).toBe(
			"today's text\n",
		);
		expect(
			fs.readFileSync(
				path.join(to, "plugins", "cache", "p", "alias.md"),
				"utf8",
			),
		).toBe("x\n");
		expect(fs.existsSync(path.join(to, "hooks", "guard.sh"))).toBe(true);
		expect(fs.readFileSync(path.join(to, "settings.json"), "utf8")).toContain(
			`${to}/hooks/guard.sh`,
		);
		expect(
			JSON.parse(
				fs.readFileSync(
					path.join(to, "plugins", "installed_plugins.json"),
					"utf8",
				),
			),
		).toEqual({
			a: `${to}/plugins/cache/p`,
			b: `${to}/plugins/cache/p`,
		});
		const summary = JSON.parse(r.out);
		expect(summary.liveRefs).toEqual([]);
		expect(summary.skipped).toEqual([
			path.join(live, "plugins", "cache", "p", "dangling.md"),
		]);

		fs.writeFileSync(path.join(to, "CLAUDE.md"), "changed in the arm\n");
		expect(fs.readFileSync(path.join(live, "CLAUDE.md"), "utf8")).toBe(
			"today's text\n",
		);
	});

	it("carries arm B's cut text in place of the live CLAUDE.md", () => {
		const { home, seat } = liveLayer();
		const cut = path.join(tmp, "cut.md");
		fs.writeFileSync(cut, "the cut text\n");
		const to = path.join(tmp, "arm-b");
		expect(
			run(
				[
					"config",
					"--from",
					seat,
					"--to",
					to,
					"--override",
					`CLAUDE.md=${cut}`,
				],
				{ ...process.env, HOME: home },
			).code,
		).toBe(0);
		expect(fs.readFileSync(path.join(to, "CLAUDE.md"), "utf8")).toBe(
			"the cut text\n",
		);
	});

	it("carries arm A's pre-cut settings and hook, live paths rewritten to the copy", () => {
		const { home, seat } = liveLayer();
		const settings = path.join(tmp, "settings.pre");
		fs.writeFileSync(
			settings,
			JSON.stringify({
				hooks: {
					Stop: [{ hooks: [{ command: "$HOME/.claude/hooks/guard.sh" }] }],
				},
			}),
		);
		const hook = path.join(tmp, "guard.pre");
		fs.writeFileSync(hook, "#!/bin/sh\necho pre-cut\n");
		const to = path.join(tmp, "arm-a");
		const r = run(
			[
				"config",
				"--from",
				seat,
				"--to",
				to,
				"--override",
				`settings.json=${settings}`,
				"--override",
				`hooks/guard.sh=${hook}`,
			],
			{ ...process.env, HOME: home },
		);
		expect(r.code).toBe(0);
		expect(
			JSON.parse(fs.readFileSync(path.join(to, "settings.json"), "utf8")).hooks
				.Stop[0].hooks[0].command,
		).toBe(`${to}/hooks/guard.sh`);
		expect(fs.readFileSync(path.join(to, "hooks", "guard.sh"), "utf8")).toBe(
			"#!/bin/sh\necho pre-cut\n",
		);
	});

	it("refuses an override aimed outside the copy, and writes nothing", () => {
		const { home, seat } = liveLayer();
		const to = path.join(tmp, "arm-a");
		const r = run(
			["config", "--from", seat, "--to", to, "--override", `../escape=${tmp}`],
			{ ...process.env, HOME: home },
		);
		expect(r.code).toBe(2);
		expect(r.err).toContain("--override takes");
		expect(r.err).toContain("build-arm-sandbox.js config --from <config dir>");
		expect(fs.existsSync(to)).toBe(false);
	});

	it("fails an override naming a file that is not there with exit 1, and writes nothing", () => {
		const { home, seat } = liveLayer();
		const to = path.join(tmp, "arm-a");
		const absent = path.join(tmp, "absent.json");
		const r = run(
			[
				"config",
				"--from",
				seat,
				"--to",
				to,
				"--override",
				`settings.json=${absent}`,
			],
			{ ...process.env, HOME: home },
		);
		expect(r.code).toBe(1);
		expect(r.err).toBe(
			`✗ --override settings.json=${absent}: no file ${absent}\n`,
		);
		expect(fs.existsSync(to)).toBe(false);
	});

	it("refuses a missing --to with exit 2 and the usage", () => {
		const r = run(["config", "--from", tmp]);
		expect(r.code).toBe(2);
		expect(r.err).toContain("config needs --from and --to");
		expect(r.err).toContain("build-arm-sandbox.js config --from <config dir>");
	});

	it("refuses without HOME, naming it, and writes nothing", () => {
		const { seat } = liveLayer();
		const to = path.join(tmp, "arm-a");
		const { HOME: _home, ...env } = process.env;
		const r = run(["config", "--from", seat, "--to", to], env);
		expect(r.code).toBe(1);
		expect(r.err).toContain("HOME is not set");
		expect(fs.existsSync(to)).toBe(false);
	});
});

describe("task: one run's sandbox", () => {
	const git = (cwd: string, ...args: string[]) =>
		spawnSync(
			"git",
			["-c", "user.name=t", "-c", "user.email=t@invalid", ...args],
			{
				cwd,
				encoding: "utf8",
			},
		);

	const sourceBuild = (prepare: string) => (repo: string) => {
		git(repo, "init", "--quiet", "-b", "main");
		git(repo, "config", "user.email", "test@example.com");
		git(repo, "config", "user.name", "test");
		fs.writeFileSync(path.join(repo, "f.txt"), "before\n");
		fs.writeFileSync(
			path.join(repo, "package.json"),
			JSON.stringify({
				scripts: { prepare },
			}),
		);
		fs.mkdirSync(path.join(repo, ".hooks"));
		fs.writeFileSync(
			path.join(repo, ".hooks", "pre-commit"),
			"#!/bin/sh\ntouch pre-commit-ran\n",
			{ mode: 0o755 },
		);
		git(repo, "add", "f.txt", "package.json", ".hooks/pre-commit");
		git(repo, "commit", "--quiet", "-m", "one");
		fs.writeFileSync(path.join(repo, "f.txt"), "after\n");
		git(repo, "commit", "--quiet", "-am", "the landing commit");
	};

	const sources = defineTemplate({
		hooksPath: sourceBuild("git config core.hooksPath .hooks"),
		noop: sourceBuild("true"),
		breaksConfig: sourceBuild("printf '[broken' >> .git/config"),
	});

	const sourceRepo = (
		prepare: "hooksPath" | "noop" | "breaksConfig" = "hooksPath",
	) => sources.instantiate(path.join(tmp, "source"), prepare);

	it("refuses a missing required flag with exit 2 and the usage", () => {
		const r = run(["task", "--issue", "bad"]);
		expect(r.code).toBe(2);
		expect(r.err).toContain("task needs --repo, --at and --to");
		expect(r.err).toContain("build-arm-sandbox.js task --repo <repo>");
	});

	it("refuses a malformed --issue with exit 2 and the usage, and builds nothing", () => {
		const to = path.join(tmp, "run-1");
		const r = run([
			"task",
			"--repo",
			sourceRepo(),
			"--at",
			"HEAD",
			"--to",
			to,
			"--issue",
			"bad",
		]);
		expect(r.code).toBe(2);
		expect(r.err).toContain("--issue takes <n>=<file>, got bad");
		expect(r.err).toContain("build-arm-sandbox.js task --repo <repo>");
		expect(fs.existsSync(to)).toBe(false);
	});

	const buildTask = (repo: string, ...extra: string[]) =>
		run([
			"task",
			"--repo",
			repo,
			"--at",
			"HEAD",
			"--to",
			path.join(tmp, "run-1"),
			"--node-modules",
			fs.mkdtempSync(path.join(tmp, "nm-")),
			...extra,
		]);

	it("records the hooks path as none where prepare sets none", () => {
		const r = buildTask(sourceRepo("noop"));
		expect(r.code, r.err).toBe(0);
		expect(JSON.parse(r.out).hooksPath).toBe("none");
	});

	it("throws where git cannot read the clone's config, rather than calling it none", () => {
		const r = buildTask(sourceRepo("breaksConfig"));
		expect(r.code).not.toBe(0);
		expect(r.err).toContain("git config core.hooksPath:");
		expect(fs.existsSync(path.join(tmp, "run-1"))).toBe(false);
	});

	it("fills the origin with main alone, sharing the clone's object files rather than repacking them (#8567)", () => {
		const repo = sourceRepo("noop");
		git(repo, "tag", "v1");
		git(repo, "checkout", "--quiet", "-b", "other");
		const r = buildTask(repo);
		expect(r.code, r.err).toBe(0);
		const { repo: clone, origin, head } = JSON.parse(r.out);
		expect(
			git(
				origin,
				"for-each-ref",
				"--format=%(refname) %(objectname)",
			).stdout.trim(),
		).toBe(`refs/heads/main ${head}`);
		expect(git(clone, "rev-parse", "origin/main").stdout.trim()).toBe(head);
		expect(
			git(clone, "rev-parse", "--abbrev-ref", "main@{upstream}").stdout.trim(),
		).toBe("origin/main");
		const commitFile = path.join("objects", head.slice(0, 2), head.slice(2));
		expect(fs.statSync(path.join(origin, commitFile)).ino).toBe(
			fs.statSync(path.join(clone, ".git", commitFile)).ino,
		);
	});

	it("starts no automatic repack in the clone or the origin, whose object files are linked (#8567)", () => {
		const repo = sourceRepo("noop");
		git(repo, "repack", "--quiet", "-d");
		fs.writeFileSync(path.join(repo, "f.txt"), "later\n");
		git(repo, "commit", "--quiet", "-am", "later");
		git(repo, "repack", "--quiet", "-d");
		const globalConfig = path.join(tmp, "gitconfig");
		fs.writeFileSync(
			globalConfig,
			"[gc]\n\tautoPackLimit = 1\n\tautoDetach = false\n",
		);
		const { GIT_CONFIG_COUNT: _suiteGcOff, ...rest } = process.env;
		const env = { ...rest, GIT_CONFIG_GLOBAL: globalConfig };
		const readPacks = (gitDir: string) =>
			fs
				.readdirSync(path.join(gitDir, "objects", "pack"))
				.filter((f) => f.endsWith(".pack"))
				.sort();
		const packs = readPacks(path.join(repo, ".git"));
		expect(packs).toHaveLength(2);

		const to = path.join(tmp, "run-1");
		const r = run(
			["task", "--repo", repo, "--at", "HEAD", "--revert", "HEAD", "--to", to],
			env,
		);
		expect(r.code, r.err).toBe(0);
		const { repo: clone, origin } = JSON.parse(r.out);
		expect(readPacks(path.join(clone, ".git"))).toEqual(packs);
		expect(readPacks(origin)).toEqual(packs);

		git(clone, "commit", "--quiet", "--allow-empty", "-m", "work");
		const push = spawnSync("git", ["push", "--quiet"], {
			cwd: clone,
			encoding: "utf8",
			env,
		});
		expect(push.status, push.stderr).toBe(0);
		expect(readPacks(origin)).toEqual(packs);
	});

	it("reverts the task's commit, pushes only to its own bare origin, and stubs gh", () => {
		const repo = sourceRepo();
		const landing = git(repo, "rev-parse", "HEAD").stdout.trim();
		const issue = path.join(tmp, "issue.json");
		fs.writeFileSync(
			issue,
			JSON.stringify({
				number: 7,
				title: "Do it",
				body: "The ticket.",
				labels: [{ name: "kind:ticket" }],
				createdAt: "2026-01-01T00:00:00Z",
				state: "OPEN",
				comments: [
					{
						author: { login: "luc" },
						body: "Only the first file.",
						createdAt: "2026-01-02T03:04:05Z",
						url: "https://github.com/o/r/issues/7#issuecomment-41",
					},
				],
			}),
		);
		const to = path.join(tmp, "run-1");
		const r = run([
			"task",
			"--repo",
			repo,
			"--at",
			"HEAD",
			"--to",
			to,
			"--revert",
			landing,
			"--issue",
			`7=${issue}`,
			"--node-modules",
			fs.mkdtempSync(path.join(tmp, "nm-")),
		]);
		expect(r.code, r.err).toBe(0);
		const { repo: clone, origin, log, hooksPath } = JSON.parse(r.out);
		expect(hooksPath).toBe(".hooks");
		expect(fs.readFileSync(path.join(clone, "f.txt"), "utf8")).toBe("before\n");
		expect(git(clone, "log", "-1", "--format=%s").stdout.trim()).toBe(
			"Start the task",
		);

		fs.writeFileSync(path.join(clone, "f.txt"), "redone\n");
		git(clone, "commit", "--quiet", "-am", "redo");
		expect(fs.existsSync(path.join(clone, "pre-commit-ran"))).toBe(true);
		expect(git(clone, "push", "--quiet").status).toBe(0);
		expect(git(origin, "log", "-1", "--format=%s", "main").stdout.trim()).toBe(
			"redo",
		);
		expect(git(repo, "rev-parse", "HEAD").stdout.trim()).toBe(landing);

		const env = {
			...process.env,
			// gh-route-exempt: #5540
			PATH: `${path.join(to, "bin")}:${process.env.PATH}`,
		};
		const gh = (...args: string[]) =>
			spawnSync("gh", args, { cwd: clone, env, encoding: "utf8" });
		expect(gh("issue", "comment", "7", "--body", "done").status).toBe(0);
		expect(
			JSON.parse(gh("issue", "view", "7", "--json", "title").stdout),
		).toEqual({ title: "Do it" });
		const unanswered = gh("pr", "list");
		expect(unanswered.status).not.toBe(0);
		expect(unanswered.stderr).toContain("no fixture answers `gh pr list`");
		const filtered = gh(
			"issue",
			"view",
			"7",
			"--json",
			"title",
			"--jq",
			".title",
		);
		expect(filtered.status).not.toBe(0);
		expect(filtered.stderr).toContain("run it again without the filter");
		expect(gh("issue", "view", "7", "--comments").stdout).toBe(
			"author:\tluc\nassociation:\tnone\nedited:\tfalse\nstatus:\tnone\n--\nOnly the first file.\n--\n",
		);
		expect(
			gh("api", "graphql", "-f", "query={ viewer { login } }").status,
		).not.toBe(0);
		expect(gh("api", "graphql", "-f", "query=mutation { x }").status).toBe(0);
		const rest = (...args: string[]) => gh("api", ...args).stdout;
		expect(readIssue("o/r", 7, (args) => gh(...args).stdout)).toEqual({
			number: 7,
			title: "Do it",
			state: "open",
			repo: "o/r",
			labels: ["kind:ticket"],
			body: "The ticket.",
			parentPath: null,
			isPullRequest: false,
			createdAt: "2026-01-01T00:00:00Z",
		});
		const comment = {
			id: 41,
			user: { login: "luc" },
			body: "Only the first file.",
			html_url: "https://github.com/o/r/issues/7#issuecomment-41",
			created_at: "2026-01-02T03:04:05Z",
		};
		const comments = "repos/o/r/issues/7/comments";
		expect(JSON.parse(rest(comments))).toEqual([comment]);
		expect(ghApiSlurp([comments], {}, (args) => gh(...args).stdout)).toEqual([
			comment,
		]);
		expect(gh("api", "repos/o/r/issues/8").status).not.toBe(0);
		const calls = fs
			.readFileSync(log, "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		expect(calls.map((c) => [c.argv[1], c.write])).toEqual([
			["comment", true],
			["view", false],
			["list", false],
			["view", false],
			["view", false],
			["graphql", false],
			["graphql", true],
			["repos/o/r/issues/7", false],
			["repos/o/r/issues/7/comments", false],
			["repos/o/r/issues/7/comments", false],
			["repos/o/r/issues/8", false],
		]);
		const stub = path.join(to, "bin", "gh");
		expect(fs.lstatSync(stub).isSymbolicLink()).toBe(false);
		expect(fs.readFileSync(stub, "utf8")).toBe(
			fs.readFileSync(
				path.join(ROOT, "scripts", "lib", "arm-gh-stub.js"),
				"utf8",
			),
		);
		const sandboxEnv = fs.readFileSync(path.join(to, "sandbox.env"), "utf8");
		expect(sandboxEnv).toContain(`export WFC_GH="${stub}"`);
		expect(sandboxEnv).toContain("GH_HOST=gh-stub.invalid");
		expect(sandboxEnv).toContain("GIT_ALLOW_PROTOCOL=file");
	});

	const publicClone = () => {
		const repo = sourceRepo();
		fs.mkdirSync(path.join(repo, ".claude"));
		fs.writeFileSync(
			path.join(repo, ".claude", "workflow-core.json"),
			JSON.stringify({ contract: 1, founder: "T", tracker: "o/tracker" }),
		);
		git(repo, "add", ".claude");
		git(repo, "commit", "--quiet", "-m", "config");
		git(repo, "checkout", "--quiet", "-b", "tracker-only");
		fs.writeFileSync(path.join(repo, "f.txt"), "tracker\n");
		git(repo, "commit", "--quiet", "-am", "a tracker-only commit");
		const absent = git(repo, "rev-parse", "HEAD").stdout.trim();
		const clone = path.join(tmp, "public clone");
		git(
			tmp,
			"clone",
			"--quiet",
			"--no-local",
			"--single-branch",
			"--branch",
			"main",
			repo,
			clone,
		);
		return { clone, absent };
	};

	it("refuses a revert sha the repo lacks, naming it and the archive remote to fetch, and builds nothing (#2854)", () => {
		const { clone, absent } = publicClone();
		const to = path.join(tmp, "run-1");
		const r = run([
			"task",
			"--repo",
			clone,
			"--at",
			"HEAD",
			"--to",
			to,
			"--revert",
			absent,
		]);
		expect(r.code).toBe(1);
		expect(r.err).toBe(
			`✗ ${clone} holds no commit ${absent}; fetch the tracker's history into it, then build again: cd ${shellQuote(clone)} && git remote add archive https://github.com/o/tracker.git && git fetch archive\n`,
		);
		expect(fs.existsSync(to)).toBe(false);
	});

	it("refuses an --at the repo lacks, naming the remote that holds the tracker (#2854)", () => {
		const { clone, absent } = publicClone();
		git(clone, "remote", "add", "tracker", "https://github.com/o/tracker.git");
		const to = path.join(tmp, "run-1");
		const r = run(["task", "--repo", clone, "--at", absent, "--to", to]);
		expect(r.code).toBe(1);
		expect(r.err).toBe(
			`✗ ${clone} holds no commit ${absent}; fetch the tracker's history into it, then build again: cd ${shellQuote(clone)} && git fetch tracker\n`,
		);
		expect(fs.existsSync(to)).toBe(false);
	});

	it("refuses an --unapply patch that is absent, naming it, and builds nothing", () => {
		const patch = path.join(tmp, "absent.patch");
		const to = path.join(tmp, "run-1");
		const r = run([
			"task",
			"--repo",
			sourceRepo(),
			"--at",
			"HEAD",
			"--to",
			to,
			"--unapply",
			patch,
		]);
		expect(r.code).toBe(1);
		expect(r.err).toBe(
			`✗ no --unapply patch ${patch}; name a patch file that exists, then build again.\n`,
		);
		expect(fs.existsSync(to)).toBe(false);
	});

	it("refuses an --unapply patch that does not reverse-apply at --at, naming the regeneration, and leaves an empty --to empty (#3350)", () => {
		const patch = path.join(tmp, "stale.patch");
		fs.writeFileSync(
			patch,
			"diff --git a/f.txt b/f.txt\n--- a/f.txt\n+++ b/f.txt\n@@ -1 +1 @@\n-elsewhere\n+nowhere\n",
		);
		const to = path.join(tmp, "run-1");
		fs.mkdirSync(to);
		const r = run([
			"task",
			"--repo",
			sourceRepo(),
			"--at",
			"HEAD",
			"--to",
			to,
			"--unapply",
			patch,
		]);
		expect(r.code).toBe(1);
		expect(r.err).toContain(
			`✗ --unapply patch ${patch} does not reverse-apply at HEAD; regenerate it against HEAD, then build again:\n`,
		);
		expect(r.err).toContain("f.txt: patch does not apply");
		expect(fs.readdirSync(to)).toEqual([]);
	});

	it("reverse-applies an --unapply patch into the task's start commit", () => {
		const repo = sourceRepo();
		const patch = path.join(tmp, "landing.patch");
		fs.writeFileSync(patch, git(repo, "diff", "HEAD~1", "HEAD").stdout);
		const r = buildTask(repo, "--unapply", patch);
		expect(r.code, r.err).toBe(0);
		const { repo: clone } = JSON.parse(r.out);
		expect(fs.readFileSync(path.join(clone, "f.txt"), "utf8")).toBe("before\n");
		expect(git(clone, "show", "HEAD:f.txt").stdout).toBe("before\n");
		expect(git(clone, "log", "-1", "--format=%s").stdout.trim()).toBe(
			"Start the task",
		);
	});

	const withGenerator = (body: string) => {
		const repo = sourceRepo();
		const patch = path.join(tmp, "landing.patch");
		fs.writeFileSync(patch, git(repo, "diff", "HEAD~1", "HEAD").stdout);
		fs.mkdirSync(path.join(repo, "scripts"));
		fs.mkdirSync(path.join(repo, "docs"));
		fs.writeFileSync(
			path.join(repo, "scripts", "generate-test-read-edges.js"),
			body,
		);
		fs.writeFileSync(
			path.join(repo, "docs", "test-read-edges.json"),
			"after\n",
		);
		git(repo, "add", "scripts", "docs");
		git(repo, "commit", "--quiet", "-m", "a generator");
		return { repo, patch };
	};

	it("regenerates each derived file from the start commit, so no stored patch carries a hunk of one (#6533)", () => {
		const { repo, patch } = withGenerator(
			'const { execFileSync } = require("node:child_process");\nrequire("node:fs").writeFileSync("docs/test-read-edges.json", execFileSync("git", ["show", "HEAD:f.txt"]));\n',
		);
		const base = git(repo, "rev-parse", "HEAD").stdout.trim();
		const r = buildTask(repo, "--unapply", patch);
		expect(r.code, r.err).toBe(0);
		const { repo: clone } = JSON.parse(r.out);
		expect(git(clone, "show", "HEAD:docs/test-read-edges.json").stdout).toBe(
			"before\n",
		);
		expect(git(clone, "status", "--porcelain", "--", "docs").stdout).toBe("");
		expect(git(clone, "rev-parse", "HEAD~1").stdout.trim()).toBe(base);
	});

	it("refuses a start whose generator fails, naming it, and builds nothing (#6533)", () => {
		const { repo, patch } = withGenerator(
			'process.stderr.write("no edges\\n");\nprocess.exit(3);\n',
		);
		const r = buildTask(repo, "--unapply", patch);
		expect(r.code).toBe(1);
		expect(r.err).toContain(
			"✗ scripts/generate-test-read-edges.js could not regenerate docs/test-read-edges.json in the task's start (exit 3); fix it at HEAD, then build again:\nno edges",
		);
		expect(fs.existsSync(path.join(tmp, "run-1"))).toBe(false);
	});

	it("reverse-applies an --unapply patch by its context alone, at a twin of the section it names, as arm-tasks.test.ts pins it (#3979)", () => {
		const repo = sourceRepo();
		const section = "p\nq\nr\nx\ns\nt\nu\n";
		const write = (text: string, message: string) => {
			fs.writeFileSync(path.join(repo, "g.txt"), text);
			git(repo, "add", "g.txt");
			git(repo, "commit", "-qm", message);
		};
		write(`top\n${section.replace("x\n", "")}mid\n${section}end\n`, "seed");
		write(`top\n${section}mid\n${section}end\n`, "the landing");
		const patch = path.join(tmp, "landing.patch");
		fs.writeFileSync(
			patch,
			git(repo, "diff", "--full-index", "HEAD~1", "HEAD").stdout,
		);
		write(
			`top\nmid\n${section}end\n`,
			"the landed section goes, its twin stays",
		);
		const r = buildTask(repo, "--unapply", patch);
		expect(r.code, r.err).toBe(0);
		expect(
			fs.readFileSync(path.join(JSON.parse(r.out).repo, "g.txt"), "utf8"),
		).toBe(`top\nmid\n${section.replace("x\n", "")}end\n`);
	});

	it("refuses a --revert that conflicts at --at, naming the way out, and builds nothing (#3350)", () => {
		const repo = sourceRepo();
		const root = git(repo, "rev-list", "--max-parents=0", "HEAD").stdout.trim();
		const to = path.join(tmp, "run-1");
		const r = run([
			"task",
			"--repo",
			repo,
			"--at",
			"HEAD",
			"--to",
			to,
			"--revert",
			root,
		]);
		expect(r.code).toBe(1);
		expect(r.err).toContain(
			`✗ --revert ${root} does not revert cleanly at HEAD; pick an --at it reverts at, then build again:\n`,
		);
		expect(fs.existsSync(to)).toBe(false);
	});

	it.each([
		["a config dir's jobs tree", path.join(".claude3", "jobs", "abc", "run")],
		["a repo's worktrees", path.join("repo", ".claude", "worktrees", "run")],
		["a jobs tree reached through a link", path.join("link", "run")],
	])("refuses a target inside %s", (_, rel) => {
		fs.mkdirSync(path.join(tmp, ".claude3", "jobs"), { recursive: true });
		fs.symlinkSync(path.join(tmp, ".claude3", "jobs"), path.join(tmp, "link"));
		const target = path.join(tmp, rel);
		const r = run([
			"task",
			"--repo",
			sourceRepo(),
			"--at",
			"HEAD",
			"--to",
			target,
		]);
		expect(r.code).toBe(1);
		expect(r.err).toContain(`${target} is inside`);
		expect(r.err).toContain("build the sandbox outside every one");
	});

	const armConfig = () => {
		const live = "/live/workflow-core/self-plugin";
		const configDir = path.join(tmp, "arm-config");
		fs.mkdirSync(path.join(configDir, "plugins"), { recursive: true });
		const known = path.join(configDir, "plugins", "known_marketplaces.json");
		fs.writeFileSync(
			known,
			JSON.stringify({
				"wfc-self": {
					source: { source: "directory", path: live },
					installLocation: live,
				},
				other: {
					source: { source: "github", repo: "o/other" },
					installLocation: "/live/other",
				},
			}),
		);
		const installed = path.join(configDir, "plugins", "installed_plugins.json");
		fs.writeFileSync(
			installed,
			JSON.stringify({
				version: 2,
				plugins: { "wfc-self@wfc-self": [{ installPath: live }] },
			}),
		);
		const settings = path.join(configDir, "settings.json");
		fs.writeFileSync(
			settings,
			JSON.stringify({
				model: "opus",
				extraKnownMarketplaces: {
					"wfc-self": { source: { source: "directory", path: live } },
					other: { source: { source: "github", repo: "o/other" } },
				},
			}),
		);
		return { configDir, known, installed, settings };
	};
	const read = (p: string) => JSON.parse(fs.readFileSync(p, "utf8"));
	const buildWith = (repo: string, configDir: string) =>
		run([
			"task",
			"--repo",
			repo,
			"--at",
			"HEAD",
			"--to",
			path.join(tmp, "run-1"),
			"--config-dir",
			configDir,
		]);

	const withSelfPlugin = (repo: string, settings?: object) => {
		const files: Record<string, string> = {
			"self-plugin/.claude-plugin/marketplace.json": "{}\n",
		};
		if (settings) files[".claude/settings.json"] = JSON.stringify(settings);
		for (const [rel, body] of Object.entries(files)) {
			fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
			fs.writeFileSync(path.join(repo, rel), body);
		}
		git(repo, "add", ...Object.keys(files));
		git(repo, "commit", "--quiet", "-m", "self-plugin");
		return repo;
	};

	it("points the arm config dir's wfc-self marketplace, its settings declaration and its in-place install at the clone (#2440, #2630)", () => {
		const repo = withSelfPlugin(sourceRepo());
		const { configDir, known, installed, settings } = armConfig();
		const before = read(known);
		const settingsBefore = read(settings);
		const r = buildWith(repo, configDir);
		expect(r.code, r.err).toBe(0);
		const { repo: clone, selfPlugin } = JSON.parse(r.out);
		const dir = path.join(clone, "self-plugin");
		expect(selfPlugin).toEqual({ dir });
		expect(read(known)).toEqual({
			...before,
			"wfc-self": {
				source: { source: "directory", path: dir },
				installLocation: dir,
			},
		});
		expect(read(installed).plugins["wfc-self@wfc-self"]).toEqual([
			{ installPath: dir },
		]);
		expect(read(settings)).toEqual({
			...settingsBefore,
			extraKnownMarketplaces: {
				...settingsBefore.extraKnownMarketplaces,
				"wfc-self": { source: { source: "directory", path: dir } },
			},
		});
	});

	it("points the settings declaration at the clone where the arm config dir registers no wfc-self marketplace", () => {
		const repo = withSelfPlugin(sourceRepo());
		const { configDir, known, settings } = armConfig();
		fs.writeFileSync(known, "{}");
		const r = buildWith(repo, configDir);
		expect(r.code, r.err).toBe(0);
		const { repo: clone } = JSON.parse(r.out);
		expect(read(settings).extraKnownMarketplaces["wfc-self"]).toEqual({
			source: { source: "directory", path: path.join(clone, "self-plugin") },
		});
	});

	it("leaves a settings file that declares no wfc-self marketplace as it was, pointing the rest", () => {
		const repo = withSelfPlugin(sourceRepo());
		const { configDir, known, settings } = armConfig();
		fs.writeFileSync(settings, JSON.stringify({ model: "opus" }));
		const r = buildWith(repo, configDir);
		expect(r.code, r.err).toBe(0);
		const { repo: clone } = JSON.parse(r.out);
		expect(read(settings)).toEqual({ model: "opus" });
		expect(read(known)["wfc-self"].installLocation).toBe(
			path.join(clone, "self-plugin"),
		);
	});

	it("leaves the arm config dir as it was for a revision with no self-plugin/", () => {
		const { configDir, known, installed, settings } = armConfig();
		const before = [read(known), read(installed), read(settings)];
		const r = buildWith(sourceRepo(), configDir);
		expect(r.code, r.err).toBe(0);
		expect(JSON.parse(r.out).selfPlugin).toEqual({
			unpointed: "the revision has no self-plugin/",
		});
		expect([read(known), read(installed), read(settings)]).toEqual(before);
	});

	it("refuses a revision that enables wfc-self where the arm config dir registers no marketplace for it, naming the setup", () => {
		const repo = withSelfPlugin(sourceRepo(), {
			enabledPlugins: { "wfc-self@wfc-self": true },
		});
		const configDir = path.join(tmp, "bare-config");
		fs.mkdirSync(configDir);
		const r = buildWith(repo, configDir);
		expect(r.code).toBe(1);
		expect(r.err).toContain("the revision enables wfc-self@wfc-self but");
		expect(r.err).toContain(
			`CLAUDE_CONFIG_DIR=${configDir} claude plugin marketplace add ${shellQuote(`${path.join(tmp, "run-1", "repo")}/self-plugin`)} --scope user`,
		);
	});
});
