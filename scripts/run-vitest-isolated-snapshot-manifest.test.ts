// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { gitIn } from "./lib/repo-tree-testkit.ts";
import {
	buildReaders,
	dirtyCheckout,
	runSeeing,
} from "./lib/run-vitest-snapshot-testkit.ts";
import { fakeChild, isolateEach, qdir } from "./lib/run-vitest-testkit.ts";
import { readLaunch } from "./lib/suite-handoff.js";
import { EDGES_FILE } from "./lib/test-pass-marker.js";

isolateEach();

describe("`--isolated`, which runs against a frozen tree (mantahostels#2169)", () => {
	describe("the default's base and the run's selection (mantahostels#3208)", () => {
		describe("with a session id, in a worktree built from a launch snapshot of the session's tree (#5717)", () => {
			describe("`npm run test:changed`, in the same snapshot (#1217)", () => {
				const extractorFile = "scripts/lib/test-read-edges.js";

				async function queuedAcrossCommit(loaded: string) {
					const dir = dirtyCheckout();
					fs.mkdirSync(path.join(dir, "docs"));
					fs.mkdirSync(path.join(dir, "scripts", "lib"), { recursive: true });
					fs.writeFileSync(path.join(dir, EDGES_FILE), "stale\n");
					fs.writeFileSync(path.join(dir, extractorFile), "old walk\n");
					gitIn(dir, "add", EDGES_FILE, extractorFile);
					gitIn(dir, "commit", "-q", "-m", "stale manifest, old walk");
					const gateRead = vi.fn(() => {
						if (gateRead.mock.calls.length === 1) {
							fs.writeFileSync(path.join(dir, extractorFile), "new walk\n");
							gitIn(dir, "commit", "-q", "-am", "new walk");
						}
						return null;
					});
					let env: Record<string, string> = {};
					let snapshotCopy = "";
					const got = await runSeeing(dir, ["--queue", "--changed"], {
						pid: 5579,
						sessionId: "mine",
						renderEdges: () => ({ [EDGES_FILE]: ["manifest.test.ts"] }),
						renderSnapshot: {
							root: dir,
							loaded: new Map([[extractorFile, loaded]]),
						},
						queueDir: qdir(),
						gateRead,
						spawnFn: (
							_bin: string,
							_a: string[],
							opts: { cwd: string; env: Record<string, string> },
						) => {
							env = opts.env;
							snapshotCopy = fs.readFileSync(
								path.join(opts.cwd, EDGES_FILE),
								"utf8",
							);
							return fakeChild({ code: 0 });
						},
					});
					expect(gateRead).toHaveBeenCalled();
					return {
						...got,
						admissible: readLaunch(env).admissible,
						snapshotCopy,
						shared: fs.readFileSync(path.join(dir, EDGES_FILE), "utf8"),
					};
				}

				it("leaves the manifest alone, and marks the run not admissible saying why, where a queued run loaded a walk its launch tree does not hold (#5579, #5635)", async () => {
					const got = await queuedAcrossCommit("new walk\n");
					expect(got.snapshotCopy).toBe("stale\n");
					expect(got.err).toContain(
						`left alone: the render code this run loaded (${extractorFile})`,
					);
					expect(got.admissible).toBe(false);
					expect(got.out).toContain(
						`Readers selected while the render code this run loaded (${extractorFile}) differs from the tree it renders, so this run is not admissible`,
					);
				});

				it("brings the snapshot's copy alone up to date, and keeps the run admissible, where a queued run loaded the walk its launch tree holds, a commit during its wait replacing it (#5579, #5635, #7973)", async () => {
					const got = await queuedAcrossCommit("old walk\n");
					expect(got.snapshotCopy).toContain('"manifest.test.ts"');
					expect(got.shared).toBe("stale\n");
					expect(got.out).not.toContain(
						"Readers selected with the render code",
					);
					expect(got.admissible).toBe(true);
				});

				it("hands vitest the snapshot's readers, and none of a neighbour's held file", async () => {
					const dir = dirtyCheckout();
					const argv: string[][] = [];
					await runSeeing(dir, ["--changed"], {
						pid: 5414,
						sessionId: "mine",
						renderEdges: buildReaders,
						spawnFn: (_bin: string, a: string[]) => {
							argv.push(a);
							return fakeChild({ code: 0 });
						},
					});
					expect(argv).toHaveLength(1);
					expect(argv[0]).toContain("mine.test.ts");
					expect(argv[0]).not.toContain("held.test.ts");
					expect(argv[0]).toContain("orphan.test.ts");
				});

				it("keeps a typed --isolated's refusal of a bare --changed", async () => {
					const dir = dirtyCheckout();
					const { code, seen, err } = await runSeeing(
						dir,
						["--changed", "--isolated"],
						{ pid: 5417, sessionId: "mine" },
					);
					expect(code).toBe(1);
					expect(seen.cwd).toBe("");
					expect(err).toContain("--isolated REFUSED: a bare `--changed`");
				});

				it("falls back to the shared tree, saying so, where the worktree cannot be built", async () => {
					const dir = dirtyCheckout();
					const { seen, err } = await runSeeing(dir, ["--changed"], {
						pid: 5416,
						sessionId: "mine",
						worktreeFs: {
							...fs,
							symlinkSync: () => {
								throw new Error("EPERM");
							},
						},
					});
					expect(seen.cwd).toBe(dir);
					expect(err).toContain("test:changed: ");
					expect(err).toContain("reading the working tree instead");
				});
			});
		});
	});
});
