// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { main as queueRun } from "../queue-run.js";
import {
	committedRepoTemplate,
	defineTemplate,
	emptyRepoTemplate,
} from "./git-fixture.ts";
import { keptSpawn } from "./kept-spawn.js";
import { buildMeminfo } from "./meminfo-fake.ts";
import { isShipped } from "./plugin-tree.js";
import { writePsStub } from "./ps-stub.ts";
import { buildFixture } from "./queue-run-testkit.ts";
import { runInProcess, runInProcessAsync } from "./run-in-process.js";
import { shellQuote } from "./sh-quote.mts";
import { TEST_TIMEOUT_MS } from "./test-ceiling.js";
import { waitUntil } from "./wait-for.ts";

const ROOT = path.join(__dirname, "..", "..");
const RUN_VITEST = path.join(ROOT, "scripts", "run-vitest.js");
interface Command {
	positionals: { name: string; values?: string[] }[];
	flags: { name: string; value?: string }[];
	exit: Record<string, string>;
}
const manifest: {
	entryPoints: Record<string, string[]>;
	commands: Record<string, Command>;
} = JSON.parse(
	fs.readFileSync(path.join(__dirname, "helper-surface.json"), "utf8"),
);
const entries = Object.entries(manifest.entryPoints);
const ofKind = (ext: string) =>
	entries.filter(([file]) => path.extname(file) === ext);
const KINDS = [".js", ".sh", ".py", ".ts"];
const emptyRepo = defineTemplate(emptyRepoTemplate);
const committedRepo = defineTemplate(committedRepoTemplate);

describe("the helper-surface manifest", () => {
	it("names at least one entry point, each exporting at least one name", () => {
		expect(entries.length).toBeGreaterThan(0);
		for (const [, names] of entries) expect(names.length).toBeGreaterThan(0);
	});

	it.each(ofKind(".js"))(
		"%s exports every name listed, naming any it lacks",
		(file, names) => {
			const mod = require(path.join(ROOT, file));
			expect(names.filter((n) => !(n in mod))).toEqual([]);
		},
	);

	it.each(ofKind(".ts"))(
		"%s exports every name listed, naming any it lacks",
		async (file, names) => {
			const mod = await import(path.join(ROOT, file));
			expect(names.filter((n) => !(n in mod))).toEqual([]);
		},
	);

	it("lists as .ts entry points exactly the TypeScript the release ships", () => {
		expect(
			ofKind(".ts")
				.map(([f]) => f)
				.sort(),
		).toEqual(
			fs
				.readdirSync(path.join(ROOT, "scripts"))
				.filter((n) => n.endsWith(".ts"))
				.map((n) => `scripts/${n}`)
				.filter((rel) => isShipped(ROOT, rel))
				.sort(),
		);
	});

	it.each(ofKind(".sh"))(
		"%s defines every function listed once sourced, naming any it lacks",
		(file, names) => {
			const r = spawnSync(
				"bash",
				[
					"-c",
					'. "$1"; shift; for f; do declare -F "$f" >/dev/null || echo "$f"; done',
					"_",
					path.join(ROOT, file),
					...names,
				],
				{ encoding: "utf8", input: "" },
			);
			expect(r.stdout.split("\n").filter(Boolean)).toEqual([]);
			expect(r.status).toBe(0);
		},
	);

	it.each(ofKind(".py"))(
		"%s defines every name listed once imported, naming any it lacks",
		(file, names) => {
			const r = spawnSync(
				"python3",
				[
					"-c",
					"import importlib, sys; sys.path.insert(0, sys.argv[1]); m = importlib.import_module(sys.argv[2]); print('\\n'.join(n for n in sys.argv[3:] if not hasattr(m, n)))",
					path.dirname(path.join(ROOT, file)),
					path.basename(file, ".py"),
					...names,
				],
				{ encoding: "utf8" },
			);
			expect(r.stderr).toBe("");
			expect(r.stdout.split("\n").filter(Boolean)).toEqual([]);
			expect(r.status).toBe(0);
		},
	);

	it("serves the gate harness, in-process runner and test ceiling to plain node outside the core, printing its stderr on a failure", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "adopter-"));
		try {
			fs.writeFileSync(
				path.join(dir, "adopter.js"),
				`const fs = require("node:fs");
const path = require("node:path");
const lib = (f) => require(path.join(process.argv[2], "scripts", "lib", f));
const { TEST_TIMEOUT_MS } = lib("test-ceiling.js");
const { runInProcess } = lib("run-in-process.js");
const harness = lib("precommit-gate-harness.js");
const cleanups = [];
const temps = harness.registerTempCleanup((fn) => cleanups.push(fn));
const { root } = harness.buildTempRepo("adopter-repo-", temps);
const hook = "if git diff --cached --quiet -- x; then :; else\\n\\tnode scripts/check-x.js\\nfi\\n";
harness.expectFixtureSupplies("scripts/check-x.js", ["scripts/check-x.js"], hook);
fs.writeFileSync(path.join(root, "hi.js"), "console.log('hi');\\n");
const ran = runInProcess(path.join(root, "hi.js"), [], { cwd: root });
for (const fn of cleanups) fn();
console.log(JSON.stringify({ ceiling: TEST_TIMEOUT_MS, ran: ran.stdout.trim(), cleaned: !fs.existsSync(root) }));
`,
			);
			const r = keptSpawn("boundary").spawnSync(
				process.execPath,
				["adopter.js", ROOT],
				{
					cwd: dir,
					encoding: "utf8",
				},
			);
			expect(r.status, r.stderr).toBe(0);
			expect(r.stderr).toBe("");
			expect(JSON.parse(r.stdout)).toEqual({
				ceiling: TEST_TIMEOUT_MS,
				ran: "hi",
				cleaned: true,
			});
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("fails on an entry point of any other kind, naming it", () => {
		expect(
			entries.map(([f]) => f).filter((f) => !KINDS.includes(path.extname(f))),
		).toEqual([]);
	});
});

describe("the helper-surface commands", () => {
	const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hs-command-"));
	const run = (
		file: string,
		argv: string[],
		opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
	) => runInProcess(path.join(ROOT, file), argv, opts);
	const exitCodes = () => {
		const seen = new Set<string>();
		return {
			add: (status: number | null) => seen.add(String(status)),
			seen: () => [...seen],
			expectListed: (cmd: Command) =>
				expect([...seen].sort()).toEqual(Object.keys(cmd.exit).sort()),
		};
	};
	const gitIn =
		(cwd: string) =>
		(...args: string[]) =>
			spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
				cwd,
			});
	const argvOf = (cmd: Command, byName: Record<string, string>) =>
		cmd.positionals.map((p) => byName[p.name]);

	it("lists a probe below for every command, and every command for a probe", () => {
		expect(Object.keys(manifest.commands).sort()).toEqual(
			[
				"scripts/biome-staged.js",
				"scripts/checker-new-faults.js",
				"scripts/lib/formatters.js",
				"scripts/lib/run-cost-report.js",
				"scripts/list-touched-tests.mts",
				"scripts/mutation-hold-gate.js",
				"scripts/pytest-cost.mts",
				"scripts/queue-run.js",
				"scripts/register-doc.js",
				"scripts/run-pytest.js",
				"scripts/run-vitest.js",
			].sort(),
		);
	});

	it(
		"scripts/run-vitest.js keeps --changed and its exit codes",
		async () => {
			const cmd = manifest.commands["scripts/run-vitest.js"];
			expect(cmd.positionals).toEqual([]);
			expect(cmd.flags.map((f) => f.name)).toEqual(["--changed"]);
			const dir = committedRepo.instantiate(tmp());
			try {
				const seen = path.join(dir, "argv.json");
				const bin = path.join(dir, "node_modules", ".bin", "vitest");
				fs.mkdirSync(path.dirname(bin), { recursive: true });
				fs.writeFileSync(
					bin,
					`#!/usr/bin/env node\nrequire("node:fs").writeFileSync(${JSON.stringify(seen)}, JSON.stringify(process.argv.slice(2)));\nprocess.exitCode = Number(process.env.FAKE_CODE);\n`,
					{ mode: 0o755 },
				);
				const codes = exitCodes();
				const launch = async (argv: string[], code: number) => {
					const r = await runInProcessAsync(RUN_VITEST, argv, {
						cwd: dir,
						env: {
							...process.env,
							CLAUDE_PROJECT_DIR: dir,
							FAKE_CODE: String(code),
						},
					});
					codes.add(r.status);
					expect(r.status, r.stderr).toBe(code);
					return JSON.parse(fs.readFileSync(seen, "utf8")) as string[];
				};
				for (const code of [0, 1])
					expect(await launch(["--changed"], code)).toContain("--changed");
				const bare = await runInProcessAsync(RUN_VITEST, [], {
					cwd: dir,
					env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
				});
				codes.add(bare.status);
				expect(bare.status, bare.stderr).toBe(0);
				expect(bare.stdout).toContain("NO TOUCHED TESTS");
				codes.expectListed(cmd);
			} finally {
				fs.rmSync(dir, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT_MS,
	);

	it(
		"scripts/run-pytest.js keeps --full and its exit codes",
		async () => {
			const cmd = manifest.commands["scripts/run-pytest.js"];
			expect(cmd.positionals).toEqual([]);
			expect(cmd.flags.map((f) => f.name)).toEqual(["--full"]);
			const dir = tmp();
			try {
				const repo = committedRepo.instantiate(path.join(dir, "repo"));
				const argvFile = path.join(dir, "argv.json");
				const python = path.join(dir, "python3");
				fs.writeFileSync(
					python,
					`#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)));\nprocess.exitCode = Number(process.env.FAKE_CODE);\n`,
					{ mode: 0o755 },
				);
				const codes = exitCodes();
				const launch = async (argv: string[], code: number) => {
					fs.rmSync(argvFile, { force: true });
					const r = await runInProcessAsync(
						path.join(ROOT, "scripts/run-pytest.js"),
						argv,
						{
							cwd: repo,
							env: {
								...process.env,
								CLAUDE_PROJECT_DIR: repo,
								WFC_PYTHON: python,
								FAKE_CODE: String(code),
							},
						},
					);
					codes.add(r.status);
					expect(r.status, r.stderr).toBe(code === 0 ? 0 : 1);
					return JSON.parse(fs.readFileSync(argvFile, "utf8")) as string[];
				};
				for (const code of [0, 1, 5]) {
					const full = await launch(["--full"], code);
					expect(full.slice(0, 2)).toEqual(["-m", "pytest"]);
					expect(full).not.toContain("--full");
				}
				codes.expectListed(cmd);
			} finally {
				fs.rmSync(dir, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT_MS,
	);

	it("scripts/list-touched-tests.mts keeps its suites, --unbounded and its exit codes", () => {
		const cmd = manifest.commands["scripts/list-touched-tests.mts"];
		expect(cmd.positionals.map((p) => p.name)).toEqual(["suite"]);
		expect(cmd.positionals[0].values).toEqual(["pytest", "vitest"]);
		expect(cmd.flags.map((f) => f.name)).toEqual(["--unbounded"]);
		const dir = committedRepo.instantiate(tmp());
		try {
			const codes = exitCodes();
			const list = (...argv: string[]) => {
				const r = keptSpawn("boundary").spawnSync(
					process.execPath,
					[path.join(ROOT, "scripts/list-touched-tests.mts"), ...argv],
					{
						cwd: dir,
						encoding: "utf8",
						env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
					},
				);
				codes.add(r.status);
				expect(r.stdout).toBe("");
				return r.status;
			};
			expect(list("vitest", "--unbounded")).toBe(0);
			expect(list("jest")).toBe(2);
			fs.mkdirSync(path.join(dir, "pytest.ini"));
			fs.writeFileSync(path.join(dir, "test_new.py"), "import os\n");
			expect(list("pytest")).toBe(1);
			codes.expectListed(cmd);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("scripts/pytest-cost.mts hands its argv to the command, and keeps its exit codes", () => {
		const cmd = manifest.commands["scripts/pytest-cost.mts"];
		expect(cmd.positionals.map((p) => p.name)).toEqual(["command"]);
		expect(cmd.flags).toEqual([]);
		expect(Object.keys(cmd.exit).sort()).toEqual(["*", "127", "2"]);
		const dir = committedRepo.instantiate(tmp());
		try {
			const launch = (argv: string[]) =>
				keptSpawn("boundary").spawnSync(
					process.execPath,
					[path.join(ROOT, "scripts/pytest-cost.mts"), ...argv],
					{
						cwd: dir,
						encoding: "utf8",
						env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
					},
				);
			expect(launch([]).status).toBe(2);
			expect(launch(["no-such-command-8388"]).status).toBe(127);
			for (const code of [0, 1, 5])
				expect(launch(["sh", "-c", `exit ${code}`]).status).toBe(code);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("scripts/queue-run.js keeps its flags and exit codes (#8660)", async () => {
		const cmd = manifest.commands["scripts/queue-run.js"];
		expect(cmd.positionals.map((p) => p.name)).toEqual(["command"]);
		expect(cmd.flags.map((f) => f.name)).toEqual([
			"--seat",
			"--tsc",
			"--browser",
			"--large",
			"--gate",
			"--tree",
		]);
		const fx = buildFixture();
		vi.stubEnv("WFC_PS", writePsStub(fx.dir, ["bash -l"], { name: "ps-hs" }));
		const meminfo = path.join(fx.dir, "meminfo");
		vi.stubEnv("WFC_MEMINFO", meminfo);
		const available = (availableMb: number) =>
			fs.writeFileSync(
				meminfo,
				buildMeminfo({ availableMb, swapTotalMb: 0, swapFreeMb: 0 }),
			);
		const options = fx.options({
			gate: undefined,
			turn: undefined,
			sessionId: null,
			inSuite: () => false,
			env: {},
			browserChargeMb: 1000,
			browserPeakLog: path.join(fx.dir, "browser-peaks.jsonl"),
		});
		const codes = exitCodes();
		const ended = async (event: string, ...args: unknown[]) => {
			const done = queueRun(["--browser", "--", "true"], options);
			await waitUntil("the command's start", () => fx.spawned.length > 0);
			fx.spawned.pop()?.child.emit(event, ...args);
			return done;
		};
		available(100_000);
		codes.add(await queueRun(["--browser", "--", "node", "--test"], options));
		codes.add(await ended("error", new Error("no such command")));
		expect(await ended("exit", 5, null)).toBe(5);
		expect(await ended("exit", null, "SIGTERM")).toBe(143);
		available(100);
		codes.add(
			await queueRun(["--tsc", "--", "tsc", "--noEmit"], {
				...options,
				timeoutMs: -1,
			}),
		);
		expect(Object.keys(cmd.exit).sort()).toEqual([...codes.seen(), "*"].sort());
	});

	it("scripts/biome-staged.js hands its argv to biome check, and keeps its exit codes", async () => {
		const cmd = manifest.commands["scripts/biome-staged.js"];
		expect(cmd.positionals.map((p) => p.name)).toEqual(["biome-args"]);
		expect(cmd.flags).toEqual([]);
		const dir = tmp();
		try {
			const repo = emptyRepo.instantiate(path.join(dir, "repo"));
			const bin = path.join(dir, "bin");
			fs.mkdirSync(bin);
			const argvFile = path.join(dir, "argv");
			fs.writeFileSync(
				path.join(bin, "biome"),
				`#!/bin/sh\nprintf '%s\\n' "$@" > '${argvFile}'\nexit "$BIOME_EXIT"\n`,
				{ mode: 0o755 },
			);
			const meminfo = path.join(dir, "meminfo");
			// guess, #7304
			const roomyMb = 1_000_000;
			fs.writeFileSync(
				meminfo,
				buildMeminfo({ availableMb: roomyMb, swapTotalMb: 0, swapFreeMb: 0 }),
			);
			const noBiome = (process.env.PATH ?? "")
				.split(path.delimiter)
				.filter((d) => d && !fs.existsSync(path.join(d, "biome")));
			const git = gitIn(repo);
			const codes = exitCodes();
			const check = async (withStandIn: boolean, biomeExit = "0") => {
				const r = await runInProcessAsync(
					path.join(ROOT, "scripts/biome-staged.js"),
					["--max-diagnostics=5"],
					{
						cwd: repo,
						env: {
							...process.env,
							PATH: [...(withStandIn ? [bin] : []), ...noBiome].join(
								path.delimiter,
							),
							BIOME_EXIT: biomeExit,
							WFC_MEMINFO: meminfo,
						},
					},
				);
				codes.add(r.status);
				return r;
			};
			expect((await check(false)).status).toBe(0);
			fs.writeFileSync(path.join(repo, "a.js"), "export const a = 1;\n");
			git("add", "a.js");
			expect((await check(true, "0")).status).toBe(0);
			expect(fs.readFileSync(argvFile, "utf8")).toBe(
				"check\n--max-diagnostics=5\na.js\n",
			);
			expect((await check(true, "1")).status).toBe(1);
			expect((await check(true, "3")).status).toBe(1);
			const unstarted = await check(false);
			expect(unstarted.status).toBe(2);
			expect(unstarted.stderr).toMatch(
				/^biome-staged: biome would not start: .*; put Biome on PATH or set WFC_BIOME to it/m,
			);
			codes.expectListed(cmd);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("scripts/checker-new-faults.js keeps its positional order, profile values and exit codes", () => {
		const cmd = manifest.commands["scripts/checker-new-faults.js"];
		expect(cmd.flags).toEqual([]);
		const dir = tmp();
		try {
			const put = (name: string, findings: object[]) => {
				const abs = path.join(dir, name);
				fs.writeFileSync(abs, JSON.stringify({ findings }));
				return abs;
			};
			const old = { severity: "FAIL", tag: "T", file: "a", match: "old" };
			const added = { ...old, match: "added", message: "the added fault" };
			const codes = exitCodes();
			const verdict = (profile: string, staged: object[]) => {
				const r = run(
					"scripts/checker-new-faults.js",
					argvOf(cmd, {
						profile,
						staged: put("staged.json", staged),
						baseline: put("baseline.json", [old]),
					}),
				);
				codes.add(r.status);
				return r;
			};
			for (const profile of cmd.positionals[0].values ?? []) {
				expect(verdict(profile, [old]).status, profile).toBe(0);
				const r = verdict(profile, [old, added]);
				expect(r.status, profile).toBe(1);
				expect(r.stdout).toContain("the added fault");
			}
			expect(verdict("no-such-profile", [old]).status).toBe(2);
			codes.expectListed(cmd);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("scripts/lib/formatters.js keeps shell-files, --tracked and its exit codes", () => {
		const cmd = manifest.commands["scripts/lib/formatters.js"];
		expect(cmd.flags.map((f) => f.name)).toEqual(["--tracked"]);
		const dir = tmp();
		try {
			const codes = exitCodes();
			const list = (cwd: string) => {
				const r = run(
					"scripts/lib/formatters.js",
					[...argvOf(cmd, { mode: "shell-files" }), "--tracked"],
					{ cwd },
				);
				codes.add(r.status);
				return r;
			};
			expect(list(dir).status).toBe(1);
			emptyRepo.instantiate(dir);
			fs.writeFileSync(path.join(dir, "a.sh"), "echo\n");
			fs.writeFileSync(path.join(dir, "b.js"), "1;\n");
			spawnSync("git", ["add", "."], { cwd: dir });
			const r = list(dir);
			expect(r.status, r.stderr).toBe(0);
			expect(r.stdout).toBe("a.sh\n");
			codes.expectListed(cmd);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("scripts/lib/run-cost-report.js keeps its timings positional and exits 0, fail-open included", () => {
		const cmd = manifest.commands["scripts/lib/run-cost-report.js"];
		expect(cmd.flags).toEqual([]);
		const dir = committedRepo.instantiate(tmp());
		try {
			fs.writeFileSync(path.join(dir, "a.test.js"), "\n");
			const codes = exitCodes();
			const report = (body: string) => {
				const timings = path.join(dir, "timings.json");
				fs.writeFileSync(timings, body);
				const r = run(
					"scripts/lib/run-cost-report.js",
					argvOf(cmd, { timings }),
					{
						cwd: dir,
						env: { ...process.env, CI: "", CLAUDE_PROJECT_DIR: dir },
					},
				);
				codes.add(r.status);
				return r;
			};
			expect(report(JSON.stringify({ "a.test.js": 12 })).stdout).toContain(
				"RUN COST: a.test.js took 12.0 s",
			);
			expect(report("{").stdout).toContain("RUN COST: the report failed");
			codes.expectListed(cmd);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("scripts/mutation-hold-gate.js keeps --seed and its exit codes", () => {
		const cmd = manifest.commands["scripts/mutation-hold-gate.js"];
		expect(cmd.positionals).toEqual([]);
		expect(cmd.flags.map((f) => f.name)).toEqual(["--seed"]);
		const dir = tmp();
		try {
			emptyRepo.instantiate(dir);
			const git = gitIn(dir);
			const put = (rel: string, text: string) => {
				fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
				fs.writeFileSync(path.join(dir, rel), text);
			};
			put(
				".claude/workflow-core.json",
				JSON.stringify({
					sensitivePaths: [
						{ name: "money", description: "fees", globs: ["lib/**"] },
					],
				}),
			);
			put(".gitignore", "node_modules/\n.claude/worktrees/\n");
			put("lib/fee.txt", "not code\n");
			git("add", "-A");
			git("commit", "-qm", "no code on the declared path");
			for (const p of [
				"@stryker-mutator/core",
				"@stryker-mutator/vitest-runner",
				"vitest",
			])
				put(`node_modules/${p}/package.json`, "{}\n");
			const stub = path.join(dir, "stryker.js");
			fs.writeFileSync(
				stub,
				`#!/usr/bin/env node
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");
import(pathToFileURL(process.argv[3]).href).then(({ default: c }) => {
	fs.writeFileSync(c.incrementalFile, "{}");
	fs.writeFileSync(c.jsonReporter.fileName, '{"files":{}}');
});
`,
				{ mode: 0o755 },
			);
			const codes = exitCodes();
			const seed = () => {
				const r = run("scripts/mutation-hold-gate.js", ["--seed"], {
					cwd: dir,
					env: {
						...process.env,
						WFC_STRYKER: stub,
						CLAUDE_PROJECT_DIR: dir,
						CLAUDE_CONFIG_DIR: path.join(dir, ".config"),
					},
				});
				codes.add(r.status);
				return r;
			};
			expect(seed().stderr).toContain("nothing was seeded");
			put("lib/fee.js", "export const fee = 1;\n");
			git("add", "-A");
			git("commit", "-qm", "code");
			expect(seed().stderr).toContain("cached 0 mutant result(s)");
			codes.expectListed(cmd);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("scripts/register-doc.js keeps its positional and every listed flag, and its exit codes", () => {
		const cmd = manifest.commands["scripts/register-doc.js"];
		const dir = tmp();
		try {
			const data = path.join(dir, "sidecar.json");
			fs.writeFileSync(
				data,
				JSON.stringify({ "docs/old.md": { section: "Old", class: "derived" } }),
			);
			const log = path.join(dir, "claims.log");
			const logger = (verb: string) => {
				const abs = path.join(dir, verb);
				fs.writeFileSync(
					abs,
					`#!/bin/sh\necho ${shellQuote(`${verb} `)}"$1" >> ${shellQuote(log)}\n`,
					{
						mode: 0o755,
					},
				);
				return abs;
			};
			const consumes = [{ kind: "path", ref: "docs/old.md", gloss: "g" }];
			const given: Record<string, string | null> = {
				"--class": "derived",
				"--section": "New",
				"--reader": "agent",
				"--qualifier": "q",
				"--consumes": JSON.stringify(consumes),
				"--role": "the role",
				"--route": "the route",
				"--new-section": null,
				"--no-claim": null,
				"--claim-cmd": logger("claim"),
				"--release-cmd": logger("release"),
				"--data-file": data,
			};
			const listed = cmd.flags.map((f) => f.name);
			expect([...listed].sort()).toEqual(Object.keys(given).sort());
			const flags = (names: string[]) =>
				names.flatMap((f) => (given[f] === null ? [f] : [f, given[f] ?? ""]));
			const codes = exitCodes();
			const register = (docPath: string, names: string[]) => {
				const r = run("scripts/register-doc.js", [
					...argvOf(cmd, { path: docPath }),
					...flags(names),
				]);
				codes.add(r.status);
				return r;
			};
			const readSidecar = () => JSON.parse(fs.readFileSync(data, "utf8"));
			const readClaims = () =>
				fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "";

			const all = listed.filter((f) => f !== "--no-claim");
			const r = register("docs/new.md", all);
			expect(r.status, r.stderr).toBe(0);
			expect(readSidecar()["docs/new.md"]).toEqual({
				section: "New",
				class: "derived",
				classQualifier: "q",
				role: "the role",
				route: "the route",
				consumes,
				reader: "agent",
			});
			expect(readClaims()).toMatch(/^claim .*docs\/new\.md\n$/);

			expect(register("docs/new.md", all).status).toBe(1);
			expect(readClaims()).toMatch(/\nclaim .*\nrelease .*docs\/new\.md\n$/);

			const before = readClaims();
			given["--role"] = "a new role";
			expect(
				register("docs/new.md", [
					"--role",
					"--no-claim",
					"--claim-cmd",
					"--data-file",
				]).status,
			).toBe(0);
			expect(readSidecar()["docs/new.md"].role).toBe("a new role");
			expect(readClaims()).toBe(before);

			given["--data-file"] = path.join(dir, "absent.json");
			expect(
				register("docs/new.md", ["--route", "--no-claim", "--data-file"])
					.status,
			).toBe(2);
			codes.expectListed(cmd);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
