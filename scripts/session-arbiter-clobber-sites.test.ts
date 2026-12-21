// @vitest-environment node
// #7725

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	buildArbiterCli,
	commitAll,
	freshSandbox,
	gitRepo,
	readBreakAt,
	readLockAt,
	readLockedPaths,
	registerSession,
	store,
} from "./lib/arbiter-testkit.ts";
import { writeFaultyGit } from "./lib/git-fault-fake.ts";
import {
	buildClobberWriters,
	buildRepoReaders,
} from "./lib/session-arbiter-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

const sb = freshSandbox();
const { cli, readListing: out, inRepo } = buildArbiterCli(sb);

const { readRefs } = buildRepoReaders(sb);

describe("the clobber report — a write by a route no hook watches (mantahostels#295)", () => {
	const auditScript = "scripts/evidence-audit.py";

	beforeEach(() => {
		gitRepo(sb);
		fs.mkdirSync(path.join(sb.repo, "scripts"), { recursive: true });
		registerSession(sb, "alice", process.pid);
	});

	const { write, notes, aliceWrites } = buildClobberWriters(sb);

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
});
