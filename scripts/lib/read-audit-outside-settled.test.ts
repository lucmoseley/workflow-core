// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readAudits } from "./read-audit.js";
import {
	audited,
	checkout,
	doubtOf,
	GUARD_DIR,
	outsideDir,
	quoted,
	readsOf,
	SETTINGS_FILE,
	STRACE,
	spawns,
	stubTool,
	TEST_FILE,
	untraced,
	write,
} from "./read-audit-testkit.ts";

describe("a child outside the checkout that is handed it (#4982)", () => {
	describe("with no tracer", () => {
		it("passes a variable the setup settled to a program traced to read none, and to no other, a Node child's included", () => {
			const root = checkout();
			const cwd = outsideDir();
			const settled = {
				env: { RULES: path.join(root, ".claude") },
				trace: false,
			};
			const audit = (body: string) =>
				readAudits(
					audited(
						root,
						TEST_FILE,
						`globalThis.__wfcReadAudit.settle();\n${body}`,
						settled,
					),
					root,
				).get(TEST_FILE);
			expect(audit(spawns("grep", ["x", "/dev/null"], cwd))).toHaveProperty(
				"reads",
			);
			expect(doubtOf(audit(spawns("awk", ["BEGIN{}"], cwd)))).toMatch(
				/a child \(awk BEGIN\{\}\) was handed a path in the checkout by its environment \(RULES\)/,
			);
			const below = `require("node:child_process").execFileSync(process.execPath, ["-e", ${quoted(spawns("grep", ["x", "/dev/null"], cwd, { env: { MINE: root } }))}], { cwd: ${quoted(cwd)} });`;
			expect(doubtOf(audit(below))).toMatch(/by its environment \(MINE\)/);
			const unsettled = readAudits(
				audited(root, TEST_FILE, spawns("grep", ["x", "/dev/null"], cwd), {
					...settled,
					settle: false,
				}),
				root,
			).get(TEST_FILE);
			expect(doubtOf(unsettled)).toMatch(/by its environment \(RULES\)/);
		});

		it("doubts a git the guard runs for with the audit stripped, which logs nothing", () => {
			const root = checkout();
			const body = `const env = { ...process.env, PATH: ${quoted(GUARD_DIR + path.delimiter)} + process.env.PATH }; delete env.WFC_READ_AUDIT; try { require("node:child_process").execFileSync("git", ["-C", ${quoted(root)}, "status"], { cwd: ${quoted(outsideDir())}, env, stdio: "ignore" }); } catch {}`;
			expect(doubtOf(untraced(root, body))).toMatch(
				/a child \(git -C .* status\) was handed a path in the checkout$/,
			);
		});

		it("doubts a shell whose PATH holds a checkout directory, from outside", () => {
			const root = checkout();
			const body = spawns("sh", ["-c", "tool"], outsideDir(), {
				env: {
					PATH: `${path.join(root, "scripts")}${path.delimiter}${process.env.PATH}`,
				},
			});
			expect(doubtOf(untraced(root, body))).toMatch(
				/by its environment \(PATH\)/,
			);
		});

		it("doubts a git with the audit stripped in a scratch directory under the root that is no repository, or steered by GIT_DIR", () => {
			const root = checkout();
			const stripped = (args: string[], cwd: string, env = {}) =>
				`const env = { ...process.env, ...${quoted(env)}, PATH: ${quoted(GUARD_DIR + path.delimiter)} + process.env.PATH }; delete env.WFC_READ_AUDIT; try { require("node:child_process").execFileSync("git", ${quoted(args)}, { cwd: ${cwd}, env, stdio: "ignore" }); } catch {}`;
			const inScratch = [
				`const scratch = require("node:fs").mkdtempSync(${quoted(path.join(root, "tmp-"))});`,
				stripped(["rev-parse", "--show-toplevel"], "scratch"),
			].join("\n");
			expect(doubtOf(untraced(root, inScratch))).toMatch(
				/by the repository it finds from its directory/,
			);
			const own = inScratch.replace(
				"const env",
				'require("node:fs").mkdirSync(scratch + "/.git"); const env',
			);
			expect(untraced(root, own)).toHaveProperty("reads");
			const steered = stripped(["status"], quoted(outsideDir()), {
				GIT_DIR: path.join(root, ".git"),
				GIT_WORK_TREE: root,
			});
			expect(doubtOf(untraced(root, steered))).toMatch(
				/by its environment \(GIT_/,
			);
		});

		it("keeps the reads of a file whose child is handed only its own scratch, the audit's own variables or a node_modules on PATH", () => {
			const root = checkout();
			const cwd = outsideDir();
			const bin = path.join(root, "node_modules/.bin");
			const body = [
				`const scratch = require("node:fs").mkdtempSync(${quoted(path.join(root, "tmp-"))});`,
				spawns("cat", [], cwd, {
					env: { PATH: `${bin}${path.delimiter}${process.env.PATH}` },
				}).replace("...process.env,", "...process.env, SCRATCH: scratch,"),
				spawns("cat", ["no-such-file", "../also-none"], cwd),
			].join("\n");
			expect(untraced(root, body)).toHaveProperty("reads");
		});

		it("keeps the reads of a file whose sleep inherits a variable naming the checkout, as it reads none", () => {
			const root = checkout();
			const body = spawns("sleep", ["0"], outsideDir(), {
				env: { RULES: root },
			});
			expect(untraced(root, body)).toHaveProperty("reads");
		});

		it("weighs only git's own variables on a real git outside the checkout", () => {
			const root = checkout();
			const real = execFileSync("sh", ["-c", "command -v git"], {
				encoding: "utf8",
			}).trim();
			const cwd = outsideDir();
			const other = spawns(real, ["--version"], cwd, { env: { RULES: root } });
			expect(untraced(root, other)).toHaveProperty("reads");
			const steered = spawns(real, ["--version"], cwd, {
				env: { GIT_DIR: path.join(root, ".git") },
			});
			expect(doubtOf(untraced(root, steered))).toMatch(
				/by its environment \(GIT_DIR\)/,
			);
		});
	});

	describe.skipIf(!STRACE)("under the tracer", () => {
		const traced = (root: string, body: string) =>
			readAudits(audited(root, TEST_FILE, body), root).get(TEST_FILE);

		it("holds the file a stub read by a variable's name, and voids nothing for one it did not", () => {
			const root = checkout();
			const stub = stubTool('#!/bin/sh\ncat "$RULES/settings.json"\n');
			const body = spawns(path.join(stub, "tool"), [], outsideDir(), {
				env: { RULES: path.join(root, ".claude") },
			});
			const audit = traced(root, body);
			expect(readsOf(audit).files).toContain(SETTINGS_FILE);
			expect(readsOf(audit).files).not.toContain("scripts/lib/hooks.js");
		});

		it("holds what a program file of the checkout's own read, run from outside by a variable every child inherits", () => {
			const root = checkout();
			write(root, "scripts/hook.sh", '#!/bin/sh\ncat "$RULES/settings.json"\n');
			fs.chmodSync(path.join(root, "scripts/hook.sh"), 0o755);
			const body = spawns(path.join(root, "scripts/hook.sh"), [], outsideDir());
			const log = audited(root, TEST_FILE, body, {
				env: { RULES: path.join(root, ".claude") },
			});
			expect(readsOf(readAudits(log, root).get(TEST_FILE)).files).toContain(
				SETTINGS_FILE,
			);
		});

		it("holds what a checkout script read that a shell found through PATH, from outside", () => {
			const root = checkout();
			write(
				root,
				"scripts/tool",
				`#!/bin/sh\ncat ${path.join(root, SETTINGS_FILE)}\n`,
			);
			fs.chmodSync(path.join(root, "scripts/tool"), 0o755);
			const body = spawns("sh", ["-c", "tool"], outsideDir(), {
				env: {
					PATH: `${path.join(root, "scripts")}${path.delimiter}${process.env.PATH}`,
				},
			});
			const files = readsOf(traced(root, body)).files;
			expect(files).toContain(SETTINGS_FILE);
			expect(files).toContain("scripts/tool");
		});

		it("holds the file a shell read off its sync input", () => {
			const root = checkout();
			const body = spawns("sh", ["-c", 'cat "$(cat)"'], outsideDir(), {
				input: path.join(root, SETTINGS_FILE),
			});
			expect(readsOf(traced(root, body)).files).toContain(SETTINGS_FILE);
		});

		it("holds the file a shell read by a relative spelling from outside", () => {
			const root = checkout();
			const cwd = outsideDir();
			const spelt = path.relative(cwd, path.join(root, SETTINGS_FILE));
			const body = spawns("sh", ["-c", `cat ${spelt}`], cwd);
			expect(readsOf(traced(root, body)).files).toContain(SETTINGS_FILE);
		});
	});
});
