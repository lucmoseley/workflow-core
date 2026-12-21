// @vitest-environment node
// #7725

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	buildArbiterCli,
	buildSeededRepo,
	freshSandbox,
	gitRepo,
	registerSession,
	SCRIPT,
	store,
} from "./lib/arbiter-testkit.ts";
import { AS_ROOT } from "./lib/as-root-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { buildRepoReaders } from "./lib/session-arbiter-testkit.ts";

const sb = freshSandbox();
const { cli, readListing: out, inRepo } = buildArbiterCli(sb);

const { readRecoveredBlob } = buildRepoReaders(sb);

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
