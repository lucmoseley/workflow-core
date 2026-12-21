// @vitest-environment node
// #7725

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	buildArbiterCli,
	commitAll,
	freshSandbox,
	gitRepo,
	readLockedPaths,
	registerSession,
	store,
} from "./lib/arbiter-testkit.ts";
import {
	buildClobberWriters,
	buildRepoReaders,
} from "./lib/session-arbiter-testkit.ts";

const sb = freshSandbox();
const { cli, readListing: out, inRepo } = buildArbiterCli(sb);

const { readRecoveredBlob, readRefs } = buildRepoReaders(sb);

describe("the clobber report — a write by a route no hook watches (mantahostels#295)", () => {
	const auditScript = "scripts/evidence-audit.py";

	beforeEach(() => {
		gitRepo(sb);
		fs.mkdirSync(path.join(sb.repo, "scripts"), { recursive: true });
		registerSession(sb, "alice", process.pid);
	});

	const { write, notes, aliceWrites } = buildClobberWriters(sb);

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
