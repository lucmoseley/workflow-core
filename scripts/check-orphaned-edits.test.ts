// @vitest-environment node

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildAgentsBranch, buildListedRow } from "./lib/agents-stop-fake.ts";
import {
	buildLockRecord,
	commitAll,
	DEAD,
	freshSandbox,
	proc,
	putLock,
	registerSession,
	store,
} from "./lib/arbiter-testkit.ts";
import { AS_ROOT } from "./lib/as-root-testkit.ts";
import { writeClaudeStub } from "./lib/claude-stub.ts";
import { buildFiledLine } from "./lib/filed-line.js";
import { spawnGitSync } from "./lib/git.js";
import { defineTemplate, identityRepoTemplate } from "./lib/git-fixture.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { readWorktreeEdits, readWorktreeFiling } from "./lib/orphan-filings.js";
import { runInProcessAsync } from "./lib/run-in-process.js";
import { worktreeLabel } from "./lib/session-worktrees.js";
import { buildSimilarRefusal } from "./lib/similar-titles.js";

const SCRIPT = path.join(__dirname, "check-orphaned-edits.js");
const HOUR = 3_600_000;

const seededRepo = defineTemplate((dir) => {
	identityRepoTemplate(dir);
	fs.mkdirSync(path.join(dir, "docs"));
	fs.writeFileSync(path.join(dir, "a.txt"), "seed\n");
	fs.writeFileSync(path.join(dir, "docs", "b.md"), "seed\n");
	fs.writeFileSync(path.join(dir, "c.txt"), "seed\n");
	commitAll({ repo: dir });
	execFileSync("git", ["config", "branch.main.merge", "refs/heads/landing"], {
		cwd: dir,
	});
});

const sb = freshSandbox((fresh) => {
	fs.mkdirSync(path.join(fresh.dir, "bin"), { recursive: true });
	seededRepo.instantiate(fresh.repo);
	fakeClaude("bystander");
	fakeFiler();
});

function fakeClaude(...sessionIds: string[]) {
	const bin = writeClaudeStub(path.join(sb.dir, "bin", "claude"), [
		buildAgentsBranch(
			sessionIds.map((sessionId, i) =>
				buildListedRow({ pid: 100 + i, sessionId }),
			),
		),
	]);
	vi.stubEnv("WFC_CLAUDE_BIN", bin);
}

const filerLog = () => path.join(sb.dir, "filer-calls");

const FILED_STDOUT = [
	buildFiledLine(7, "https://github.com/o/r/issues/7"),
	"labels: orphaned-edit, origin:orphaned-edit-script",
	"Standalone: cross-cutting — written into the body.",
	"#7 is unassigned.",
].join("\n");

function fakeFiler(code = 0, hint = "") {
	const bin = path.join(sb.dir, "bin", "filer.js");
	fs.writeFileSync(
		bin,
		`const fs = require("node:fs");
const body = fs.readFileSync(0, "utf8");
fs.appendFileSync(${JSON.stringify(filerLog())}, JSON.stringify({ argv: process.argv.slice(2), body }) + "\\n");
if (${code}) { console.error("gh: offline"); process.exit(${code}); }
if (${JSON.stringify(hint)} && !process.argv.includes("--distinct-from")) { console.error(${JSON.stringify(hint)}); process.exit(2); }
console.log(${JSON.stringify(FILED_STDOUT)});
`,
	);
	vi.stubEnv("WFC_ORPHAN_FILER", bin);
}

const readFilings = (): { argv: string[]; body: string }[] =>
	fs.existsSync(filerLog())
		? fs
				.readFileSync(filerLog(), "utf8")
				.split("\n")
				.filter(Boolean)
				.map((l) => JSON.parse(l))
		: [];

function dirty(rel: string, hours: number, content = "edited\n") {
	const file = path.join(sb.repo, rel);
	fs.writeFileSync(file, content);
	const at = new Date(Date.now() - hours * HOUR);
	fs.utimesSync(file, at, at);
}

function landOnOrigin(...commits: Record<string, string>[]) {
	const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`;
	const stream = commits.map(
		(files, i) =>
			`commit refs/remotes/origin/main\ncommitter t <t@t> now\n${data("landed")}${
				i === 0 ? "from HEAD^0\n" : ""
			}${Object.entries(files)
				.map(([rel, content]) => `M 100644 inline ${rel}\n${data(content)}`)
				.join("")}`,
	);
	const r = spawnGitSync(
		["fast-import", "--quiet", "--force", "--date-format=now"],
		{ cwd: sb.repo, input: stream.join(""), encoding: "utf8" },
	);
	if (r.status !== 0) throw new Error(`git fast-import: ${r.stderr}`);
}

function loggedGit() {
	const log = path.join(sb.dir, "git-calls");
	const bin = path.join(sb.dir, "bin", "git-logged");
	fs.writeFileSync(
		bin,
		`#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(log)}\nexec git "$@"\n`,
	);
	fs.chmodSync(bin, 0o755);
	const calls = () =>
		(fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "")
			.split("\n")
			.filter(Boolean);
	return {
		env: { WFC_GIT: bin },
		calls,
		landedReads: () =>
			calls().filter((c) => /^(log --format= --raw|cat-file)/.test(c)),
		reset: () => fs.rmSync(log, { force: true }),
	};
}

const run = async (
	args: string[] = [],
	notify = false,
	env: NodeJS.ProcessEnv = {},
	write = true,
) => {
	const argv = [
		...(notify ? ["--notify"] : []),
		...args,
		...(write ? ["--write"] : []),
	];
	const r = await runInProcessAsync(SCRIPT, argv, {
		env: {
			...process.env,
			...env,
			GITHUB_ACTIONS: "",
			WFC_ORACLE_CACHE: "0",
			CLAUDE_PROJECT_DIR: sb.repo,
		},
		cwd: sb.repo,
	});
	return { ...r, out: r.stdout + r.stderr };
};

describe("check-orphaned-edits", () => {
	it("says nothing at session start when there is no orphan", async () => {
		const r = await run([], true);
		expect(r.out).toBe("");
		expect(r.status).toBe(0);
		expect(readFilings()).toEqual([]);
	});

	it("files an orphan at session start but prints nothing, the report being npm run status's (#2038)", async () => {
		dirty("a.txt", 25);
		const r = await run([], true);
		expect(r.out).toBe("");
		expect(readFilings()).toHaveLength(1);
	});

	it("files nothing without --write, and says --write files it, taking no marker (#4449)", async () => {
		dirty("a.txt", 25);
		const r = await run([], false, {}, false);
		expect(r.out).toContain("triage:  not filed: `--write` files it");
		expect(readFilings()).toEqual([]);
		expect((await run()).out).toContain(
			"triage:  https://github.com/o/r/issues/7",
		);
		expect((await run([], false, {}, false)).out).toContain(
			"triage:  already filed: https://github.com/o/r/issues/7",
		);
	});

	it("reports a file unchanged for 24 hours, and not one unchanged for less", async () => {
		dirty("a.txt", 25);
		dirty("docs/b.md", 23);

		const r = await run();

		expect(r.out).toContain("ORPHANED-EDIT (1)");
		expect(r.out).toContain("a.txt — unchanged 25h");
		expect(r.out).not.toContain("docs/b.md");
		expect(r.status).toBe(0);
	});

	it("names the path, its age, the last known writer, and the inspect, commit and revert commands", async () => {
		dirty("a.txt", 72);
		fs.mkdirSync(store.paths.writesDir(), { recursive: true });
		fs.writeFileSync(store.paths.ledger("gone-session"), "a.txt\n");

		const r = await run();

		expect(r.out).toContain("a.txt — unchanged 3d");
		expect(r.out).toContain("last known writer: session gone-session");
		expect(r.out).toContain("inspect: git diff HEAD -- a.txt");
		expect(r.out).toContain(
			'commit:  git commit -m "<why, in plain language>" -- a.txt',
		);
		expect(r.out).toContain(
			"revert:  git restore --source=HEAD --staged --worktree -- a.txt",
		);
		expect(r.out).toContain("triage:  https://github.com/o/r/issues/7");
	});

	it("says the writer is unknown where no ledger names the file", async () => {
		dirty("a.txt", 30);
		expect((await run()).out).toContain("last known writer: unknown");
	});

	describe("a live session's ownership excludes the file", () => {
		it("by a live claim", async () => {
			dirty("docs/b.md", 30);
			fs.mkdirSync(store.paths.locksDir(), { recursive: true });
			const rec = buildLockRecord({
				path: "docs/b.md",
				sessionId: "holder",
				pid: process.pid,
				procStart: proc.readProcStartOf(process.pid),
			});
			const name = `${createHash("sha256").update("docs/b.md").digest("hex").slice(0, 16)}.json`;
			fs.writeFileSync(
				path.join(store.paths.locksDir(), name),
				JSON.stringify(rec),
			);

			expect((await run()).out).not.toContain("ORPHANED-EDIT");
		});

		it("by a claim whose holder's pid is dead but whose session the registry shows resumed (#4902)", async () => {
			dirty("docs/b.md", 30);
			registerSession(sb, "holder", process.pid);
			putLock("docs/b.md", { sessionId: "holder", ...DEAD });

			expect((await run()).out).not.toContain("ORPHANED-EDIT");
		});

		it("but not by a claim whose holder ended", async () => {
			dirty("docs/b.md", 30);
			putLock("docs/b.md", { sessionId: "holder", ...DEAD });

			expect((await run()).out).toContain("ORPHANED-EDIT");
		});

		it("by a live session's observation", async () => {
			dirty("a.txt", 30);
			fakeClaude("watcher");
			const file = store.paths.observation("a.txt", "watcher");
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(
				file,
				JSON.stringify({
					path: "a.txt",
					sessionId: "watcher",
					obsId: "o1",
					blob: null,
					at: new Date().toISOString(),
				}),
			);

			expect((await run()).out).not.toContain("ORPHANED-EDIT");
		});

		it("by a live session's write ledger", async () => {
			dirty("a.txt", 30);
			fakeClaude("writer");
			fs.mkdirSync(store.paths.writesDir(), { recursive: true });
			fs.writeFileSync(store.paths.ledger("writer"), "a.txt\n");

			expect((await run()).out).not.toContain("ORPHANED-EDIT");
		});

		it("but not by the ledger of a session the oracle does not list", async () => {
			dirty("a.txt", 30);
			fakeClaude("someone-else");
			fs.mkdirSync(store.paths.writesDir(), { recursive: true });
			fs.writeFileSync(store.paths.ledger("writer"), "a.txt\n");

			expect((await run()).out).toContain("ORPHANED-EDIT (1)");
		});
	});

	it("reports nothing where liveness cannot be read", async () => {
		dirty("a.txt", 30);
		writeClaudeStub(path.join(sb.dir, "bin", "claude"), [
			buildAgentsBranch(null),
		]);

		const r = await run(["--json"]);
		expect(JSON.parse(r.stdout).outcome).toBe("SKIP");
		expect(readFilings()).toEqual([]);
	});

	describe("filing", () => {
		it("files one takes:triage issue per path and blob, and nothing on a second run", async () => {
			dirty("a.txt", 30);

			await run();
			await run();

			const calls = readFilings();
			expect(calls).toHaveLength(1);
			const { argv, body } = calls[0];
			expect(argv).toContain("takes:triage");
			expect(argv).toContain("--standalone");
			expect(argv.join(" ")).toContain("Orphaned edit: a.txt");
			expect(body).toContain("git diff HEAD -- a.txt");
			expect((await run()).out).toContain(
				"triage:  already filed: https://github.com/o/r/issues/7",
			);
		});

		it("files an append-only edit origin/main holds before the cutover, naming how it holds it (#7010)", async () => {
			landOnOrigin({ "a.txt": "seed\nrow-a\nrow-b\n" });
			dirty("a.txt", 30, "seed\nrow-b\n");

			const r = await run();

			expect(r.out).toContain("on origin/main: yes, every line it appends");
			expect(readFilings()).toHaveLength(1);
		});

		it("files again when the same path holds a different blob", async () => {
			dirty("a.txt", 30, "first\n");
			await run();
			dirty("a.txt", 30, "second\n");
			await run();

			expect(readFilings()).toHaveLength(2);
		});

		it("files each orphaned path on its own", async () => {
			dirty("a.txt", 30);
			dirty("docs/b.md", 30);
			await run();

			expect(readFilings()).toHaveLength(2);
		});

		it("names the titles file-issue.js lists as distinct, and files", async () => {
			dirty("a.txt", 30);
			fakeFiler(0, buildSimilarRefusal([3], [3, 4]));
			await run();

			const calls = readFilings();
			expect(calls).toHaveLength(2);
			expect(calls[1].argv.slice(-2)).toEqual(["--distinct-from", "3,4"]);
			expect((await run()).out).toContain("already filed");
		});

		it("retries a filing that failed, rather than recording it", async () => {
			dirty("a.txt", 30);
			fakeFiler(1);
			expect((await run()).out).toContain(
				"filing failed, retried next run: gh: offline",
			);
			fakeFiler(0);
			await run();

			expect(readFilings()).toHaveLength(2);
			expect((await run()).out).toContain("already filed");
		});
	});

	it("files at most two a run and the rest at the next, saying so", async () => {
		dirty("a.txt", 30);
		dirty("docs/b.md", 30);
		dirty("c.txt", 30);

		expect((await run()).out).toContain("this run's filing cap is spent");
		expect(readFilings()).toHaveLength(2);
		await run();
		expect(readFilings()).toHaveLength(3);
	});

	it("starts no filing its ceiling would carry past the hook's timeout, filing it next run (#4542)", async () => {
		dirty("a.txt", 30);

		expect(
			(await run([], false, { WFC_ORPHAN_HOOK_TIMEOUT_MS: "21000" })).out,
		).toContain("not filed yet: this run's time is spent");
		expect(readFilings()).toEqual([]);

		await run();
		expect(readFilings()).toHaveLength(1);
	});

	it("budgets the timeout hooks/hooks.json gives its SessionStart run (#4542)", () => {
		const hooks = fs.readFileSync(
			path.join(__dirname, "..", "hooks", "hooks.json"),
			"utf8",
		);
		const entry = JSON.parse(hooks)
			.hooks.SessionStart.flatMap((g: { hooks: object[] }) => g.hooks)
			.find((h: { command: string }) =>
				h.command.includes("check-orphaned-edits.js"),
			);
		const budget = /const HOOK_TIMEOUT_MS = ([\d_]+);/.exec(
			fs.readFileSync(SCRIPT, "utf8"),
		)?.[1];
		expect(entry.timeout * 1000).toBe(Number(budget?.replaceAll("_", "")));
		expect(entry.async).toBe(true);
	});

	describe("--hourly, the SessionStart run's throttle (#4367)", () => {
		const buildAt = (minutes: number) => ({
			WFC_NOW: new Date(
				Math.floor(Date.now() / HOUR) * HOUR + (30 + minutes) * 60_000,
			).toISOString(),
		});
		const hourly = (minutes = 0, json = false) =>
			run(["--hourly", ...(json ? ["--json"] : [])], !json, buildAt(minutes));

		it("skips the run inside the clock hour of the last one", async () => {
			await hourly();
			dirty("a.txt", 30);

			const r = await hourly(20, true);
			expect(JSON.parse(r.stdout)).toMatchObject({ walked: false });
			expect(readFilings()).toEqual([]);
		});

		it("runs once the clock hour has passed", async () => {
			await hourly();
			dirty("a.txt", 30);

			await hourly(60);
			expect(readFilings()).toHaveLength(1);
		});

		it("reads the git common dir once in a run that claims the hour and files (#7543)", async () => {
			dirty("a.txt", 30);
			const git = loggedGit();

			await run(["--hourly"], true, { ...buildAt(0), ...git.env });

			expect(readFilings()).toHaveLength(1);
			expect(
				git.calls().filter((c) => c.endsWith("--git-common-dir")),
			).toHaveLength(1);
		});

		it("lets one of two runs started together through", async () => {
			dirty("a.txt", 30);
			const child = () =>
				new Promise<string>((resolve) => {
					const p = keptSpawn("concurrent").spawn(
						process.execPath,
						[SCRIPT, "--hourly", "--json", "--write"],
						{
							cwd: sb.repo,
							env: {
								...process.env,
								...buildAt(0),
								GITHUB_ACTIONS: "",
								WFC_ORACLE_CACHE: "0",
								CLAUDE_PROJECT_DIR: sb.repo,
							},
						},
					);
					let out = "";
					p.stdout.on("data", (d) => {
						out += d;
					});
					p.on("close", () => resolve(out));
				});
			const outs = await Promise.all([child(), child()]);
			expect(outs.map((o) => JSON.parse(o).walked).sort()).toEqual([
				false,
				true,
			]);
		});

		it("never throttles a run without it", async () => {
			await hourly();
			dirty("a.txt", 30);

			await run([], false, buildAt(0));
			expect(readFilings()).toHaveLength(1);
		});
	});

	it("leaves an interrupted filing alone rather than filing it again", async () => {
		dirty("a.txt", 30);
		await run();
		const dir = path.join(sb.repo, ".git", "orphaned-edits-filed");
		for (const f of fs.readdirSync(dir))
			fs.writeFileSync(path.join(dir, f), "");

		expect((await run()).out).toContain("filing in progress or interrupted");
		expect(readFilings()).toHaveLength(1);
	});

	it("never retries a filing whose filer died before it could say", async () => {
		dirty("a.txt", 30);
		const bin = path.join(sb.dir, "bin", "dying-filer.js");
		fs.writeFileSync(bin, 'process.kill(process.pid, "SIGKILL");\n');
		vi.stubEnv("WFC_ORPHAN_FILER", bin);
		expect((await run()).out).toContain("filing interrupted, not retried");
		const dir = path.join(sb.repo, ".git", "orphaned-edits-filed");
		const markers = fs.readdirSync(dir);
		expect(markers).toHaveLength(1);
		expect(
			JSON.parse(fs.readFileSync(path.join(dir, String(markers[0])), "utf8")),
		).toMatchObject({ path: "a.txt", ref: null });

		fakeFiler();
		expect((await run()).out).toContain("filing in progress or interrupted");
		expect(readFilings()).toEqual([]);
	});

	it("names only the last stderr line of a failed filing, on its one triage line", async () => {
		dirty("a.txt", 30);
		const bin = path.join(sb.dir, "bin", "wordy-filer.js");
		fs.writeFileSync(
			bin,
			'console.error("warning: slow\\ngh: offline"); process.exit(1);\n',
		);
		vi.stubEnv("WFC_ORPHAN_FILER", bin);
		const { out, status } = await run();
		expect(out).toContain("filing failed, retried next run: gh: offline");
		expect(out).not.toContain("warning: slow");
		expect(status).toBe(0);
	});

	it("never retries a filing whose filer exited 0 naming no issue, where a Filed line records its URL", async () => {
		dirty("a.txt", 30);
		const bin = path.join(sb.dir, "bin", "mute-filer.js");
		fs.writeFileSync(bin, 'console.log("#7 is unassigned.");\n');
		vi.stubEnv("WFC_ORPHAN_FILER", bin);
		const r = await run();
		expect(r.out).toContain(
			"filing interrupted, not retried — search the tracker: file-issue.js exited 0 but printed no Filed #<n> line",
		);
		expect(r.status).toBe(0);
	});

	it("reads a marker's `#N is unassigned.` ref as #N, where a URL ref reads as itself (#6283)", async () => {
		dirty("a.txt", 30);
		await run();
		const dir = path.join(sb.repo, ".git", "orphaned-edits-filed");
		for (const f of fs.readdirSync(dir)) {
			const file = path.join(dir, f);
			const m = JSON.parse(fs.readFileSync(file, "utf8"));
			fs.writeFileSync(
				file,
				JSON.stringify({ ...m, ref: "#7 is unassigned." }),
			);
		}
		const r = await run();
		expect(r.out).toContain("triage:  already filed: #7\n");
		expect(r.status).toBe(0);
	});

	it("sweeps a marker aside whose writer is dead, with no orphan to file, where a live writer's stays", async () => {
		const dir = path.join(sb.repo, ".git", "orphaned-edits-filed");
		fs.mkdirSync(dir, { recursive: true });
		const dead = path.join(dir, ".0123abcd.json.99999999.0a1b2c3d.tmp");
		const live = path.join(dir, `.0123abcd.json.${process.pid}.0a1b2c3d.tmp`);
		fs.writeFileSync(dead, "{}");
		fs.writeFileSync(live, "{}");

		const r = await run();

		expect(r.status).toBe(0);
		expect(fs.existsSync(dead)).toBe(false);
		expect(fs.existsSync(live)).toBe(true);
	});

	it.skipIf(AS_ROOT)(
		"reports a dead writer's aside it cannot remove, as an UNSWEPT-ASIDE line and as --json's asideSweep",
		async () => {
			const dir = path.join(sb.repo, ".git", "orphaned-edits-filed");
			fs.mkdirSync(dir, { recursive: true });
			const dead = path.join(dir, ".0123abcd.json.99999999.0a1b2c3d.tmp");
			fs.writeFileSync(dead, "{}");
			fs.chmodSync(dir, 0o555);
			try {
				const r = await run();
				expect(r.status).toBe(0);
				expect(r.out).toContain("UNSWEPT-ASIDE");
				expect(r.out).toContain(dead);
				expect(JSON.parse((await run(["--json"])).stdout).asideSweep).toEqual({
					kind: "swept",
					stuck: [dead],
				});
			} finally {
				fs.chmodSync(dir, 0o755);
			}
		},
	);

	it.skipIf(AS_ROOT)(
		"prints an UNSWEPT-ASIDE line naming a filed-markers directory it cannot read",
		async () => {
			const dir = path.join(sb.repo, ".git", "orphaned-edits-filed");
			fs.mkdirSync(dir, { recursive: true });
			fs.chmodSync(dir, 0o333);
			try {
				const r = await run();
				expect(r.status).toBe(0);
				expect(r.out).toContain(
					`UNSWEPT-ASIDE — ${dir}: this run could not read`,
				);
				expect(r.out).toContain("restore its read permission");
			} finally {
				fs.chmodSync(dir, 0o755);
			}
		},
	);

	it("refuses a negative --hours as a bad invocation", async () => {
		const r = await run(["--hours", "-1"], false);
		expect(r.out).toContain("--hours must be a non-negative number");
		expect(r.status).toBe(2);
	});

	describe("reports nothing where an ownership store will not read", () => {
		it.skipIf(AS_ROOT)("the lock store", async () => {
			dirty("a.txt", 30);
			fs.mkdirSync(store.paths.locksDir(), { recursive: true });
			fs.chmodSync(store.paths.locksDir(), 0o000);
			try {
				expect(JSON.parse((await run(["--json"])).stdout).outcome).toBe("SKIP");
			} finally {
				fs.chmodSync(store.paths.locksDir(), 0o755);
			}
			expect(readFilings()).toEqual([]);
		});

		it.skipIf(AS_ROOT)(
			"the sessions registry, behind a dead-pid claim (#4902)",
			async () => {
				dirty("docs/b.md", 30);
				putLock("docs/b.md", { sessionId: "holder", ...DEAD });
				fs.chmodSync(path.join(sb.home, "sessions"), 0o000);
				try {
					expect(JSON.parse((await run(["--json"])).stdout).outcome).toBe(
						"SKIP",
					);
				} finally {
					fs.chmodSync(path.join(sb.home, "sessions"), 0o755);
				}
				expect(readFilings()).toEqual([]);
			},
		);

		it.skipIf(AS_ROOT)("the observation store", async () => {
			dirty("a.txt", 30);
			fakeClaude("watcher");
			fs.mkdirSync(store.paths.observationsDir(), { recursive: true });
			fs.chmodSync(store.paths.observationsDir(), 0o000);
			try {
				expect(JSON.parse((await run(["--json"])).stdout).outcome).toBe("SKIP");
			} finally {
				fs.chmodSync(store.paths.observationsDir(), 0o755);
			}
			expect(readFilings()).toEqual([]);
		});

		it.skipIf(AS_ROOT)("a live session's write ledger", async () => {
			dirty("a.txt", 30);
			fakeClaude("writer");
			fs.mkdirSync(store.paths.writesDir(), { recursive: true });
			fs.writeFileSync(store.paths.ledger("writer"), "docs/b.md\n");
			fs.chmodSync(store.paths.ledger("writer"), 0o000);

			expect(JSON.parse((await run(["--json"])).stdout).outcome).toBe("SKIP");
			expect(readFilings()).toEqual([]);
		});
	});

	it("never writes or reverts the orphaned file", async () => {
		dirty("a.txt", 30, "precious weekend work\n");
		const before = fs.statSync(path.join(sb.repo, "a.txt")).mtimeMs;

		await run();
		await run();

		const file = path.join(sb.repo, "a.txt");
		expect(fs.readFileSync(file, "utf8")).toBe("precious weekend work\n");
		expect(fs.statSync(file).mtimeMs).toBe(before);
	});
});

describe("a linked worktree's dirt", () => {
	function worktreeOf(
		sessionId: string | null,
		hours: number,
		wt = path.join(sb.repo, ".claude", "worktrees", "w1"),
	) {
		fs.mkdirSync(path.dirname(wt), { recursive: true });
		const r = spawnSync("git", ["worktree", "add", "-q", "--detach", wt], {
			cwd: sb.repo,
			encoding: "utf8",
		});
		if (r.status !== 0) throw new Error(r.stderr);
		if (sessionId) {
			const job = path.join(sb.home, "jobs", sessionId.slice(0, 8));
			fs.mkdirSync(job, { recursive: true });
			fs.writeFileSync(
				path.join(job, "state.json"),
				JSON.stringify({
					sessionId,
					name: "Worker one",
					cwd: wt,
					updatedAt: new Date().toISOString(),
				}),
			);
		}
		const file = path.join(wt, "a.txt");
		fs.writeFileSync(file, "worktree edit\n");
		const at = new Date(Date.now() - hours * HOUR);
		fs.utimesSync(file, at, at);
		return fs.realpathSync(wt);
	}

	it("is an orphan under its owning session once that session is no longer listed", async () => {
		const wt = worktreeOf("dead-owner-1", 30);

		const r = await run();

		expect(r.out).toContain("ORPHANED-EDIT (1)");
		expect(r.out).toContain(".claude/worktrees/w1: a.txt — unchanged 30h");
		expect(r.out).toContain(
			"last known writer: session dead-owner-1 (Worker one), whose worktree it is",
		);
		expect(r.out).toContain(`inspect: git -C ${wt} diff HEAD -- a.txt`);
		const [filing] = readFilings();
		expect(filing?.argv.join(" ")).toContain(
			"Orphaned edits: 1 file(s) in .claude/worktrees/w1 (state",
		);
	});

	function dirtyIn(wt: string, rel: string, hours: number, content: string) {
		const file = path.join(wt, rel);
		fs.writeFileSync(file, content);
		const at = new Date(Date.now() - hours * HOUR);
		fs.utimesSync(file, at, at);
	}

	const reaperSees = (wt: string) =>
		readWorktreeFiling(
			path.join(sb.repo, ".git"),
			worktreeLabel(sb.repo, wt),
			readWorktreeEdits(wt) ?? [],
		);

	const bodyOf = () => readFilings().map((f) => f.body);

	it("files one issue for all of a dead worktree's files, and once more when any of them changes (#4439)", async () => {
		const wt = worktreeOf("dead-owner-5", 30);
		dirtyIn(wt, "c.txt", 30, "worktree edit\n");

		await run();
		await run();

		expect(readFilings()).toHaveLength(1);
		const [filing] = readFilings();
		expect(filing?.argv.join(" ")).toContain(
			"Orphaned edits: 2 file(s) in .claude/worktrees/w1",
		);
		expect(filing?.body).toContain("| `a.txt` |");
		expect(filing?.body).toContain("| `c.txt` |");

		expect(reaperSees(wt)).toBe("https://github.com/o/r/issues/7");

		dirtyIn(wt, "c.txt", 30, "edited again\n");
		expect(reaperSees(wt)).toBeNull();
		await run();
		await run();

		expect(readFilings()).toHaveLength(2);
		expect(readFilings()[1]?.body).toContain(
			"Supersedes https://github.com/o/r/issues/7",
		);
		expect(reaperSees(wt)).toBe("https://github.com/o/r/issues/7");
	});

	it("names removing the worktree where every change in it is already on origin/main (#4439)", async () => {
		landOnOrigin({ "a.txt": "worktree edit\n" });
		const wt = worktreeOf("dead-owner-6", 30);

		const r = await run();

		const [body] = bodyOf();
		expect(body).toContain("| `a.txt` | 30h |");
		expect(body).toContain("| yes, byte for byte |");
		expect(body).toContain("holds nothing unlanded");
		expect(body).toContain(`scripts/remove-orphaned-worktree.js ${wt}`);
		expect(body).not.toContain("git worktree remove");
		expect(body).not.toContain("session-checkout.js land");
		expect(r.out).toContain("on origin/main: yes, byte for byte");
	});

	it("reads a change landed and since superseded as landed by its lines (#4439)", async () => {
		landOnOrigin({ "a.txt": "worktree edit\nlater line\n" });
		worktreeOf("dead-owner-7", 30);

		await run();

		const [body] = bodyOf();
		expect(body).toContain("| yes, its change in place |");
		expect(body).toContain("holds nothing unlanded");
	});

	it("keeps the land route where a change is not on origin/main (#4439)", async () => {
		landOnOrigin({ "c.txt": "other\n" });
		const wt = worktreeOf("dead-owner-8", 30);

		await run();

		const [body] = bodyOf();
		expect(body).toContain("| no |");
		expect(body).toContain("session-checkout.js land");
		expect(body).toContain(`git -C ${wt} diff HEAD`);
	});

	it("waits while another file in the worktree is under 24 hours, then files them together (#4439)", async () => {
		const wt = worktreeOf("dead-owner-9", 30);
		dirtyIn(wt, "c.txt", 1, "fresh\n");

		expect((await run()).out).toContain(
			"not filed yet: 1 other file(s) in its worktree changed within 24h",
		);
		expect(readFilings()).toEqual([]);

		dirtyIn(wt, "c.txt", 30, "fresh\n");
		await run();

		expect(readFilings()).toHaveLength(1);
		expect(readFilings()[0]?.argv.join(" ")).toContain("2 file(s)");
	});

	it("keeps the land route where an untracked file in the worktree would go with it (#4439)", async () => {
		landOnOrigin({ "a.txt": "worktree edit\n" });
		const wt = worktreeOf("dead-owner-10", 30);
		fs.writeFileSync(path.join(wt, "new.txt"), "never added\n");

		await run();

		const [body] = bodyOf();
		expect(body).toContain("| yes, byte for byte |");
		expect(body).toContain("1 other path(s) in it, untracked");
		expect(body).toContain("session-checkout.js land");
	});

	it("reads a change landed and since reworked as landed, by the version that made it (#4439)", async () => {
		landOnOrigin({ "a.txt": "seed\nX\nY\n" }, { "a.txt": "seed\nY\n" });
		const wt = worktreeOf("dead-owner-11", 30);
		dirtyIn(wt, "a.txt", 30, "seed\nX\n");

		await run();

		expect(bodyOf()[0]).toContain("| yes, its change in place |");
	});

	it("does not read a line added twice as landed where landing added it once (#4439)", async () => {
		landOnOrigin({ "a.txt": "seed\nX\n", "c.txt": "moved\n" });
		const wt = worktreeOf("dead-owner-12", 30);
		dirtyIn(wt, "a.txt", 30, "seed\nX\nX\n");

		await run();

		expect(bodyOf()[0]).toContain("| no |");
	});

	function baseA(content: string) {
		fs.writeFileSync(path.join(sb.repo, "a.txt"), content);
		commitAll(sb, "base");
	}

	it("does not read lines added out of place as landed where main holds them elsewhere (#4903)", async () => {
		baseA("function a() {\n  return 1;\n}\n");
		landOnOrigin({
			"a.txt":
				"function a() {\n  return 1;\n}\nfunction b() {\n  return 1;\n}\n",
		});
		const wt = worktreeOf("dead-owner-14", 30);
		dirtyIn(
			wt,
			"a.txt",
			30,
			"function a() {\n  return 1;\n  return 1;\n}\n}\n",
		);

		await run();

		const [body] = bodyOf();
		expect(body).toContain("| no |");
		expect(body).not.toContain("holds nothing unlanded");
		expect(body).toContain("Read the diff, then land it");
	});

	it("does not read a change as landed where main rewrote the lines around it (#4903)", async () => {
		baseA("H\nA\nB\nC\nD\nE\nT\n");
		landOnOrigin({ "a.txt": "H\nX\nY\nZ\nNEW\nW\nT\n" });
		const wt = worktreeOf("dead-owner-16", 30);
		dirtyIn(wt, "a.txt", 30, "H\nA\nNEW\nB\nC\nD\nE\nT\n");

		await run();

		const [body] = bodyOf();
		expect(body).toContain("| no |");
		expect(body).not.toContain("holds nothing unlanded");
	});

	it("reads a change landed in place beside an unrelated landed change (#4903)", async () => {
		baseA("function a() {\n  return 1;\n}\n");
		landOnOrigin({
			"a.txt":
				"function a() {\n  log();\n  return 1;\n}\nfunction b() {\n  return 2;\n}\n",
		});
		const wt = worktreeOf("dead-owner-15", 30);
		dirtyIn(wt, "a.txt", 30, "function a() {\n  log();\n  return 1;\n}\n");

		await run();

		const [body] = bodyOf();
		expect(body).toContain("| yes, its change in place |");
		expect(body).toContain(`scripts/remove-orphaned-worktree.js ${wt}`);
	});

	it("reads every file's landed versions in a worktree through one cat-file batch (#4542)", async () => {
		landOnOrigin({
			"a.txt": "worktree edit\nlater line\n",
			"c.txt": "c edit\nmore\n",
		});
		const wt = worktreeOf("dead-owner-13", 30);
		dirtyIn(wt, "c.txt", 30, "c edit\n");
		const git = loggedGit();

		await run([], false, git.env);

		expect(bodyOf()[0]).toContain("| `a.txt` | 30h | ");
		expect(bodyOf()[0]?.match(/\| yes, its change in place \|/g)).toHaveLength(
			2,
		);
		expect(git.landedReads().filter((c) => c.startsWith("cat-file"))).toEqual([
			"cat-file --batch",
		]);
	});

	it("reads no landed history for a worktree already filed (#4542)", async () => {
		landOnOrigin({ "a.txt": "worktree edit\nlater line\n" });
		worktreeOf("dead-owner-14", 30);
		const git = loggedGit();
		await run([], false, git.env);
		expect(readFilings()).toHaveLength(1);
		git.reset();

		const r = await run([], false, git.env);

		expect(r.out).toContain("triage:  already filed");
		expect(r.out).toContain("on origin/main: unread");
		expect(git.landedReads()).toEqual([]);
		expect((await run([], false, git.env, false)).out).toContain(
			"triage:  already filed",
		);
		expect(git.landedReads()).toEqual([]);
	});

	it("is owned while its session is listed live, though no claim or ledger names it", async () => {
		worktreeOf("live-owner-1", 30);
		fakeClaude("bystander", "live-owner-1");

		expect((await run()).out).not.toContain("ORPHANED-EDIT");
		expect(readFilings()).toEqual([]);
	});

	it("is owned by the ledger at the file's path in its tree where no session owns the worktree (#4397)", async () => {
		const wt = worktreeOf(null, 30);
		fakeClaude("bystander", "ledger-owner");
		fs.mkdirSync(store.paths.writesDir(), { recursive: true });
		fs.writeFileSync(store.paths.ledger("ledger-owner"), `a.txt\t${wt}\n`);

		expect((await run()).out).not.toContain("ORPHANED-EDIT");
	});

	it("is not owned by a live session's ledger at the same path in the main checkout (#4457)", async () => {
		worktreeOf(null, 30);
		fakeClaude("bystander", "main-writer");
		fs.mkdirSync(store.paths.writesDir(), { recursive: true });
		fs.writeFileSync(store.paths.ledger("main-writer"), "a.txt\n");

		expect((await run()).out).toContain("ORPHANED-EDIT");
	});

	it("is judged by the worktree's file, not the main checkout's", async () => {
		worktreeOf("dead-owner-2", 2);
		dirty("a.txt", 30);
		fakeClaude("bystander");

		const r = await run(["--json"]);

		const data = JSON.parse(r.stdout);
		expect(
			data.orphans.map((o: { worktree: string | null }) => o.worktree),
		).toEqual([null]);
		expect(data.young).toBe(1);
	});

	it("is owned by a live session's ledger though the worktree's owner has ended", async () => {
		const wt = worktreeOf("dead-owner-3", 30);
		fakeClaude("bystander", "mover");
		fs.mkdirSync(store.paths.writesDir(), { recursive: true });
		fs.writeFileSync(store.paths.ledger("mover"), `a.txt\t${wt}\n`);

		expect((await run()).out).not.toContain("ORPHANED-EDIT");
		expect(readFilings()).toEqual([]);
	});

	it("judges an old file in an unowned worktree outside the host root by its path there (#4397)", async () => {
		const wt = worktreeOf(null, 30, path.join(sb.dir, "outside-wt"));
		fakeClaude("bystander");

		const data = JSON.parse((await run(["--json"])).stdout);

		expect(data.orphans.map((o: { worktree: string }) => o.worktree)).toEqual([
			wt,
		]);
	});

	it("names a registration whose directory has gone, and judges the rest", async () => {
		const wt = worktreeOf("dead-owner-4", 30);
		fs.rmSync(wt, { recursive: true, force: true });
		dirty("a.txt", 30);

		const data = JSON.parse((await run(["--json"])).stdout);

		expect(data.orphanCount).toBe(1);
		expect(data.unreadWorktrees).toEqual([wt]);
	});
});

describe("a cut-over main checkout's dirt", () => {
	beforeEach(() => {
		spawnSync("git", ["config", "--unset", "branch.main.merge"], {
			cwd: sb.repo,
		});
	});
	const cutOver = (args: string[] = []) => run(args, false);

	it("is an orphan on the first run, whatever its age, naming its ledger's last writer", async () => {
		dirty("a.txt", 0);
		fs.mkdirSync(store.paths.writesDir(), { recursive: true });
		fs.writeFileSync(store.paths.ledger("gone-writer"), "a.txt\n");

		const r = await cutOver();

		expect(r.status).toBe(0);
		expect(r.out).toContain("ORPHANED-EDIT (1)");
		expect(r.out).toContain("in the cut-over main checkout at any age");
		expect(r.out).toContain("last known writer: session gone-writer");
		expect(readFilings()).toHaveLength(1);
	});

	it("is still owned by a live session's ledger", async () => {
		dirty("a.txt", 0);
		fakeClaude("bystander", "live-writer");
		fs.mkdirSync(store.paths.writesDir(), { recursive: true });
		fs.writeFileSync(store.paths.ledger("live-writer"), "a.txt\n");

		const r = await cutOver();

		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"no orphaned edit in the cut-over main checkout at any age",
		);
	});

	it("files no edit origin/main holds byte for byte, which levelling clears (#5808)", async () => {
		landOnOrigin({ "a.txt": "landed\n" }, { "a.txt": "since changed\n" });
		dirty("a.txt", 0, "landed\n");

		const r = await cutOver();

		expect(r.out).toContain("on origin/main: yes, byte for byte");
		expect(r.out).toContain(
			"triage:  not filed: landed byte for byte on origin/main; clears at the next level",
		);
		expect(readFilings()).toEqual([]);
	});

	it("files no append-only edit whose every added line origin/main holds, which levelling clears (#7010)", async () => {
		landOnOrigin({ "a.txt": "seed\nrow-a\nrow-b\nrow-c\n" });
		dirty("a.txt", 0, "seed\nrow-b\n");

		const r = await cutOver();

		expect(r.out).toContain(
			"triage:  not filed: landed every line it appends on origin/main; clears at the next level",
		);
		expect(r.out).toContain("on origin/main: yes, every line it appends");
		expect(readFilings()).toEqual([]);
	});

	it("files a landed edit on a path origin/main has since put back, which levelling never clears (#5808)", async () => {
		landOnOrigin({ "a.txt": "landed\n" }, { "a.txt": "seed\n" });
		dirty("a.txt", 0, "landed\n");

		await cutOver();

		const [filing] = readFilings();
		expect(filing?.body).toContain("- On `origin/main`: yes, byte for byte");
	});

	it("files an edit origin/main never held, naming it unlanded (#5808)", async () => {
		landOnOrigin({ "a.txt": "landed\n" });
		dirty("a.txt", 0, "landed and more\n");

		await cutOver();

		const [filing] = readFilings();
		expect(filing?.body).toContain("- On `origin/main`: no");
		expect(filing?.body).toContain("git restore --source=HEAD");
	});

	it("waits 24 hours while main still tracks landing, not yet cut over", async () => {
		dirty("a.txt", 0);
		spawnSync("git", ["config", "branch.main.merge", "refs/heads/landing"], {
			cwd: sb.repo,
		});

		const data = JSON.parse((await cutOver(["--json"])).stdout);

		expect(data.mainCutOver).toBe(false);
		expect(data.orphanCount).toBe(0);
		expect(data.young).toBe(1);
	});

	describe("read from a session launched in a linked worktree (#4483)", () => {
		function launchedIn() {
			const wt = path.join(sb.repo, ".claude", "worktrees", "probe");
			fs.mkdirSync(path.dirname(wt), { recursive: true });
			spawnSync("git", ["worktree", "add", "-q", "--detach", wt], {
				cwd: sb.repo,
			});
			fs.writeFileSync(path.join(wt, "a.txt"), "worktree edit\n");
			return fs.realpathSync(wt);
		}
		const runFrom = async (tree: string, args: string[] = ["--json"]) => {
			const r = await runInProcessAsync(SCRIPT, [...args, "--write"], {
				env: {
					...process.env,
					GITHUB_ACTIONS: "",
					WFC_ORACLE_CACHE: "0",
					CLAUDE_PROJECT_DIR: tree,
				},
				cwd: tree,
			});
			expect(r.status).toBe(0);
			return { stdout: r.stdout, out: r.stdout + r.stderr };
		};

		it("judges the worktree's fresh dirt as that worktree's, filing nothing", async () => {
			const data = JSON.parse((await runFrom(launchedIn())).stdout);

			expect(data.orphanCount).toBe(0);
			expect(data.young).toBe(1);
			expect(readFilings()).toEqual([]);
		});

		it("judges the main checkout's dirt against the main checkout's store", async () => {
			const wt = launchedIn();
			dirty("c.txt", 0);
			fakeClaude("bystander", "live-writer");
			fs.mkdirSync(store.paths.writesDir(), { recursive: true });
			fs.writeFileSync(store.paths.ledger("live-writer"), "c.txt\n");

			const data = JSON.parse((await runFrom(wt)).stdout);

			expect(data.mainCutOver).toBe(true);
			expect(data.orphanCount).toBe(0);
			expect(readFilings()).toEqual([]);
		});

		it("still files the main checkout's unowned dirt, by its main-checkout path", async () => {
			const wt = launchedIn();
			dirty("c.txt", 0);

			const { out } = await runFrom(wt, []);

			expect(out).toContain("ORPHANED-EDIT (1)");
			const filings = readFilings();
			expect(filings).toHaveLength(1);
			expect(filings[0].body).toContain("c.txt");
			expect(filings[0].body).not.toContain(".claude/worktrees/probe");
		});

		it("files the worktree's aged dirt under the worktree's name", async () => {
			const wt = launchedIn();
			const at = new Date(Date.now() - 30 * HOUR);
			fs.utimesSync(path.join(wt, "a.txt"), at, at);

			const { out } = await runFrom(wt, []);

			expect(out).toContain(".claude/worktrees/probe: a.txt");
			expect(readFilings()).toHaveLength(1);
		});
	});

	it("leaves a linked worktree's dirt to the 24-hour test", async () => {
		const wt = path.join(sb.repo, ".claude", "worktrees", "w2");
		fs.mkdirSync(path.dirname(wt), { recursive: true });
		spawnSync("git", ["worktree", "add", "-q", "--detach", wt], {
			cwd: sb.repo,
		});
		fs.writeFileSync(path.join(wt, "a.txt"), "worktree edit\n");

		const data = JSON.parse((await cutOver(["--json"])).stdout);

		expect(data.mainCutOver).toBe(true);
		expect(data.orphanCount).toBe(0);
		expect(data.young).toBe(1);
	});
});
