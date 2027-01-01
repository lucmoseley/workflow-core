// @vitest-environment node

import cp from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { repoRoot } from "./lib/git.js";
import {
	createIsolated,
	removeIsolated,
	unlinkArtefacts,
} from "./lib/isolated-worktree.js";
import { present } from "./lib/present-testkit.ts";
import { gitIn, gitTrimmedIn } from "./lib/repo-tree-testkit.ts";
import {
	buildLedgerOf,
	fakeChild,
	fakeFs,
	isolatedDir,
	isolateEach,
	repoWithDeps,
	sink,
	worktreeOf,
} from "./lib/run-vitest-testkit.ts";
import { markerFrom } from "./lib/test-pass-marker.js";
import { drift, readTreeSnapshot } from "./lib/tree-drift.js";
import { main } from "./run-vitest.js";

isolateEach();

describe("`--isolated`, which runs against a frozen tree (mantahostels#2169)", () => {
	describe("the worktree it runs in", () => {
		it("is detached at HEAD, spawns vitest there, and has every shared artefact linked in", async () => {
			const dir = repoWithDeps();
			const seen: { cwd?: string; existed?: boolean } = {};
			const out = sink();
			const err = sink();
			const code = await main(["--full=coverage"], {
				root: dir,
				pid: 4242,
				ledger: buildLedgerOf([]),
				out,
				err,
				fs: fakeFs(),
				spawnFn: (_bin: string, _args: string[], opts: { cwd: string }) => {
					seen.cwd = opts.cwd;
					seen.existed = fs.existsSync(
						path.join(opts.cwd, "node_modules", ".bin", "vitest"),
					);
					return fakeChild({ code: 0 });
				},
			});

			expect(code).toBe(0);
			expect(seen.cwd).toBe(worktreeOf(dir, 4242));
			expect(seen.existed).toBe(true);
			const head = cp
				.execFileSync("git", ["rev-parse", "HEAD"], {
					cwd: dir,
					encoding: "utf8",
				})
				.trim();
			expect(out.text.join("")).toContain(head);
		});

		it("is removed on the red path as well as the green", async () => {
			for (const code of [0, 1]) {
				const dir = repoWithDeps();
				const exit = await main(["--full=coverage"], {
					root: dir,
					pid: 4243,
					ledger: buildLedgerOf([]),
					out: sink(),
					err: sink(),
					fs: fakeFs(),
					spawnFn: () => fakeChild({ code }),
				});
				expect(exit).toBe(code);
				expect(fs.existsSync(worktreeOf(dir, 4243))).toBe(false);
				const list = cp.execFileSync("git", ["worktree", "list"], {
					cwd: dir,
					encoding: "utf8",
				});
				expect(list).not.toContain("isolated-4243");
			}
		});

		it("leaves the canonical checkout's node_modules intact", () => {
			const dir = repoWithDeps();
			const made = isolatedDir(createIsolated(dir, { pid: 4244 }));
			removeIsolated(dir, made, { err: sink() });
			expect(
				fs.existsSync(path.join(dir, "node_modules", ".bin", "vitest")),
			).toBe(true);
			expect(fs.existsSync(made)).toBe(false);
		});

		it("checks a snapshot out into its own index, not the one a git hook exports (#5889)", () => {
			const dir = repoWithDeps();
			fs.writeFileSync(path.join(dir, "stray"), "untracked\n");
			const tree = gitTrimmedIn(dir, "write-tree");
			gitIn(dir, "add", "stray");
			const snapshot = gitTrimmedIn(dir, "write-tree");
			gitIn(dir, "rm", "-q", "--cached", "stray");
			vi.stubEnv("GIT_INDEX_FILE", path.join(dir, ".git", "index"));
			const made = createIsolated(dir, { pid: 4271, tree: snapshot });
			vi.stubEnv("GIT_INDEX_FILE", undefined);
			expect(made.error).toBe(null);
			if (made.dir === null) return;
			removeIsolated(dir, made.dir, { err: sink() });
			expect(gitTrimmedIn(dir, "write-tree")).toBe(tree);
		});

		it("adds a HEAD worktree without checking it out into the index a git hook exports (#5934)", () => {
			const dir = repoWithDeps();
			fs.writeFileSync(path.join(dir, "stray"), "staged\n");
			gitIn(dir, "add", "stray");
			const staged = gitTrimmedIn(dir, "write-tree");
			vi.stubEnv("GIT_INDEX_FILE", path.join(dir, ".git", "index"));
			const made = createIsolated(dir, { pid: 4272 });
			vi.stubEnv("GIT_INDEX_FILE", undefined);
			expect(made.error).toBe(null);
			if (made.dir === null) return;
			removeIsolated(dir, made.dir, { err: sink() });
			expect(gitTrimmedIn(dir, "write-tree")).toBe(staged);
		});

		function declaring(dir: string, links: string[], onDisk: string[]) {
			fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
			fs.writeFileSync(
				path.join(dir, ".claude/workflow-core.json"),
				JSON.stringify({ worktreeLinks: links }),
			);
			gitIn(dir, "add", "-f", ".claude/workflow-core.json");
			gitIn(dir, "commit", "-qm", "links");
			for (const rel of onDisk) {
				fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
				fs.writeFileSync(path.join(dir, rel), "canonical\n");
			}
		}

		it("links a declared path the checkout has, makes nothing for one it lacks, and keeps the worktree's own copy of one HEAD tracks (#1767)", () => {
			const dir = repoWithDeps();
			fs.writeFileSync(path.join(dir, "tracked.txt"), "committed\n");
			gitIn(dir, "add", "tracked.txt");
			declaring(dir, [".env", "absent/x", "tracked.txt"], [".env"]);
			fs.writeFileSync(path.join(dir, "tracked.txt"), "unsaved\n");
			const made = createIsolated(dir, { pid: 4266 });
			expect(made.error).toBe(null);
			if (made.dir === null) return;
			expect(fs.lstatSync(path.join(made.dir, ".env")).isSymbolicLink()).toBe(
				true,
			);
			expect(fs.existsSync(path.join(made.dir, "absent"))).toBe(false);
			expect(fs.readFileSync(path.join(made.dir, "tracked.txt"), "utf8")).toBe(
				"committed\n",
			);
			removeIsolated(dir, made.dir, { err: sink() });
			expect(fs.readFileSync(path.join(dir, ".env"), "utf8")).toBe(
				"canonical\n",
			);
			expect(fs.existsSync(made.dir)).toBe(false);
		});

		it("links and unlinks a declared directory written with a trailing slash as the #1767 case links one written without (#5769)", () => {
			const dir = repoWithDeps();
			declaring(dir, ["./.cache/shared/"], [".cache/shared/x"]);
			const made = createIsolated(dir, { pid: 4269 });
			expect(made.error).toBe(null);
			if (made.dir === null) return;
			const link = path.join(made.dir, ".cache/shared");
			expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
			unlinkArtefacts(made.dir);
			expect(fs.existsSync(link)).toBe(false);
			removeIsolated(dir, made.dir, { err: sink() });
			expect(fs.readFileSync(path.join(dir, ".cache/shared/x"), "utf8")).toBe(
				"canonical\n",
			);
			expect(fs.existsSync(made.dir)).toBe(false);
		});

		it.each([["node_modules"], ["node_modules/"]])(
			"makes the worktree where %s is declared, linking the shared artefact once (#5769)",
			(entry) => {
				const dir = repoWithDeps();
				declaring(dir, [entry], []);
				const made = createIsolated(dir, { pid: 4270, err: sink() });
				expect(made.error).toBe(null);
				if (made.dir === null) return;
				expect(
					fs.lstatSync(path.join(made.dir, "node_modules")).isSymbolicLink(),
				).toBe(true);
				removeIsolated(dir, made.dir, { err: sink() });
			},
		);

		it("unlinks no declared path that resolves through another link, so the canonical link it names survives teardown (#1767)", () => {
			const dir = repoWithDeps();
			declaring(dir, ["venv"], ["venv/bin/python3.12"]);
			const python = path.join(dir, "venv/bin/python");
			fs.symlinkSync("python3.12", python);
			const made = createIsolated(dir, { pid: 4267 });
			expect(made.error).toBe(null);
			if (made.dir === null) return;
			fs.writeFileSync(
				path.join(made.dir, ".claude/workflow-core.json"),
				JSON.stringify({ worktreeLinks: ["venv/bin/python", "venv"] }),
			);
			removeIsolated(dir, made.dir, { err: sink() });
			expect(fs.lstatSync(python).isSymbolicLink()).toBe(true);
			expect(fs.existsSync(made.dir)).toBe(false);
		});

		it("leaves a real shared directory HEAD tracks a path under as checked out (#8742)", () => {
			const dir = repoWithDeps();
			fs.writeFileSync(path.join(dir, "node_modules", "pinned.js"), "\n");
			gitIn(dir, "add", "-f", "node_modules/pinned.js");
			gitIn(dir, "commit", "-qm", "pinned");
			const made = isolatedDir(createIsolated(dir, { pid: 4268 }));
			const modules = path.join(made, "node_modules");
			expect(fs.lstatSync(modules).isDirectory()).toBe(true);
			expect(fs.readdirSync(modules)).toEqual(["pinned.js"]);
			removeIsolated(dir, made, { err: sink() });
		});
	});

	describe("the certificate it records", () => {
		it("is rooted at the canonical checkout, not the worktree", () => {
			const dir = repoWithDeps();
			const made = isolatedDir(createIsolated(dir, { pid: 4245 }));
			expect(repoRoot(made)).toBe(dir);
			expect(repoRoot(made)).not.toBe(made);
			removeIsolated(dir, made, { err: sink() });
		});

		it("reads headMovedDuringRun false while a neighbour commits", () => {
			const dir = repoWithDeps();
			const made = isolatedDir(createIsolated(dir, { pid: 4246 }));

			const before = readTreeSnapshot(made);
			const beforeShared = readTreeSnapshot(dir);
			gitIn(dir, "commit", "-q", "--allow-empty", "-m", "a neighbour's commit");

			const isolated = markerFrom(
				before,
				present(readTreeSnapshot(made)),
				drift(before, readTreeSnapshot(made)),
			);
			const shared = markerFrom(
				beforeShared,
				present(readTreeSnapshot(dir)),
				drift(beforeShared, readTreeSnapshot(dir)),
			);

			expect(isolated.headMovedDuringRun).toBe(false);
			expect(shared.headMovedDuringRun).toBe(true);
			expect(isolated.sha).not.toBe(shared.sha);
			removeIsolated(dir, made, { err: sink() });
		});

		it("hands the child the worktree's own globalSetup, not the canonical one", async () => {
			const dir = repoWithDeps();
			fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
			fs.writeFileSync(path.join(dir, "scripts", "vitest-tree-watch.ts"), "");
			gitIn(dir, "add", "scripts/vitest-tree-watch.ts");
			gitIn(dir, "commit", "-q", "-m", "watch");

			const seen: { cwd?: string; bin?: string } = {};
			await main(["--full=coverage"], {
				root: dir,
				pid: 4260,
				ledger: buildLedgerOf([]),
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: (bin: string, _a: string[], opts: { cwd: string }) => {
					seen.cwd = opts.cwd;
					seen.bin = bin;
					const watch = path.join(opts.cwd, "scripts", "vitest-tree-watch.ts");
					expect(fs.existsSync(watch)).toBe(true);
					expect(path.resolve(path.dirname(watch), "..")).toBe(opts.cwd);
					return fakeChild({ code: 0 });
				},
			});

			expect(seen.cwd).toBe(worktreeOf(dir, 4260));
			expect(seen.bin).toBe(
				path.join(worktreeOf(dir, 4260), "node_modules", ".bin", "vitest"),
			);
		});

		it("names the sha it is frozen at, not the tip a neighbour just moved", async () => {
			const dir = repoWithDeps();
			const out = sink();
			const frozen = gitTrimmedIn(dir, "rev-parse", "HEAD");
			const realExec = cp.execFileSync;
			await main(["--full=coverage"], {
				root: dir,
				pid: 4261,
				ledger: buildLedgerOf([]),
				out,
				err: sink(),
				fs: fakeFs(),
				execFn: (file: string, args: string[], opts: object) => {
					const result = realExec(file, args, opts);
					if (args[0] === "worktree" && args[1] === "add")
						gitIn(dir, "commit", "-q", "--allow-empty", "-m", "neighbour");
					return result;
				},
				spawnFn: () => fakeChild({ code: 0 }),
			});
			const moved = gitTrimmedIn(dir, "rev-parse", "HEAD");
			expect(moved).not.toBe(frozen);
			expect(out.text.join("")).toContain(frozen);
			expect(out.text.join("")).not.toContain(moved);
		});
	});
});
