// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseJsonl } from "./jsonl.js";
import {
	audited,
	checkout,
	doubtOf,
	emptyRepo,
	GUARD_DIR,
	git,
	outsideDir,
	quoted,
	TEST_FILE,
	untraced,
	write,
} from "./read-audit-testkit.ts";

describe("the routes still open after #4982 (#4997)", () => {
	const realGit = execFileSync("sh", ["-c", "command -v git"], {
		encoding: "utf8",
	}).trim();

	describe("what real git runs", () => {
		const fixture = (hook?: string) => {
			const dir = outsideDir();
			emptyRepo.instantiate(dir);
			if (hook !== undefined) {
				write(dir, "hooks/pre-commit", hook);
				fs.chmodSync(path.join(dir, "hooks/pre-commit"), 0o755);
				git(dir, "config", "core.hooksPath", "hooks");
			}
			return dir;
		};
		const runsGit = (
			cwd: string,
			args: string[],
			env: Record<string, string> = {},
		) =>
			`require("node:child_process").execFileSync(${quoted(realGit)}, ${quoted(args)}, { cwd: ${quoted(cwd)}, env: { ...process.env, ...${quoted(env)} }, stdio: "ignore" });`;
		const commit = ["-c", "user.email=t@t", "-c", "user.name=t"];

		it("doubts a git that ran a hook, which inherits every variable unweighed", () => {
			const root = checkout();
			const repo = fixture(
				`#!/bin/sh\ncat "$RULES/settings.json" >/dev/null\n`,
			);
			const body = runsGit(
				repo,
				[...commit, "commit", "-q", "--allow-empty", "-m", "x"],
				{
					RULES: path.join(root, ".claude"),
				},
			);
			expect(doubtOf(untraced(root, body))).toMatch(
				/a git call \(git .*commit.*\) ran hooks\/pre-commit \(hook\), whose reads no log holds/,
			);
		});

		it("doubts a git that ran a shell alias, and keeps one that ran only git", () => {
			const root = checkout();
			const repo = fixture();
			const shell = runsGit(repo, ["-c", "alias.zz=!true", "zz"]);
			expect(doubtOf(untraced(root, shell))).toMatch(
				/ran true \(shell_alias\)/,
			);
			const own = runsGit(repo, ["-c", "alias.st=status", "st"]);
			expect(untraced(root, own)).toHaveProperty("reads");
			const plain = runsGit(repo, [
				...commit,
				"commit",
				"-q",
				"--allow-empty",
				"-m",
				"x",
			]);
			expect(untraced(root, plain)).toHaveProperty("reads");
		});

		const stopped = (repo: string, args: string[], stop: string) =>
			[
				`const c = require("node:child_process").spawn(${quoted(realGit)}, ${quoted(args)}, { cwd: ${quoted(repo)}, stdio: ["pipe", "pipe", "ignore"] });`,
				`c.stdout.once("data", () => ${stop});`,
				'c.stdin.write("HEAD\\n");',
			].join("\n");

		it("keeps a git the test kills through its handle, which logs no end of its own", () => {
			const root = checkout();
			const body = stopped(fixture(), ["cat-file", "--batch"], "c.kill()");
			expect(untraced(root, body)).toHaveProperty("reads");
		});

		it("doubts a git killed past its handle, or once `git help` put a viewer in its place", () => {
			const root = checkout();
			const repo = fixture();
			const byPid = stopped(
				repo,
				["cat-file", "--batch"],
				"process.kill(c.pid)",
			);
			expect(doubtOf(untraced(root, byPid))).toMatch(/logged no end/);
			const viewer = [
				"-c",
				"man.viewer=x",
				"-c",
				"man.x.cmd=echo up; exec sleep 30 #",
			];
			const help = stopped(repo, [...viewer, "help", "git"], "c.kill()");
			expect(doubtOf(untraced(root, help))).toMatch(/logged no end/);
		});

		it("doubts a git handed an event target of its own, which leaves what it ran unlogged", () => {
			const root = checkout();
			const repo = fixture();
			const body = runsGit(repo, ["status"], {
				GIT_TRACE2_EVENT: path.join(repo, "events.json"),
			});
			expect(doubtOf(untraced(root, body))).toMatch(
				/named an event target of its own/,
			);
		});
	});

	describe("the repository a git looks for", () => {
		const stripped = (args: string[], cwd: string) =>
			`const env = { ...process.env, PATH: ${quoted(GUARD_DIR + path.delimiter)} + process.env.PATH }; delete env.WFC_READ_AUDIT; try { require("node:child_process").execFileSync("git", ${quoted(args)}, { cwd: ${cwd}, env, stdio: "ignore" }); } catch {}`;
		const minting = (root: string) =>
			`const scratch = require("node:fs").mkdtempSync(${quoted(path.join(root, "tmp-"))});`;
		const handsOn = (root: string, body: string, word: string) => {
			const log = audited(root, TEST_FILE, body, { trace: false });
			return fs
				.readdirSync(log)
				.filter((f) => f.endsWith(".jsonl"))
				.flatMap(
					(f) => parseJsonl(fs.readFileSync(path.join(log, f), "utf8")).rows,
				)
				.filter(
					(e) =>
						e.k === "child" && Array.isArray(e.args) && e.args.includes(word),
				)
				.flatMap((e) => e.hands ?? []);
		};

		it("doubts a git moved by -C into a scratch directory under the root that is no repository, from outside", () => {
			const root = checkout();
			const body = [
				minting(root),
				stripped(
					["-C", "PLACE", "rev-parse", "--show-toplevel"],
					quoted(outsideDir()),
				),
			]
				.join("\n")
				.replace('"PLACE"', "scratch");
			expect(doubtOf(untraced(root, body))).toMatch(
				/by the repository it finds from its directory/,
			);
		});

		it("keeps a git moved by -C out of the checkout from a directory under it", () => {
			const root = checkout();
			const away = outsideDir();
			emptyRepo.instantiate(away);
			const body = [
				minting(root),
				stripped(["-C", away, "status"], "scratch"),
			].join("\n");
			expect(untraced(root, body)).toHaveProperty("reads");
		});

		it("keeps an init or a clone, which looks for none, and doubts one asked for --help, which does", () => {
			const root = checkout();
			const inScratch = (args: string[]) =>
				[minting(root), stripped(args, "scratch")].join("\n");
			expect(untraced(root, inScratch(["init", "-q", "made"]))).toHaveProperty(
				"reads",
			);
			expect(
				untraced(
					root,
					inScratch(["-c", "init.defaultBranch=x", "init", "-q", "made"]),
				),
			).toHaveProperty("reads");
			const source = outsideDir();
			emptyRepo.instantiate(source);
			expect(
				untraced(root, inScratch(["clone", "-q", source, "made"])),
			).toHaveProperty("reads");
			expect(
				handsOn(root, inScratch(["init", "--help"]), "--help"),
			).toContainEqual({ by: "repo", p: ["."] });
		});

		it("doubts a bare git whose -C words walked out of a scratch directory into the checkout before --bare, and keeps one left in it", () => {
			const root = checkout();
			const walked = [
				minting(root),
				stripped(
					["-C", "PLACE", "-C", "..", "--bare", "rev-parse", "--git-dir"],
					quoted(outsideDir()),
				),
			]
				.join("\n")
				.replace('"PLACE"', "scratch");
			expect(doubtOf(untraced(root, walked))).toMatch(
				/was handed a path in the checkout/,
			);
			expect(handsOn(root, walked, "--bare")).toContainEqual({
				by: "repo",
				p: ["."],
			});
			const inScratch = [
				minting(root),
				stripped(["--bare", "rev-parse", "--git-dir"], "scratch"),
			].join("\n");
			expect(untraced(root, inScratch)).toHaveProperty("reads");
			const after = [
				minting(root),
				stripped(
					["--bare", "-C", "PLACE", "-C", "..", "rev-parse", "--git-dir"],
					quoted(outsideDir()),
				),
			]
				.join("\n")
				.replace('"PLACE"', "scratch");
			expect(doubtOf(untraced(root, after)) ?? "").not.toMatch(
				/by the repository/,
			);
		});
	});
});
