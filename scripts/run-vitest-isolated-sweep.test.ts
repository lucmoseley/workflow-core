// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
	createIsolated,
	removeIsolated,
	sweepIsolated,
} from "./lib/isolated-worktree.js";
import { gitIn } from "./lib/repo-tree-testkit.ts";
import {
	buildLedgerOf,
	FULL_FLAG,
	fakeChild,
	fakeFs,
	ISOLATED_FLAG,
	isolatedDir,
	isolateEach,
	repoWithDeps,
	SHARED_FLAG,
	sink,
	worktreeOf,
} from "./lib/run-vitest-testkit.ts";
import { main } from "./run-vitest.js";

isolateEach();

describe("`--isolated`, which runs against a frozen tree (mantahostels#2169)", () => {
	describe("the leftover sweep", () => {
		it("removes a worktree whose process is gone and spares one still running", () => {
			const dir = repoWithDeps();
			const gone = isolatedDir(createIsolated(dir, { pid: 4250 }));
			const live = isolatedDir(createIsolated(dir, { pid: 4251 }));

			const removed = sweepIsolated(dir, {
				err: sink(),
				alive: (pid: number) => pid === 4251,
			});

			expect(removed).toEqual(["isolated-4250"]);
			expect(fs.existsSync(gone)).toBe(false);
			expect(fs.existsSync(live)).toBe(true);
			removeIsolated(dir, live, { err: sink() });
		});

		it("clears debris named for THIS process's own pid", () => {
			const dir = repoWithDeps();
			const own = isolatedDir(createIsolated(dir, { pid: process.pid }));

			const removed = sweepIsolated(dir, { err: sink() });

			expect(removed).toEqual([`isolated-${process.pid}`]);
			expect(fs.existsSync(own)).toBe(false);
		});

		it("drops the git record of a worktree whose directory is gone", () => {
			const dir = repoWithDeps();
			const made = isolatedDir(createIsolated(dir, { pid: 4253 }));
			fs.rmSync(made, { recursive: true, force: true });
			expect(gitIn(dir, "worktree", "list")).toContain("isolated-4253");

			sweepIsolated(dir, { err: sink() });

			expect(gitIn(dir, "worktree", "list")).not.toContain("isolated-4253");
		});
	});

	describe("the flag itself", () => {
		it("never reaches vitest", async () => {
			const dir = repoWithDeps();
			let args: string[] = [];
			await main([ISOLATED_FLAG], {
				root: dir,
				pid: 4252,
				ledger: buildLedgerOf([]),
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: (_bin: string, a: string[]) => {
					args = a;
					return fakeChild({ code: 0 });
				},
			});
			expect(args).not.toContain(ISOLATED_FLAG);
		});
	});

	describe("the frozen worktree and the --shared escape, through `main` (mantahostels#2278)", () => {
		it("--shared escapes the frozen worktree back to the shared tree", async () => {
			const dir = repoWithDeps();
			let cwd = "";
			await main([`${FULL_FLAG}=coverage`, SHARED_FLAG], {
				root: dir,
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: (_bin: string, _a: string[], opts: { cwd: string }) => {
					cwd = opts.cwd;
					return fakeChild({ code: 0 });
				},
			});
			expect(cwd).toBe(dir);
		});

		it("--shared wins even against an explicit --isolated, where the run executes", async () => {
			const dir = repoWithDeps();
			let cwd = "";
			await main([`${FULL_FLAG}=coverage`, ISOLATED_FLAG, SHARED_FLAG], {
				root: dir,
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: (_bin: string, _a: string[], opts: { cwd: string }) => {
					cwd = opts.cwd;
					return fakeChild({ code: 0 });
				},
			});
			expect(cwd).toBe(dir);
		});

		it("--isolated runs a narrowed run in the frozen worktree", async () => {
			const dir = repoWithDeps();
			let cwd = "";
			await main([ISOLATED_FLAG, "-t", "corpus"], {
				root: dir,
				pid: 4272,
				ledger: buildLedgerOf([]),
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: (_bin: string, _a: string[], opts: { cwd: string }) => {
					cwd = opts.cwd;
					return fakeChild({ code: 0 });
				},
			});
			expect(cwd).toBe(worktreeOf(dir, 4272));
		});
	});
});
