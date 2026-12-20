// @vitest-environment node

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readAudits } from "./read-audit.js";
import { buildGitEventsReader } from "./read-audit-git-events.js";
import { buildVerdictOf } from "./read-audit-provenance.js";
import {
	audited,
	buildGuarded,
	checkout,
	dirs,
	doubtOf,
	emptyRepo,
	fakeClock,
	GUARD_DIR,
	quoted,
	READS_SETTINGS,
	readsOf,
	SETTINGS_FILE,
	TEST_FILE,
	write,
} from "./read-audit-testkit.ts";

const NOTHING = buildVerdictOf({
	root: "/nonexistent",
	tmps: [],
	realpath: fs.realpathSync,
})({ file: "", bin: [], args: [], envPairs: [], audited: false, standing: {} });

const buildProv = (is: Record<string, boolean> = {}) => ({ ...NOTHING, ...is });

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
			audited(root, TEST_FILE, body, { env: buildGuarded(root), trace: false }),
			root,
		).get(TEST_FILE);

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
		const file = path.join(root, SETTINGS_FILE);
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
		const spelt = path.relative(cwd, path.join(root, SETTINGS_FILE));
		const relative = runsGit(["diff", "--no-index", "a", spelt], cwd);
		expect(doubtOf(judgedRun(root, relative))).toMatch(
			/a git call \(git diff --no-index a \.\..*\) the guard kept no record of was handed a path in the checkout$/,
		);
		fs.symlinkSync(root, path.join(cwd, "in"));
		const linked = runsGit(
			["diff", "--no-index", "a", `in/${SETTINGS_FILE}`],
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
		const spelt = path.relative(cwd, path.join(root, SETTINGS_FILE));
		const out = runsGit(["-C", cwd, "hash-object", spelt], root);
		expect(doubtOf(judgedRun(root, out))).toMatch(
			/the guard kept no record of was handed a path in the checkout$/,
		);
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
		readAudits(audited(root, TEST_FILE, body, { trace: false }), root).get(
			TEST_FILE,
		);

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
