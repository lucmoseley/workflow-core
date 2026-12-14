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
import { buildListedRow, buildUnrecordedRow } from "./lib/agents-stop-fake.ts";
import {
	buildArbiterCli,
	buildSeededRepo,
	commitAll,
	fakeGh,
	freshSandbox,
	gitRepo,
	live,
	readBreakAt,
	readGhCallCount,
	readLockAt,
	readLockedPaths,
	registerSession,
	removeSandbox,
	SCRIPT,
	store,
	writeOracle,
} from "./lib/arbiter-testkit.ts";
import { AS_ROOT } from "./lib/as-root-testkit.ts";
import { commandPath } from "./lib/command-path-testkit.ts";
import { coreFile } from "./lib/core-path-testkit.ts";
import { throughFullPipe } from "./lib/full-pipe-testkit.ts";
import { gh } from "./lib/gh.js";
import { buildPrintedAnswer } from "./lib/gh-stub.ts";
import { writeFaultyGit } from "./lib/git-fault-fake.ts";
import { recordsDir } from "./lib/hook-record.js";
import { markersDir } from "./lib/marker-root.js";
import { closeCodeOf } from "./lib/process-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { shellQuote } from "./lib/sh-quote.mts";
import { writeSystemdRun } from "./lib/systemd-run-fake.ts";
import { waitUntil } from "./lib/wait-for.ts";

const sb = freshSandbox();
const { cli, readListing: out, inRepo } = buildArbiterCli(sb);

const CLOSED = { "*": buildPrintedAnswer('{"state":"CLOSED"}\n') };

const readRecoveredBlob = (context: string, prune = false) => {
	const sha = context.match(/git cat-file -p ([0-9a-f]{40,64})/)?.[1];
	expect(sha).toBeTruthy();
	if (prune) execFileSync("git", ["gc", "--prune=now", "-q"], { cwd: sb.repo });
	return execFileSync("git", ["cat-file", "-p", sha as string], {
		cwd: sb.repo,
		encoding: "utf8",
	});
};

const readRefs = () =>
	execFileSync(
		"git",
		["for-each-ref", "--format=%(refname)", "refs/arbiter/"],
		{
			cwd: sb.repo,
			encoding: "utf8",
		},
	)
		.split("\n")
		.filter(Boolean);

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

describe("list tells an ENDED holder from a running one", () => {
	const rel = "docs/doc-map.md";
	const claudeBin = () => path.join(sb.dir, "bin", "claude");

	const fakeClaude = (state: string) =>
		writeOracle(claudeBin(), [
			state === "failed" || state === "stopped"
				? buildUnrecordedRow({ sessionId: "alice", kind: "background", state })
				: buildListedRow({ sessionId: "alice", state }),
			buildListedRow({ sessionId: "bob" }),
		]);

	const listAs = (sid: string) =>
		cli(["list"], {
			CLAUDE_CODE_SESSION_ID: sid,
			WFC_CLAUDE_BIN: claudeBin(),
		});

	beforeEach(() => {
		store.acquire(rel, live(sb, "alice"));
		live(sb, "bob");
	});

	it.each(["done", "failed", "stopped"])(
		"labels a holder the oracle calls %s as ENDED",
		(state) => {
			fakeClaude(state);
			expect(listAs("bob").stdout).toMatch(/ENDED.*docs\/doc-map\.md/);
		},
	);

	it("still says HELD for a holder the oracle calls working", () => {
		fakeClaude("working");
		expect(listAs("bob").stdout).toMatch(/HELD .*docs\/doc-map\.md/);
	});

	it("keeps the ENDED row in the default view and hides nothing", () => {
		fakeClaude("failed");
		const printed = listAs("bob").stdout;
		expect(printed).toContain("docs/doc-map.md");
		expect(printed).not.toContain("stale claim(s) hidden");
	});

	it("falls back to HELD where the oracle refuses", () => {
		writeOracle(claudeBin(), { exit: 3 });
		expect(listAs("bob").stdout).toMatch(/HELD .*docs\/doc-map\.md/);
	});
});

describe("list", () => {
	it("marks a live holder HELD and a dead one STALE under --all", () => {
		registerSession(sb, "alice", process.pid);
		store.acquire("docs/a-live.md", store.identify("alice"));
		store.acquire("docs/b-dead.md", {
			sessionId: "gone",
			pid: 4_194_303,
			procStart: "1",
			durable: true,
		});
		const printed = out(["list", "--all"]);
		expect(printed).toMatch(/HELD .*docs\/a-live\.md/);
		expect(printed).toMatch(/STALE.*docs\/b-dead\.md/);
	});

	describe("the default view is live claims only (mantahostels#1814)", () => {
		const bothKinds = () => {
			registerSession(sb, "alice", process.pid);
			store.acquire("docs/a-live.md", store.identify("alice"));
			store.acquire("docs/b-dead.md", {
				sessionId: "gone",
				pid: 4_194_303,
				procStart: "1",
				durable: true,
			});
		};

		it("keeps the HELD rows and drops the STALE ones", () => {
			bothKinds();
			const printed = out(["list"]);
			expect(printed).toMatch(/HELD .*docs\/a-live\.md/);
			expect(printed).not.toContain("STALE");
			expect(printed).not.toContain("docs/b-dead.md");
		});

		it("counts what it hid and names the flag that shows it (mantahostels#174)", () => {
			bothKinds();
			expect(out(["list"])).toContain(
				`1 stale claim(s) hidden — node ${coreFile("scripts/session-arbiter.js")} list --all`,
			);
		});

		it.skipIf(AS_ROOT)(
			"warns that a STALE row may be live when the registry will not open",
			() => {
				bothKinds();
				const dir = store.paths.sessionsDir();
				fs.chmodSync(dir, 0o000);
				try {
					const printed = out(["list"]);
					expect(printed).toContain("The sessions registry could not be read");
					expect(printed).toContain("may be a live holder resumed");
					expect(
						printed.split("The sessions registry could not be read"),
					).toHaveLength(2);
					expect(printed.indexOf("stale claim(s) hidden")).toBeLessThan(
						printed.indexOf("The sessions registry could not be read"),
					);
				} finally {
					fs.chmodSync(dir, 0o755);
				}
			},
		);

		it.skipIf(AS_ROOT)("warns under --all too, which hides nothing", () => {
			bothKinds();
			const dir = store.paths.sessionsDir();
			fs.chmodSync(dir, 0o000);
			try {
				const printed = out(["list", "--all"]);
				expect(printed).toContain("The sessions registry could not be read");
				expect(printed).not.toContain("stale claim(s) hidden");
			} finally {
				fs.chmodSync(dir, 0o755);
			}
		});

		it("says nothing about it when the registry opens", () => {
			bothKinds();
			expect(out(["list"])).not.toContain(
				"The sessions registry could not be read",
			);
		});

		it("says nothing about hiding when every claim is live", () => {
			registerSession(sb, "alice", process.pid);
			store.acquire("docs/a-live.md", store.identify("alice"));
			expect(out(["list"])).not.toContain("hidden");
		});

		it("does not call a store of stale claims empty", () => {
			store.acquire("docs/b-dead.md", {
				sessionId: "gone",
				pid: 4_194_303,
				procStart: "1",
				durable: true,
			});
			const printed = out(["list"]);
			expect(printed).not.toContain("No files are claimed.\n");
			expect(printed).toContain("No files are claimed by a live session.");
			expect(printed).toContain("1 stale claim(s) hidden");
		});

		it("keeps the ONE REGION marker on a live region claim", () => {
			registerSession(sb, "alice", process.pid);
			store.acquire(
				store.subjectFor("docs/doc-map.md", "B7"),
				store.identify("alice"),
			);
			store.acquire("docs/b-dead.md", {
				sessionId: "gone",
				pid: 4_194_303,
				procStart: "1",
				durable: true,
			});
			expect(out(["list"])).toContain("ONE REGION (B7)");
		});

		it("keeps an unreadable lock row — unreadable is not dead", () => {
			bothKinds();
			fs.writeFileSync(
				path.join(store.paths.locksDir(), "garbage.json"),
				"not json at all",
			);
			expect(out(["list"])).toContain("?????");
		});

		it("refuses a mistyped flag, naming it and the usage, rather than answering narrowly", () => {
			bothKinds();
			const r = cli(["list", "--al"]);
			expect(r.status).toBe(2);
			expect(r.stdout).toBe("");
			expect(r.stderr).toMatch(
				/^unknown flag: --al\n\nusage: session-arbiter\.js list \[--all\]/,
			);
		});

		it("exits 0 with or without the flag", () => {
			bothKinds();
			expect(cli(["list"]).status).toBe(0);
			expect(cli(["list", "--all"]).status).toBe(0);
		});
	});

	it("marks a RESUMED holder HELD, not STALE (mantahostels#359)", () => {
		registerSession(sb, "resumed", process.pid);
		store.acquire("docs/b-dead.md", {
			sessionId: "resumed",
			pid: 4_194_303,
			procStart: "1",
			durable: true,
		});
		expect(out(["list"])).toMatch(/HELD .*docs\/b-dead\.md/);
	});

	it("says so when nothing is claimed", () => {
		expect(out(["list"])).toContain("No files are claimed.");
	});

	it.skipIf(AS_ROOT)(
		"refuses to call an unreadable store empty (mantahostels#174)",
		() => {
			registerSession(sb, "alice", process.pid);
			store.acquire("docs/a-live.md", store.identify("alice"));
			fs.chmodSync(store.paths.locksDir(), 0o000);
			try {
				const r = cli(["list"]);
				expect(r.status).toBe(1);
				expect(r.stdout).not.toContain("No files are claimed.");
				expect(r.stderr).toMatch(/could not read the lock store/);
			} finally {
				fs.chmodSync(store.paths.locksDir(), 0o755);
			}
		},
	);
});

describe("naming a holder by its session name, not its id (mantahostels#1196)", () => {
	const rel = "docs/doc-map.md";
	const claudeBin = () => path.join(sb.dir, "bin", "claude");
	const calls = () => path.join(sb.dir, "claude-calls");

	type Named = [sessionId: string, name?: string];
	const rowsOf = (agents: Named[]) =>
		agents.map(([sessionId, name]) =>
			name
				? buildListedRow({ sessionId, name })
				: buildUnrecordedRow({ sessionId }),
		);
	const fakeClaude = (agents: Named[]) =>
		writeOracle(claudeBin(), rowsOf(agents), calls());
	const failClaude = (agents: Named[] = []) =>
		writeOracle(claudeBin(), { exit: 3, rows: rowsOf(agents) }, calls());

	const oracleCalls = () =>
		fs.existsSync(calls())
			? fs.readFileSync(calls(), "utf8").split("\n").filter(Boolean).length
			: 0;

	const runAs = (args: string[], sid: string) =>
		cli(args, { CLAUDE_CODE_SESSION_ID: sid, WFC_CLAUDE_BIN: claudeBin() });

	beforeEach(() => {
		const alice = live(sb, "alice");
		store.acquire(rel, alice);
		live(sb, "bob");
	});

	it("names the holder in a claim warning, keeping the id beside it", () => {
		fakeClaude([
			["alice", "Wayfinder 1162"],
			["bob", "Implement 1104"],
		]);
		const r = runAs(["claim", inRepo(rel)], "bob");
		expect(r.status).toBe(3);
		expect(r.stderr).toContain("Wayfinder 1162");
		expect(r.stderr).toContain("alice");
	});

	it("renders the holder in full: name, id, pid and claimed-at (mantahostels#2452)", () => {
		fakeClaude([
			["alice", "Wayfinder 1162"],
			["bob", "Implement 1104"],
		]);
		const r = runAs(["claim", inRepo(rel)], "bob");
		expect(r.status).toBe(3);
		expect(r.stderr).toMatch(
			/Wayfinder 1162 \(id alice, pid \d+\) since \d{4}-\d{2}-\d{2}T/,
		);
	});

	it("names the holder in list", () => {
		fakeClaude([
			["alice", "Wayfinder 1162"],
			["bob", "Implement 1104"],
		]);
		const r = runAs(["list"], "bob");
		expect(r.stdout).toMatch(/HELD .*docs\/doc-map\.md.*Wayfinder 1162/);
	});

	it("names the holder from the sessions registry when the oracle cannot be read (#3557)", () => {
		registerSession(sb, "alice", process.ppid, { name: "Wayfinder 1162" });
		failClaude();
		const r = runAs(["claim", inRepo(rel)], "bob");
		expect(r.status).toBe(3);
		expect(r.stderr).toMatch(/Wayfinder 1162 \(id alice, pid \d+\)/);
	});

	it("names the holder from the sessions registry on the hook path, still with no oracle call", () => {
		registerSession(sb, "alice", process.ppid, { name: "Wayfinder 1162" });
		fakeClaude([["alice", "Wayfinder 1162"]]);
		const r = runAs(["check", inRepo(rel), "bob"], "bob");
		expect(r.stdout).toContain("Wayfinder 1162 (id alice");
		expect(oracleCalls()).toBe(0);
	});

	it("names the holder in list from the sessions registry when the oracle cannot be read", () => {
		registerSession(sb, "alice", process.ppid, { name: "Wayfinder 1162" });
		failClaude();
		const r = runAs(["list"], "bob");
		expect(r.stdout).toMatch(/HELD .*docs\/doc-map\.md.*Wayfinder 1162/);
	});

	it("names the claimant in issue-claims from the sessions registry", () => {
		registerSession(sb, "alice", process.ppid, { name: "Wayfinder 1162" });
		failClaude();
		store.claimIssue(645, store.identify("alice"));
		expect(runAs(["issue-claims"], "bob").stdout).toMatch(
			/^#645\tWayfinder 1162 \(id alice\)\tsince /m,
		);
	});

	it("falls back to the bare id when neither the oracle nor the registry names it", () => {
		failClaude([
			["alice", "Wayfinder 1162"],
			["bob", "Implement 1104"],
		]);
		const r = runAs(["claim", inRepo(rel)], "bob");
		expect(r.status).toBe(3);
		expect(r.stderr).toContain("alice");
		expect(r.stderr).not.toContain("Wayfinder 1162");
	});

	it("falls back to the bare id for a holder the oracle lists without a name", () => {
		fakeClaude([["alice"], ["bob"]]);
		const r = runAs(["claim", inRepo(rel)], "bob");
		expect(r.stderr).toContain("alice");
	});

	it("reads the oracle once per process, however many holders it names", () => {
		fakeClaude([
			["alice", "Wayfinder 1162"],
			["bob", "Implement 1104"],
		]);
		store.acquire("docs/operating-manual.md", live(sb, "alice"));
		const r = runAs(["list"], "bob");
		expect(r.stdout).toContain("Wayfinder 1162");
		expect(oracleCalls()).toBe(1);
	});

	it("makes NO oracle call on the hook path, which mantahostels#411 bars it from", () => {
		fakeClaude([["alice", "Wayfinder 1162"]]);
		const r = runAs(["check", inRepo(rel), "bob"], "bob");
		expect(r.stdout).toContain("also held by session");
		expect(r.stdout).toContain("alice");
		expect(oracleCalls()).toBe(0);
	});
});

describe("versions — the pull-mode reader for the holder's own clobber (mantahostels#438)", () => {
	const rel = "scripts/evidence-audit.py";

	beforeEach(() => {
		gitRepo(sb);
		fs.mkdirSync(path.join(sb.repo, "scripts"), { recursive: true });
		registerSession(sb, "alice", process.pid);
	});

	const aliceWrites = (text: string) => {
		out(["check", inRepo(rel), "alice"]);
		fs.writeFileSync(inRepo(rel), text);
		out(["record", inRepo(rel), "alice"]);
	};

	it("prints each version newest first with a recovery command that works", () => {
		aliceWrites("alice's uncommitted work\n");
		aliceWrites("restored from a backup\n");

		const printed = out(["versions", inRepo(rel)]);
		expect(printed).toContain(rel);
		expect(printed).toContain("alice");

		const shas = [
			...printed.matchAll(/git cat-file -p ([0-9a-f]{40,64})/g),
		].map((m) => m[1]);
		expect(shas.length).toBe(2);
		expect(
			shas.map((sha) =>
				execFileSync("git", ["cat-file", "-p", sha], {
					cwd: sb.repo,
					encoding: "utf8",
				}),
			),
		).toEqual(["restored from a backup\n", "alice's uncommitted work\n"]);
	});

	it("prints no recovery command for a version git has already pruned", () => {
		aliceWrites("v1\n");
		aliceWrites("v2\n");
		execFileSync("git", ["gc", "--prune=now", "-q"], { cwd: sb.repo });

		const printed = out(["versions", inRepo(rel)]);
		expect(printed).toContain("GONE");
		expect([...printed.matchAll(/git cat-file -p /g)].length).toBe(1);
	});

	it("says so, and exits 0, where nothing holds the path", () => {
		fs.writeFileSync(inRepo(rel), "unclaimed\n");
		const r = cli(["versions", inRepo(rel)]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("No claim on");
	});

	const unguardedWrite = (text: string) => {
		fs.writeFileSync(inRepo(rel), text);
		out(["record", inRepo(rel), "alice"]);
	};

	it("reports an unclaimed writer's own pinned bytes, which the rule text sends it here for (mantahostels#2374)", () => {
		unguardedWrite("alice's unclaimed work\n");
		fs.writeFileSync(inRepo(rel), "restored from a backup\n");

		const r = cli(["versions", inRepo(rel)], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});

		expect(r.status).toBe(0);
		expect(r.stdout).not.toContain("No claim on");
		expect(r.stdout).toContain("THIS session");
		const sha = r.stdout.match(/git cat-file -p ([0-9a-f]{40,64})/)?.[1];
		expect(
			execFileSync("git", ["cat-file", "-p", sha as string], {
				cwd: sb.repo,
				encoding: "utf8",
			}),
		).toBe("alice's unclaimed work\n");
	});

	it("prints the holder's versions AND the reader's own, each said to be whose (mantahostels#2374)", () => {
		registerSession(sb, "bob", process.ppid);
		aliceWrites("alice's uncommitted work\n");
		out(["check", inRepo(rel), "bob"]);
		fs.writeFileSync(inRepo(rel), "bob's uncommitted work\n");
		out(["record", inRepo(rel), "bob"]);

		const r = cli(["versions", inRepo(rel)], {
			CLAUDE_CODE_SESSION_ID: "bob",
		});

		expect(r.status).toBe(0);
		expect(r.stdout).toContain("claimed by");
		expect(r.stdout).toContain("alice");
		expect(r.stdout).toContain("THIS session");
		const shas = [
			...r.stdout.matchAll(/git cat-file -p ([0-9a-f]{40,64})/g),
		].map((m) =>
			execFileSync("git", ["cat-file", "-p", m[1]], {
				cwd: sb.repo,
				encoding: "utf8",
			}),
		);
		expect(shas).toContain("alice's uncommitted work\n");
		expect(shas).toContain("bob's uncommitted work\n");
	});

	const corrupt = (file: string) => fs.writeFileSync(file, "{not json");

	it("says the CLAIM record would not read rather than reporting no claim (mantahostels#2382)", () => {
		aliceWrites("alice's uncommitted work\n");
		corrupt(store.paths.lock(rel));

		const r = cli(["versions", inRepo(rel)]);
		expect(r.status).toBe(1);
		expect(r.stdout).not.toContain("No claim on");
		expect(r.stdout).toContain("WOULD NOT READ (unparseable)");
		expect(r.stdout).toContain(store.paths.lock(rel));
		expect(r.stdout).toContain("git cat-file -p <sha>");
	});

	it.skipIf(AS_ROOT)(
		"says so for a CLAIM record the filesystem refuses (mantahostels#2382)",
		() => {
			aliceWrites("alice's uncommitted work\n");
			fs.chmodSync(store.paths.lock(rel), 0o000);
			try {
				const r = cli(["versions", inRepo(rel)]);
				expect(r.status).toBe(1);
				expect(r.stdout).not.toContain("No claim on");
				expect(r.stdout).toContain("WOULD NOT READ (refused)");
				expect(r.stdout).toContain("Check its permissions");
			} finally {
				fs.chmodSync(store.paths.lock(rel), 0o644);
			}
		},
	);

	it("says the OBSERVATION record would not read rather than reporting no claim (mantahostels#2382)", () => {
		unguardedWrite("alice's unclaimed work\n");
		corrupt(store.paths.observation(rel, "alice"));

		const r = cli(["versions", inRepo(rel)], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(r.status).toBe(1);
		expect(r.stdout).not.toContain("No claim on");
		expect(r.stdout).toContain("observation record");
		expect(r.stdout).toContain("WOULD NOT READ (unparseable)");
	});

	it.skipIf(AS_ROOT)(
		"says so for an OBSERVATION record the filesystem refuses (mantahostels#2382)",
		() => {
			unguardedWrite("alice's unclaimed work\n");
			const file = store.paths.observation(rel, "alice");
			fs.chmodSync(file, 0o000);
			try {
				const r = cli(["versions", inRepo(rel)], {
					CLAUDE_CODE_SESSION_ID: "alice",
				});
				expect(r.status).toBe(1);
				expect(r.stdout).not.toContain("No claim on");
				expect(r.stdout).toContain("WOULD NOT READ (refused)");
			} finally {
				fs.chmodSync(file, 0o644);
			}
		},
	);

	it("still prints the half that DID read, so one bad record hides nothing (mantahostels#2382)", () => {
		registerSession(sb, "bob", process.ppid);
		aliceWrites("alice's uncommitted work\n");
		fs.writeFileSync(inRepo(rel), "bob's unclaimed work\n");
		out(["record", inRepo(rel), "bob"]);
		corrupt(store.paths.lock(rel));

		const r = cli(["versions", inRepo(rel)], {
			CLAUDE_CODE_SESSION_ID: "bob",
		});
		expect(r.status).toBe(1);
		expect(r.stdout).toContain("WOULD NOT READ");
		expect(r.stdout).toContain("THIS session");
		expect(r.stdout).toMatch(/git cat-file -p [0-9a-f]{40,64}/);
	});

	it("adds nothing to a write, a check or a release — it is pull-mode only", () => {
		aliceWrites("v1\n");
		const before = cli(["check", inRepo(rel), "alice"]);
		aliceWrites("v2\n");
		const after = cli(["check", inRepo(rel), "alice"]);
		expect(after.stdout).toBe(before.stdout);
		expect(after.stderr).toBe(before.stderr);
		expect(after.status).toBe(before.status);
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

describe("prune-markers — what the sweep itself does, run inline", () => {
	const prefixes = [
		".concision-base-",
		".concision-nagged-",
		".concision-pass-",
		".codereview-nagged-",
		".codereview-pass-",
		".priced-options-nagged-",
		".round-check-nagged-",
		".selection-sum-nagged-",
	];
	const hour = 60 * 60 * 1000;
	const crumbPrefixes = [
		".hook-ran-guard-priced-options-",
		".hook-ran-guard-selection-sum-",
	];
	const aged = (full: string, ms: number) => {
		const when = new Date(Date.now() - ms);
		fs.writeFileSync(full, "");
		fs.utimesSync(full, when, when);
	};
	const markers = (sessionId: string) => {
		fs.mkdirSync(markersDir(sb.repo), { recursive: true });
		for (const p of prefixes)
			aged(path.join(markersDir(sb.repo), p + sessionId), 25 * hour);
	};
	const surviving = (sessionId: string) =>
		prefixes.filter((p) =>
			fs.existsSync(path.join(markersDir(sb.repo), p + sessionId)),
		);
	const crumbs = (sessionId: string, ms: number) => {
		fs.mkdirSync(recordsDir(sb.repo), { recursive: true });
		for (const p of crumbPrefixes)
			aged(path.join(recordsDir(sb.repo), p + sessionId), ms);
	};
	const crumbsLeft = (sessionId: string) =>
		crumbPrefixes.filter((p) =>
			fs.existsSync(path.join(recordsDir(sb.repo), p + sessionId)),
		);
	const latch = (id: string, agent: string, sessionId: string, ms: number) => {
		fs.mkdirSync(markersDir(sb.repo), { recursive: true });
		const full = path.join(
			markersDir(sb.repo),
			`.rule-injected-${id}-${agent}-${sessionId}`,
		);
		aged(full, ms);
		return full;
	};

	it("sweeps a finished session's markers and spares a live one's", () => {
		markers("ghost");
		markers("alice");
		live(sb, "alice");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(surviving("ghost")).toEqual([]);
		expect(surviving("alice")).toEqual(prefixes);
	});

	it("sweeps the Stop guards' block counters, mantahostels#1278's two and mantahostels#1308's third", () => {
		markers("ghost");
		live(sb, "someone-else");

		expect(cli(["prune-markers"]).status).toBe(0);

		for (const p of [
			".priced-options-nagged-",
			".round-check-nagged-",
			".selection-sum-nagged-",
		])
			expect(fs.existsSync(path.join(sb.repo, `${p}ghost`))).toBe(false);
	});

	it("spares a dead session's breadcrumb past the marker age but under a week", () => {
		markers("ghost");
		crumbs("ghost", 25 * hour);
		live(sb, "someone-else");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(surviving("ghost")).toEqual([]);
		expect(crumbsLeft("ghost")).toEqual(crumbPrefixes);
	});

	it("sweeps a dead session's breadcrumb once it is over a week old", () => {
		crumbs("ghost", 8 * 24 * hour);
		live(sb, "someone-else");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(crumbsLeft("ghost")).toEqual([]);
	});

	it("spares a live session's breadcrumb however old, past the guard name's hyphens", () => {
		crumbs("alice", 30 * 24 * hour);
		live(sb, "alice");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(crumbsLeft("alice")).toEqual(crumbPrefixes);
	});

	it("does not spare a breadcrumb whose id is only a prefix of a live id", () => {
		crumbs("alic", 8 * 24 * hour);
		live(sb, "alice");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(crumbsLeft("alic")).toEqual([]);
	});

	it("does not spare a breadcrumb whose id merely ends with a live id", () => {
		crumbs("xalice", 8 * 24 * hour);
		live(sb, "alice");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(crumbsLeft("xalice")).toEqual([]);
	});

	it("sweeps a finished session's aged rule latch", () => {
		const f = latch("one", "main", "ghost", 25 * hour);
		live(sb, "someone-else");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(fs.existsSync(f)).toBe(false);
	});

	it("spares a live session's rule latch however old, past the agent segment", () => {
		const f = latch("one", "main", "alice", 30 * 24 * hour);
		live(sb, "alice");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(fs.existsSync(f)).toBe(true);
	});

	it("spares a subagent's rule latch under the live parent it is keyed to", () => {
		const f = latch("one", "aac7cb4a45383cc850", "alice", 30 * 24 * hour);
		live(sb, "alice");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(fs.existsSync(f)).toBe(true);
	});

	it("never touches a file outside the swept families, however old", () => {
		fs.mkdirSync(markersDir(sb.repo), { recursive: true });
		const bystanders = [
			path.join(sb.repo, "package.json"),
			path.join(sb.repo, ".gitignore"),
			path.join(markersDir(sb.repo), ".concision-baseline-keep"),
		];
		for (const b of bystanders) aged(b, 400 * 24 * hour);
		live(sb, "alice");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(bystanders.filter((b) => !fs.existsSync(b))).toEqual([]);
	});

	it("never touches a non-breadcrumb file in the breadcrumb directory, however old", () => {
		crumbs("ghost", 400 * 24 * hour);
		const strays = [
			"notes.txt",
			".hook-ranked-ghost",
			"x.hook-ran-guard-ghost",
		].map((f) => path.join(recordsDir(sb.repo), f));
		for (const s of strays) aged(s, 400 * 24 * hour);
		live(sb, "alice");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(strays.filter((s) => !fs.existsSync(s))).toEqual([]);
		expect(crumbsLeft("ghost")).toEqual([]);
	});

	it("sweeps no family when the sessions registry cannot be read", () => {
		markers("ghost");
		crumbs("ghost", 8 * 24 * hour);
		const stuckLatch = latch("one", "main", "ghost", 25 * hour);
		const sessions = path.join(sb.home, "sessions");
		fs.rmSync(sessions, { recursive: true, force: true });
		fs.writeFileSync(sessions, "");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(surviving("ghost")).toEqual(prefixes);
		expect(crumbsLeft("ghost")).toEqual(crumbPrefixes);
		expect(fs.existsSync(stuckLatch)).toBe(true);
		expect(fs.readFileSync(store.errorLog(), "utf8")).toContain("pruneMarkers");
	});
});

describe("the clobber report — a write by a route no hook watches (mantahostels#295)", () => {
	const auditScript = "scripts/evidence-audit.py";

	beforeEach(() => {
		gitRepo(sb);
		fs.mkdirSync(path.join(sb.repo, "scripts"), { recursive: true });
		registerSession(sb, "alice", process.pid);
	});

	const write = (rel: string, text: string) =>
		fs.writeFileSync(inRepo(rel), text);
	const notes = (stdout: string) =>
		stdout ? JSON.parse(stdout).hookSpecificOutput : {};

	const aliceWrites = (rel: string, text: string) => {
		const pre = out(["check", inRepo(rel), "alice"]);
		write(rel, text);
		out(["record", inRepo(rel), "alice"]);
		return pre;
	};

	it("warns and names the recovery command, and never denies", () => {
		aliceWrites(auditScript, "alice's uncommitted work\n");

		write(auditScript, "restored from a backup\n");

		const seen = notes(out(["check", inRepo(auditScript), "alice"]));
		expect(seen.permissionDecision).toBeUndefined();
		expect(seen.additionalContext).toContain("has changed since this session");
		expect(readRecoveredBlob(seen.additionalContext)).toBe(
			"alice's uncommitted work\n",
		);
	});

	it("says nothing when the claimant's own writes are what changed the file", () => {
		aliceWrites(auditScript, "one\n");
		expect(out(["check", inRepo(auditScript), "alice"])).toBe("");
		aliceWrites(auditScript, "two\n");
		expect(out(["check", inRepo(auditScript), "alice"])).toBe("");
	});

	it("refreshes after a Bash write, so the claimant's own sed is not a clobber", () => {
		aliceWrites("docs/doc-map.md", "v1.35\n");
		write("docs/doc-map.md", "v1.36\n");
		out(["refresh", "alice"]);
		expect(out(["check", inRepo("docs/doc-map.md"), "alice"])).toBe("");
	});

	it("refreshes only what this session holds, so a neighbour's file is untouched", () => {
		registerSession(sb, "bob", process.pid);
		aliceWrites("docs/alice.md", "alice\n");
		out(["check", inRepo("docs/bob.md"), "bob"]);
		write("docs/bob.md", "bob's\n");
		out(["record", inRepo("docs/bob.md"), "bob"]);

		write("docs/bob.md", "clobbered\n");
		out(["refresh", "alice"]);
		expect(
			notes(out(["check", inRepo("docs/bob.md"), "bob"])).additionalContext,
		).toContain("has changed since this session");
	});

	it("watches the detect-only tier and refuses nothing on it", () => {
		aliceWrites(auditScript, "alice's\n");
		registerSession(sb, "bob", process.pid);
		expect(
			notes(out(["check", inRepo(auditScript), "bob"])).permissionDecision,
		).toBeUndefined();

		expect(readLockedPaths().includes(auditScript)).toBe(true);
	});

	it("warns of the held file on the guarded tier, never denying (#4249)", () => {
		aliceWrites("docs/doc-map.md", "alice's\n");
		registerSession(sb, "bob", process.pid);
		const seen = notes(out(["check", inRepo("docs/doc-map.md"), "bob"]));
		expect(seen.permissionDecision).toBeUndefined();
		expect(seen.additionalContext).toContain("also held by session");
	});

	it("keeps the detect-only tier quiet about dirt nobody claims", () => {
		write(auditScript, "uncommitted, unclaimed\n");
		expect(out(["check", inRepo(auditScript), "alice"])).toBe("");

		write("docs/doc-map.md", "uncommitted, unclaimed\n");
		expect(
			notes(out(["check", inRepo("docs/doc-map.md"), "alice"]))
				.additionalContext,
		).toContain("uncommitted changes that no live session claims");
	});

	it("releases a detect-only claim, so its holder can give the file back", () => {
		aliceWrites(auditScript, "alice's\n");
		commitAll(sb);
		expect(
			cli(["release", inRepo(auditScript)], { CLAUDE_CODE_SESSION_ID: "alice" })
				.stdout,
		).toContain("Released");
	});

	it("lets a script claim a detect-only path, and names its holder to a second claimant (#6293)", () => {
		fs.writeFileSync(inRepo("scripts/tool.js"), "alice's\n");
		expect(cli(["claim", inRepo("scripts/tool.js"), "alice"]).status).toBe(0);
		expect(readLockedPaths().includes("scripts/tool.js")).toBe(true);
		expect(out(["writes", "alice"])).toContain("scripts/tool.js");

		aliceWrites("docs/doc-map.md", "alice's\n");
		registerSession(sb, "bob", process.pid);

		const r = cli(["claim", inRepo("scripts/tool.js"), "bob"]);
		expect(r.status).toBe(3);
		expect(r.stderr).toContain("is also held by session");

		const guarded = cli(["claim", inRepo("docs/doc-map.md"), "bob"]);
		expect(guarded.status).toBe(3);
		expect(guarded.stderr).toContain("is also held by session");
	});

	describe("a second writer's own baseline on the detect-only tier (mantahostels#363)", () => {
		const bobWrites = (rel: string, text: string) => {
			const pre = out(["check", inRepo(rel), "bob"]);
			write(rel, text);
			out(["record", inRepo(rel), "bob"]);
			return pre;
		};
		beforeEach(() => {
			aliceWrites(auditScript, "alice's uncommitted work\n");
			registerSession(sb, "bob", process.pid);
		});

		it("reports the clobber to the second writer, naming ITS bytes to recover", () => {
			expect(notes(bobWrites(auditScript, "bob's uncommitted work\n"))).toEqual(
				{},
			);

			write(auditScript, "restored from a backup\n");

			const seen = notes(out(["check", inRepo(auditScript), "bob"]));
			expect(seen.permissionDecision).toBeUndefined();
			expect(seen.additionalContext).toContain(
				"has changed since this session",
			);
			expect(readRecoveredBlob(seen.additionalContext)).toBe(
				"bob's uncommitted work\n",
			);
		});

		it("leaves the holder's report naming the holder's own bytes", () => {
			bobWrites(auditScript, "bob's uncommitted work\n");
			const seen = notes(out(["check", inRepo(auditScript), "alice"]));
			expect(seen.additionalContext).toContain(
				"has changed since this session",
			);
			expect(readRecoveredBlob(seen.additionalContext)).toBe(
				"alice's uncommitted work\n",
			);
		});

		it("says nothing when the second writer's own writes are what changed it", () => {
			bobWrites(auditScript, "bob's one\n");
			expect(out(["check", inRepo(auditScript), "bob"])).toBe("");
			bobWrites(auditScript, "bob's two\n");
			expect(out(["check", inRepo(auditScript), "bob"])).toBe("");
		});

		it("refreshes after a Bash write, so the second writer's own sed is not a clobber", () => {
			bobWrites(auditScript, "v1.35\n");
			write(auditScript, "v1.36\n");
			out(["refresh", "bob"]);
			expect(out(["check", inRepo(auditScript), "bob"])).toBe("");
		});

		it("reports and drops the second writer's record on release, and still refuses", () => {
			bobWrites(auditScript, "bob's uncommitted work\n");
			write(auditScript, "restored from a backup\n");

			const r = cli(["release", inRepo(auditScript)], {
				CLAUDE_CODE_SESSION_ID: "bob",
			});
			expect(r.status).toBe(1);
			expect(r.stderr).toContain("has changed since this session");
			expect(readRecoveredBlob(r.stderr)).toBe("bob's uncommitted work\n");
			expect(r.stderr).toContain("is held by session");
			expect(out(["check", inRepo(auditScript), "bob"])).toBe("");
		});
	});

	describe("a writer that took no claim at all (mantahostels#2333, mantahostels#2353)", () => {
		const unguardedWrite = (text: string) => {
			write(auditScript, text);
			out(["record", inRepo(auditScript), "alice"]);
		};

		it("reports the clobber, and the command it prints recovers ITS bytes", () => {
			unguardedWrite("alice's unclaimed work\n");

			write(auditScript, "restored from a backup\n");

			const seen = notes(out(["check", inRepo(auditScript), "alice"]));
			expect(seen.permissionDecision).toBeUndefined();
			expect(seen.additionalContext).toContain(
				"has changed since this session",
			);
			expect(readRecoveredBlob(seen.additionalContext, true)).toBe(
				"alice's unclaimed work\n",
			);
		});

		it("says nothing while the writer's own bytes stand, then speaks", () => {
			unguardedWrite("alice's unclaimed work\n");
			expect(out(["check", inRepo(auditScript), "alice"])).toBe("");
			unguardedWrite("alice's second pass\n");
			expect(out(["check", inRepo(auditScript), "alice"])).toBe("");

			write(auditScript, "restored from a backup\n");
			expect(
				notes(out(["check", inRepo(auditScript), "alice"])).additionalContext,
			).toContain("has changed since this session");
		});

		it("reports it on release too, worded for a reader holding no claim", () => {
			unguardedWrite("alice's unclaimed work\n");
			write(auditScript, "restored from a backup\n");

			const r = cli(["release", inRepo(auditScript)], {
				CLAUDE_CODE_SESSION_ID: "alice",
			});
			expect(r.status).toBe(0);
			expect(r.stdout).toContain(`No claim on ${auditScript}`);
			expect(r.stderr).toContain("has changed since this session");
			expect(r.stderr).not.toContain("The claim is dropped");
			expect(readRecoveredBlob(r.stderr)).toBe("alice's unclaimed work\n");
		});
	});

	describe("the second reporting site — release (mantahostels#332)", () => {
		const commit = () => commitAll(sb);
		const release = (rel: string) =>
			cli(["release", inRepo(rel)], { CLAUDE_CODE_SESSION_ID: "alice" });

		it("warns on the way out with a command that recovers the work, drops the claim anyway, and exits 0", () => {
			aliceWrites(auditScript, "alice's work\n");
			commit();
			write(auditScript, "restored from a backup\n");
			commit();

			const r = release(auditScript);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain("Released scripts/evidence-audit.py");
			expect(r.stderr).toContain("has changed since this session");

			expect(readLockedPaths().includes(auditScript)).toBe(false);

			const sha = r.stderr.match(/git cat-file -p ([0-9a-f]{40,64})/)?.[1];
			expect(
				execFileSync("git", ["cat-file", "-p", sha as string], {
					cwd: sb.repo,
					encoding: "utf8",
				}),
			).toBe("alice's work\n");
		});

		it("says only what it dropped when nobody touched the file", () => {
			aliceWrites(auditScript, "alice's work\n");
			commit();

			const r = release(auditScript);
			expect(r.stdout).toBe("Released scripts/evidence-audit.py.\n");
			expect(r.stderr).toBe("");
		});

		it("stays silent on a claim never recorded — unknown is not changed", () => {
			write(auditScript, "alice's work\n");
			out(["check", inRepo(auditScript), "alice"]);
			commit();

			expect(release(auditScript).stderr).toBe("");
		});

		it("carries the clobber into the dirty refusal, which still refuses (mantahostels#337)", () => {
			aliceWrites(auditScript, "alice's work\n");
			commit();
			write(auditScript, "restored from a backup\n");

			const r = release(auditScript);
			expect(r.status).toBe(1);
			expect(r.stderr).toMatch(
				/has uncommitted changes, and nothing here could prove .*, so the claim stands/,
			);
			expect(r.stderr).toContain("has changed since this session");
			expect(r.stderr.indexOf("has changed since this session")).toBeLessThan(
				r.stderr.indexOf("has uncommitted changes"),
			);

			expect(readLockedPaths().includes(auditScript)).toBe(true);
			const sha = r.stderr.match(/git cat-file -p ([0-9a-f]{40,64})/)?.[1];
			expect(
				execFileSync("git", ["cat-file", "-p", sha as string], {
					cwd: sb.repo,
					encoding: "utf8",
				}),
			).toBe("alice's work\n");
		});

		it("carries the clobber into the uncheckable refusal, which still refuses (mantahostels#420)", () => {
			aliceWrites(auditScript, "alice's work\n");
			commit();
			write(auditScript, "restored from a backup\n");
			fs.rmSync(path.join(sb.repo, ".git", "HEAD"));

			const r = release(auditScript);
			expect(r.status).toBe(1);
			expect(r.stderr).toContain("could not read git status");
			expect(r.stderr).toContain("has changed since this session");
			expect(r.stderr.indexOf("has changed since this session")).toBeLessThan(
				r.stderr.indexOf("could not read git status"),
			);
			expect(r.stderr).toContain("the claim and its pin both stand");
			expect(readLockedPaths().includes(auditScript)).toBe(true);
		});

		it("says nothing extra on an uncheckable refusal nobody clobbered", () => {
			aliceWrites(auditScript, "alice's work\n");
			commit();
			fs.rmSync(path.join(sb.repo, ".git", "HEAD"));

			const r = release(auditScript);
			expect(r.status).toBe(1);
			expect(r.stderr).toContain("could not read git status");
			expect(r.stderr).not.toContain("has changed since this session");
		});

		it("carries the clobber into the contended refusal (mantahostels#420)", () => {
			aliceWrites(auditScript, "alice's work\n");
			commit();
			write(auditScript, "restored from a backup\n");
			commit();

			const { git } = writeFaultyGit(
				{ words: ["status"] },
				{
					script: `sed -i -E 's/("claimId"[[:space:]]*:[[:space:]]*")[^"]*/\\1swapped/' ${shellQuote(store.paths.lock(auditScript))}`,
				},
				{ under: sb.dir },
			);

			const r = cli(["release", inRepo(auditScript)], {
				CLAUDE_CODE_SESSION_ID: "alice",
				WFC_GIT: git,
			});
			expect(r.status).toBe(1);
			expect(r.stderr).toContain("changed while releasing it");
			expect(r.stderr).toContain("has changed since this session");
			expect(r.stderr.indexOf("has changed since this session")).toBeLessThan(
				r.stderr.indexOf("changed while releasing it"),
			);
			expect(r.stderr).toContain("the claim and its pin both stand");
		});

		it("refuses dirty in silence on the session's own unfinished edit", () => {
			aliceWrites(auditScript, "alice's work\n");
			commit();
			aliceWrites(auditScript, "alice's next edit\n");

			const r = release(auditScript);
			expect(r.status).toBe(1);
			expect(r.stderr).toMatch(
				/has uncommitted changes, and nothing here could prove .*, so the claim stands/,
			);
			expect(r.stderr).not.toContain("has changed since this session");
		});
	});

	describe("the third reporting site — a claim broken while its holder lived (mantahostels#349)", () => {
		const aliceDisappears = () => {
			const lock = readLockAt(store.paths.lock(auditScript));
			fs.writeFileSync(
				store.paths.lock(auditScript),
				JSON.stringify({ ...lock, pid: 999_999, procStart: "1" }),
			);
			fs.rmSync(path.join(sb.home, "sessions", `${process.pid}.json`));
			return lock;
		};

		it("tells the loser what happened and hands back its version", () => {
			aliceWrites(auditScript, "alice's work\n");
			aliceDisappears();

			registerSession(sb, "bob", process.pid);
			out(["check", inRepo(auditScript), "bob"]);
			write(auditScript, "bob's replacement\n");

			registerSession(sb, "alice", process.pid);
			const seen = notes(out(["check", inRepo(auditScript), "alice"]));
			expect(seen.additionalContext).toContain("was broken at");
			expect(seen.additionalContext).toContain("bob");

			const sha = seen.additionalContext.match(
				/git cat-file -p ([0-9a-f]{40,64})/,
			)?.[1];
			expect(
				execFileSync("git", ["cat-file", "-p", sha as string], {
					cwd: sb.repo,
					encoding: "utf8",
				}),
			).toBe("alice's work\n");
		});

		it("carries the news ahead of the held-file warning, where the loser is most often standing", () => {
			aliceWrites("docs/doc-map.md", "alice's work\n");
			const lock = readLockAt(store.paths.lock("docs/doc-map.md"));
			fs.writeFileSync(
				store.paths.lock("docs/doc-map.md"),
				JSON.stringify({ ...lock, pid: 999_999, procStart: "1" }),
			);
			fs.rmSync(path.join(sb.home, "sessions", `${process.pid}.json`));

			registerSession(sb, "bob", process.pid);
			out(["check", inRepo("docs/doc-map.md"), "bob"]);

			registerSession(sb, "alice", process.pid);
			const seen = notes(out(["check", inRepo("docs/doc-map.md"), "alice"]));
			expect(seen.permissionDecision).toBeUndefined();
			expect(seen.additionalContext).toContain("was broken at");
			expect(seen.additionalContext).toContain("git cat-file -p");
			expect(seen.additionalContext.indexOf("was broken at")).toBeLessThan(
				seen.additionalContext.indexOf("also held by session"),
			);
		});

		it("keeps the pin across the session-start sweep, then drops it with the record", () => {
			aliceWrites(auditScript, "alice's work\n");
			const broken = aliceDisappears();
			registerSession(sb, "bob", process.pid);
			out(["check", inRepo(auditScript), "bob"]);

			out(["prune-markers"]);
			expect(readRefs()).toEqual([`refs/arbiter/${broken.claimId}`]);

			const file = store.paths.break(auditScript, broken.claimId);
			fs.writeFileSync(
				file,
				JSON.stringify({
					...readBreakAt(file),
					at: new Date(Date.now() - 30 * 86_400_000).toISOString(),
				}),
			);

			out(["prune-markers"]);
			expect(readRefs()).toEqual([]);
		});
	});

	it("prune-markers sweeps the pins of claims that are gone", () => {
		aliceWrites(auditScript, "alice's\n");
		expect(readRefs()).toHaveLength(1);

		fs.rmSync(store.paths.locksDir(), { recursive: true, force: true });
		out(["prune-markers"]);
		expect(readRefs()).toEqual([]);
	});

	it("collects a whole backlog of pins, not just the first", () => {
		for (const rel of ["docs/doc-map.md", "AGENTS.md", "CLAUDE.md"])
			aliceWrites(rel, `alice on ${rel}\n`);
		expect(readRefs().length).toBeGreaterThan(1);

		fs.rmSync(store.paths.locksDir(), { recursive: true, force: true });
		out(["prune-markers"]);
		expect(readRefs()).toEqual([]);
	});
});

describe("prune-markers --detach, the SessionStart form", () => {
	const docMap = "docs/doc-map.md";

	beforeEach(() => {
		gitRepo(sb);
		registerSession(sb, "alice", process.pid);
	});

	const aliceWrites = (rel: string, text: string) => {
		out(["check", inRepo(rel), "alice"]);
		fs.writeFileSync(inRepo(rel), text);
		out(["record", inRepo(rel), "alice"]);
	};

	it("exits 0 and says nothing, so a session start is never blocked", () => {
		const r = cli(["prune-markers", "--detach"]);
		expect(r.status).toBe(0);
		expect(`${r.stdout}${r.stderr}`).toBe("");
	});

	it("still sweeps, in the child it launched", async () => {
		aliceWrites(docMap, "alice's\n");
		expect(readRefs()).toHaveLength(1);
		fs.rmSync(store.paths.locksDir(), { recursive: true, force: true });

		expect(cli(["prune-markers", "--detach"]).status).toBe(0);

		await waitUntil("the detached sweep to clear the refs", () =>
			expect(readRefs()).toEqual([]),
		);
	}, 30_000);

	it("launches its sweep outside the session's scope, as no session, owned by the starter, capped", async () => {
		const fake = writeSystemdRun(fs.mkdtempSync(path.join(sb.dir, "sdr-")));
		const r = cli(["prune-markers", "--detach"], {
			WFC_SYSTEMD_RUN: fake.bin,
			CLAUDE_CODE_SESSION_ID: "starter",
			CLAUDE_JOB_DIR: "/the/job",
		});
		expect(r.status).toBe(0);
		await waitUntil("one systemd-run call", () =>
			expect(fake.calls()).toHaveLength(1),
		);
		expect(fake.calls()[0]).toMatchObject({
			words: "--user --scope --quiet -p RuntimeMaxSec=2700 --",
			command: expect.stringMatching(
				/session-arbiter\.js prune-markers --spare starter$/,
			),
			sid: "",
			job: "",
			owner: "starter",
		});
	});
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

describe("the Bash-only writer, end to end — refresh scans, check reports (mantahostels#419)", () => {
	const auditScript = "scripts/evidence-audit.py";
	const guarded = "docs/doc-map.md";

	const write = (rel: string, text: string) => {
		fs.mkdirSync(path.dirname(inRepo(rel)), { recursive: true });
		fs.writeFileSync(inRepo(rel), text);
	};
	const notes = (stdout: string) =>
		stdout ? JSON.parse(stdout).hookSpecificOutput : {};

	const aliceSeds = (rel: string, text: string) => {
		write(rel, text);
		out(["refresh", "alice"]);
	};

	beforeEach(() => {
		gitRepo(sb);
		registerSession(sb, "alice", process.pid);
		write(auditScript, "seeded\n");
		write(guarded, "seeded\n");
		out(["refresh", "alice"]);
	});

	it("names alice's own bytes as recoverable after a route no hook watches", () => {
		aliceSeds(auditScript, "alice's version bump\n");
		write(auditScript, "restored from a backup\n");

		const seen = notes(out(["check", inRepo(auditScript), "alice"]));
		expect(seen.permissionDecision).toBeUndefined();
		expect(seen.additionalContext).toContain("has changed since this session");
		expect(readRecoveredBlob(seen.additionalContext)).toBe(
			"alice's version bump\n",
		);
	});

	it("reports the same on the refusing tier, which the guard covers by tool route alone", () => {
		aliceSeds(guarded, "alice's version bump\n");
		write(guarded, "restored from a backup\n");

		const seen = notes(out(["check", inRepo(guarded), "alice"]));
		expect(readRecoveredBlob(seen.additionalContext)).toBe(
			"alice's version bump\n",
		);
	});

	it("takes no claim from the scan, so nothing is refused on an inference (mantahostels#288)", () => {
		aliceSeds(auditScript, "alice's version bump\n");
		aliceSeds(guarded, "alice's version bump\n");
		expect(store.listLocks()).toEqual([]);

		registerSession(sb, "bob", process.pid + 1);
		expect(
			notes(out(["check", inRepo(guarded), "bob"])).permissionDecision,
		).toBeUndefined();
	});

	it("says nothing about a file alice's own next Bash call rewrote", () => {
		aliceSeds(auditScript, "v1.35\n");
		aliceSeds(auditScript, "v1.36\n");
		expect(out(["check", inRepo(auditScript), "alice"])).toBe("");
	});

	it("says nothing on a session's very first Bash call, whatever the tier holds (mantahostels#158)", () => {
		registerSession(sb, "carol", process.pid);
		write(auditScript, "changed long before carol started\n");
		out(["refresh", "carol"]);
		expect(out(["check", inRepo(auditScript), "carol"])).toBe("");
	});
});

describe("one session in two worktrees — each tree's records its own (#7367)", () => {
	const rel = "scripts/evidence-audit.py";
	const twoTrees = buildSeededRepo(
		{ [rel]: "seeded\n" },
		{ worktrees: ["a", "b"] },
	);
	let treeA = "";
	let treeB = "";

	const outIn = (tree: string, args: string[]) => {
		const r = runInProcess(SCRIPT, args, { cwd: tree });
		if (r.status !== 0)
			throw new Error(
				`session-arbiter.js ${args.join(" ")} exited ${r.status}\n${r.stdout}${r.stderr}`,
			);
		return r.stdout;
	};
	const writeIn = (tree: string, text: string) =>
		fs.writeFileSync(path.join(tree, rel), text);
	const editIn = (tree: string, text: string) => {
		const pre = outIn(tree, ["check", path.join(tree, rel), "alice"]);
		writeIn(tree, text);
		outIn(tree, ["record", path.join(tree, rel), "alice"]);
		return pre;
	};

	beforeEach(() => {
		twoTrees.instantiate(sb.repo);
		treeA = fs.realpathSync(path.join(sb.repo, ".claude", "worktrees", "a"));
		treeB = fs.realpathSync(path.join(sb.repo, ".claude", "worktrees", "b"));
		registerSession(sb, "alice", process.pid);
		outIn(treeA, ["refresh", "alice"]);
		outIn(treeB, ["refresh", "alice"]);
	});

	it("says nothing in tree A after a Bash refresh in tree B rewrote nothing of A's", () => {
		editIn(treeA, "A's first edit\n");
		writeIn(treeB, "B's own copy\n");
		outIn(treeB, ["refresh", "alice"]);
		expect(editIn(treeA, "A's second edit\n")).toBe("");
	});

	it("says nothing in tree B, whose copy never matched the record tree A made", () => {
		editIn(treeA, "A's edit\n");
		writeIn(treeB, "B's own copy\n");
		expect(outIn(treeB, ["check", path.join(treeB, rel), "alice"])).toBe("");
	});

	it("still reports a clobber in tree A, after tree B's refresh", () => {
		editIn(treeA, "A's work\n");
		outIn(treeB, ["refresh", "alice"]);
		writeIn(treeA, "restored from a backup\n");
		const seen = JSON.parse(
			outIn(treeA, ["check", path.join(treeA, rel), "alice"]),
		).hookSpecificOutput;
		expect(seen.additionalContext).toContain("has changed since this session");
		expect(readRecoveredBlob(seen.additionalContext)).toBe("A's work\n");
	});

	it("still reports a clobber in tree B, on what tree B's own refresh recorded", () => {
		editIn(treeA, "A's work\n");
		writeIn(treeB, "B's sed\n");
		outIn(treeB, ["refresh", "alice"]);
		writeIn(treeB, "restored from a backup\n");
		const seen = JSON.parse(
			outIn(treeB, ["check", path.join(treeB, rel), "alice"]),
		).hookSpecificOutput;
		expect(readRecoveredBlob(seen.additionalContext)).toBe("B's sed\n");
	});
});
