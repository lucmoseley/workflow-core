// @vitest-environment node

import type { ExecFileSyncOptions } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { gitIn, gitTrimmedIn } from "./lib/repo-tree-testkit.ts";
import {
	dirtyCheckout,
	execFn,
	HEAD_TEXT,
	runSeeing,
} from "./lib/run-vitest-snapshot-testkit.ts";
import {
	fakeChild,
	isolateEach,
	qdir,
	worktreeOf,
} from "./lib/run-vitest-testkit.ts";
import { readLaunch } from "./lib/suite-handoff.js";
import { endOfRunTreeIdentity } from "./lib/tree-drift.js";
import { probeQueuePlan } from "./run-vitest.js";

isolateEach();

describe("`--isolated`, which runs against a frozen tree (mantahostels#2169)", () => {
	describe("the default's base and the run's selection (mantahostels#3208)", () => {
		describe("with a session id, in a worktree built from a launch snapshot of the session's tree (#5717)", () => {
			it("carries every uncommitted file but one a live neighbour holds, which it reads at HEAD's version, naming it", async () => {
				const dir = dirtyCheckout();
				const { code, seen, out, err } = await runSeeing(dir, [], {
					pid: 5401,
					sessionId: "mine",
				});
				expect(code).toBe(0);
				expect(seen.cwd).toBe(worktreeOf(dir, 5401));
				expect(seen.status).toEqual([
					"brand-new.test.ts",
					"gone.txt",
					"mine.txt",
					"orphan.txt",
				]);
				expect(seen.read("mine.txt")).toBe("mine\n");
				expect(seen.read("gone.txt")).toBe(null);
				expect(seen.read("held.txt")).toBe(HEAD_TEXT);
				expect(seen.read("orphan.txt")).toBe("orphan\n");
				expect(out).toContain(
					"reading a launch snapshot of this tree that carries 4 uncommitted file(s)",
				);
				expect(err).toContain(
					"1 uncommitted file(s) another live session holds are read at HEAD's version, not theirs: held.txt\n",
				);
				expect(fs.readFileSync(path.join(dir, "held.txt"), "utf8")).toBe(
					"neighbour\n",
				);
			});

			it("carries staged, unstaged and untracked content, and leaves an ignored file out", async () => {
				const dir = dirtyCheckout({ linked: true });
				fs.writeFileSync(path.join(dir, "mine.txt"), "staged\n");
				gitIn(dir, "add", "mine.txt");
				fs.writeFileSync(path.join(dir, "orphan.txt"), "unstaged\n");
				fs.writeFileSync(path.join(dir, "loose.txt"), "untracked\n");
				fs.appendFileSync(
					path.join(
						gitTrimmedIn(dir, "rev-parse", "--git-common-dir"),
						"info",
						"exclude",
					),
					"ignored.txt\n",
				);
				fs.writeFileSync(path.join(dir, "ignored.txt"), "ignored\n");
				const seen: Record<string, string | null> = {};
				const { code } = await runSeeing(dir, [], {
					pid: 5421,
					sessionId: "mine",
					spawnFn: (_bin: string, _a: string[], opts: { cwd: string }) => {
						for (const f of [
							"mine.txt",
							"orphan.txt",
							"loose.txt",
							"ignored.txt",
						]) {
							const p = path.join(opts.cwd, f);
							seen[f] = fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
						}
						return fakeChild({ code: 0 });
					},
				});
				expect(code).toBe(0);
				expect(seen).toEqual({
					"mine.txt": "staged\n",
					"orphan.txt": "unstaged\n",
					"loose.txt": "untracked\n",
					"ignored.txt": null,
				});
			});

			it("reads its snapshot through a write to the live tree mid-run, so the tree it attests is the one it launched on", async () => {
				const dir = dirtyCheckout({ linked: true });
				const seen = { before: "", after: "", content: "", isolated: false };
				const { code } = await runSeeing(dir, [], {
					pid: 5422,
					sessionId: "mine",
					spawnFn: (
						_bin: string,
						_a: string[],
						opts: { cwd: string; env: Record<string, string> },
					) => {
						seen.isolated = readLaunch(opts.env).isolated;
						seen.before = endOfRunTreeIdentity(opts.cwd) ?? "";
						fs.writeFileSync(path.join(dir, "mine.txt"), "written mid-run\n");
						fs.writeFileSync(path.join(dir, "later.test.ts"), "//\n");
						seen.after = endOfRunTreeIdentity(opts.cwd) ?? "";
						seen.content = fs.readFileSync(
							path.join(opts.cwd, "mine.txt"),
							"utf8",
						);
						return fakeChild({ code: 0 });
					},
				});
				expect(code).toBe(0);
				expect(seen.before).not.toBe("");
				expect(seen.after).toBe(seen.before);
				expect(seen.content).toBe("mine\n");
				expect(seen.isolated).toBe(true);
			});

			it("hands vitest an absolute named path inside the tree as its path inside the snapshot", async () => {
				const dir = dirtyCheckout({ linked: true });
				const argv: string[][] = [];
				const outside = path.join(path.dirname(dir), "elsewhere.test.ts");
				await runSeeing(dir, [path.join(dir, "brand-new.test.ts"), outside], {
					pid: 5423,
					sessionId: "mine",
					spawnFn: (_bin: string, a: string[]) => {
						argv.push(a);
						return fakeChild({ code: 0 });
					},
				});
				expect(argv).toHaveLength(1);
				expect(argv[0]).toContain("brand-new.test.ts");
				expect(argv[0]).toContain(outside);
				expect(argv[0]).not.toContain(path.join(dir, "brand-new.test.ts"));
			});

			it("carries every dirty file of a linked worktree, Bash-route writes the ledger never saw included (#3786)", async () => {
				const wt = dirtyCheckout({ linked: true });
				const { code, seen, err } = await runSeeing(wt, [], {
					pid: 5402,
					sessionId: "mine",
				});
				expect(code).toBe(0);
				expect(seen.cwd).toBe(worktreeOf(wt, 5402));
				expect(seen.status).toEqual([
					"brand-new.test.ts",
					"gone.txt",
					"held.txt",
					"mine.txt",
					"orphan.txt",
				]);
				expect(seen.read("orphan.txt")).toBe("orphan\n");
				expect(seen.read("held.txt")).toBe("neighbour\n");
				expect(err).not.toContain("not attributable");
			});

			it("under --queue, pins HEAD and the snapshot at launch, so an edit or a commit during the wait is not read and does not re-check the selection (#7973)", async () => {
				const dir = dirtyCheckout({ linked: true });
				const launchHead = gitTrimmedIn(dir, "rev-parse", "HEAD");
				const emptied = vi.fn(() => null);
				const seen = { head: "", mine: "", orphan: "" };
				let closed = 2;
				const { code } = await runSeeing(
					dir,
					["--queue", "brand-new.test.ts"],
					{
						pid: 5425,
						sessionId: "mine",
						queueDir: qdir(),
						prober: { probe: probeQueuePlan, emptied },
						gate: () => closed-- > 0,
						sleepFn: () => {
							if (closed === 1) {
								fs.writeFileSync(path.join(dir, "orphan.txt"), "in the wait\n");
								gitIn(
									dir,
									"commit",
									"-q",
									"-m",
									"during the wait",
									"orphan.txt",
								);
								fs.writeFileSync(path.join(dir, "mine.txt"), "written\n");
							}
							return Promise.resolve();
						},
						spawnFn: (_bin: string, _a: string[], opts: { cwd: string }) => {
							seen.head = gitTrimmedIn(opts.cwd, "rev-parse", "HEAD");
							for (const f of ["mine", "orphan"] as const)
								seen[f] = fs.readFileSync(
									path.join(opts.cwd, `${f}.txt`),
									"utf8",
								);
							return fakeChild({ code: 0 });
						},
					},
				);
				expect(code).toBe(0);
				expect(seen).toEqual({
					head: launchHead,
					mine: "mine\n",
					orphan: "orphan\n",
				});
				expect(emptied).not.toHaveBeenCalled();
			});

			it("reads the working tree, saying so at launch, where git will not name HEAD (#7973)", async () => {
				const dir = dirtyCheckout({ linked: true });
				const { code, seen, err } = await runSeeing(dir, [], {
					pid: 5426,
					sessionId: "mine",
					execFn: (file: string, args: string[], opts: ExecFileSyncOptions) => {
						if (args.join(" ") === "rev-parse --verify --quiet HEAD")
							throw new Error("git timed out");
						return execFn(file, args, opts);
					},
				});
				expect(code).toBe(0);
				expect(seen.cwd).toBe(dir);
				expect(err).toContain(
					"touched tests: git would not name HEAD — reading the working tree instead.\n",
				);
			});
		});
	});
});
