// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readAudits } from "./read-audit.js";
import {
	audited,
	checkout,
	dirs,
	doubtOf,
	leftPipes,
	quoted,
	READS_SETTINGS,
	readsOf,
	readsTraced,
	runAudited,
	runsTool,
	STRACE,
	stubTool,
	TEST_FILE,
	write,
} from "./read-audit-testkit.ts";

describe.skipIf(!STRACE)("a child run under the tracer (#4966)", () => {
	it("delivers the exit of a traced child whose process group was killed, its pipes' readers with it, and leaves no pipe (#5218)", () => {
		const root = checkout();
		const body = [
			'const cp = require("node:child_process");',
			'const fs = require("node:fs");',
			"const dir = process.env.WFC_READ_AUDIT;",
			`const c = cp.spawn("sh", ["-c", "exec sleep 30"], { cwd: ${quoted(root)}, stdio: "inherit", detached: true });`,
			'c.on("exit", () => fs.writeSync(1, "exited\\n"));',
			"const poll = setInterval(() => {",
			"\tif (!fs.readdirSync(dir).some((f) => /\\.trace\\.1$/.test(f))) return;",
			"\tclearInterval(poll);",
			'\tprocess.kill(-c.pid, "SIGKILL");',
			"}, 5);",
		].join("\n");
		const { log, stdout } = runAudited(root, TEST_FILE, body);
		expect(stdout).toBe("exited\n");
		expect(leftPipes(log)).toEqual([]);
	});

	it("returns from a shell that left a detached process running, while it runs", () => {
		const root = checkout();
		const audit = readsTraced(
			root,
			[
				'const cp = require("node:child_process");',
				`const at = { cwd: ${quoted(root)}, encoding: "utf8" };`,
				`const r = cp.spawnSync("sh", ["-c", "setsid sh -c 'echo $$; exec sleep 30 </dev/null >/dev/null 2>&1' </dev/null 2>/dev/null &"], at);`,
				"const pid = Number(r.stdout);",
				"process.kill(pid, 0);",
				'process.kill(pid, "SIGKILL");',
			].join("\n"),
		);
		expect(audit).toHaveProperty("reads");
	});

	it("follows a Node child of a traced shell, and what that child spawns", () => {
		const root = checkout();
		write(
			root,
			"scripts/child.js",
			`require("node:child_process").execFileSync("cat", [".claude/settings.json"], { cwd: ${quoted(root)} });\n`,
		);
		const audit = readsTraced(
			root,
			`require("node:child_process").execFileSync("sh", ["-c", '"$0" scripts/child.js', process.execPath], { cwd: ${quoted(root)} });`,
		);
		expect(doubtOf(audit)).toBeUndefined();
		expect(readsOf(audit).files).toEqual(
			expect.arrayContaining([".claude/settings.json", "scripts/child.js"]),
		);
	});

	it("doubts a traced child that reads the repository's own state", () => {
		const root = checkout();
		const audit = readsTraced(
			root,
			`require("node:child_process").execSync("git status", { cwd: ${quoted(root)} });`,
		);
		expect(doubtOf(audit)).toMatch(
			/a traced child \(sh -c git status\) read this repository's git directory/,
		);
	});

	it.each([
		["by its path", "#!/bin/sh", (sh: string) => `${quoted(sh)}, []`, ""],
		[
			"through env, by its name off PATH",
			"#!/usr/bin/env bash",
			() => `"run.sh", []`,
			"scripts",
		],
	])(
		"holds what a shell script of the checkout run as the program itself, %s, reads off its own directory, where a tracer followed it (#4790 pass 3, #4982)",
		(_how, line, program, onPath) => {
			const root = checkout();
			write(root, "scripts/data.txt", "x\n");
			const sh = path.join(root, "scripts/run.sh");
			write(
				root,
				"scripts/run.sh",
				`${line}\ncat "$(dirname "$0")/data.txt"\n`,
			);
			fs.chmodSync(sh, 0o755);
			const tmp = fs.realpathSync(
				fs.mkdtempSync(path.join(os.tmpdir(), "rda-tmp-")),
			);
			dirs.push(tmp);
			const dir = quoted(path.join(root, onPath) + path.delimiter);
			const log = audited(
				root,
				TEST_FILE,
				`require("node:child_process").execFileSync(${program(sh)}, { cwd: ${quoted(tmp)}, env: { ...process.env, PATH: ${dir} + process.env.PATH } });`,
				{ env: { TMPDIR: tmp } },
			);
			const audit = readAudits(log, root).get(TEST_FILE);
			expect(doubtOf(audit)).toBeUndefined();
			expect(readsOf(audit).files).toEqual(
				expect.arrayContaining(["scripts/data.txt", "scripts/run.sh"]),
			);
		},
	);

	it("holds what a checkout script a shell was handed from outside the checkout reads off its own directory, where a tracer followed it", () => {
		const root = checkout();
		write(root, "scripts/data.txt", "x\n");
		write(root, "scripts/run.sh", 'cat "$(dirname "$0")/data.txt"\n');
		const audit = readsTraced(
			root,
			`require("node:child_process").execFileSync("sh", [${quoted(path.join(root, "scripts/run.sh"))}], { cwd: ${quoted(os.tmpdir())} });`,
		);
		expect(readsOf(audit).files).toEqual(
			expect.arrayContaining(["scripts/data.txt", "scripts/run.sh"]),
		);
	});

	it("holds what a shell script of the checkout reads off its own directory where a tracer followed it, as a stub", () => {
		const root = checkout();
		write(root, "scripts/data.txt", "x\n");
		const sh = path.join(root, "scripts/run.sh");
		write(
			root,
			"scripts/run.sh",
			'#!/bin/sh\ncat "$(dirname "$0")/data.txt"\n',
		);
		fs.chmodSync(sh, 0o755);
		const audit = readsTraced(
			root,
			`require("node:child_process").execFileSync(${quoted(sh)}, [], { cwd: ${quoted(os.tmpdir())} });`,
		);
		expect(readsOf(audit).files).toEqual(
			expect.arrayContaining(["scripts/data.txt", "scripts/run.sh"]),
		);
	});

	it("runs untraced, and doubts, a program that is no stub and no shell", () => {
		const root = checkout();
		const audit = readsTraced(
			root,
			`require("node:child_process").execFileSync("cat", ["scripts/lib/hooks.js"], { cwd: ${quoted(root)} });`,
		);
		expect(doubtOf(audit)).toMatch(
			/a child \(cat scripts\/lib\/hooks\.js\) ran in the checkout/,
		);
	});

	it("runs untraced, and doubts, a stub whose environment asks for no tracer", () => {
		const root = checkout();
		const body = runsTool(root, stubTool("#!/bin/sh\necho '{}'\n")).replace(
			"...process.env,",
			'...process.env, WFC_READ_AUDIT_UNTRACED: "1",',
		);
		expect(doubtOf(readsTraced(root, body))).toMatch(
			/a child \(tool api user\) ran in the checkout/,
		);
	});

	it("runs untraced, and doubts, a file the kernel will not run without a shell", () => {
		const root = checkout();
		const audit = readsTraced(root, runsTool(root, stubTool("echo '{}'\n")));
		expect(doubtOf(audit)).toMatch(
			/a child \(tool api user\) ran in the checkout/,
		);
	});
});

describe("a stub run in the checkout with no tracer (#4966)", () => {
	it("doubts the file, whatever the stub reads", () => {
		const root = checkout();
		const log = audited(
			root,
			TEST_FILE,
			runsTool(root, stubTool(READS_SETTINGS)),
			{
				trace: false,
			},
		);
		expect(doubtOf(readAudits(log, root).get(TEST_FILE))).toMatch(
			/a child \(tool api user\) ran in the checkout/,
		);
	});
});
