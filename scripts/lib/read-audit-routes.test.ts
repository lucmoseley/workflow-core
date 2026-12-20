// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readAudits } from "./read-audit.js";
import {
	audited,
	checkout,
	childLinks,
	doubtOf,
	outsideDir,
	quoted,
	SETTINGS_FILE,
	stubTool,
	TEST_FILE,
	untraced,
} from "./read-audit-testkit.ts";

describe("the routes still open after #4982 (#4997)", () => {
	describe("input written to a child's pipe once it runs", () => {
		const writes = (cwd: string, chunks: string[]) =>
			[
				`const c = require("node:child_process").spawn("cat", [], { cwd: ${quoted(cwd)}, stdio: ["pipe", "ignore", "ignore"] });`,
				...chunks.map((chunk) => `c.stdin.write(${quoted(chunk)});`),
				"c.stdin.end();",
			].join("\n");

		it("doubts a checkout path written whole, as a buffer, or split across two writes", () => {
			const root = checkout();
			const cwd = outsideDir();
			const file = path.join(root, SETTINGS_FILE);
			const cut = Math.floor(file.length / 2);
			for (const chunks of [[file], [file.slice(0, cut), file.slice(cut)]])
				expect(doubtOf(untraced(root, writes(cwd, chunks)))).toMatch(
					/a child \(cat \) was written a path in the checkout down a pipe/,
				);
			const asBuffer = writes(cwd, []).replace(
				"c.stdin.end();",
				`c.stdin.end(Buffer.from(${quoted(file)}));`,
			);
			expect(doubtOf(untraced(root, asBuffer))).toMatch(/down a pipe/);
		});

		it("doubts a bare name written down a pipe again once a child linked it into the checkout mid-stream (#7786)", () => {
			const root = checkout();
			const cwd = outsideDir();
			const linked = writes(cwd, ["in\n", "in\n"]).replace(
				'c.stdin.write("in\\n");',
				`c.stdin.write("in\\n");\n${childLinks(root, path.join(cwd, "in"))}`,
			);
			expect(linked).toContain("execFileSync");
			expect(
				doubtOf(untraced(root, writes(cwd, ["in\n", "in\n"]))) ?? "",
			).not.toMatch(/down a pipe/);
			expect(doubtOf(untraced(root, linked))).toMatch(/down a pipe/);
		});

		it("doubts a checkout path written down a pipe on a descriptor past the standard three", () => {
			const root = checkout();
			const file = path.join(root, SETTINGS_FILE);
			const body = `const c = require("node:child_process").spawn("cat", [], { cwd: ${quoted(outsideDir())}, stdio: ["ignore", "ignore", "ignore", "pipe"] });\nc.stdio[3].on("error", () => {});\nc.stdio[3].end(${quoted(file)});`;
			expect(doubtOf(untraced(root, body))).toMatch(
				/a child \(cat \) was written a path in the checkout down a pipe/,
			);
		});

		it("keeps the reads of a file that writes a child only its own scratch, or nothing of the checkout", () => {
			const root = checkout();
			const cwd = outsideDir();
			const body = [
				`const scratch = require("node:fs").mkdtempSync(${quoted(path.join(root, "tmp-"))});`,
				writes(cwd, ["plain text\n"]).replace(
					"c.stdin.end();",
					"c.stdin.end(scratch);",
				),
			].join("\n");
			expect(untraced(root, body)).toHaveProperty("reads");
		});
	});

	describe("a relative path glued behind a prefix", () => {
		it("doubts a link glued to a short option or an @file with no slash before it, with or without a path after", () => {
			const root = checkout();
			const cwd = outsideDir();
			fs.symlinkSync(root, path.join(cwd, "in"));
			const spawns = (args: string[]) =>
				`try { require("node:child_process").execFileSync("ls", ${quoted(args)}, { cwd: ${quoted(cwd)}, stdio: "ignore" }); } catch {}`;
			for (const word of ["-Iin/.claude", "-Iin", "@in/.claude"])
				expect(doubtOf(untraced(root, spawns([word])))).toMatch(
					/a child \(ls .*\) was handed a path in the checkout$/,
				);
			expect(untraced(root, spawns(["-Ino-such/x"]))).toHaveProperty("reads");
		});

		it("keeps the reads of a child handed a plain value or long option whose tail is a name its directory holds (#5049)", () => {
			const root = checkout();
			const cwd = outsideDir();
			fs.symlinkSync(root, path.join(cwd, "in"));
			const body = `try { require("node:child_process").execFileSync("ls", ["main", "--login", "--ref=main"], { cwd: ${quoted(cwd)}, env: { ...process.env, BRANCH: "admin" }, stdio: "ignore" }); } catch {}`;
			const log = audited(root, TEST_FILE, body, {
				env: { REF: "main" },
				trace: false,
			});
			expect(readAudits(log, root).get(TEST_FILE)).toHaveProperty("reads");
		});

		it("doubts `..` stuck to a short-option cluster from a scratch directory, which names the checkout", () => {
			const root = checkout();
			const body = [
				`const scratch = require("node:fs").mkdtempSync(${quoted(path.join(root, "tmp-"))});`,
				'try { require("node:child_process").execFileSync("ls", ["-dI.."], { cwd: scratch, stdio: "ignore" }); } catch {}',
			].join("\n");
			expect(doubtOf(untraced(root, body))).toMatch(
				/a child \(ls -dI\.\.\) was handed a path in the checkout$/,
			);
		});
	});

	describe("a program measured to read no variable, run on a settled one", () => {
		const settled = (root: string, body: string) =>
			readAudits(
				audited(
					root,
					TEST_FILE,
					`globalThis.__wfcReadAudit.settle();\n${body}`,
					{
						env: { RULES: path.join(root, ".claude") },
						trace: false,
					},
				),
				root,
			).get(TEST_FILE);
		const tar = (cwd: string, args: string[], env = {}) =>
			`try { require("node:child_process").execFileSync("tar", ${quoted(args)}, { cwd: ${quoted(cwd)}, env: { ...process.env, ...${quoted(env)} }, stdio: "ignore" }); } catch {}`;

		it("keeps a plain tar, and doubts one asked to run a command", () => {
			const root = checkout();
			const cwd = outsideDir();
			fs.writeFileSync(path.join(cwd, "a.txt"), "a\n");
			execFileSync("tar", ["-cf", "a.tar", "a.txt"], { cwd });
			expect(settled(root, tar(cwd, ["-tf", "a.tar"]))).toHaveProperty("reads");
			const args = ["--to-command=cat", "-xf", "a.tar"];
			expect(doubtOf(settled(root, tar(cwd, args)))).toMatch(
				/a child \(tar .*\) was handed a path in the checkout by its environment \(RULES\)/,
			);
		});

		it("doubts one whose PATH the test changed, which steers what it runs", () => {
			const root = checkout();
			const cwd = outsideDir();
			fs.writeFileSync(path.join(cwd, "a.txt"), "a\n");
			execFileSync("tar", ["-cf", "a.tar", "a.txt"], { cwd });
			const stub = stubTool("#!/bin/sh\nexit 0\n");
			const env = { PATH: `${stub}${path.delimiter}${process.env.PATH}` };
			expect(doubtOf(settled(root, tar(cwd, ["-tf", "a.tar"], env)))).toMatch(
				/by its environment \(RULES\)/,
			);
		});

		// guess, #4997
		const systemctl = (cwd: string, args: string[], env = {}) =>
			`try { require("node:child_process").execFileSync("systemctl", ${quoted(["--user", ...args, "--no-ask-password", "no-such.service"])}, { cwd: ${quoted(cwd)}, env: { ...process.env, EDITOR: "true", SYSTEMD_EDITOR: "true", ...${quoted(env)} }, stdio: "ignore", timeout: 10000 }); } catch {}`;

		it("keeps a plain systemctl", () => {
			const root = checkout();
			const cwd = outsideDir();
			expect(settled(root, systemctl(cwd, ["is-active"]))).toHaveProperty(
				"reads",
			);
		});
	});
});
