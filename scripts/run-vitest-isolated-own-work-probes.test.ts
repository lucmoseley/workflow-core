// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { cutWorktree } from "./lib/git-fixture.ts";
import { gitIn, gitTrimmedIn } from "./lib/repo-tree-testkit.ts";
import {
	buildCommitLedgerOf,
	execFn,
	ownRange,
	runSeeing,
	withOwnRange,
} from "./lib/run-vitest-own-work-testkit.ts";
import {
	buildLedgerOf,
	declaringCommands,
	isolateEach,
	qdir,
	repoWithDeps,
	SHARED_FLAG,
	sink,
} from "./lib/run-vitest-testkit.ts";
import { readLaunch } from "./lib/suite-handoff.js";

isolateEach();

describe("`--isolated`, which runs against a frozen tree (mantahostels#2169)", () => {
	describe("own work only: a run leaves a neighbour's commits to its own certificate (#1216)", () => {
		describe("a bare `--changed` that selects nothing names the run testing unpushed own commits (#2182)", () => {
			const note = "UNPUSHED WORK NOT SELECTED";

			it("in the snapshot, counting the launcher's and the unledgered commit", async () => {
				const dir = declaringCommands(repoWithDeps(), { test: "npm run test" });
				const r = ownRange(dir);
				const run = await runSeeing(dir, ["--changed"], {
					sessionId: "me",
					ledger: buildLedgerOf([]),
					commitLedger: buildCommitLedgerOf({ me: [r.mine], them: [r.theirs] }),
				});
				expect(run.code).toBe(0);
				expect(run.out).toContain("Nothing to run.");
				expect(run.out).toContain(
					`${note} — \`--changed\` reads only uncommitted files, so none of your 2 unpushed commit(s) since ${r.base.slice(0, 12)} is tested here. \`npm run test\` tests them`,
				);
			});

			it("names the own-work run on the shared tree too", async () => {
				const { dir, r } = withOwnRange("plain");
				const run = await runSeeing(dir, [SHARED_FLAG, "--changed"], {
					sessionId: "me",
					commitLedger: buildCommitLedgerOf({ me: [r.mine], them: [r.theirs] }),
				});
				expect(run.out).toContain(note);
				expect(run.out).toMatch(/node \S*run-vitest\.js` tests them/);
			});

			it("not where it selects a test, nor with no unpushed commit of its own", async () => {
				const { dir, r } = withOwnRange("plain");
				fs.writeFileSync(path.join(dir, "mine.js"), "dirty\n");
				const selecting = await runSeeing(dir, [SHARED_FLAG, "--changed"], {
					sessionId: "me",
					commitLedger: buildCommitLedgerOf({ me: [r.mine], them: [r.theirs] }),
				});
				expect(selecting.args).toContain("mine.test.js");
				expect(selecting.out).not.toContain(note);
				gitIn(dir, "checkout", "--", "mine.js");
				gitIn(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
				const pushed = await runSeeing(dir, [SHARED_FLAG, "--changed"], {
					sessionId: "me",
					commitLedger: buildCommitLedgerOf({ me: [r.mine], them: [r.theirs] }),
				});
				expect(pushed.out).not.toContain(note);
			});
		});

		describe("the queue's probes, on the set the run reads (#1221)", () => {
			function untestedOwnRange(dir: string) {
				const commit = (f: string) => {
					fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
					fs.writeFileSync(path.join(dir, f), "1\n");
					gitIn(dir, "add", f);
					gitIn(dir, "commit", "-qm", f);
					return gitTrimmedIn(dir, "rev-parse", "HEAD");
				};
				gitIn(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
				const base = gitTrimmedIn(dir, "rev-parse", "HEAD");
				const mine = commit("docs/own.md");
				const theirs = commit("theirs.js");
				return { base, mine, theirs, commit };
			}

			const probe = async (
				dir: string,
				argv: string[],
				{ shared = false, ...extra }: Record<string, unknown> = {},
			) => {
				const joined = vi.fn();
				const run = await runSeeing(
					dir,
					["--queue", ...(shared ? [SHARED_FLAG] : []), ...argv],
					{
						ledger: buildLedgerOf([]),
						sessionId: "me",
						queueDir: qdir(),
						queueFs: { ...fs, writeFileSync: joined },
						queueLog: null,
						gate: () => false,
						...extra,
					},
				);
				if (joined.mock.calls.length > 0) return null;
				return (
					/--queue: (.*) reaches no test file, so this run skips the queue/.exec(
						run.out,
					)?.[1] ?? "neither queued nor skipped"
				);
			};

			it("probes a bare --changed on the tree's diff, the set its snapshot reads, not the session's own set", async () => {
				const dir = repoWithDeps();
				untestedOwnRange(dir);
				fs.writeFileSync(path.join(dir, "theirs.js"), "half-written\n");
				expect(await probe(dir, ["--changed"], { shared: true })).toBeNull();
				expect(await probe(dir, ["--changed"])).toBeNull();
			});

			describe("a bare run over a file no ledger records this session writing (#8432)", () => {
				const probeUnrecorded = async (dir: string) => {
					gitIn(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
					fs.writeFileSync(path.join(dir, "bash.test.js"), "1\n");
					const err = sink();
					const skipped = await probe(dir, [], {
						commitLedger: buildCommitLedgerOf({ me: [] }),
						err,
					});
					return { skipped, err: err.text.join("") };
				};

				it("queues in the session's own linked worktree", async () => {
					const dir = cutWorktree(repoWithDeps());
					expect((await probeUnrecorded(dir)).skipped).toBeNull();
				});

				it("skips the queue in a shared checkout, naming the file", async () => {
					const { skipped, err } = await probeUnrecorded(repoWithDeps());
					expect(skipped).toContain("this session's own work since");
					expect(err).toContain("\n  bash.test.js\n");
				});
			});
		});

		it.each([["a bare --changed's snapshot", ["--changed"], 0]])(
			"records the merge-base on %s, and no base on the HEAD fallback (#3660, #3678)",
			async (_route, argv, failedAdds) => {
				const based = async (pushed: boolean) => {
					const { dir, r } = withOwnRange("deps");
					if (!pushed)
						gitIn(dir, "update-ref", "-d", "refs/remotes/origin/main");
					let adds = 0;
					const run = await runSeeing(dir, argv, {
						sessionId: "me",
						ledger: buildLedgerOf([]),
						commitLedger: buildCommitLedgerOf({ me: [r.mine] }),
						execFn: (file: string, args: string[], opts: { cwd: string }) => {
							if (
								args[0] === "worktree" &&
								args[1] === "add" &&
								adds++ < failedAdds
							)
								throw new Error("worktree add failed");
							return execFn(file, args, opts);
						},
					});
					expect(run.code).toBe(0);
					return { base: r.base, recorded: readLaunch(run.env).base };
				};
				const merged = await based(true);
				expect(merged.recorded).toBe(merged.base);
				expect((await based(false)).recorded).toBeNull();
			},
		);
	});
});
