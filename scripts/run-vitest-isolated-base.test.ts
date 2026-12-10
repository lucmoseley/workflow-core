// @vitest-environment node

import cp, { type ExecFileSyncOptions } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readDefaultChangedBase } from "./lib/changed-selection.js";
import { keptSpawn } from "./lib/kept-spawn.js";
import { gitIn, gitTrimmedIn } from "./lib/repo-tree-testkit.ts";
import {
	dirtyCheckout,
	ledger,
	runSeeing,
} from "./lib/run-vitest-snapshot-testkit.ts";
import {
	buildLedgerOf,
	execAnswering,
	fakeChild,
	fakeExec,
	fakeFs,
	ISOLATED_FLAG,
	isolateEach,
	qdir,
	repo,
	repoWithDeps,
	SHARED_FLAG,
	sink,
	worktreeOf,
} from "./lib/run-vitest-testkit.ts";
import { main } from "./run-vitest.js";

isolateEach();

describe("`--isolated`, which runs against a frozen tree (mantahostels#2169)", () => {
	describe("the default's base and the run's selection (mantahostels#3208)", () => {
		describe("`readDefaultChangedBase`", () => {
			it("falls back to HEAD where origin/main does not exist", () => {
				expect(
					readDefaultChangedBase(repo(), fakeExec({ hasOrigin: false })),
				).toBe("HEAD");
			});

			it("resolves the merge-base where origin/main exists", () => {
				expect(
					readDefaultChangedBase(
						repo(),
						fakeExec({ hasOrigin: true, mergeBase: "abc123" }),
					),
				).toBe("abc123");
			});

			it("takes the merge-base with origin/main, never origin/landing (#4458)", () => {
				const read: string[][] = [];
				const execFn = (_file: string, args: string[]) => {
					read.push(args);
					return args[0] === "merge-base" ? "main-base\n" : "tip\n";
				};
				expect(readDefaultChangedBase(repo(), execFn)).toBe("main-base");
				expect(read).toEqual([
					["rev-parse", "--verify", "--quiet", "origin/main"],
					["merge-base", "HEAD", "origin/main"],
				]);
			});

			it("falls back to HEAD where the merge-base itself cannot be resolved", () => {
				const execFn = (
					file: string,
					args: string[],
					opts: ExecFileSyncOptions,
				) => {
					if (args[0] === "rev-parse" && args.includes("origin/main"))
						return "origin-sha\n";
					if (args[0] === "merge-base") throw new Error("no common ancestor");
					return cp.execFileSync(file, args, opts);
				};
				expect(readDefaultChangedBase(repo(), execFn)).toBe("HEAD");
			});
		});

		describe("a failed narrowing is refused, never widened (#2698)", () => {
			const listThrowing = (error: Error) =>
				execAnswering({
					"origin/main": () => {
						throw new Error("unknown revision or path");
					},
					diff: () => "a.test.ts\n",
					list: () => {
						throw error;
					},
				});
			const timeout = Object.assign(new Error("spawnSync vitest ETIMEDOUT"), {
				code: "ETIMEDOUT",
			});
			const failures = [
				[
					"a failing diff",
					() => fakeExec({ failDiff: true }),
					"git diff failed",
				],
				[
					"a failing `vitest list`",
					() => fakeExec({ diff: ["a.test.ts"], failList: true }),
					"vitest list failed",
				],
				[
					"a `vitest list` timeout",
					() => listThrowing(timeout),
					"vitest list timed out after 120 s",
				],
				[
					"a thrown exception",
					() =>
						listThrowing(new TypeError("cannot read properties of undefined")),
					"cannot read properties of undefined",
				],
			] as const;
			const routes = [
				["shared", [SHARED_FLAG, "--changed"]],
				["isolated", [ISOLATED_FLAG, "--changed", "HEAD"]],
				["the queue", ["--queue", SHARED_FLAG, "--changed"]],
			] as const;

			const cases = [
				...failures.map((f) => [routes[0], f] as const),
				...routes.slice(1).map((r) => [r, failures[0]] as const),
			];
			for (const [[route, argv], [failure, exec, cause]] of cases)
				it(`refuses ${failure} on the ${route} route: its cause and the --full= line, nothing spawned, exit 1`, async () => {
					const dir = repoWithDeps();
					const queueDir = qdir();
					const out = sink();
					const err = sink();
					let spawned = 0;
					const code = await main([...argv], {
						root: dir,
						pid: 6101,
						ledger: buildLedgerOf([]),
						execFn: exec(),
						loadEdges: () => ({}),
						renderEdges: () => ({}),
						out,
						err,
						fs: fakeFs(),
						queueDir,
						queueLog: path.join(queueDir, "exits.jsonl"),
						spawnFn: () => {
							spawned += 1;
							return fakeChild({ code: 0 });
						},
					});
					expect(code).toBe(1);
					expect(spawned).toBe(0);
					const said = err.text.join("");
					expect(said).toContain("NARROWING FAILED, SO NOTHING RAN");
					expect(said).toContain(cause);
					expect(said).toMatch(/node \S*run-vitest\.js --full=<cause>/);
					expect(out.text.join("")).not.toContain("ESCALATED");
					expect(
						fs
							.readdirSync(queueDir)
							.filter((f) => f.startsWith("wfc-suite-queue-")),
					).toEqual([]);
				});

			it("refuses on the queue's re-check, ending the wait and leaving the queue", async () => {
				const queueDir = qdir();
				let tip = 0;
				let lists = 0;
				const execFn = execAnswering({
					"origin/main": () => {
						throw new Error("unknown revision or path");
					},
					"rev-parse": () => `tip-${tip++}\n`,
					diff: () => "docs/x.md\n",
					list: () => {
						lists += 1;
						if (lists > 1) throw new Error("vitest list failed");
						return "a.test.ts\n";
					},
				});
				const err = sink();
				let spawned = 0;
				const code = await main(["--queue", SHARED_FLAG, "--changed"], {
					root: repo(),
					execFn,
					loadEdges: () => ({}),
					renderEdges: () => ({}),
					out: sink(),
					err,
					fs: fakeFs(),
					queueDir,
					queueLog: path.join(queueDir, "exits.jsonl"),
					gate: () => ({ limb: "count" }),
					sleepFn: () => Promise.resolve(),
					spawnFn: () => {
						spawned += 1;
						return fakeChild({ code: 0 });
					},
				});
				expect(code).toBe(1);
				expect(spawned).toBe(0);
				expect(lists).toBeGreaterThan(1);
				expect(err.text.join("")).toContain("vitest list failed");
				expect(err.text.join("")).toContain("--full=<cause>");
				expect(
					fs
						.readdirSync(queueDir)
						.filter((f) => f.startsWith("wfc-suite-queue-")),
				).toEqual([]);
			});

			it("refuses an explicit --changed <ref> whose expansion fails, the same way", async () => {
				const err = sink();
				let spawned = 0;
				const code = await main(["--changed", "HEAD", SHARED_FLAG], {
					root: repo(),
					execFn: fakeExec({ failDiff: true }),
					loadEdges: () => ({}),
					renderEdges: () => ({}),
					out: sink(),
					err,
					spawnFn: () => {
						spawned += 1;
						return fakeChild({ code: 0 });
					},
				});
				expect(code).toBe(1);
				expect(spawned).toBe(0);
				expect(err.text.join("")).toContain(
					"--changed could not be expanded: git diff failed",
				);
				expect(err.text.join("")).toContain("--full=<cause>");
			});
		});

		describe("with a session id, in a worktree built from a launch snapshot of the session's tree (#5717)", () => {
			it("tears its worktree down when the wrapper is SIGTERMed mid-run", async () => {
				const wt = dirtyCheckout({ linked: true });
				const ready = path.join(path.dirname(wt), "spawned");
				const wrapper = keptSpawn("signal").spawn(
					process.execPath,
					[
						"-e",
						`require(${JSON.stringify(path.resolve("scripts/run-vitest.js"))}).main(
							["brand-new.test.ts"],
							{
								root: ${JSON.stringify(wt)},
								pid: 5424,
								sessionId: "mine",
								ledger: { readWritesBy: () => [], readLocks: () => [], subjectPath: (p) => p },
								loadEdges: () => ({}),
								renderEdges: () => ({}),
								stall: 0,
								out: { write: () => true },
								err: { write: () => true },
								spawnFn: (_bin, _a, opts) => {
									require("node:fs").writeFileSync(${JSON.stringify(ready)}, "");
									return require("node:child_process").spawn("sleep", ["30"], { ...opts, stdio: ["ignore", "pipe", "pipe"] });
								},
							},
						);`,
					],
					{ stdio: "ignore" },
				);
				// guess: far past one node start on a loaded machine, #7389
				await vi.waitFor(() => expect(fs.existsSync(ready)).toBe(true), {
					timeout: 10_000,
					interval: 50,
				});
				expect(fs.existsSync(worktreeOf(wt, 5424))).toBe(true);
				await new Promise<void>((resolve) => {
					wrapper.on("close", () => resolve());
					wrapper.kill("SIGTERM");
				});
				expect(fs.existsSync(worktreeOf(wt, 5424))).toBe(false);
			});

			it("falls back to the shared tree, saying so, where the worktree cannot be built", async () => {
				const dir = dirtyCheckout();
				const { seen, err } = await runSeeing(dir, [], {
					pid: 5409,
					sessionId: "mine",
					worktreeFs: {
						...fs,
						symlinkSync: () => {
							throw new Error("EPERM");
						},
					},
				});
				expect(seen.cwd).toBe(dir);
				expect(err).toContain("reading the working tree instead");
				expect(fs.existsSync(worktreeOf(dir, 5409))).toBe(false);
			});

			it("falls back to the shared tree, saying so, where the snapshot cannot be written", async () => {
				const dir = dirtyCheckout({ linked: true });
				const blob = gitTrimmedIn(dir, "rev-parse", "HEAD:mine.txt");
				cp.execFileSync("git", ["update-index", "--index-info"], {
					cwd: dir,
					input: `0 ${"0".repeat(40)}\tmine.txt\n100644 ${blob} 1\tmine.txt\n100644 ${blob} 2\tmine.txt\n`,
				});
				const { seen, err } = await runSeeing(dir, [], {
					pid: 5410,
					sessionId: "mine",
				});
				expect(seen.cwd).toBe(dir);
				expect(err).toContain(
					"touched tests: could not write the launch snapshot",
				);
				expect(err).toContain("reading the working tree instead");
				expect(fs.existsSync(worktreeOf(dir, 5410))).toBe(false);
			});

			it("links no shared artefact the checkout lacks, so a walk over its tree does not throw (#822)", async () => {
				const dir = dirtyCheckout();
				fs.rmSync(path.join(dir, "node_modules"), { recursive: true });
				const config = ".claude/workflow-core.json";
				fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
				fs.writeFileSync(
					path.join(dir, config),
					JSON.stringify({ worktreeLinks: [".env"] }),
				);
				gitIn(dir, "add", "-f", config);
				gitIn(dir, "commit", "-qm", "links", "--", config);
				fs.writeFileSync(path.join(dir, ".env"), "canonical\n");
				fs.appendFileSync(path.join(dir, ".git", "info", "exclude"), ".env\n");
				const seen = { deps: true, declared: false, walk: "" };
				const { code } = await runSeeing(dir, [], {
					pid: 5412,
					sessionId: "mine",
					spawnFn: (_bin: string, _a: string[], opts: { cwd: string }) => {
						seen.deps =
							fs.lstatSync(path.join(opts.cwd, "node_modules"), {
								throwIfNoEntry: false,
							}) !== undefined;
						seen.declared =
							fs
								.lstatSync(path.join(opts.cwd, ".env"), {
									throwIfNoEntry: false,
								})
								?.isSymbolicLink() === true;
						try {
							for (const entry of fs.readdirSync(opts.cwd, {
								recursive: true,
							}))
								fs.statSync(path.join(opts.cwd, String(entry)));
						} catch (error) {
							seen.walk = String(error);
						}
						return fakeChild({ code: 0 });
					},
				});
				expect(code).toBe(0);
				expect(seen.deps).toBe(false);
				expect(seen.declared).toBe(true);
				expect(seen.walk).toBe("");
			});

			describe("a file an inline python/node program quoted (#1220)", () => {
				const buildQuoting = (dir: string, at: number) => ({
					...ledger(dir),
					readSelectsBy: () => [{ path: "orphan.txt", at }],
				});

				it("never lets a quote make --isolated refuse", async () => {
					const dir = dirtyCheckout();
					const { err } = await runSeeing(dir, ["--isolated", "x.test.ts"], {
						pid: 5420,
						sessionId: "mine",
						ledger: buildQuoting(dir, Date.now() + 60_000),
					});
					expect(err).toContain("REFUSED");
					expect(err).not.toContain("orphan.txt");
				});
			});
		});
	});
});
