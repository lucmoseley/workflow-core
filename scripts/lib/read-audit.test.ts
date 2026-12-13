// @vitest-environment node

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { defineTemplate, emptyRepoTemplate } from "./git-fixture.ts";
import { parseJsonl } from "./jsonl.js";
import { keptSpawn } from "./kept-spawn.js";
import { listingId } from "./listing-id.js";
import { noop } from "./noop.js";
import { lookup, record } from "./pass-store.js";
import { watched } from "./pass-store-testkit.ts";
import { present } from "./present-testkit.ts";
import { exitCodeOf } from "./process-fixture.ts";
import type { Audit, Reads } from "./read-audit.js";
import { install, readAudits, remove } from "./read-audit.js";
import { buildGitEventsReader } from "./read-audit-git-events.js";
import { buildVerdictOf } from "./read-audit-provenance.js";
import { awaitCopied, findStrace } from "./read-audit-trace.js";
import { EDGES_FILE } from "./test-pass-marker.js";

const doubtOf = (audit: Audit | undefined) => {
	if (!audit) throw new Error("no audit was read");
	return "doubt" in audit ? audit.doubt : undefined;
};

const readsOf = (audit: Audit | undefined): Reads => {
	if (!audit) throw new Error("no audit was read");
	if ("doubt" in audit) throw new Error(`the audit doubts: ${audit.doubt}`);
	return audit.reads;
};

const GUARD_DIR = path.join(__dirname, "host-git-guard");

const STRACE = (() => {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rda-")));
	try {
		return findStrace(dir, process.env);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
})();
it.runIf(process.env.CI)(
	"fails in CI where strace is missing, naming the install step (#5068)",
	() => {
		expect(
			STRACE,
			"strace was not found on PATH or failed its trial: install it in the workflow's test job",
		).not.toBeNull();
	},
);
const quoted = JSON.stringify;
const childLinks = (target: string, link: string) =>
	`require("node:child_process").execFileSync(process.execPath, ["-e", ${quoted(`require("node:fs").symlinkSync(${quoted(target)}, ${quoted(link)})`)}]);`;

const dirs: string[] = [];
afterEach(() => {
	while (dirs.length > 0)
		fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});

const git = (dir: string, ...args: string[]) =>
	execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

function write(dir: string, file: string, text: string) {
	fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
	fs.writeFileSync(path.join(dir, file), text);
}

const emptyRepo = defineTemplate(emptyRepoTemplate);

const seededCheckout = defineTemplate((dir) => {
	git(dir, "init", "-q", "-b", "main");
	write(dir, ".claude/settings.json", '{"hooks":{}}\n');
	write(dir, ".claude/skills/one/SKILL.md", "one\n");
	write(dir, ".claude/skills/two/SKILL.md", "two\n");
	write(
		dir,
		"scripts/lib/hooks.js",
		[
			'const fs = require("node:fs");',
			'const path = require("node:path");',
			'const coreRoot = () => path.resolve(__dirname, "../..");',
			"module.exports = (root = coreRoot()) =>",
			'\tfs.readFileSync(path.join(root, ".claude/settings.json"), "utf8");',
			"",
		].join("\n"),
	);
});

function checkout() {
	const dir = seededCheckout.instantiate(
		fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rda-"))),
	);
	dirs.push(dir);
	return dir;
}

const HARNESS_VAR =
	/^(PATH|HOME|TMPDIR|LANG|LC_\w+)$|^(WFC_|GIT_|CLAUDE_|MEMWATCH_)/;
const harnessEnv = () =>
	Object.fromEntries(
		Object.entries(process.env).filter(([name]) => HARNESS_VAR.test(name)),
	);

interface AuditOpts {
	env?: Record<string, string>;
	trace?: boolean;
	settle?: boolean;
}

const audited = (root: string, file: string, body: string, opts?: AuditOpts) =>
	runAudited(root, file, body, opts).log;

function runAudited(
	root: string,
	file: string,
	body: string,
	{ env = {}, trace = true, settle = true }: AuditOpts = {},
) {
	const scope: NodeJS.ProcessEnv = { ...harnessEnv(), ...env };
	delete scope.WFC_READ_AUDIT_OWNER;
	delete scope.NODE_OPTIONS;
	const log = present(install(root, scope, { write: () => true }));
	if (!trace) delete scope.WFC_READ_AUDIT_STRACE;
	dirs.push(log);
	write(
		root,
		file,
		`${settle ? "globalThis.__wfcReadAudit.settle();\n" : ""}globalThis.__wfcReadAudit.claim(${JSON.stringify(path.join(root, file))});\n${body}\n`,
	);
	const r = keptSpawn("boundary").spawnSync(
		process.execPath,
		[path.join(root, file)],
		{
			cwd: os.tmpdir(),
			env: scope,
			encoding: "utf8",
		},
	);
	expect(r.stderr).toBe("");
	expect(r.status).toBe(0);
	return { log: log as string, stdout: r.stdout };
}

const T = "scripts/x.test.js";

const fakeClock = () => {
	const c = {
		t: 0,
		now: () => c.t,
		sleep: (ms: number) => {
			c.t += ms;
		},
	};
	return c;
};

const NOTHING = buildVerdictOf({
	root: "/nonexistent",
	tmps: [],
	realpath: fs.realpathSync,
})({ file: "", bin: [], args: [], envPairs: [], audited: false, standing: {} });
const buildProv = (is: Record<string, boolean> = {}) => ({ ...NOTHING, ...is });

const buildGuarded = (root: string) => ({
	PATH: `${GUARD_DIR}${path.delimiter}${process.env.PATH}`,
	WFC_HOST_GIT_DIR: git(
		root,
		"rev-parse",
		"--path-format=absolute",
		"--git-common-dir",
	),
});

describe("what a test file reads, as the audit sees it", () => {
	it("beats once per owner it judges, so a long read is never silence (#7658)", () => {
		const root = checkout();
		const log = audited(root, T, 'require("./lib/hooks.js")();');
		let beats = 0;

		const audits = readAudits(log, root, {
			pace: { beat: () => beats++, spent: () => false },
		});

		expect(beats).toBe(1);
		expect(readsOf(audits.get(T)).files).toContain("scripts/lib/hooks.js");
	});

	it("reads no owner once its pace is spent (#7658)", () => {
		const root = checkout();
		const log = audited(root, T, 'require("./lib/hooks.js")();');

		const audits = readAudits(log, root, {
			pace: { beat: () => undefined, spent: () => true },
		});

		expect(audits.size).toBe(0);
	});

	it("holds a file a helper read through its default root", () => {
		const root = checkout();
		const log = audited(root, T, 'require("./lib/hooks.js")();');
		const audit = readAudits(log, root).get(T);
		expect(readsOf(audit).files).toEqual(
			expect.arrayContaining([".claude/settings.json", "scripts/lib/hooks.js"]),
		);
	});

	it("holds a listing with the names it returned, and an absent path as absent", () => {
		const root = checkout();
		const log = audited(
			root,
			T,
			[
				'const fs = require("node:fs");',
				'const path = require("node:path");',
				'const r = path.resolve(__dirname, "..");',
				'fs.readdirSync(path.join(r, ".claude/skills"));',
				'fs.existsSync(path.join(r, "docs/agents/rules/review-a.txt"));',
				'fs.statSync(path.join(r, ".claude"));',
			].join("\n"),
		);
		const reads = readsOf(readAudits(log, root).get(T));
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
			T,
			[
				`process.chdir(${JSON.stringify(root)});`,
				`require(${JSON.stringify(path.join(__dirname, "git-local-env.js"))}).readGitLocalEnvVars();`,
			].join("\n"),
		);
		expect(doubtOf(readAudits(log, root).get(T))).toBeUndefined();
	});

	it("charges a Node child's reads to the file that spawned it", () => {
		const root = checkout();
		write(root, "scripts/child.js", 'require("./lib/hooks.js")();\n');
		const log = audited(
			root,
			T,
			`require("node:child_process").execFileSync(process.execPath, [${JSON.stringify(path.join(root, "scripts/child.js"))}]);`,
		);
		const reads = readsOf(readAudits(log, root).get(T));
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
		const outside = audited(root, T, spawn(os.tmpdir()), { trace: false });
		expect(doubtOf(readAudits(outside, root).get(T))).toMatch(
			/a shell child \(bash .*run\.sh\) ran a checkout script that no tracer followed/,
		);
		const inside = audited(root, T, spawn(root), { trace: false });
		expect(doubtOf(readAudits(inside, root).get(T))).toMatch(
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
					T,
					`try { require("node:child_process").execFileSync(${JSON.stringify(program)}, ${JSON.stringify(args)}, { cwd: ${JSON.stringify(root)}, stdio: "ignore" }); } catch {}`,
					{ env, trace: false },
				),
				root,
			).get(T);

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
					readAudits(audited(root, T, body, { trace: false }), root).get(T),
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
			T,
			`require("node:child_process").execFileSync(${JSON.stringify(stub)});`,
		);
	});

	it("doubts an untraced Node child spawned without the audit on", () => {
		const root = checkout();
		write(root, "scripts/child.js", 'require("./lib/hooks.js")();\n');
		const log = audited(
			root,
			T,
			`require("node:child_process").execFileSync(process.execPath, [${JSON.stringify(path.join(root, "scripts/child.js"))}], { env: { PATH: process.env.PATH } });`,
			{ trace: false },
		);
		expect(doubtOf(readAudits(log, root).get(T))).toMatch(/without the audit/);
	});

	it("keeps a read-only git call on the checkout's repository to run again, and doubts one moved onto it by -C", () => {
		const root = checkout();
		const env = buildGuarded(root);
		const call = (cwd: string, args: string[]) =>
			`require("node:child_process").execFileSync("git", ${JSON.stringify(args)}, { cwd: ${JSON.stringify(cwd)} });`;
		const fixture = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "rda-own-")),
		);
		dirs.push(fixture);
		emptyRepo.instantiate(fixture);
		const own = audited(root, T, call(fixture, ["status"]), { env });
		expect(readsOf(readAudits(own, root).get(T)).git).toEqual([]);
		const listed = audited(
			root,
			T,
			call(path.join(root, "scripts"), ["ls-files", "-z"]),
			{ env },
		);
		const listing = execFileSync("git", ["ls-files", "-z"], {
			cwd: path.join(root, "scripts"),
		});
		expect(readsOf(readAudits(listed, root).get(T)).git).toEqual([
			{
				cwd: "scripts",
				args: ["ls-files", "-z"],
				answer: `0:${createHash("sha1").update(listing).digest("hex")}`,
			},
		]);
		const steered = audited(root, T, call(fixture, ["-C", root, "ls-files"]), {
			env,
		});
		expect(doubtOf(readAudits(steered, root).get(T))).toMatch(
			/^a git call \(git -C /,
		);
	});

	const lsFiles = (cwd: string, set: Record<string, string | null>) =>
		[
			"const env = { ...process.env };",
			`for (const [k, v] of Object.entries(${JSON.stringify(set)})) if (v === null) delete env[k]; else env[k] = v;`,
			`require("node:child_process").execFileSync("git", ["ls-files", "-o", "--exclude-standard"], { cwd: ${JSON.stringify(cwd)}, env });`,
		].join("\n");

	it.each([
		["HOME", { HOME: os.tmpdir() }],
		["GIT_CONFIG_GLOBAL", { GIT_CONFIG_GLOBAL: "/dev/null" }],
		["HOME", { HOME: null }],
		["TZ", { TZ: "Pacific/Chatham" }],
		["LANGUAGE", { LANGUAGE: "de" }],
		["LANG", { LANG: "C" }],
		["LC_ALL", { LC_ALL: "C" }],
		["XDG_CONFIG_HOME", { XDG_CONFIG_HOME: os.tmpdir() }],
	] as const)(
		"doubts a checkout git call a test steered by %s apart from the settled environment (#5017)",
		(name, set) => {
			const root = checkout();
			const log = audited(root, T, lsFiles(root, set), {
				env: buildGuarded(root),
			});
			expect(doubtOf(readAudits(log, root).get(T))).toBe(
				`a git call (git ls-files -o --exclude-standard) ran under a variable that steers git (${name})`,
			);
		},
	);

	it("weighs no git call made before the setup settled, which is the setup's own (#5017)", () => {
		const root = checkout();
		const body = `${lsFiles(root, { HOME: os.tmpdir() })}\nglobalThis.__wfcReadAudit.settle();`;
		const log = audited(root, T, body, {
			env: buildGuarded(root),
			settle: false,
		});
		expect(readsOf(readAudits(log, root).get(T)).git).toHaveLength(1);
	});

	it("weighs the owner's settled environment, not one a Node child of it settled (#5017)", () => {
		const root = checkout();
		const home = JSON.stringify(os.tmpdir());
		const body = [
			`require("node:child_process").execFileSync(process.execPath, ["-e", "globalThis.__wfcReadAudit.settle()"], { env: { ...process.env, HOME: ${home} } });`,
			lsFiles(root, { HOME: os.tmpdir() }),
		].join("\n");
		const log = audited(root, T, body, {
			env: buildGuarded(root),
			trace: false,
		});
		expect(doubtOf(readAudits(log, root).get(T))).toMatch(
			/ran under a variable that steers git \(HOME\)/,
		);
	});

	it("keeps a checkout git call under the settled environment, an unsteering variable set, and passes a scratch repository's git under GIT_AUTHOR_NAME (#5017)", () => {
		const root = checkout();
		const kept = audited(root, T, lsFiles(root, { WFC_UNSTEERING: "1" }), {
			env: buildGuarded(root),
		});
		expect(readsOf(readAudits(kept, root).get(T)).git).toHaveLength(1);
		const fixture = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "rda-own-")),
		);
		dirs.push(fixture);
		emptyRepo.instantiate(fixture);
		const own = audited(
			root,
			T,
			lsFiles(fixture, { GIT_AUTHOR_NAME: "T", HOME: os.tmpdir() }),
			{ env: buildGuarded(root) },
		);
		expect(readsOf(readAudits(own, root).get(T)).git).toEqual([]);
	});

	it("doubts an untraced git run by absolute path in the checkout, which no guard logs", () => {
		const root = checkout();
		const real = execFileSync("sh", ["-c", "command -v git"], {
			encoding: "utf8",
		}).trim();
		const log = audited(
			root,
			T,
			`require("node:child_process").execFileSync(${JSON.stringify(real)}, ["status"], { cwd: ${JSON.stringify(root)} });`,
			{
				env: { PATH: `${GUARD_DIR}${path.delimiter}${process.env.PATH}` },
				trace: false,
			},
		);
		expect(doubtOf(readAudits(log, root).get(T))).toMatch(
			/ran in the checkout/,
		);
	});
});

function stubTool(text: string) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rda-stub-"));
	dirs.push(dir);
	fs.writeFileSync(path.join(dir, "tool"), text, { mode: 0o755 });
	return dir;
}

const runsTool = (root: string, stub: string) =>
	`require("node:child_process").execFileSync("tool", ["api", "user"], { cwd: ${quoted(root)}, env: { ...process.env, PATH: ${quoted(stub + path.delimiter)} + process.env.PATH } });`;

const READS_SETTINGS = "#!/bin/sh\ncat .claude/settings.json\n";

describe("waiting out a traced child's copied output (#5218)", () => {
	const fail = (code: string) => Object.assign(new Error(code), { code });
	const fifos = (reads: Record<string, number>) => {
		const unlinked: string[] = [];
		const probed: string[] = [];
		const io = {
			openSync: (abs: string) => {
				probed.push(abs);
				if (!(abs in reads)) throw fail("ENOENT");
				if (reads[abs]-- > 0) return 7;
				throw fail("ENXIO");
			},
			closeSync: noop,
			unlinkSync: (abs: string) => {
				unlinked.push(abs);
				delete reads[abs];
			},
		};
		return { io, unlinked, probed };
	};

	it("returns at once on outputs already copied, and probes only the outputs it is named", () => {
		const clock = fakeClock();
		const { io, probed } = fifos({});
		awaitCopied("/t", [2], io, clock);
		expect(clock.t).toBe(0);
		expect(probed).toEqual(["/t.2"]);
	});

	it("waits while a pipe has its reader, and removes one whose reader is gone", () => {
		const clock = fakeClock();
		const { io, unlinked } = fifos({ "/t.1": 0, "/t.2": 3 });
		awaitCopied("/t", [1, 2], io, clock);
		expect(clock.t).toBe(15);
		expect(unlinked).toEqual(["/t.1", "/t.2"]);
	});

	it("gives up at its ceiling on a pipe whose reader stays", () => {
		const clock = fakeClock();
		const { io } = fifos({ "/t.1": Number.POSITIVE_INFINITY });
		awaitCopied("/t", [1], io, clock);
		expect(clock.t).toBe(2000);
	});
});

describe.skipIf(!STRACE)("a child run under the tracer (#4966)", () => {
	const reads = (root: string, body: string) =>
		readAudits(audited(root, T, body), root).get(T);

	it("keeps the reads of a file whose stub reads nothing of the checkout, and holds the file a stub does read", () => {
		const root = checkout();
		const quiet = reads(
			root,
			runsTool(root, stubTool("#!/bin/sh\necho '{}'\n")),
		);
		expect(readsOf(quiet).files).not.toContain(".claude/settings.json");
		const loud = reads(root, runsTool(root, stubTool(READS_SETTINGS)));
		expect(readsOf(loud).files).toContain(".claude/settings.json");
	});

	it("holds what an inline shell reads from a directory it moved to, finds absent, and lists", () => {
		const root = checkout();
		const script =
			"cd scripts && cat lib/hooks.js >/dev/null; test -e nope.txt; ls ../.claude/skills >/dev/null";
		const audit = reads(
			root,
			`require("node:child_process").execSync(${quoted(script)}, { cwd: ${quoted(root)} });`,
		);
		expect(readsOf(audit).files).toContain("scripts/lib/hooks.js");
		expect(readsOf(audit).absent).toContain("scripts/nope.txt");
		expect(readsOf(audit).trees).toEqual([".claude/skills"]);
	});

	it("holds a checkout file read through a link from outside it", () => {
		const root = checkout();
		const outside = fs.mkdtempSync(path.join(os.tmpdir(), "rda-link-"));
		dirs.push(outside);
		fs.symlinkSync(root, path.join(outside, "in"));
		const audit = reads(
			root,
			`require("node:child_process").execSync(${quoted(`cat ${path.join(outside, "in/.claude/settings.json")}`)}, { cwd: ${quoted(root)} });`,
		);
		expect(readsOf(audit).files).toContain(".claude/settings.json");
	});

	it("runs a traced shell on the one CPU its spawner last ran on, where taskset is here (#5132)", () => {
		const root = checkout();
		const out = path.join(
			fs.mkdtempSync(path.join(os.tmpdir(), "rda-cpu-")),
			"n",
		);
		dirs.push(path.dirname(out));
		reads(
			root,
			`require("node:child_process").execSync(${quoted(`nproc >${out}`)}, { cwd: ${quoted(root)} });`,
		);
		const cpus = fs.existsSync("/usr/bin/taskset")
			? 1
			: os.availableParallelism();
		expect(fs.readFileSync(out, "utf8")).toBe(`${cpus}\n`);
	});

	it("doubts a file a child read and then removed, which nothing is left to key", () => {
		const root = checkout();
		const audit = reads(
			root,
			`require("node:child_process").execSync("cat scripts/lib/hooks.js >/dev/null; rm scripts/lib/hooks.js", { cwd: ${quoted(root)} });`,
		);
		expect(doubtOf(audit)).toMatch(/it read scripts\/lib\/hooks\.js/);
	});

	it("leaves the child the pid, exit status and signal the test would have seen", () => {
		const root = checkout();
		const audit = reads(
			root,
			[
				'const cp = require("node:child_process");',
				`const at = { cwd: ${quoted(root)}, encoding: "utf8" };`,
				'const r = cp.spawnSync("sh", ["-c", "echo $$; exit 3"], at);',
				"if (r.status !== 3 || Number(r.stdout) !== r.pid) throw new Error(JSON.stringify(r));",
				// guess, #4966
				'const k = cp.spawnSync("sh", ["-c", "exec sleep 30"], { ...at, timeout: 300 });',
				'if (k.signal !== "SIGTERM") throw new Error(JSON.stringify(k));',
			].join("\n"),
		);
		expect(audit).toHaveProperty("reads");
	});

	// guess, #5218
	const Rounds = 20;
	const interleaved = Array.from(
		{ length: Rounds },
		(_, i) => `child${i}\nparent${i}\n`,
	).join("");
	const leftPipes = (log: string) =>
		fs.readdirSync(log).filter((f) => /\.trace\.[12]$/.test(f));

	it.each([
		[
			"a sync spawn returns",
			`for (let i = 0; i < ${Rounds}; i++) {\n\tcp.spawnSync("sh", ["-c", "echo child" + i], at);\n\tfs.writeSync(1, "parent" + i + "\\n");\n}`,
		],
		[
			"an async child's exit is delivered",
			`const run = (i) => {\n\tif (i === ${Rounds}) return;\n\tcp.spawn("sh", ["-c", "echo child" + i], at).on("exit", () => {\n\t\tfs.writeSync(1, "parent" + i + "\\n");\n\t\trun(i + 1);\n\t});\n};\nrun(0);`,
		],
	])(
		"copies out a traced child's inherited output before %s, so the spawner's next write lands after it (#5218)",
		(_, loop) => {
			const root = checkout();
			const body = [
				'const cp = require("node:child_process");',
				'const fs = require("node:fs");',
				`const at = { cwd: ${quoted(root)}, stdio: "inherit" };`,
				loop,
			].join("\n");
			const { log, stdout } = runAudited(root, T, body);
			expect(stdout).toBe(interleaved);
			expect(leftPipes(log)).toEqual([]);
			expect(readAudits(log, root).get(T)).toHaveProperty("reads");
		},
	);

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
		const { log, stdout } = runAudited(root, T, body);
		expect(stdout).toBe("exited\n");
		expect(leftPipes(log)).toEqual([]);
	});

	it("returns from a shell that left a detached process running, while it runs", () => {
		const root = checkout();
		const audit = reads(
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
		const audit = reads(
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
		const audit = reads(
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
				T,
				`require("node:child_process").execFileSync(${program(sh)}, { cwd: ${quoted(tmp)}, env: { ...process.env, PATH: ${dir} + process.env.PATH } });`,
				{ env: { TMPDIR: tmp } },
			);
			const audit = readAudits(log, root).get(T);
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
		const audit = reads(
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
		const audit = reads(
			root,
			`require("node:child_process").execFileSync(${quoted(sh)}, [], { cwd: ${quoted(os.tmpdir())} });`,
		);
		expect(readsOf(audit).files).toEqual(
			expect.arrayContaining(["scripts/data.txt", "scripts/run.sh"]),
		);
	});

	it("runs untraced, and doubts, a program that is no stub and no shell", () => {
		const root = checkout();
		const audit = reads(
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
		expect(doubtOf(reads(root, body))).toMatch(
			/a child \(tool api user\) ran in the checkout/,
		);
	});

	it("runs untraced, and doubts, a file the kernel will not run without a shell", () => {
		const root = checkout();
		const audit = reads(root, runsTool(root, stubTool("echo '{}'\n")));
		expect(doubtOf(audit)).toMatch(
			/a child \(tool api user\) ran in the checkout/,
		);
	});
});

describe("a stub run in the checkout with no tracer (#4966)", () => {
	it("doubts the file, whatever the stub reads", () => {
		const root = checkout();
		const log = audited(root, T, runsTool(root, stubTool(READS_SETTINGS)), {
			trace: false,
		});
		expect(doubtOf(readAudits(log, root).get(T))).toMatch(
			/a child \(tool api user\) ran in the checkout/,
		);
	});
});

describe("a child outside the checkout that is handed it (#4982)", () => {
	const outsideDir = () => {
		const dir = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "rda-out-")),
		);
		dirs.push(dir);
		return dir;
	};
	const spawns = (
		program: string,
		args: string[],
		cwd: string,
		{ env = {} as Record<string, string>, input = "" } = {},
	) =>
		`try { require("node:child_process").execFileSync(${quoted(program)}, ${quoted(args)}, { cwd: ${quoted(cwd)}, env: { ...process.env, ...${quoted(env)} }, input: ${quoted(input)}, stdio: ["pipe", "ignore", "ignore"] }); } catch {}`;
	const untraced = (root: string, body: string) =>
		readAudits(audited(root, T, body, { trace: false }), root).get(T);
	const settingsFile = ".claude/settings.json";

	describe("with no tracer", () => {
		it("doubts a child whose environment names a checkout path", () => {
			const root = checkout();
			const body = spawns("cat", [], outsideDir(), {
				env: { RULES: path.join(root, ".claude") },
			});
			expect(doubtOf(untraced(root, body))).toMatch(
				/a child \(cat \) was handed a path in the checkout by its environment \(RULES\)/,
			);
		});

		it("weighs afresh a moved value that respells a standing path, though its path was looked up before (#5050)", () => {
			const root = checkout();
			const cwd = outsideDir();
			const link = path.join(cwd, "in");
			const body = [
				spawns("cat", [], cwd),
				childLinks(root, link),
				spawns("cat", [], cwd, { env: { RULES: `${link}/` } }),
			].join("\n");
			const log = audited(root, T, body, {
				env: { RULES: link },
				trace: false,
			});
			expect(doubtOf(readAudits(log, root).get(T))).toMatch(
				/a child \(cat \) was handed a path in the checkout by its environment \(RULES\)/,
			);
		});

		it("weighs afresh a path a moved value adds to the standing one's, though it was looked up before (#5139)", () => {
			const root = checkout();
			const cwd = outsideDir();
			const link = path.join(cwd, "in");
			const other = outsideDir();
			const moved = { RULES: `${link}${path.delimiter}${other}` };
			const body = [
				spawns("cat", [], cwd, { env: moved }),
				childLinks(root, link),
				spawns("cat", [], cwd, { env: moved }),
			].join("\n");
			const log = audited(root, T, body, {
				env: { RULES: other },
				trace: false,
			});
			expect(doubtOf(readAudits(log, root).get(T))).toMatch(
				/a child \(cat \) was handed a path in the checkout by its environment \(RULES\)/,
			);
		});

		it("answers from the lookup cache a standing path a moved value keeps, so a child's link to it goes unseen (#5139)", () => {
			const root = checkout();
			const cwd = outsideDir();
			const link = path.join(cwd, "in");
			const moved = { RULES: `${outsideDir()}${path.delimiter}${link}` };
			const body = [
				spawns("cat", [], cwd, { env: moved }),
				childLinks(root, link),
				spawns("cat", [], cwd, { env: moved }),
			].join("\n");
			const log = audited(root, T, body, {
				env: { RULES: link },
				trace: false,
			});
			expect(doubtOf(readAudits(log, root).get(T)) ?? "").not.toMatch(
				/by its environment \(RULES\)/,
			);
		});

		it("weighs afresh a standing variable's path once the process made a link (#5050)", () => {
			const root = checkout();
			const cwd = outsideDir();
			const link = path.join(cwd, "in");
			const body = [
				spawns("cat", [], cwd),
				`require("node:fs").symlinkSync(${quoted(root)}, ${quoted(link)});`,
				spawns("cat", [], cwd),
			].join("\n");
			const log = audited(root, T, body, {
				env: { RULES: link },
				trace: false,
			});
			expect(doubtOf(readAudits(log, root).get(T))).toMatch(
				/a child \(cat \) was handed a path in the checkout by its environment \(RULES\)/,
			);
		});

		it("weighs afresh a standing variable's path once the process moves a directory over one above it (#5132)", () => {
			const root = checkout();
			const cwd = outsideDir();
			const staged = path.join(cwd, "staged");
			const linker = `const fs = require("node:fs"); fs.mkdirSync(${quoted(staged)}); fs.symlinkSync(${quoted(root)}, ${quoted(path.join(staged, "in"))});`;
			const body = [
				spawns("cat", [], cwd),
				`require("node:child_process").execFileSync(process.execPath, ["-e", ${quoted(linker)}]);`,
				`require("node:fs").renameSync(${quoted(staged)}, ${quoted(path.join(cwd, "sub"))});`,
				spawns("cat", [], cwd),
			].join("\n");
			const log = audited(root, T, body, {
				env: { RULES: path.join(cwd, "sub", "in") },
				trace: false,
			});
			expect(doubtOf(readAudits(log, root).get(T))).toMatch(
				/a child \(cat \) was handed a path in the checkout by its environment \(RULES\)/,
			);
		});

		it("keeps a standing variable's lookup once the process removes a path apart from it (#5132)", () => {
			const root = checkout();
			const cwd = outsideDir();
			const link = path.join(cwd, "in");
			const apart = outsideDir();
			const body = [
				spawns("cat", [], cwd),
				childLinks(root, link),
				`require("node:fs").rmSync(${quoted(apart)}, { recursive: true });`,
				spawns("cat", [], cwd),
			].join("\n");
			const log = audited(root, T, body, {
				env: { RULES: link },
				trace: false,
			});
			expect(doubtOf(readAudits(log, root).get(T)) ?? "").not.toMatch(
				/by its environment \(RULES\)/,
			);
		});

		it("weighs afresh a standing variable's lookup that followed a link, once the process removes any path (#5132)", () => {
			const root = checkout();
			const cwd = outsideDir();
			const target = outsideDir();
			fs.symlinkSync(target, path.join(cwd, "hop"));
			const apart = outsideDir();
			const body = [
				spawns("cat", [], cwd),
				childLinks(root, path.join(target, "in")),
				`require("node:fs").rmSync(${quoted(apart)}, { recursive: true });`,
				spawns("cat", [], cwd),
			].join("\n");
			const log = audited(root, T, body, {
				env: { RULES: path.join(cwd, "hop", "in") },
				trace: false,
			});
			expect(doubtOf(readAudits(log, root).get(T))).toMatch(
				/a child \(cat \) was handed a path in the checkout by its environment \(RULES\)/,
			);
		});

		it("hands a Node child no lookup under a temporary directory, so a link another child made there since is doubted (#5160)", () => {
			const root = checkout();
			const cwd = outsideDir();
			const link = path.join(cwd, "in");
			const body = [
				spawns("cat", [], cwd),
				childLinks(root, link),
				`require("node:child_process").execFileSync(process.execPath, ["-e", ${quoted(spawns("cat", [], cwd))}]);`,
			].join("\n");
			const log = audited(root, T, body, {
				env: { RULES: link },
				trace: false,
			});
			expect(doubtOf(readAudits(log, root).get(T))).toMatch(
				/a child \(cat \) was handed a path in the checkout by its environment \(RULES\)/,
			);
		});

		const spawnsNode = (code: string) =>
			`require("node:child_process").execFileSync(process.execPath, ["-e", ${quoted(code)}]);`;
		const handedTo = (spawner: (report: string) => string) => {
			const out = path.join(outsideDir(), "handed.json");
			const report = `const fs = require("node:fs"); const f = process.env.WFC_READ_AUDIT_SETTLED; fs.writeFileSync(${quoted(out)}, f ? fs.readFileSync(f, "utf8") : "[]");`;
			const body = [spawns("cat", [], outsideDir()), spawner(report)].join(
				"\n",
			);
			audited(checkout(), T, body, {
				env: { RULES: `/bin${path.delimiter}${outsideDir()}` },
				trace: false,
			});
			return new Map<string, string | null>(
				JSON.parse(fs.readFileSync(out, "utf8")),
			);
		};
		const dropsAll = `try { require("node:fs").unlinkSync("/"); } catch {}`;

		it("hands a Node child its spawner's lookup of a path no test may write (#5160)", () => {
			const handed = handedTo(spawnsNode);
			expect(handed.get("/bin")).toBe(fs.realpathSync("/bin"));
			expect([...handed.keys()].some((k) => k.startsWith(os.tmpdir()))).toBe(
				false,
			);
		});

		it("hands a Node child none of the lookups its spawner dropped (#5160)", () => {
			const handed = handedTo((report) =>
				[dropsAll, spawnsNode(report)].join("\n"),
			);
			expect([...handed.keys()]).toEqual([]);
		});

		it("passes on none of the lookups a Node child dropped, though it was handed them (#5160)", () => {
			const handed = handedTo((report) =>
				spawnsNode([dropsAll, spawnsNode(report)].join("\n")),
			);
			expect([...handed.keys()]).toEqual([]);
		});

		it("doubts a child whose sync input names a checkout path", () => {
			const root = checkout();
			const body = spawns("cat", [], outsideDir(), {
				input: `{"file_path":${quoted(path.join(root, settingsFile))}}`,
			});
			expect(doubtOf(untraced(root, body))).toMatch(
				/was handed a path in the checkout on its standard input/,
			);
		});

		it("doubts a child handed a checkout path spelt relatively, as a word or an option's value", () => {
			const root = checkout();
			const cwd = outsideDir();
			const spelt = path.relative(cwd, path.join(root, settingsFile));
			expect(spelt.startsWith("..")).toBe(true);
			for (const word of [spelt, `--from=${spelt}`])
				expect(doubtOf(untraced(root, spawns("cat", [word], cwd)))).toMatch(
					/a child \(cat .*\) was handed a path in the checkout$/,
				);
		});

		it("doubts a child handed a checkout path through a link, in an argument or a variable", () => {
			const root = checkout();
			const cwd = outsideDir();
			fs.symlinkSync(root, path.join(cwd, "in"));
			const byArg = spawns("cat", [`in/${settingsFile}`], cwd);
			expect(doubtOf(untraced(root, byArg))).toMatch(
				/was handed a path in the checkout$/,
			);
			const bare = spawns("ls", ["in"], cwd);
			expect(doubtOf(untraced(root, bare))).toMatch(
				/was handed a path in the checkout$/,
			);
			const byEnv = spawns("cat", [], cwd, {
				env: { RULES: path.join(cwd, "in/.claude") },
			});
			expect(doubtOf(untraced(root, byEnv))).toMatch(/by its environment/);
		});

		it("doubts a child handed a link's bare name in a variable, a link glued to an option, one on its input, or a link to stand in", () => {
			const root = checkout();
			const cwd = outsideDir();
			fs.symlinkSync(root, path.join(cwd, "in"));
			const doubtOfBody = (body: string) => doubtOf(untraced(root, body));
			expect(
				doubtOfBody(spawns("cat", [], cwd, { env: { RULES: "in" } })),
			).toMatch(/by its environment \(RULES\)/);
			expect(
				doubtOfBody(spawns("ls", [`-I${path.join(cwd, "in")}`], cwd)),
			).toMatch(/was handed a path in the checkout$/);
			expect(
				doubtOfBody(
					spawns("cat", [], cwd, { input: path.join(cwd, "in", settingsFile) }),
				),
			).toMatch(/on its standard input/);
			expect(doubtOfBody(spawns("ls", [], path.join(cwd, "in")))).toMatch(
				/ran in the checkout/,
			);
		});

		it("weighs afresh a variable's bare name a child linked since an earlier spawn under the same environment (#7786)", () => {
			const root = checkout();
			const cwd = outsideDir();
			const env = { RULES: "in" };
			const first = spawns("cat", [], cwd, { env });
			expect(doubtOf(untraced(root, first)) ?? "").not.toMatch(
				/by its environment \(RULES\)/,
			);
			const body = [
				first,
				childLinks(root, path.join(cwd, "in")),
				spawns("cat", [], cwd, { env }),
			].join("\n");
			expect(doubtOf(untraced(root, body))).toMatch(
				/by its environment \(RULES\)/,
			);
		});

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
						T,
						`globalThis.__wfcReadAudit.settle();\n${body}`,
						settled,
					),
					root,
				).get(T);
			expect(audit(spawns("grep", ["x", "/dev/null"], cwd))).toHaveProperty(
				"reads",
			);
			expect(doubtOf(audit(spawns("awk", ["BEGIN{}"], cwd)))).toMatch(
				/a child \(awk BEGIN\{\}\) was handed a path in the checkout by its environment \(RULES\)/,
			);
			const below = `require("node:child_process").execFileSync(process.execPath, ["-e", ${quoted(spawns("grep", ["x", "/dev/null"], cwd, { env: { MINE: root } }))}], { cwd: ${quoted(cwd)} });`;
			expect(doubtOf(audit(below))).toMatch(/by its environment \(MINE\)/);
			const unsettled = readAudits(
				audited(root, T, spawns("grep", ["x", "/dev/null"], cwd), {
					...settled,
					settle: false,
				}),
				root,
			).get(T);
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
			readAudits(audited(root, T, body), root).get(T);

		it("holds the file a stub read by a variable's name, and voids nothing for one it did not", () => {
			const root = checkout();
			const stub = stubTool('#!/bin/sh\ncat "$RULES/settings.json"\n');
			const body = spawns(path.join(stub, "tool"), [], outsideDir(), {
				env: { RULES: path.join(root, ".claude") },
			});
			const audit = traced(root, body);
			expect(readsOf(audit).files).toContain(settingsFile);
			expect(readsOf(audit).files).not.toContain("scripts/lib/hooks.js");
		});

		it("holds what a program file of the checkout's own read, run from outside by a variable every child inherits", () => {
			const root = checkout();
			write(root, "scripts/hook.sh", '#!/bin/sh\ncat "$RULES/settings.json"\n');
			fs.chmodSync(path.join(root, "scripts/hook.sh"), 0o755);
			const body = spawns(path.join(root, "scripts/hook.sh"), [], outsideDir());
			const log = audited(root, T, body, {
				env: { RULES: path.join(root, ".claude") },
			});
			expect(readsOf(readAudits(log, root).get(T)).files).toContain(
				settingsFile,
			);
		});

		it("holds what a checkout script read that a shell found through PATH, from outside", () => {
			const root = checkout();
			write(
				root,
				"scripts/tool",
				`#!/bin/sh\ncat ${path.join(root, settingsFile)}\n`,
			);
			fs.chmodSync(path.join(root, "scripts/tool"), 0o755);
			const body = spawns("sh", ["-c", "tool"], outsideDir(), {
				env: {
					PATH: `${path.join(root, "scripts")}${path.delimiter}${process.env.PATH}`,
				},
			});
			const files = readsOf(traced(root, body)).files;
			expect(files).toContain(settingsFile);
			expect(files).toContain("scripts/tool");
		});

		it("holds the file a shell read off its sync input", () => {
			const root = checkout();
			const body = spawns("sh", ["-c", 'cat "$(cat)"'], outsideDir(), {
				input: path.join(root, settingsFile),
			});
			expect(readsOf(traced(root, body)).files).toContain(settingsFile);
		});

		it("holds the file a shell read by a relative spelling from outside", () => {
			const root = checkout();
			const cwd = outsideDir();
			const spelt = path.relative(cwd, path.join(root, settingsFile));
			const body = spawns("sh", ["-c", `cat ${spelt}`], cwd);
			expect(readsOf(traced(root, body)).files).toContain(settingsFile);
		});
	});
});

describe("a guarded git the guard keeps no record of (#5015)", () => {
	const scratchRepo = () => {
		const dir = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "rda-repo-")),
		);
		dirs.push(dir);
		emptyRepo.instantiate(dir);
		return dir;
	};
	const runsGit = (
		args: string[],
		cwd: string,
		{ env = {} as Record<string, string>, input = "" } = {},
	) =>
		`try { require("node:child_process").execFileSync("git", ${quoted(args)}, { cwd: ${quoted(cwd)}, env: { ...process.env, ...${quoted(env)} }, input: ${quoted(input)}, stdio: ["pipe", "ignore", "ignore"] }); } catch {}`;
	const judgedRun = (root: string, body: string) =>
		readAudits(
			audited(root, T, body, { env: buildGuarded(root), trace: false }),
			root,
		).get(T);
	const settingsFile = ".claude/settings.json";

	it("doubts one handed the checkout by a variable git reads a path from", () => {
		const root = checkout();
		const cwd = scratchRepo();
		write(root, "scripts/git.cfg", "[user]\n\tname = x\n");
		const config = runsGit(["config", "--global", "--list"], cwd, {
			env: { GIT_CONFIG_GLOBAL: path.join(root, "scripts/git.cfg") },
		});
		expect(doubtOf(judgedRun(root, config))).toMatch(
			/a git call \(git config --global --list\) the guard kept no record of was handed a path in the checkout by its environment \(GIT_CONFIG_GLOBAL\)/,
		);
		const home = runsGit(["config", "--list"], cwd, { env: { HOME: root } });
		expect(doubtOf(judgedRun(root, home))).toMatch(
			/by its environment \(HOME\)/,
		);
	});

	it("doubts one handed checkout paths on its standard input, at the spawn or down its pipe", () => {
		const root = checkout();
		const cwd = scratchRepo();
		const file = path.join(root, settingsFile);
		const atSpawn = runsGit(["hash-object", "--stdin-paths"], cwd, {
			input: `${file}\n`,
		});
		expect(doubtOf(judgedRun(root, atSpawn))).toMatch(
			/a git call \(git hash-object --stdin-paths\) the guard kept no record of was handed a path in the checkout on its standard input/,
		);
		const piped = `const c = require("node:child_process").spawn("git", ["hash-object", "--stdin-paths"], { cwd: ${quoted(cwd)}, stdio: ["pipe", "ignore", "ignore"] });\nc.stdin.end(${quoted(`${file}\n`)});`;
		expect(doubtOf(judgedRun(root, piped))).toMatch(
			/a child \(git hash-object --stdin-paths\) was written a path in the checkout down a pipe/,
		);
	});

	it("doubts one handed a checkout path spelt relatively or through a link", () => {
		const root = checkout();
		const cwd = scratchRepo();
		fs.writeFileSync(path.join(cwd, "a"), "a\n");
		const spelt = path.relative(cwd, path.join(root, settingsFile));
		const relative = runsGit(["diff", "--no-index", "a", spelt], cwd);
		expect(doubtOf(judgedRun(root, relative))).toMatch(
			/a git call \(git diff --no-index a \.\..*\) the guard kept no record of was handed a path in the checkout$/,
		);
		fs.symlinkSync(root, path.join(cwd, "in"));
		const linked = runsGit(
			["diff", "--no-index", "a", `in/${settingsFile}`],
			cwd,
		);
		expect(doubtOf(judgedRun(root, linked))).toMatch(
			/the guard kept no record of was handed a path in the checkout$/,
		);
	});

	it("keys a call the guard recorded, spawned async, as one spawned sync", () => {
		const root = checkout();
		const body = `require("node:child_process").spawn("git", ["ls-files", "-z"], { cwd: ${quoted(path.join(root, "scripts"))}, stdio: "ignore" });`;
		const listing = execFileSync("git", ["ls-files", "-z"], {
			cwd: path.join(root, "scripts"),
		});
		expect(readsOf(judgedRun(root, body)).git).toEqual([
			{
				cwd: "scripts",
				args: ["ls-files", "-z"],
				answer: `0:${createHash("sha1").update(listing).digest("hex")}`,
			},
		]);
	});

	it("keeps the row of one in a scratch repository handed nothing of the checkout", () => {
		const root = checkout();
		const cwd = scratchRepo();
		fs.writeFileSync(path.join(cwd, "a"), "a\n");
		const body = [
			runsGit(["add", "a"], cwd),
			runsGit(["status", "--short"], cwd),
			runsGit(["hash-object", "--stdin-paths"], cwd, { input: "a\n" }),
		].join("\n");
		expect(judgedRun(root, body)).toHaveProperty("reads");
	});

	it("reads a word against the directory -C moves it to, not the one it was spawned in", () => {
		const root = checkout();
		const cwd = scratchRepo();
		fs.mkdirSync(path.join(cwd, "scripts"));
		fs.writeFileSync(path.join(cwd, "scripts/a"), "a\n");
		const moved = runsGit(["-C", cwd, "add", "scripts"], root);
		expect(judgedRun(root, moved)).toHaveProperty("reads");
		const twice = runsGit(
			["-C", path.dirname(cwd), "-C", path.basename(cwd), "add", "scripts"],
			root,
		);
		expect(judgedRun(root, twice)).toHaveProperty("reads");
		const spelt = path.relative(cwd, path.join(root, settingsFile));
		const out = runsGit(["-C", cwd, "hash-object", spelt], root);
		expect(doubtOf(judgedRun(root, out))).toMatch(
			/the guard kept no record of was handed a path in the checkout$/,
		);
	});
});

describe("the routes still open after #4982 (#4997)", () => {
	const outsideDir = () => {
		const dir = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "rda-out-")),
		);
		dirs.push(dir);
		return dir;
	};
	const untraced = (root: string, body: string) =>
		readAudits(audited(root, T, body, { trace: false }), root).get(T);
	const settingsFile = ".claude/settings.json";
	const realGit = execFileSync("sh", ["-c", "command -v git"], {
		encoding: "utf8",
	}).trim();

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
			const file = path.join(root, settingsFile);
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
			const file = path.join(root, settingsFile);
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
				"man.x.cmd=echo up; sleep 30",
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
			const log = audited(root, T, body, {
				env: { REF: "main" },
				trace: false,
			});
			expect(readAudits(log, root).get(T)).toHaveProperty("reads");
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

	describe("the repository a git looks for", () => {
		const stripped = (args: string[], cwd: string) =>
			`const env = { ...process.env, PATH: ${quoted(GUARD_DIR + path.delimiter)} + process.env.PATH }; delete env.WFC_READ_AUDIT; try { require("node:child_process").execFileSync("git", ${quoted(args)}, { cwd: ${cwd}, env, stdio: "ignore" }); } catch {}`;
		const minting = (root: string) =>
			`const scratch = require("node:fs").mkdtempSync(${quoted(path.join(root, "tmp-"))});`;
		const handsOn = (root: string, body: string, word: string) => {
			const log = audited(root, T, body, { trace: false });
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

	describe("a program measured to read no variable, run on a settled one", () => {
		const settled = (root: string, body: string) =>
			readAudits(
				audited(root, T, `globalThis.__wfcReadAudit.settle();\n${body}`, {
					env: { RULES: path.join(root, ".claude") },
					trace: false,
				}),
				root,
			).get(T);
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

describe("from a real audited run to a cached row (#4916)", () => {
	const Values = { node: "v22.0.0", arch: "arm64" };

	const recordRun = (root: string, log: string) =>
		record(
			{
				sha: git(root, "rev-parse", "HEAD"),
				at: new Date().toISOString(),
				tree: null,
				root,
				files: [{ file: T, outcome: "pass", imports: [] }],
				shared: ["vitest.config.ts", "vitest.setup.ts"],
				clean: true,
				steadiness: watched(root),
				audits: readAudits(log, root),
			},
			{ storeRoot: root, rowless: false, values: Values },
		);
	const isCached = (root: string) =>
		lookup([T], { root, storeRoot: root, values: Values, rowless: false })
			.cached.length === 1;

	const keyed = () => {
		const root = checkout();
		for (const f of ["vitest.config.ts", "vitest.setup.ts", "package.json"])
			write(root, f, "{}\n");
		write(root, ".gitignore", ".claude/tmp/\n");
		write(root, EDGES_FILE, JSON.stringify({ edges: {} }));
		return root;
	};
	const commit = (root: string) => {
		git(root, "add", "-A");
		git(
			root,
			"-c",
			"user.email=t@example.com",
			"-c",
			"user.name=T",
			"commit",
			"-q",
			"-m",
			"base",
		);
	};

	it.skipIf(!STRACE)(
		"voids the row on a file only a stub the test wrote read (#4966)",
		() => {
			const root = keyed();
			const log = audited(root, T, runsTool(root, stubTool(READS_SETTINGS)));
			commit(root);
			expect(recordRun(root, log)).toBe(1);
			expect(isCached(root)).toBe(true);

			write(root, ".claude/settings.json", '{"hooks":{"Stop":[]}}\n');
			expect(isCached(root)).toBe(false);
		},
	);

	it("records no row where a ref the test read moved before the record (#4993)", () => {
		const root = keyed();
		commit(root);
		git(root, "branch", "side");
		const body = `require("node:child_process").execFileSync("git", ["rev-parse", "refs/heads/side"], { cwd: ${JSON.stringify(root)} });`;
		const held = audited(root, T, body, { env: buildGuarded(root) });
		commit(root);
		expect(recordRun(root, held)).toBe(1);
		expect(isCached(root)).toBe(true);

		const moved = audited(root, T, body, { env: buildGuarded(root) });
		git(root, "update-ref", "refs/heads/side", "HEAD");
		expect(recordRun(root, moved)).toBe(0);
	});

	it("records no row for a git call the test steered by HOME, and one for the same call under the settled environment (#5017)", () => {
		const root = keyed();
		commit(root);
		const call = (env: string) =>
			`require("node:child_process").execFileSync("git", ["ls-files", "-o", "--exclude-standard", "--", "*.swp"], { cwd: ${JSON.stringify(root)}, env: ${env} });`;
		const scratch = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "rda-home-")),
		);
		dirs.push(scratch);
		const steered = audited(
			root,
			T,
			call(`{ ...process.env, HOME: ${JSON.stringify(scratch)} }`),
			{ env: buildGuarded(root) },
		);
		commit(root);
		expect(recordRun(root, steered)).toBe(0);
		const settled = audited(root, T, call("process.env"), {
			env: buildGuarded(root),
		});
		commit(root);
		expect(recordRun(root, settled)).toBe(1);
	});

	it("records no row for a git call naming a pattern file outside the checkout, gone by the record, and one where it stands (#4993)", () => {
		const root = keyed();
		write(root, "docs/n.md", "needle\n");
		commit(root);
		const pats = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "rda-pats-")),
		);
		dirs.push(pats);
		write(pats, "pats", "needle\n");
		const body = `require("node:child_process").execFileSync("git", ["grep", "-l", "-f", ${JSON.stringify(path.join(pats, "pats"))}], { cwd: ${JSON.stringify(root)} });`;
		const kept = audited(root, T, body, { env: buildGuarded(root) });
		commit(root);
		expect(recordRun(root, kept)).toBe(1);

		const gone = audited(root, T, body, { env: buildGuarded(root) });
		fs.rmSync(path.join(pats, "pats"));
		expect(readsOf(readAudits(gone, root).get(T)).git).toHaveLength(1);
		expect(recordRun(root, gone)).toBe(0);
	});

	it("voids the row on a skill dir added, and on a settings file read through a helper's default root", () => {
		const root = keyed();
		const log = audited(
			root,
			T,
			[
				'require("./lib/hooks.js")();',
				'require("node:fs").readdirSync(require("node:path").join(__dirname, "../.claude/skills"));',
			].join("\n"),
		);
		commit(root);
		expect(recordRun(root, log)).toBe(1);
		expect(isCached(root)).toBe(true);

		write(root, ".claude/skills/three/SKILL.md", "three\n");
		expect(isCached(root)).toBe(false);
		fs.rmSync(path.join(root, ".claude/skills/three"), { recursive: true });
		expect(isCached(root)).toBe(true);

		write(root, ".claude/settings.json", '{"hooks":{"Stop":[]}}\n');
		expect(isCached(root)).toBe(false);
	});
});

describe("a read it cannot charge to one test file records no row for it", () => {
	function logs(files: Record<string, object[]>) {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rda-log-"));
		dirs.push(dir);
		for (const [name, lines] of Object.entries(files))
			fs.writeFileSync(
				path.join(dir, name),
				lines.map((l) => `${JSON.stringify(l)}\n`).join(""),
			);
		return dir;
	}
	const buildSelf = (pid: number) => ({ k: "self", owner: "100", pid });

	it("doubts every file a process ran where it ran two", () => {
		const root = checkout();
		const dir = logs({
			"100.100.jsonl": [
				buildSelf(100),
				{ k: "claim", file: "a.test.ts" },
				{ k: "claim", file: "b.test.ts" },
			],
		});
		const found = readAudits(dir, root);
		expect(doubtOf(found.get("a.test.ts"))).toMatch(/more than one/);
		expect(doubtOf(found.get("b.test.ts"))).toMatch(/more than one/);
	});

	it("doubts a file whose Node child left no log", () => {
		const root = checkout();
		const dir = logs({
			"100.100.jsonl": [
				buildSelf(100),
				{ k: "claim", file: "a.test.ts" },
				{
					k: "child",
					file: process.execPath,
					args: ["x.js"],
					cwd: os.tmpdir(),
					prov: buildProv({ audited: true, auditedNode: true }),
					pid: 101,
				},
			],
		});
		expect(doubtOf(readAudits(dir, root).get("a.test.ts"))).toMatch(
			/left no audit log/,
		);
	});

	describe("off a child's trace (#4966)", () => {
		const Exit = "7 +++ exited with 0 +++\n";
		const traced = (root: string, trace: string | null) => {
			const dir = logs({
				"100.100.jsonl": [
					buildSelf(100),
					{ k: "claim", file: "a.test.ts" },
					{
						k: "child",
						file: "tool",
						args: ["api"],
						cwd: root,
						prov: buildProv(),
						trace: "t",
					},
				],
			});
			if (trace !== null) fs.writeFileSync(path.join(dir, "t"), trace);
			return readAudits(dir, root, { clock: fakeClock() }).get("a.test.ts");
		};

		it("holds the link a child read, and nothing for where it points", () => {
			const root = checkout();
			const audit = traced(
				root,
				[
					'7 readlink("/usr/bin/cat", "../lib/cargo/bin/coreutils/cat", 4095) = 30',
					`7 readlinkat(AT_FDCWD<${root}>, "scripts/lib/hooks.js", "elsewhere/gone", 4095) = 14`,
					Exit,
				].join("\n"),
			);
			expect(doubtOf(audit)).toBeUndefined();
			expect(readsOf(audit).files).toContain("scripts/lib/hooks.js");
		});

		it("holds a path named with no directory beside it under each directory a process stood in", () => {
			const root = checkout();
			const audit = traced(
				root,
				[
					'7 chdir("scripts") = 0',
					'7 open("lib/hooks.js", O_RDONLY <unfinished ...>',
					'8 stat("nope", 0x7ffd) = -1 ENOENT (No such file or directory)',
					"7 --- SIGCHLD {si_signo=SIGCHLD, si_code=CLD_EXITED, si_pid=8} ---",
					"7 <... open resumed>) = 3",
					"8 +++ exited with 0 +++",
					Exit,
				].join("\n"),
			);
			expect(readsOf(audit).files).toEqual(["scripts/lib/hooks.js"]);
			expect(readsOf(audit).absent).toEqual([
				"lib/hooks.js",
				"nope",
				"scripts/nope",
			]);
		});

		it.each([
			[
				"connected to a socket",
				`7 connect(3<socket:[9]>, {sa_family=AF_UNIX, sun_path="/run/bus"}, 21) = 0\n${Exit}`,
				/a traced child \(tool api\) reached a socket/,
			],
			[
				"addressed a datagram",
				`7 sendto(3<socket:[9]>, "x", 1, 0, {sa_family=AF_UNIX, sun_path="/run/log"}, 17) = 1\n${Exit}`,
				/reached a socket/,
			],
			[
				"signalled a process its trace does not follow",
				`7 kill(7, 0) = 0\n7 kill(999, SIGTERM) = 0\n${Exit}`,
				/signalled a process outside its trace/,
			],
			["left no trace", null, /left no trace/],
			[
				"left a trace no process ended in (#4790 pass 3)",
				"",
				/left an empty trace/,
			],
			["left a line cut short", `openat(AT_FD\n${Exit}`, /will not parse/],
			[
				"outlived the run",
				'7 openat(AT_FDCWD</x>, "a", O_RDONLY) = 3\n',
				/was still running/,
			],
		])("doubts a file whose child %s", (_what, trace, doubt) => {
			expect(doubtOf(traced(checkout(), trace))).toMatch(doubt);
		});

		it("holds a file under a directory whose name the trace escaped", () => {
			const root = checkout();
			write(root, "d\u00e9/f", "x\n");
			const dir = `${root}/d\\303\\251`;
			const audit = traced(
				root,
				`7 openat(AT_FDCWD<${dir}>, "f", O_RDONLY) = 3<${dir}/f>\n${Exit}`,
			);
			expect(readsOf(audit).files).toEqual(["d\u00e9/f"]);
		});

		it("keeps the reads of a file whose child's connect reached nobody", () => {
			const refused = `7 connect(3<socket:[9]>, {sa_family=AF_UNIX, sun_path="/run/nscd"}, 110) = -1 ENOENT (No such file or directory)\n${Exit}`;
			expect(traced(checkout(), refused)).toHaveProperty("reads");
		});
	});

	it("keeps the reads of a file whose child a tracer already followed", () => {
		const root = checkout();
		const dir = logs({
			"100.100.jsonl": [
				buildSelf(100),
				{ k: "claim", file: "a.test.ts" },
				{
					k: "child",
					file: "cat",
					args: ["x"],
					cwd: root,
					prov: buildProv(),
					within: true,
				},
			],
		});
		expect(readAudits(dir, root).get("a.test.ts")).toHaveProperty("reads");
	});

	it("doubts a file whose process faulted in its audit", () => {
		const root = checkout();
		const dir = logs({
			"100.100.jsonl": [buildSelf(100), { k: "claim", file: "a.test.ts" }],
			"100.101.jsonl": [buildSelf(101), { k: "fault" }],
		});
		expect(doubtOf(readAudits(dir, root).get("a.test.ts"))).toMatch(/faulted/);
	});

	it("doubts a sleep in the checkout whose log gives no verdict on what it is, or one that will not read as one", () => {
		const root = checkout();
		const sleep = (is: object) =>
			logs({
				"100.100.jsonl": [
					buildSelf(100),
					{ k: "claim", file: "a.test.ts" },
					{
						k: "child",
						file: "sleep",
						bin: ["/usr/bin/sleep", "/usr/bin/sleep"],
						args: ["0"],
						cwd: root,
						...is,
					},
				],
			});
		const unjudged = /a child \(sleep 0\) was logged with no verdict/;
		expect(doubtOf(readAudits(sleep({}), root).get("a.test.ts"))).toMatch(
			unjudged,
		);
		const torn = { prov: { ...buildProv(), readsNothing: "yes" } };
		expect(doubtOf(readAudits(sleep(torn), root).get("a.test.ts"))).toMatch(
			unjudged,
		);
		const blind = { prov: buildProv({ readsNothing: true }) };
		expect(readAudits(sleep(blind), root).get("a.test.ts")).toHaveProperty(
			"reads",
		);
	});

	it("doubts a log line of a kind the audit does not know, where it would have passed unread (#5057)", () => {
		const root = checkout();
		const dir = logs({
			"100.100.jsonl": [
				buildSelf(100),
				{ k: "claim", file: "a.test.ts" },
				{ k: "minted", p: "scratch" },
				{ k: "spawned", p: "scratch/x" },
			],
		});
		expect(doubtOf(readAudits(dir, root).get("a.test.ts"))).toMatch(
			/a line of a kind it does not know \(spawned\)/,
		);
	});

	it("doubts a file whose log holds a line that will not parse", () => {
		const root = checkout();
		const dir = logs({
			"100.100.jsonl": [buildSelf(100), { k: "claim", file: "a.test.ts" }],
		});
		fs.appendFileSync(path.join(dir, "100.100.jsonl"), '{"k":"probe","p":');
		expect(doubtOf(readAudits(dir, root).get("a.test.ts"))).toMatch(/faulted/);
	});

	it("doubts a file whose log holds a record zeroed by a crash, as it does a torn one (#5775)", () => {
		const root = checkout();
		const dir = logs({
			"100.100.jsonl": [buildSelf(100), { k: "claim", file: "a.test.ts" }],
		});
		fs.appendFileSync(
			path.join(dir, "100.100.jsonl"),
			`\0\0\0${JSON.stringify({ k: "probe", p: "x" })}\n`,
		);
		expect(doubtOf(readAudits(dir, root).get("a.test.ts"))).toMatch(/faulted/);
	});

	it("doubts a git call whose event log holds a record zeroed by a crash (#5775)", () => {
		const dir = logs({});
		fs.writeFileSync(
			path.join(dir, "100.100.1.git-events"),
			`\0\0\0${JSON.stringify({ event: "exit" })}\n`,
		);
		expect(
			buildGitEventsReader(dir)("100.100.1.git-events", "git status"),
		).toBe(
			"a git call (git status) left a log holding a record zeroed by a crash",
		);
	});
});

describe("the reads a row must not rest on unseen (#4790 pass 3)", () => {
	const Claim = { k: "claim", file: "a.test.ts" };
	const Self = { k: "self", owner: "100", pid: 100 };

	const Answer = "0:da39a3ee5e6b4b0d3255bfef95601890afd80709";
	const gitRecord = (dir: string, words: string[]) =>
		["", Answer]
			.flatMap((answer) => [
				String(words.length + 5),
				"",
				dir,
				"0",
				answer,
				"0",
				...words,
			])
			.map((f) => `${f}\0`)
			.join("");

	function judged(root: string, lines: object[], calls: [string, string[]][]) {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rda-log-"));
		dirs.push(dir);
		fs.writeFileSync(
			path.join(dir, "100.100.jsonl"),
			[Self, Claim, ...lines].map((l) => `${JSON.stringify(l)}\n`).join(""),
		);
		fs.writeFileSync(
			path.join(dir, "100.git"),
			calls.map(([at, words]) => gitRecord(at, words)).join(""),
		);
		return readAudits(dir, root).get("a.test.ts");
	}

	const ran = (root: string, body: string) =>
		readAudits(audited(root, T, body, { trace: false }), root).get(T);

	it("judges a git call on this repository made from a test's own scratch as any other", () => {
		const root = checkout();
		const minted = [{ k: "minted", p: "scratch" }];
		const scratch = path.join(root, "scratch");
		expect(doubtOf(judged(root, minted, [[scratch, ["status"]]]))).toMatch(
			/a git call \(git status\) read this repository/,
		);
		expect(
			readsOf(judged(root, minted, [[scratch, ["ls-files"]]])).git,
		).toEqual([{ cwd: "scratch", args: ["ls-files"], answer: Answer }]);
	});

	it("doubts a guarded git handed a checkout path from outside, which no record holds", () => {
		const root = checkout();
		const buildCall = (args: string[]) => ({
			k: "child",
			file: "git",
			args,
			cwd: os.tmpdir(),
			prov: buildProv({ audited: true, guard: true, guarded: true }),
			pid: 101,
		});
		expect(
			doubtOf(judged(root, [buildCall(["clone", root, "copy"])], [])),
		).toMatch(/a git call \(git clone .*\) was handed a path in the checkout/);
		const compared = ["diff", "--no-index", "x", path.join(root, "scripts/x")];
		expect(doubtOf(judged(root, [buildCall(compared)], []))).toMatch(
			/was handed a path in the checkout/,
		);
		expect(judged(root, [buildCall(["status"])], [])).toHaveProperty("reads");
	});

	it("doubts a `git` a test wrote in a directory of the guard's name, which is not the guard (#4790 pass 3)", () => {
		const root = checkout();
		const stub = fs.mkdtempSync(path.join(os.tmpdir(), "rda-spoof-"));
		dirs.push(stub);
		const named = path.join(stub, "host-git-guard");
		fs.mkdirSync(named);
		fs.writeFileSync(path.join(named, "git"), READS_SETTINGS, { mode: 0o755 });
		expect(
			doubtOf(
				ran(
					root,
					`require("node:child_process").execFileSync("git", [], { cwd: ${quoted(root)}, env: { ...process.env, PATH: ${quoted(named + path.delimiter)} + process.env.PATH } });`,
				),
			),
		).toMatch(/a child \(git \) ran in the checkout/);
	});

	it("doubts a shell script of the checkout run as the program itself that no tracer followed, and any other program there (#4790 pass 3)", () => {
		const root = checkout();
		const program = (file: string, text: string) => {
			write(root, file, text);
			fs.chmodSync(path.join(root, file), 0o755);
			return path.join(root, file);
		};
		const sh = program("scripts/run.sh", "#!/bin/sh\ntrue\n");
		const outside = quoted(os.tmpdir());
		expect(
			doubtOf(
				ran(
					root,
					`require("node:child_process").execFileSync(${quoted(sh)}, [], { cwd: ${outside} });`,
				),
			),
		).toMatch(
			/a child \(run\.sh \) ran a shell script of the checkout that no tracer followed/,
		);

		const buildChild = (abs: string, real = abs) => ({
			k: "child",
			file: abs,
			bin: [abs, real],
			args: [],
			cwd: os.tmpdir(),
			prov: buildProv({ ours: true }),
		});
		const unread = /a child \(.*\) ran a program of the checkout/;
		const py = program("scripts/run.py", "#!/usr/bin/env python3\nprint(1)\n");
		expect(doubtOf(judged(root, [buildChild(py)], []))).toMatch(unread);
		const elf = program("scripts/tool", "\x7fELF");
		expect(doubtOf(judged(root, [buildChild(elf)], []))).toMatch(unread);
		const misnamed = program("scripts/sh.py", "#!/bin/sh\ntrue\n");
		expect(doubtOf(judged(root, [buildChild(misnamed)], []))).toMatch(unread);
		const link = path.join(os.tmpdir(), "elsewhere", "run");
		expect(doubtOf(judged(root, [buildChild(link, py)], []))).toMatch(unread);
	});

	it("names the git guard a git call ran through, wherever it stands on PATH, and a shell script a tracer already followed", () => {
		const core = path.resolve(__dirname, "../..");
		const guard = path.join(GUARD_DIR, "git");
		const buildChild = (file: string, bin: string[], how: object) => ({
			k: "child",
			file,
			bin,
			args: [],
			cwd: os.tmpdir(),
			prov: buildProv({ ours: true, guard: bin[1] === guard }),
			...how,
		});
		const named = [path.relative(core, guard)];
		expect(
			readsOf(judged(core, [buildChild("git", [guard, guard], {})], []))
				.scripts,
		).toEqual(named);
		const link = path.join(core, "scripts/lib/elsewhere/git");
		expect(
			doubtOf(judged(core, [buildChild("git", [link, guard], {})], [])),
		).toMatch(/ran a program of the checkout/);

		const root = checkout();
		write(root, "scripts/run.sh", "#!/bin/bash\ntrue\n");
		const run = path.join(root, "scripts/run.sh");
		fs.chmodSync(run, 0o755);
		expect(
			readsOf(judged(root, [buildChild(run, [run, run], { within: true })], []))
				.scripts,
		).toEqual(["scripts/run.sh"]);
	});

	it("holds a node script of the checkout run as the program itself by the log it left, and doubts one that left none", () => {
		const root = checkout();
		write(
			root,
			"scripts/tool.js",
			'#!/usr/bin/env node\nrequire("./lib/hooks.js")();\n',
		);
		const tool = path.join(root, "scripts/tool.js");
		fs.chmodSync(tool, 0o755);
		const reads = readsOf(
			ran(
				root,
				`require("node:child_process").execFileSync(${quoted(tool)}, [], { cwd: ${quoted(os.tmpdir())} });`,
			),
		);
		expect(reads.scripts).toEqual(["scripts/tool.js"]);
		expect(reads.files).toContain(".claude/settings.json");

		const buildChild = (isAudited: boolean) => ({
			k: "child",
			file: tool,
			bin: [tool, tool],
			args: [],
			cwd: os.tmpdir(),
			prov: buildProv({ audited: isAudited, ours: true }),
			pid: 101,
		});
		expect(doubtOf(judged(root, [buildChild(true)], []))).toMatch(
			/left no audit log/,
		);
		expect(doubtOf(judged(root, [buildChild(false)], []))).toMatch(
			/without the audit/,
		);
	});

	it("doubts a Python or a shell child handed a checkout script from outside that no tracer followed, and names a shell's that one did (#4790 pass 3)", () => {
		const root = checkout();
		write(root, "scripts/run.py", "print(1)\n");
		write(root, "scripts/run.sh", "true\n");
		const buildChild = (file: string, script: string, how = {}) => ({
			k: "child",
			file,
			args: [path.join(root, script)],
			cwd: os.tmpdir(),
			prov: buildProv(),
			...how,
		});
		expect(
			doubtOf(judged(root, [buildChild("python3", "scripts/run.py")], [])),
		).toMatch(
			/a Python child \(python3 .*run\.py\) ran a checkout script that no tracer followed/,
		);
		for (const shell of ["bash", "sh"])
			expect(
				doubtOf(judged(root, [buildChild(shell, "scripts/run.sh")], [])),
			).toMatch(
				/a shell child \(.*run\.sh\) ran a checkout script that no tracer followed/,
			);
		const followed = buildChild("bash", "scripts/run.sh", { within: true });
		expect(readsOf(judged(root, [followed], [])).scripts).toEqual([
			"scripts/run.sh",
		]);
	});

	it("holds a file read as a blob", () => {
		const root = checkout();
		const audit = ran(
			root,
			`require("node:fs").openAsBlob(${quoted(path.join(root, ".claude/settings.json"))}).then((b) => b.text());`,
		);
		expect(readsOf(audit).files).toContain(".claude/settings.json");
	});

	it("doubts a file that started a worker thread, and keeps the reads of one that started none", () => {
		const root = checkout();
		const audit = ran(
			root,
			`new (require("node:worker_threads").Worker)(${quoted(`require("node:fs").readFileSync(${quoted(path.join(root, ".claude/settings.json"))});`)}, { eval: true });`,
		);
		expect(doubtOf(audit)).toMatch(/started a worker thread/);
		expect(ran(root, 'require("node:worker_threads");')).toHaveProperty(
			"reads",
		);
	});

	it("holds a checkout file a Node process read through a link standing outside the checkout", () => {
		const root = checkout();
		const outside = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "rda-link-")),
		);
		dirs.push(outside);
		fs.symlinkSync(
			path.join(root, ".claude/settings.json"),
			path.join(outside, "file"),
		);
		fs.symlinkSync(path.join(root, "scripts"), path.join(outside, "dir"));
		const audit = ran(
			root,
			[
				'const fs = require("node:fs");',
				`fs.readFileSync(${quoted(path.join(outside, "file"))});`,
				`fs.readFileSync(${quoted(path.join(outside, "dir/lib/hooks.js"))});`,
				`fs.existsSync(${quoted(path.join(outside, "dir/nope.js"))});`,
				`fs.existsSync(${quoted(path.join(outside, "nowhere"))});`,
			].join("\n"),
		);
		expect(readsOf(audit).files).toEqual(
			expect.arrayContaining([".claude/settings.json", "scripts/lib/hooks.js"]),
		);
		expect(readsOf(audit).absent).toEqual(["scripts/nope.js"]);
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
