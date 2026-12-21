// @vitest-environment node
// #7725

import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import {
	claudeBin as claudePrimitive,
	listedSessionIds,
} from "./lib/agent-liveness.js";
import { buildListedRow } from "./lib/agents-stop-fake.ts";
import {
	buildArbiterCli,
	buildSeededRepo,
	fakeGh,
	freshSandbox,
	gitRepo,
	live,
	readGhCallCount,
	readLockedPaths,
	registerSession,
	removeSandbox,
	SCRIPT,
	store,
	writeOracle,
} from "./lib/arbiter-testkit.ts";
import { AS_ROOT } from "./lib/as-root-testkit.ts";
import { commandPath } from "./lib/command-path-testkit.ts";
import { throughFullPipe } from "./lib/full-pipe-testkit.ts";
import { gh } from "./lib/gh.js";
import { buildPrintedAnswer } from "./lib/gh-stub.ts";
import { closeCodeOf } from "./lib/process-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";

const sb = freshSandbox();
const { cli, readListing: out, inRepo } = buildArbiterCli(sb);

const CLOSED = { "*": buildPrintedAnswer('{"state":"CLOSED"}\n') };

describe("the sandbox's isolation from the machine (mantahostels#1902)", () => {
	const sandboxOf = (name: string) => path.join(sb.dir, "stubs", name);

	it("answers the liveness oracle with no shim of the case's own, rather than refusing", () => {
		const listed = listedSessionIds();
		expect(listed.why).toBeUndefined();
		assert(listed.ids);
		expect([...listed.ids]).toEqual(["sandbox"]);
	});

	it("routes an unstubbed gh call to a stub that refuses", () => {
		const unstubbed = sandboxOf("bin/gh");
		expect(process.env.WFC_GH).toBe(unstubbed);
		const r = spawnSync(unstubbed, ["issue", "view", "1"], {
			encoding: "utf8",
		});
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain("unstubbed gh call");
	});

	it("still lets fakeGh take the gh seam from the default", () => {
		const stub = fakeGh(sb, CLOSED);
		expect(process.env.WFC_GH).toBe(stub);
		expect(readGhCallCount(sb)).toBe(0);
	});

	const refusalOf = (bin: string, stubVar: string) =>
		`arbiter sandbox: bare ${bin} call off ${stubVar}: --version`;

	describe.each([
		{
			bin: "gh",
			stubVar: "WFC_GH",
			belt: path.join(__dirname, "lib/arbiter-belt/gh"),
		},
		{
			bin: "claude",
			stubVar: "WFC_CLAUDE_BIN",
			belt: path.join(__dirname, "lib/arbiter-belt/claude"),
		},
	])(
		"a bare $bin, which no var routes, stops at the PATH belt (#4089, #4103)",
		({ bin, stubVar, belt }) => {
			const refusal = refusalOf(bin, stubVar);

			it("resolves the bare name to the tracked belt", () => {
				expect(commandPath(bin)).toBe(belt);
			});

			it("refuses a literal spawn and a child shell's own call, and answers none of the stub", () => {
				const spawned = spawnSync(bin, ["--version"], { encoding: "utf8" });
				expect(spawned.status).toBe(1);
				expect(spawned.stdout).toBe("");
				expect(spawned.stderr).toContain(refusal);
				const shell = spawnSync("sh", ["-c", `${bin} --version`], {
					encoding: "utf8",
				});
				expect(shell.status).toBe(1);
				expect(shell.stderr).toContain(refusal);
			});

			it("still refuses a detached child calling after its sandbox is gone", async () => {
				const child = spawn("sh", ["-c", `read -r _; ${bin} --version`], {
					detached: true,
					stdio: ["pipe", "ignore", "pipe"],
				});
				let stderr = "";
				child.stderr.on("data", (chunk) => {
					stderr += chunk;
				});
				const closed = closeCodeOf(child);
				removeSandbox(sb.dir);
				child.stdin.end("go\n");
				expect(await closed).toBe(1);
				expect(stderr).toContain(refusal);
			});
		},
	);

	it("refuses each primitive's own fallback once its var is gone", () => {
		vi.stubEnv("WFC_GH", undefined);
		expect(() => gh(["--version"])).toThrow(refusalOf("gh", "WFC_GH"));
		vi.stubEnv("WFC_CLAUDE_BIN", undefined);
		const r = spawnSync(claudePrimitive(), ["--version"], { encoding: "utf8" });
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(refusalOf("claude", "WFC_CLAUDE_BIN"));
	});

	it("answers none of a fakeGh, so a caller off the var fails its test rather than passing it", () => {
		fakeGh(sb, CLOSED);
		const r = spawnSync("gh", ["--version"], { encoding: "utf8" });
		expect(r.status).toBe(1);
		expect(r.stdout).toBe("");
		expect(readGhCallCount(sb)).toBe(0);
	});

	it("stubs claude at WFC_CLAUDE_BIN alone, never on PATH", () => {
		expect(process.env.WFC_CLAUDE_BIN).toBe(sandboxOf("claude"));
		expect(process.env.PATH?.split(path.delimiter)).not.toContain(
			path.dirname(sandboxOf("claude")),
		);
	});
});

describe("the CLI, as the hook and the scripts invoke it", () => {
	it("says nothing about an unguarded path", () => {
		expect(out(["check", inRepo("app/page.tsx")])).toBe("");
	});

	it("says nothing when the file is free", () => {
		registerSession(sb, "a", process.pid);
		expect(out(["check", inRepo("docs/other.md"), "a"])).toBe("");
	});

	it("lets the write through on a held file, warning of the merge conflict and naming the holder (#4249)", () => {
		registerSession(sb, "alice", process.pid);
		store.acquire("docs/doc-map.md", store.identify("alice"));
		registerSession(sb, "bob", process.pid);
		const json = JSON.parse(out(["check", inRepo("docs/doc-map.md"), "bob"]));
		expect(json.hookSpecificOutput.permissionDecision).toBeUndefined();
		const said = json.hookSpecificOutput.additionalContext;
		expect(said).toContain("docs/doc-map.md is also held by session alice");
		expect(said).toContain("likely meet a merge conflict");
		expect(store.readHeldBy("bob")).toEqual([]);
		expect(store.readHeldBy("alice")).toEqual(["docs/doc-map.md"]);
	});

	it("exits 3 on a held file, saying nothing was recorded and naming the holder (#4249, #6293)", () => {
		registerSession(sb, "alice", process.pid);
		store.acquire("docs/roadmap-digest.md", store.identify("alice"));
		registerSession(sb, "bob", process.pid);

		const held = cli(["claim", inRepo("docs/roadmap-digest.md"), "bob"]);
		expect(held.status).toBe(3);
		expect(held.stderr).toContain(
			"no claim recorded on docs/roadmap-digest.md",
		);
		expect(held.stderr).toContain(
			"docs/roadmap-digest.md is also held by session alice",
		);
		expect(store.readHeldBy("bob")).toEqual([]);

		expect(cli(["claim", inRepo("docs/free.md"), "bob"]).status).toBe(0);
	});

	it("speaks on a held detect-only path too, which a write never warns of (#6293)", () => {
		registerSession(sb, "alice", process.pid);
		store.acquire("scripts/lib/held.js", store.identify("alice"));
		registerSession(sb, "bob", process.pid);

		const held = cli(["claim", inRepo("scripts/lib/held.js"), "bob"]);
		expect(held.status).toBe(3);
		expect(held.stderr).toContain(
			"scripts/lib/held.js is also held by session alice",
		);

		const set = cli(
			["claim-all", inRepo("scripts/lib/held.js"), inRepo("docs/free.md")],
			{
				CLAUDE_CODE_SESSION_ID: "bob",
			},
		);
		expect(set.status).toBe(3);
		expect(set.stderr).toContain("no claim recorded on scripts/lib/held.js");
		expect(store.readHeldBy("bob")).toEqual(["docs/free.md"]);
	});

	it("exits 2 with usage on an unknown subcommand", () => {
		const r = cli(["frobnicate"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("usage");
	});

	it("exits 0 when its registry is unreachable, but says the write is unprotected", () => {
		const r = cli(["check", inRepo("docs/doc-map.md"), "a"], {
			CLAUDE_CONFIG_DIR: "/dev/null/nope",
		});
		expect(r.status).toBe(0);
		const json = JSON.parse(r.stdout);
		expect(json.hookSpecificOutput.permissionDecision).toBeUndefined();
		expect(json.hookSpecificOutput.additionalContext).toMatch(
			/store is unreadable/,
		);
	});

	it("says a claim on a detect-only path went unchecked where its registry is unreachable (#6293)", () => {
		const r = cli(["claim", inRepo("scripts/lib/held.js"), "a"], {
			CLAUDE_CONFIG_DIR: "/dev/null/nope",
		});
		expect(r.status).toBe(0);
		expect(r.stderr).toMatch(/could not check scripts\/lib\/held\.js/);
	});
});

describe("logging once across PROCESSES, not once per process", () => {
	it("says a sessionless run takes no claims once, not on every write", () => {
		for (let i = 0; i < 2; i++) {
			cli(["check", inRepo("docs/doc-map.md"), ""], {
				CLAUDE_CODE_SESSION_ID: "",
			});
		}
		const lines = fs
			.readFileSync(store.errorLog(), "utf8")
			.split("\n")
			.filter(Boolean);
		expect(lines.length).toBe(1);
	});
});

describe("the release CLI, as the skill loops invoke it", () => {
	const run = (args: string[], sid: string) =>
		cli(args, { CLAUDE_CODE_SESSION_ID: sid });
	const docMap = () => inRepo("docs/doc-map.md");
	const liveId = (name: string) => {
		const { sessionId } = live(sb, name);
		assert(sessionId);
		return sessionId;
	};

	beforeEach(() => {
		gitRepo(sb);
		store.acquire("docs/doc-map.md", live(sb, "alice"));
	});

	it("says what it dropped on a released path, and nothing at all on an unguarded one", () => {
		const ok = run(["release", docMap()], "alice");
		expect(ok.status).toBe(0);
		expect(ok.stdout).toContain("Released docs/doc-map.md");
		const unguarded = run(["release", inRepo("app/page.tsx")], "alice");
		expect(unguarded.status).toBe(0);
		expect(unguarded.stdout).toBe("");
	});

	it("still drops a claim standing on an exempt path", () => {
		const scratch = ".claude/tmp/review-standards.md";
		store.acquire(scratch, live(sb, "alice"));
		const r = run(["release", inRepo(scratch)], "alice");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(`Released ${scratch}`);
	});

	it("exits 0 saying nothing is claimed when the path is free", () => {
		run(["release", docMap()], "alice");
		const again = run(["release", docMap()], "alice");
		expect(again.status).toBe(0);
		expect(again.stdout).toContain("No claim on docs/doc-map.md");
	});

	it("exits 1 and names the holder when the caller is not it", () => {
		const r = run(["release", docMap()], liveId("bob"));
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("alice");
	});

	it("refuses a session id passed in argv, naming the argument and keeping the claim, so nobody can release as someone else", () => {
		const r = run(["release", docMap(), "alice"], liveId("bob"));
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/^unexpected argument: alice\n/);
		expect(readLockedPaths().includes("docs/doc-map.md")).toBe(true);
	});

	it("exits 1 with the reason when the path is dirty", () => {
		fs.writeFileSync(inRepo("docs/doc-map.md"), "half an edit\n");
		const r = run(["release", docMap()], "alice");
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("uncommitted changes");
	});

	it.skipIf(AS_ROOT)(
		"exits 1 rather than reporting no claim when the store cannot be read (mantahostels#174)",
		() => {
			fs.chmodSync(store.paths.locksDir(), 0o000);
			try {
				const r = run(["release", docMap()], "alice");
				expect(r.status).toBe(1);
				expect(r.stdout).not.toContain("No claim");
				expect(r.stderr).toMatch(/could not read the claim store/);
			} finally {
				fs.chmodSync(store.paths.locksDir(), 0o755);
			}
		},
	);

	it("re-claims on the holder's next write, so a premature release self-heals", () => {
		run(["release", docMap()], "alice");
		const reclaim = JSON.parse(run(["check", docMap()], "alice").stdout);
		expect(reclaim.hookSpecificOutput.permissionDecision).toBeUndefined();
		expect(reclaim.hookSpecificOutput.additionalContext).toContain(
			"claims the WHOLE of",
		);

		const warned = JSON.parse(run(["check", docMap()], liveId("bob")).stdout);
		expect(warned.hookSpecificOutput.additionalContext).toContain(
			"also held by session alice",
		);
	});
});

describe("the second signal — dirty, but claimed by nobody", () => {
	const warning = (sessionId: string, file: string) => {
		const printed = out(["check", file, sessionId]);
		return printed === ""
			? ""
			: (JSON.parse(printed).hookSpecificOutput.additionalContext ?? "");
	};

	beforeEach(() => {
		gitRepo(sb);
	});

	it("allows the write but tells the session to read the diff first", () => {
		registerSession(sb, "a", process.pid);
		fs.writeFileSync(inRepo("docs/doc-map.md"), "someone's work\n");
		const json = JSON.parse(out(["check", inRepo("docs/doc-map.md"), "a"]));
		expect(json.hookSpecificOutput.permissionDecision).toBeUndefined();
		expect(json.hookSpecificOutput.additionalContext).toContain(
			"Read the diff",
		);
	});

	it("stays quiet when the file is clean", () => {
		registerSession(sb, "a", process.pid);
		expect(out(["check", inRepo("docs/other.md"), "a"])).toBe("");
	});

	it("names the holder rather than an unclaimed diff when a live session holds the dirty file", () => {
		registerSession(sb, "alice", process.pid);
		store.acquire("docs/doc-map.md", store.identify("alice"));
		fs.writeFileSync(inRepo("docs/doc-map.md"), "alice's work\n");
		registerSession(sb, "bob", process.pid);
		const said = JSON.parse(out(["check", inRepo("docs/doc-map.md"), "bob"]))
			.hookSpecificOutput.additionalContext;
		expect(said).toContain("also held by session alice");
		expect(said).not.toContain("no live session claims");
	});

	it("says it once, not on every write the session makes to the file", () => {
		registerSession(sb, "a", process.pid);
		const file = inRepo("docs/doc-map.md");
		fs.writeFileSync(file, "someone's work\n");
		expect(warning("a", file)).toContain("Read the diff");
		fs.writeFileSync(file, "someone's work, edited\n");
		expect(warning("a", file)).toBe("");
	});

	it("holds its tongue for the claimant only, not for the file", () => {
		registerSession(sb, "a", process.pid);
		const file = inRepo("docs/doc-map.md");
		fs.writeFileSync(file, "a session's work\n");
		expect(warning("a", file)).toContain("Read the diff");
		const lock = store.paths.lock("docs/doc-map.md");
		fs.writeFileSync(
			lock,
			JSON.stringify({
				...JSON.parse(fs.readFileSync(lock, "utf8")),
				pid: 4_194_303,
				procStart: "1",
			}),
		);
		registerSession(sb, "next", process.pid);
		expect(warning("next", file)).toContain("Read the diff");
	});
});

describe("writes — an unreadable ledger is not an empty one", () => {
	const record = (rel: string, sessionId: string) =>
		store.recordWrite(inRepo(rel), sessionId);

	it("a session that has written nothing answers empty, and succeeds", () => {
		const r = cli(["writes", "never-wrote"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("");
	});

	it("a ledger it can read answers with the paths", () => {
		record("docs/a.md", "alice");
		const r = cli(["writes", "alice"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("docs/a.md\n");
	});

	it("a ledger it cannot read exits non-zero and prints nothing", () => {
		record("docs/a.md", "alice");
		fs.chmodSync(store.paths.ledger("alice"), 0o000);
		const r = cli(["writes", "alice"]);
		expect(r.status).not.toBe(0);
		expect(r.stdout).toBe("");
	});

	it("logs the unreadable ledger, so check-guard-errors can see it", () => {
		record("docs/a.md", "alice");
		fs.chmodSync(store.paths.ledger("alice"), 0o000);
		cli(["writes", "alice"]);
		expect(fs.readFileSync(store.errorLog(), "utf8")).toContain("writes alice");
	});

	const committedB = buildSeededRepo({ "docs/b.md": "committed\n" });
	const commitAsAlice = () => {
		committedB.instantiate(sb.repo);
		const head = execFileSync("git", ["rev-parse", "HEAD"], {
			cwd: sb.repo,
			encoding: "utf8",
		}).trim();
		store.recordCommit(head, "alice");
	};

	it("--committed adds the paths the session's own commits touched (#2390)", () => {
		commitAsAlice();
		record("docs/a.md", "alice");
		const r = cli(["writes", "alice", "--committed"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("docs/a.md\ndocs/b.md\n");
	});

	it.skipIf(AS_ROOT)(
		"--committed prints the writes alone, and logs why, where the commit ledger will not read (mantahostels#114)",
		() => {
			commitAsAlice();
			record("docs/a.md", "alice");
			fs.chmodSync(store.paths.commitLedger("alice"), 0o000);
			const r = cli(["writes", "alice", "--committed"]);
			expect(r.status).toBe(0);
			expect(r.stdout).toBe("docs/a.md\n");
			expect(fs.readFileSync(store.errorLog(), "utf8")).toContain(
				"writes --committed",
			);
		},
	);

	it("no session id at all is unavailable, not empty", () => {
		const env = { ...process.env };
		delete env.CLAUDE_CODE_SESSION_ID;
		const r = runInProcess(SCRIPT, ["writes"], { cwd: sb.repo, env });
		expect(r.status).not.toBe(0);
		expect(r.stdout).toBe("");
	});
});

describe("record — the PostToolUse attribution path", () => {
	it("adds the path to the session's ledger", () => {
		expect(cli(["record", inRepo("docs/a.md"), "alice"]).status).toBe(0);
		expect(cli(["writes", "alice"]).stdout).toBe("docs/a.md\n");
	});

	it("is a no-op with no path, rather than an error the hook would surface", () => {
		expect(cli(["record"]).status).toBe(0);
	});

	it("ignores a trailing flag-shaped argument as it ignores any extra argument (#1137)", () => {
		const r = cli(["record", inRepo("docs/a.md"), "alice", "--help"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("");
		expect(cli(["writes", "alice"]).stdout).toBe("docs/a.md\n");
	});
});

describe("the argument reader — the caller's own flags parsed, the hook's free text not (#1137)", () => {
	it("refuses an unknown flag with the subcommand's usage, and drops nothing", () => {
		const alice = live(sb, "alice");
		store.acquire("docs/a.md", alice);
		const r = cli(["release", "--forse", inRepo("docs/a.md")], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(r.status).toBe(2);
		expect(r.stdout).toBe("");
		expect(r.stderr).toBe(
			"unknown flag: --forse\n\nusage: session-arbiter.js release [--generator] [--not-mine] <path>\n",
		);
		expect(readLockedPaths()).toEqual(["docs/a.md"]);
	});

	it.each([
		[
			["prune-markers", "--detatch"],
			"prune-markers [--detach] [--spare <session-id>]",
		],
		[["claim-issue", "--force", "12"], "claim-issue <issue-number>"],
	])("refuses %j with that subcommand's usage", (args, usage) => {
		const r = cli(args);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`usage: session-arbiter.js ${usage}\n`);
	});

	it.each([
		[["claim"], "claim <path> [session-id] [--generator]"],
		[["release"], "release [--generator] [--not-mine] <path>"],
		[["versions"], "versions <path>"],
	])("refuses %j with no path, with that subcommand's usage", (args, usage) => {
		const r = cli(args);
		expect(r.status).toBe(2);
		expect(r.stderr).toBe(`usage: session-arbiter.js ${usage}\n`);
	});

	it("gets a refusal to a full stderr pipe in full before exiting non-zero (#1631)", () => {
		expect(
			throughFullPipe(2, [SCRIPT, "versions", "/nonexistent/x.md"], {
				cwd: sb.repo,
			}),
		).toBe("session-arbiter: /nonexistent/x.md is not in this repo\nexit 2\n");
	});

	it("refuses an argument past the subcommand's last, naming it", () => {
		const r = cli(["list", "extra"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/^unexpected argument: extra\n/);
	});

	it.each([
		[["--help"], "usage: session-arbiter.js check <path>"],
		[["release", "--help"], "usage: session-arbiter.js release [--generator]"],
		[["wait", "-h"], "usage: session-arbiter.js wait <issue-number>"],
	])("answers %j on stdout, exit 0", (args, usage) => {
		const r = cli(args);
		expect(r.status).toBe(0);
		expect(r.stderr).toBe("");
		expect(r.stdout.startsWith(usage)).toBe(true);
	});

	it("refuses an unknown subcommand, with the whole usage", () => {
		const r = cli(["relase", inRepo("docs/a.md")]);
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(
			/^unknown command: relase\n\nusage: session-arbiter\.js check <path>/,
		);
	});

	it.each([
		[["claim", "docs/a.md", "--generator"]],
		[["release", "docs/a.md", "--generator"]],
		[["list", "--all"]],
	])("accepts %j without a refusal or usage text", (args) => {
		const r = cli(args.map((a) => (a.startsWith("docs/") ? inRepo(a) : a)));
		expect(r.stderr).not.toMatch(/unknown flag|unexpected argument|usage:/);
		expect(r.status).not.toBe(2);
	});

	it.each(["--help", "--x marks the old_string", "-h"])(
		"check takes an old_string of %j as the anchor, as the hook sends it",
		(anchor) => {
			registerSession(sb, "a", process.pid);
			const r = cli([
				"check",
				inRepo("docs/other.md"),
				"a",
				anchor,
				String(anchor.length),
			]);
			expect(r.status).toBe(0);
			expect(r.stdout).toBe("");
			expect(r.stderr).toBe("");
			expect(readLockedPaths()).toEqual(["docs/other.md"]);
		},
	);
});

describe("release — the oracle read it pays for (mantahostels#317)", () => {
	const rel = "docs/doc-map.md";
	const run = (args: string[], sid: string) =>
		cli(args, { CLAUDE_CODE_SESSION_ID: sid, WFC_CLAUDE_BIN: claudeBin() });

	const claudeBin = () => path.join(sb.dir, "bin", "claude");
	const calls = () => path.join(sb.dir, "claude-calls");

	const fakeClaude = (ids: string[]) =>
		writeOracle(
			claudeBin(),
			ids.map((sessionId) => buildListedRow({ sessionId })),
			calls(),
		);

	const oracleCalls = () =>
		fs.existsSync(calls())
			? fs.readFileSync(calls(), "utf8").split("\n").filter(Boolean).length
			: 0;

	const committed = buildSeededRepo({ [rel]: "alice's work\n" });

	beforeEach(() => {
		committed.instantiate(sb.repo);
		const alice = live(sb, "alice");
		store.acquire(rel, alice);
		store.recordContent(rel, alice);
		live(sb, "bob");
	});

	it("makes no oracle call on a release that succeeds", () => {
		fakeClaude(["alice"]);
		expect(run(["release", inRepo(rel)], "alice").status).toBe(0);
		expect(oracleCalls()).toBe(0);
	});

	it("pays for one oracle call to name the holder a release is refused for", () => {
		fakeClaude(["bob"]);
		const r = run(["release", inRepo(rel)], "bob");
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("alice");
		expect(oracleCalls()).toBe(1);
	});
});
