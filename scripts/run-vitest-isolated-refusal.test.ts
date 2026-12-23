// @vitest-environment node

import cp from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { REFUSAL_NAMED_MAX } from "./lib/dirty-tree.js";
import { attributeDirty } from "./lib/own-selection.js";
import { runInProcess } from "./lib/run-in-process.js";
import {
	buildLedgerOf,
	buildLiveLock,
	dirs,
	fakeChild,
	fakeFs,
	ISOLATED_FLAG,
	isolateEach,
	repoWithDeps,
	sink,
	worktreeOf,
} from "./lib/run-vitest-testkit.ts";
import { main } from "./run-vitest.js";

isolateEach();

const attributeShared = (
	dirty: string[],
	options: Omit<Parameters<typeof attributeDirty>[1], "ownTree">,
) => attributeDirty(dirty, { ownTree: false, ...options });

describe("`--isolated`, which runs against a frozen tree (mantahostels#2169)", () => {
	describe("the dirty-tree refusal", () => {
		it("names this session's own uncommitted files and runs nothing", async () => {
			const dir = repoWithDeps();
			fs.writeFileSync(path.join(dir, "kept.txt"), "one\n");
			cp.execFileSync("git", ["add", "kept.txt"], { cwd: dir });
			cp.execFileSync("git", ["commit", "-q", "-m", "kept"], { cwd: dir });
			fs.writeFileSync(path.join(dir, "kept.txt"), "two\n");

			let spawned = false;
			const err = sink();
			const code = await main(["--full=coverage"], {
				root: dir,
				pid: 4247,
				sessionId: "mine",
				ledger: buildLedgerOf(["kept.txt"]),
				out: sink(),
				err,
				fs: fakeFs(),
				spawnFn: () => {
					spawned = true;
					return fakeChild({ code: 0 });
				},
			});

			expect(code).toBe(1);
			expect(spawned).toBe(false);
			expect(err.text.join("")).toContain("kept.txt");
			expect(err.text.join("")).toContain("REFUSED");
			expect(fs.existsSync(worktreeOf(dir, 4247))).toBe(false);
		});

		it("only warns about dirt this session did not make, and runs", async () => {
			const dir = repoWithDeps();
			fs.writeFileSync(path.join(dir, "theirs.txt"), "one\n");
			cp.execFileSync("git", ["add", "theirs.txt"], { cwd: dir });
			cp.execFileSync("git", ["commit", "-q", "-m", "theirs"], { cwd: dir });
			fs.writeFileSync(path.join(dir, "theirs.txt"), "two\n");

			let spawned = false;
			const err = sink();
			const code = await main(["--full=coverage"], {
				root: dir,
				pid: 4248,
				sessionId: "mine",
				ledger: buildLedgerOf(["something-else.ts"]),
				out: sink(),
				err,
				fs: fakeFs(),
				spawnFn: () => {
					spawned = true;
					return fakeChild({ code: 0 });
				},
			});

			expect(code).toBe(0);
			expect(spawned).toBe(true);
			expect(err.text.join("")).toContain("not attributable");
		});

		it("refuses over a file this session CREATED and never committed, naming it", async () => {
			const dir = repoWithDeps();
			fs.writeFileSync(path.join(dir, "brand-new.test.ts"), "//\n");

			let spawned = false;
			const err = sink();
			const code = await main(["--full=coverage"], {
				root: dir,
				pid: 4263,
				sessionId: "mine",
				ledger: buildLedgerOf(["brand-new.test.ts"]),
				out: sink(),
				err,
				fs: fakeFs(),
				spawnFn: () => {
					spawned = true;
					return fakeChild({ code: 0 });
				},
			});

			expect(code).toBe(1);
			expect(spawned).toBe(false);
			expect(err.text.join("")).toContain("brand-new.test.ts");
		});

		it("still ignores untracked scratch this session never wrote", async () => {
			const dir = repoWithDeps();
			fs.writeFileSync(path.join(dir, "someone-elses-scratch.md"), "x\n");
			let spawned = false;
			const code = await main(["--full=coverage"], {
				root: dir,
				pid: 4264,
				sessionId: "mine",
				ledger: buildLedgerOf(["unrelated.ts"]),
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: () => {
					spawned = true;
					return fakeChild({ code: 0 });
				},
			});
			expect(code).toBe(0);
			expect(spawned).toBe(true);
		});

		it("refuses rather than guessing when git will not answer", async () => {
			const err = sink();
			let spawned = false;
			const code = await main(["--full=coverage"], {
				root: repoWithDeps(),
				pid: 4249,
				execFn: () => {
					throw new Error("no git here");
				},
				out: sink(),
				err,
				fs: fakeFs(),
				spawnFn: () => {
					spawned = true;
					return fakeChild({ code: 0 });
				},
			});
			expect(code).toBe(1);
			expect(spawned).toBe(false);
			expect(err.text.join("")).toContain("REFUSED");
		});
	});

	describe("attribution", () => {
		it("bills nothing to a session that cannot be named", () => {
			expect(
				attributeShared(["a", "b"], { ledger: buildLedgerOf(null) }),
			).toEqual({
				mine: [],
				theirs: ["a", "b"],
				quoted: [],
			});
		});

		it("bills every uncommitted path of a session's own worktree, the ledger aside (#3786)", () => {
			const own = {
				sessionId: "mine",
				ledger: buildLedgerOf([]),
				untracked: ["scratch.txt"],
				ownTree: true,
			};
			expect(attributeDirty(["bash-written.ts"], own)).toEqual({
				mine: ["bash-written.ts", "scratch.txt"],
				theirs: [],
				quoted: [],
			});
			expect(
				attributeDirty(["bash-written.ts"], { ...own, sessionId: null }).mine,
			).toEqual([]);
		});

		it("subtracts a path a live neighbour holds", () => {
			const lock = buildLiveLock("shared.ts");
			expect(
				attributeShared(["shared.ts", "solo.ts"], {
					sessionId: "mine",
					ledger: buildLedgerOf(["shared.ts", "solo.ts"], [lock]),
				}),
			).toEqual({ mine: ["solo.ts"], theirs: ["shared.ts"], quoted: [] });
		});

		it("subtracts no path a live neighbour holds in another tree (#4457)", () => {
			const lock = buildLiveLock("shared.ts", { tree: "/elsewhere" });
			expect(
				attributeShared(["shared.ts"], {
					sessionId: "mine",
					tree: "/here",
					ledger: buildLedgerOf(["shared.ts"], [lock]),
				}),
			).toEqual({ mine: ["shared.ts"], theirs: [], quoted: [] });
		});

		it("subtracts a path whose own hunks have all landed, and nothing where that read throws (#2539)", () => {
			const landed = {
				...buildLedgerOf(["landed.ts", "pending.ts"]),
				readLandedBy: () => new Set(["landed.ts"]),
			};
			expect(
				attributeShared(["landed.ts", "pending.ts", "never.ts"], {
					sessionId: "mine",
					ledger: landed,
				}),
			).toEqual({
				mine: ["pending.ts"],
				theirs: ["landed.ts", "never.ts"],
				quoted: [],
			});

			const unread = {
				...buildLedgerOf(["landed.ts"]),
				readLandedBy: () => {
					throw new Error("store unreadable");
				},
			};
			expect(
				attributeShared(["landed.ts"], { sessionId: "mine", ledger: unread })
					.mine,
			).toEqual(["landed.ts"]);
		});

		it("bills a credited Bash-route code write to `mine` (mantahostels#2778)", () => {
			const home = fs.realpathSync(
				fs.mkdtempSync(path.join(os.tmpdir(), "runvitest-credit-")),
			);
			dirs.push(home);
			const projectDir = path.join(home, "repo");
			fs.mkdirSync(projectDir, { recursive: true });
			const env = {
				...process.env,
				CLAUDE_PROJECT_DIR: projectDir,
				CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
			};
			const credited = runInProcess(
				path.join(__dirname, "guard-dispatch.js"),
				[],
				{
					cwd: projectDir,
					env,
					stdin: JSON.stringify({
						session_id: "bash-session",
						hook_event_name: "PreToolUse",
						tool_name: "Bash",
						tool_input: { command: "echo x > scripts/bash-written.ts" },
					}),
				},
			);
			expect(credited.status).toBe(0);
			expect(credited.stdout).toBe("");
			vi.stubEnv("CLAUDE_PROJECT_DIR", projectDir);
			vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(home, ".claude"));
			expect(
				attributeShared(["scripts/bash-written.ts", "scripts/never.ts"], {
					sessionId: "bash-session",
				}),
			).toEqual({
				mine: ["scripts/bash-written.ts"],
				theirs: ["scripts/never.ts"],
				quoted: [],
			});
		});

		describe("a staged rename (#1791)", () => {
			it("bills the source with a destination this session wrote", () => {
				expect(
					attributeShared(["new.ts", "old.ts", "gone.ts"], {
						sessionId: "mine",
						ledger: buildLedgerOf(["new.ts"]),
						renames: [{ path: "new.ts", source: "old.ts" }],
					}),
				).toEqual({
					mine: ["new.ts", "old.ts"],
					theirs: ["gone.ts"],
					quoted: [],
				});
			});

			it("bills the destination with a source this session's Bash deleted", () => {
				expect(
					attributeShared(["new.ts", "old.ts"], {
						sessionId: "mine",
						ledger: {
							...buildLedgerOf([]),
							readSelectsBy: () => [{ path: "old.ts", at: 2000 }],
						},
						renames: [{ path: "new.ts", source: "old.ts" }],
						committedAt: () => 1000,
					}),
				).toEqual({
					mine: ["new.ts", "old.ts"],
					theirs: [],
					quoted: ["old.ts"],
				});
			});

			it("leaves the source theirs where the destination is not this session's", () => {
				expect(
					attributeShared(["new.ts", "old.ts", "w.ts"], {
						sessionId: "mine",
						ledger: buildLedgerOf(["w.ts"]),
						renames: [{ path: "new.ts", source: "old.ts" }],
					}),
				).toEqual({ mine: ["w.ts"], theirs: ["new.ts", "old.ts"], quoted: [] });
			});
		});

		describe("a quoted path (#1220)", () => {
			const buildQuotes = (entries: { path: string; at: number }[]) => ({
				...buildLedgerOf([]),
				readSelectsBy: () => entries,
			});

			it("is mine where quoted after its last commit, and named as quoted", () => {
				expect(
					attributeShared(["q.ts", "other.ts"], {
						sessionId: "mine",
						ledger: buildQuotes([{ path: "q.ts", at: 2000 }]),
						committedAt: () => 1000,
					}),
				).toEqual({ mine: ["q.ts"], theirs: ["other.ts"], quoted: ["q.ts"] });
			});

			it("is theirs where quoted before its last commit", () => {
				expect(
					attributeShared(["q.ts"], {
						sessionId: "mine",
						ledger: buildQuotes([{ path: "q.ts", at: 500 }]),
						committedAt: () => 1000,
					}),
				).toEqual({ mine: [], theirs: ["q.ts"], quoted: [] });
			});

			it("counts for nothing without committedAt, the --isolated refusal's call", () => {
				expect(
					attributeShared(["q.ts"], {
						sessionId: "mine",
						ledger: buildQuotes([{ path: "q.ts", at: 2000 }]),
					}),
				).toEqual({ mine: [], theirs: ["q.ts"], quoted: [] });
			});

			it("is theirs where a live neighbour holds it", () => {
				const lock = buildLiveLock("q.ts");
				expect(
					attributeShared(["q.ts"], {
						sessionId: "mine",
						ledger: {
							...buildQuotes([{ path: "q.ts", at: 2000 }]),
							readLocks: () => [lock],
						},
						committedAt: () => 0,
					}),
				).toEqual({ mine: [], theirs: ["q.ts"], quoted: [] });
			});

			it("asks committedAt only of a dirty path the write ledger lacks", () => {
				const asked: string[] = [];
				attributeShared(["q.ts", "w.ts"], {
					sessionId: "mine",
					ledger: {
						...buildQuotes([
							{ path: "q.ts", at: 1 },
							{ path: "w.ts", at: 1 },
							{ path: "clean.ts", at: 1 },
						]),
						readWritesBy: () => ["w.ts"],
					},
					committedAt: (p: string) => {
						asked.push(p);
						return 0;
					},
				});
				expect(asked).toEqual(["q.ts"]);
			});
		});
	});

	describe("argv shapes that would defeat the freeze", () => {
		it("refuses a bare --changed, which selects nothing at HEAD", async () => {
			let spawned = false;
			const err = sink();
			const code = await main([ISOLATED_FLAG, "--changed"], {
				root: repoWithDeps(),
				pid: 4262,
				ledger: buildLedgerOf([]),
				out: sink(),
				err,
				fs: fakeFs(),
				spawnFn: () => {
					spawned = true;
					return fakeChild({ code: 0 });
				},
			});
			expect(code).toBe(1);
			expect(spawned).toBe(false);
			expect(err.text.join("")).toContain("REFUSED");
		});

		async function launched(argv: (dir: string) => string[]) {
			const dir = repoWithDeps();
			let spawned = false;
			const err = sink();
			const code = await main([ISOLATED_FLAG, ...argv(dir)], {
				root: dir,
				pid: 4263,
				ledger: buildLedgerOf([]),
				out: sink(),
				err,
				fs: fakeFs(),
				spawnFn: () => {
					spawned = true;
					return fakeChild({ code: 0 });
				},
			});
			return { code, spawned, said: err.text.join("") };
		}

		it("allows --changed with a ref, which still diffs", async () => {
			for (const argv of [["--changed", "HEAD"], ["--changed=HEAD"]]) {
				const run = await launched(() => argv);
				expect(run.said).not.toContain("REFUSED");
				expect(run.spawned).toBe(true);
			}
		});

		it("refuses an absolute path into the canonical checkout, naming it", async () => {
			let file = "";
			const run = await launched((dir) => {
				file = path.join(dir, "scripts/a.test.ts");
				return [file];
			});
			expect(run.code).toBe(1);
			expect(run.spawned).toBe(false);
			expect(run.said).toContain("REFUSED");
			expect(run.said).toContain(file);
		});

		it("leaves a relative path and an absolute one outside the repo alone", async () => {
			const run = await launched(() => [
				"scripts/a.test.ts",
				"/elsewhere/b.test.ts",
			]);
			expect(run.said).not.toContain("REFUSED");
			expect(run.spawned).toBe(true);
		});
	});

	describe("what the refusal says, by how many files it names", () => {
		async function isolatedRefusal(paths: string[]) {
			const dir = repoWithDeps();
			for (const p of paths) fs.writeFileSync(path.join(dir, p), "new\n");
			const err = sink();
			const code = await main(["--full=coverage"], {
				root: dir,
				pid: 4264,
				sessionId: "mine",
				ledger: buildLedgerOf(paths),
				out: sink(),
				err,
				fs: fakeFs(),
				spawnFn: () => fakeChild({ code: 0 }),
			});
			expect(code).toBe(1);
			return err.text.join("");
		}

		it("hands over `git status` rather than a truncated pathspec", async () => {
			const many = Array.from(
				{ length: REFUSAL_NAMED_MAX + 4 },
				(_, i) => `f${i}.ts`,
			);
			const text = await isolatedRefusal(many);
			expect(text).toContain("and 4 more");
			expect(text).not.toContain("git commit -m");
		});

		it("names every path at exactly the cap, and truncates one past it", async () => {
			const at = Array.from(
				{ length: REFUSAL_NAMED_MAX },
				(_, i) => `f${i}.ts`,
			);
			const full = await isolatedRefusal(at);
			expect(full).not.toContain("more");
			expect(full).toContain("git commit -m");
			expect(await isolatedRefusal([...at, "over.ts"])).toContain("and 1 more");
		});

		it("never offers `-uno` as the recovery, which hides its untracked half", async () => {
			const many = Array.from({ length: 14 }, (_, i) => `f${i}.ts`);
			const text = await isolatedRefusal(many);
			expect(text).toContain("git status --porcelain`");
			expect(text).not.toContain("--porcelain -uno");
		});

		it("prints the whole commit recipe for a set it can name, quoted", async () => {
			const text = await isolatedRefusal(["a.ts", "one two.ts"]);
			expect(text).toContain(
				`git commit -m "<why, in plain language>" -- a.ts 'one two.ts'`,
			);
		});
	});
});
