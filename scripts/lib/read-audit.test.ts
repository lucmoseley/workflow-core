// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { keptSpawn } from "./kept-spawn.js";
import { listingId } from "./listing-id.js";
import { present } from "./present-testkit.ts";
import { exitCodeOf } from "./process-fixture.ts";
import { install, readAudits, remove } from "./read-audit.js";
import {
	audited,
	checkout,
	dirs,
	doubtOf,
	quoted,
	READS_SETTINGS,
	readsOf,
	STRACE,
	TEST_FILE,
	write,
} from "./read-audit-testkit.ts";

it.runIf(process.env.CI)(
	"fails in CI where strace is missing, naming the install step (#5068)",
	() => {
		expect(
			STRACE,
			"strace was not found on PATH or failed its trial: install it in the workflow's test job",
		).not.toBeNull();
	},
);

describe("what a test file reads, as the audit sees it", () => {
	it("beats once per owner it judges, so a long read is never silence (#7658)", () => {
		const root = checkout();
		const log = audited(root, TEST_FILE, 'require("./lib/hooks.js")();');
		let beats = 0;

		const audits = readAudits(log, root, {
			pace: { beat: () => beats++, spent: () => false },
		});

		expect(beats).toBe(1);
		expect(readsOf(audits.get(TEST_FILE)).files).toContain(
			"scripts/lib/hooks.js",
		);
	});

	it("reads no owner once its pace is spent (#7658)", () => {
		const root = checkout();
		const log = audited(root, TEST_FILE, 'require("./lib/hooks.js")();');

		const audits = readAudits(log, root, {
			pace: { beat: () => undefined, spent: () => true },
		});

		expect(audits.size).toBe(0);
	});

	it("holds a file a helper read through its default root", () => {
		const root = checkout();
		const log = audited(root, TEST_FILE, 'require("./lib/hooks.js")();');
		const audit = readAudits(log, root).get(TEST_FILE);
		expect(readsOf(audit).files).toEqual(
			expect.arrayContaining([".claude/settings.json", "scripts/lib/hooks.js"]),
		);
	});

	it("holds a listing with the names it returned, and an absent path as absent", () => {
		const root = checkout();
		const log = audited(
			root,
			TEST_FILE,
			[
				'const fs = require("node:fs");',
				'const path = require("node:path");',
				'const r = path.resolve(__dirname, "..");',
				'fs.readdirSync(path.join(r, ".claude/skills"));',
				'fs.existsSync(path.join(r, "docs/agents/rules/review-a.txt"));',
				'fs.statSync(path.join(r, ".claude"));',
			].join("\n"),
		);
		const reads = readsOf(readAudits(log, root).get(TEST_FILE));
		expect(reads.lists).toEqual({
			".claude/skills": listingId(["one", "two"]),
		});
		expect(reads.absent).toEqual(["docs/agents/rules/review-a.txt"]);
		expect(reads.dirs).toEqual([".claude"]);
	});

	it("keeps the reads of a file whose worker sits in the checkout when the suite setup asks git its local variables, where an untraced git run in the checkout is still doubted (#6627)", () => {
		const root = checkout();
		const log = audited(
			root,
			TEST_FILE,
			[
				`process.chdir(${JSON.stringify(root)});`,
				`require(${JSON.stringify(path.join(__dirname, "git-local-env.js"))}).readGitLocalEnvVars();`,
			].join("\n"),
		);
		expect(doubtOf(readAudits(log, root).get(TEST_FILE))).toBeUndefined();
	});

	it("charges a Node child's reads to the file that spawned it", () => {
		const root = checkout();
		write(root, "scripts/child.js", 'require("./lib/hooks.js")();\n');
		const log = audited(
			root,
			TEST_FILE,
			`require("node:child_process").execFileSync(process.execPath, [${JSON.stringify(path.join(root, "scripts/child.js"))}]);`,
		);
		const reads = readsOf(readAudits(log, root).get(TEST_FILE));
		expect(reads.files).toEqual(
			expect.arrayContaining([".claude/settings.json", "scripts/child.js"]),
		);
	});

	it("doubts a checkout script a shell child no tracer followed ran from outside the checkout, which reads off its own directory, and one run in the checkout (#4790 pass 3)", () => {
		const root = checkout();
		write(root, "scripts/data.txt", "x\n");
		write(root, "scripts/run.sh", 'cat "$(dirname "$0")/data.txt"\n');
		const spawn = (cwd: string) =>
			`require("node:child_process").execFileSync("bash", [${JSON.stringify(path.join(root, "scripts/run.sh"))}], { cwd: ${JSON.stringify(cwd)} });`;
		const outside = audited(root, TEST_FILE, spawn(os.tmpdir()), {
			trace: false,
		});
		expect(doubtOf(readAudits(outside, root).get(TEST_FILE))).toMatch(
			/a shell child \(bash .*run\.sh\) ran a checkout script that no tracer followed/,
		);
		const inside = audited(root, TEST_FILE, spawn(root), { trace: false });
		expect(doubtOf(readAudits(inside, root).get(TEST_FILE))).toMatch(
			/ran in the checkout/,
		);
	});

	describe("a program run in the checkout that no tracer follows (#4932)", () => {
		const run = (
			root: string,
			program: string,
			args: string[],
			env: Record<string, string> = {},
		) =>
			readAudits(
				audited(
					root,
					TEST_FILE,
					`try { require("node:child_process").execFileSync(${JSON.stringify(program)}, ${JSON.stringify(args)}, { cwd: ${JSON.stringify(root)}, stdio: "ignore" }); } catch {}`,
					{ env, trace: false },
				),
				root,
			).get(TEST_FILE);

		it("keeps the reads of a file that only sleeps, or asks bash its version", () => {
			const root = checkout();
			expect(run(root, "sleep", ["0"])).toHaveProperty("reads");
			expect(run(root, "bash", ["--version"])).toHaveProperty("reads");
		});

		it("doubts a program that reads what a word names, whose reads stay unbounded", () => {
			const root = checkout();
			expect(doubtOf(run(root, "cat", ["scripts/lib/hooks.js"]))).toMatch(
				/a child \(cat scripts\/lib\/hooks\.js\) ran in the checkout/,
			);
		});

		it("doubts a sleep a test could have written, found on PATH in the checkout or through a link to there", () => {
			const root = checkout();
			const sleepOn = (dir: string) =>
				doubtOf(
					run(root, "sleep", ["0"], {
						PATH: `${dir}${path.delimiter}${process.env.PATH}`,
					}),
				);
			write(root, "bin/sleep", "#!/bin/sh\ncat .claude/settings.json\n");
			fs.chmodSync(path.join(root, "bin/sleep"), 0o755);
			expect(sleepOn(path.join(root, "bin"))).toMatch(/ran in the checkout/);

			const linked = fs.mkdtempSync(path.join(os.homedir(), ".rda-link-"));
			try {
				fs.symlinkSync(
					path.join(root, "bin/sleep"),
					path.join(linked, "sleep"),
				);
				expect(sleepOn(linked)).toMatch(/ran in the checkout/);
			} finally {
				fs.rmSync(linked, { recursive: true, force: true });
			}
		});

		it("doubts a stub sleep in the suite's temporary directory, run by a child a test moved to a TMPDIR of its own (#5072)", () => {
			const root = checkout();
			const stubs = fs.mkdtempSync(path.join(os.tmpdir(), "rda-stub-"));
			const own = fs.mkdtempSync(path.join(os.tmpdir(), "rda-own-"));
			dirs.push(stubs, own);
			fs.writeFileSync(path.join(stubs, "sleep"), READS_SETTINGS, {
				mode: 0o755,
			});
			const inner = `require("node:child_process").execFileSync("sleep", ["0"], { cwd: ${quoted(root)}, env: { ...process.env, PATH: ${quoted(stubs + path.delimiter)} + process.env.PATH }, stdio: "ignore" });`;
			const body = `require("node:child_process").execFileSync(process.execPath, ["-e", ${quoted(inner)}], { cwd: ${quoted(os.tmpdir())}, env: { ...process.env, TMPDIR: ${quoted(own)} } });`;
			expect(
				doubtOf(
					readAudits(
						audited(root, TEST_FILE, body, { trace: false }),
						root,
					).get(TEST_FILE),
				),
			).toMatch(/a child \(sleep 0\) ran in the checkout/);
		});

		it("skips a file of the program's name that cannot be run, as the exec does", () => {
			const root = checkout();
			write(root, "bin/sleep", "not a program\n");
			expect(
				run(root, "sleep", ["0"], {
					PATH: `${path.join(root, "bin")}${path.delimiter}${process.env.PATH}`,
				}),
			).toHaveProperty("reads");
		});
	});

	it("runs a node-shebang child whose name has an extension node does not know", () => {
		const root = checkout();
		const stub = path.join(
			fs.mkdtempSync(path.join(os.tmpdir(), "rda-exe-")),
			"typeperf.exe",
		);
		dirs.push(path.dirname(stub));
		fs.writeFileSync(stub, "#!/usr/bin/env node\nprocess.exit(0);\n", {
			mode: 0o755,
		});
		audited(
			root,
			TEST_FILE,
			`require("node:child_process").execFileSync(${JSON.stringify(stub)});`,
		);
	});

	it("doubts an untraced Node child spawned without the audit on", () => {
		const root = checkout();
		write(root, "scripts/child.js", 'require("./lib/hooks.js")();\n');
		const log = audited(
			root,
			TEST_FILE,
			`require("node:child_process").execFileSync(process.execPath, [${JSON.stringify(path.join(root, "scripts/child.js"))}], { env: { PATH: process.env.PATH } });`,
			{ trace: false },
		);
		expect(doubtOf(readAudits(log, root).get(TEST_FILE))).toMatch(
			/without the audit/,
		);
	});
});

describe("arming", () => {
	it("puts the preload on NODE_OPTIONS beside what was there, and arms no nested run", () => {
		const root = checkout();
		const env: NodeJS.ProcessEnv = { NODE_OPTIONS: "--max-old-space-size=99" };
		const dir = present(install(root, env));
		dirs.push(dir);
		const preload = path.join(__dirname, "read-audit-preload.js");
		expect(env.NODE_OPTIONS).toBe(
			`--max-old-space-size=99 --import=${JSON.stringify(pathToFileURL(preload).href)}`,
		);
		expect(install(root, { WFC_READ_AUDIT_OWNER: "1" })).toBeNull();
		remove(dir);
		expect(fs.existsSync(dir)).toBe(false);
	});

	it("removes the directory a run killed mid-audit left, once stale, and never a live run's (#5046)", async () => {
		const root = checkout();
		const arm = () => {
			const child = keptSpawn("signal").spawn(
				process.execPath,
				[
					"-e",
					`const d = require(${quoted(path.join(__dirname, "read-audit.js"))}).install(${quoted(root)}, {}, { write: () => true }); process.stdout.write(d + "\\n"); setInterval(() => {}, 1000);`,
				],
				{ stdio: ["ignore", "pipe", "inherit"] },
			);
			return new Promise<{ dir: string; child: typeof child }>((done) => {
				let out = "";
				child.stdout.on("data", (b) => {
					out += b;
					if (out.endsWith("\n")) done({ dir: out.trim(), child });
				});
			});
		};
		const killed = await arm();
		dirs.push(killed.dir);
		const live = await arm();
		dirs.push(live.dir);
		try {
			const ended = exitCodeOf(killed.child);
			killed.child.kill("SIGKILL");
			await ended;
			const fresh = fs.mkdtempSync(
				path.join(os.tmpdir(), `wfc-read-audit-${killed.child.pid}-`),
			);
			dirs.push(fresh);
			const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
			fs.utimesSync(killed.dir, old, old);
			fs.utimesSync(live.dir, old, old);
			expect(fs.existsSync(killed.dir)).toBe(true);
			const next = present(install(root, {}, { write: () => true }));
			dirs.push(next);
			expect(fs.existsSync(killed.dir)).toBe(false);
			expect(fs.existsSync(live.dir)).toBe(true);
			expect(fs.existsSync(fresh)).toBe(true);
			expect(fs.existsSync(next)).toBe(true);
		} finally {
			live.child.kill("SIGKILL");
		}
	});

	it("leaves a stale directory naming no pid (#5046)", () => {
		const other = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-read-audit-"));
		dirs.push(other);
		const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
		fs.utimesSync(other, old, old);
		dirs.push(present(install(checkout(), {}, { write: () => true })));
		expect(fs.existsSync(other)).toBe(true);
	});

	it("names no tracer where the run's PATH holds none", () => {
		const env: NodeJS.ProcessEnv = {
			PATH: os.tmpdir(),
			WFC_READ_AUDIT_STRACE: "/usr/bin/strace",
		};
		const said: string[] = [];
		dirs.push(
			present(install(checkout(), env, { write: (s: string) => said.push(s) })),
		);
		expect(env.WFC_READ_AUDIT_STRACE).toBeUndefined();
		expect(said.join("")).toMatch(
			/no working strace .* records no pass-store row/,
		);
	});
});
