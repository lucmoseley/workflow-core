// @vitest-environment node

import type { ExecFileSyncOptions } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createIsolated } from "./lib/isolated-worktree.js";
import { present } from "./lib/present-testkit.ts";
import { gitIn } from "./lib/repo-tree-testkit.ts";
import {
	dirtyCheckout,
	execFn,
	HEAD_TEXT,
	ledger,
	runSeeing,
} from "./lib/run-vitest-snapshot-testkit.ts";
import {
	buildLedgerOf,
	buildLiveLock,
	FULL_FLAG,
	fakeChild,
	fakeFs,
	isolateEach,
	sink,
	worktreeOf,
} from "./lib/run-vitest-testkit.ts";
import { TIMINGS_ENV } from "./lib/test-file-timings.js";
import { main } from "./run-vitest.js";

isolateEach();

describe("`--isolated`, which runs against a frozen tree (mantahostels#2169)", () => {
	describe("the default's base and the run's selection (mantahostels#3208)", () => {
		describe("with a session id, in a worktree built from a launch snapshot of the session's tree (#5717)", () => {
			it("refuses a full run over a linked worktree's Bash-route writes, naming them (#3786)", async () => {
				const { code, seen, err } = await runSeeing(
					dirtyCheckout({ linked: true }),
					["--full=coverage"],
					{ pid: 5404, sessionId: "mine" },
				);
				expect(code).toBe(1);
				expect(seen.cwd).toBe("");
				expect(err).toContain("--isolated REFUSED: 5 file(s)");
				expect(err).toContain("  orphan.txt\n");
			});

			it("refuses a failed narrowing on the snapshot route, spawning nothing and leaving no worktree (#2698)", async () => {
				const dir = dirtyCheckout();
				const { code, seen, err } = await runSeeing(dir, ["--changed"], {
					pid: 5402,
					sessionId: "mine",
					execFn: (file: string, args: string[], opts: ExecFileSyncOptions) => {
						if (args[0] === "list") throw new Error("vitest list failed");
						return execFn(file, args, opts);
					},
				});
				expect(code).toBe(1);
				expect(seen.cwd).toBe("");
				expect(err).toContain("NARROWING FAILED, SO NOTHING RAN");
				expect(err).toContain("vitest list failed");
				expect(err).toContain("--full=<cause>");
				expect(fs.existsSync(worktreeOf(dir, 5402))).toBe(false);
			});

			it("names the session's new test file in the run-cost report", async () => {
				vi.stubEnv("CI", "");
				const dir = dirtyCheckout();
				const out = sink();
				const code = await main([], {
					root: dir,
					pid: 5410,
					sessionId: "mine",
					ledger: ledger(dir),
					execFn,
					loadEdges: () => ({}),
					renderEdges: () => ({}),
					out,
					err: sink(),
					fs: fakeFs(),
					spawnFn: (
						_bin: string,
						_a: string[],
						opts: { cwd: string; env: Record<string, string> },
					) => {
						fs.writeFileSync(
							opts.env[TIMINGS_ENV],
							JSON.stringify({
								seconds: { [path.join(opts.cwd, "brand-new.test.ts")]: 12 },
								notRun: {},
							}),
						);
						return fakeChild({ code: 0 });
					},
				});
				expect(code).toBe(0);
				expect(out.text.join("")).toMatch(
					/RUN COST: brand-new\.test\.ts took 12\.0 s.*new since/,
				);
			});

			it("carries a file the session renamed with git mv and then edited, or deleted with rm, and reads a deletion a neighbour holds at HEAD (#1791)", async () => {
				const dir = dirtyCheckout();
				const added = ["old.test.ts", "rm-gone.txt", "theirs-gone.txt"];
				for (const f of added) fs.writeFileSync(path.join(dir, f), HEAD_TEXT);
				gitIn(dir, "add", ...added);
				gitIn(dir, "commit", "-q", "-m", "three more");
				gitIn(dir, "mv", "old.test.ts", "new.test.ts");
				fs.writeFileSync(path.join(dir, "new.test.ts"), "edited\n");
				fs.rmSync(path.join(dir, "rm-gone.txt"));
				fs.rmSync(path.join(dir, "theirs-gone.txt"));
				const existed: Record<string, boolean> = {};
				const code = await main([], {
					root: dir,
					pid: 5409,
					sessionId: "mine",
					ledger: buildLedgerOf(
						["new.test.ts"],
						[
							buildLiveLock("theirs-gone.txt", {
								sessionId: "neighbour",
								tree: dir,
							}),
						],
					),
					execFn,
					loadEdges: () => ({}),
					renderEdges: () => ({}),
					out: sink(),
					err: sink(),
					fs: fakeFs(),
					spawnFn: (_bin: string, _a: string[], opts: { cwd: string }) => {
						for (const f of ["new.test.ts", ...added])
							existed[f] = fs.existsSync(path.join(opts.cwd, f));
						return fakeChild({ code: 0 });
					},
				});
				expect(code).toBe(0);
				expect(existed).toEqual({
					"old.test.ts": false,
					"new.test.ts": true,
					"rm-gone.txt": false,
					"theirs-gone.txt": true,
				});
			});

			it("records its launch snapshot, a new file included and a neighbour's held file left at HEAD, as the tree it read", async () => {
				const dir = dirtyCheckout();
				const { seen } = await runSeeing(dir, [], {
					pid: 5402,
					sessionId: "mine",
				});
				expect(seen.tree).not.toBe(null);
				const differs = gitIn(
					dir,
					"diff-tree",
					"-r",
					"--name-only",
					"HEAD^{tree}",
					present(seen.tree),
				)
					.split("\n")
					.filter(Boolean);
				expect(differs).toEqual([
					"brand-new.test.ts",
					"gone.txt",
					"mine.txt",
					"orphan.txt",
				]);
				expect(gitIn(dir, "cat-file", "-p", `${seen.tree}:mine.txt`)).toBe(
					"mine\n",
				);
			});

			it("still refuses a full isolated run over the session's own uncommitted files, naming the one it modified", async () => {
				const dir = dirtyCheckout();
				const { code, seen, err } = await runSeeing(
					dir,
					[`${FULL_FLAG}=coverage`],
					{ pid: 5406, sessionId: "mine" },
				);
				expect(code).toBe(1);
				expect(seen.cwd).toBe("");
				expect(err).toContain("REFUSED");
				expect(err).toContain("mine.txt");
			});

			it("tears its worktree down on green and red, and sweeps a dead run's leftover", async () => {
				for (const code of [0, 1]) {
					const dir = dirtyCheckout();
					const leftover = createIsolated(dir, { pid: 5407 });
					expect(leftover.error).toBe(null);
					const exit = await main([], {
						root: dir,
						pid: 5408,
						sessionId: "mine",
						ledger: ledger(dir),
						alive: () => false,
						execFn,
						loadEdges: () => ({}),
						renderEdges: () => ({}),
						out: sink(),
						err: sink(),
						fs: fakeFs(),
						spawnFn: () => fakeChild({ code }),
					});
					expect(exit).toBe(code);
					expect(fs.existsSync(worktreeOf(dir, 5407))).toBe(false);
					expect(fs.existsSync(worktreeOf(dir, 5408))).toBe(false);
					const listed = gitIn(dir, "worktree", "list");
					expect(listed).not.toContain(worktreeOf(dir, 5407));
					expect(listed).not.toContain(worktreeOf(dir, 5408));
				}
			});
		});
	});
});
