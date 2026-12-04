// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	buildLedgerOf,
	type Expand,
	FULL_FLAG,
	fakeChild,
	fakeFs,
	ISOLATED_FLAG,
	isolateEach,
	qdir,
	repoWithDeps,
	SHARED_FLAG,
	sink,
	worktreeOf,
} from "./lib/run-vitest-testkit.ts";
import { readLaunch } from "./lib/suite-handoff.js";
import {
	FAIL_STORE,
	FULL_CAUSES,
	readMarkers,
} from "./lib/test-pass-marker.js";
import { main } from "./run-vitest.js";

isolateEach();

const FULL_WITH_CAUSE = `${FULL_FLAG}=coverage`;

describe("`--isolated`, which runs against a frozen tree (mantahostels#2169)", () => {
	describe("`--full`, the expand half of mantahostels#2278's default flip (mantahostels#3206)", () => {
		it("never reaches vitest", async () => {
			const dir = repoWithDeps();
			let args: string[] = [];
			await main([FULL_WITH_CAUSE], {
				root: dir,
				pid: 4266,
				ledger: buildLedgerOf([]),
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: (_bin: string, a: string[]) => {
					args = a;
					return fakeChild({ code: 0 });
				},
			});
			expect(args).not.toContain(FULL_FLAG);
			expect(args).not.toContain(FULL_WITH_CAUSE);
		});

		it('writes the certificate\'s scope carrying full: "flag" (mantahostels#3207)', async () => {
			const dir = repoWithDeps();
			let env: Record<string, string> = {};
			await main([FULL_WITH_CAUSE], {
				root: dir,
				pid: 4268,
				ledger: buildLedgerOf([]),
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: (
					_bin: string,
					_a: string[],
					opts: { env: Record<string, string> },
				) => {
					env = opts.env;
					return fakeChild({ code: 0 });
				},
			});
			expect(readLaunch(env).full).toBe("flag");
			expect(readLaunch(env).fullCause).toBe("coverage");
		});

		it("isolates on --full=<cause>", async () => {
			const dir = repoWithDeps();
			let cwd = "";
			await main([FULL_WITH_CAUSE], {
				root: dir,
				pid: 4267,
				ledger: buildLedgerOf([]),
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: (_bin: string, _a: string[], opts: { cwd: string }) => {
					cwd = opts.cwd;
					return fakeChild({ code: 0 });
				},
			});
			expect(cwd).toBe(worktreeOf(dir, 4267));
		});

		it("composes with --queue", async () => {
			const dir = repoWithDeps();
			let args: string[] = [];
			await main(["--queue", FULL_WITH_CAUSE], {
				root: dir,
				pid: 4256,
				ledger: buildLedgerOf([]),
				gate: () => null,
				queueDir: qdir(),
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: (_bin: string, a: string[]) => {
					args = a;
					return fakeChild({ code: 0 });
				},
			});
			expect(args).not.toContain(FULL_FLAG);
			expect(args).not.toContain(FULL_WITH_CAUSE);
			expect(args).not.toContain("--queue");
		});

		it("composes with --isolated", async () => {
			const dir = repoWithDeps();
			let cwd = "";
			await main([ISOLATED_FLAG, FULL_WITH_CAUSE], {
				root: dir,
				pid: 4257,
				ledger: buildLedgerOf([]),
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: (_bin: string, _a: string[], opts: { cwd: string }) => {
					cwd = opts.cwd;
					return fakeChild({ code: 0 });
				},
			});
			expect(cwd).toBe(worktreeOf(dir, 4257));
		});

		it("composes with --shared, which escapes isolation exactly as it does without --full", async () => {
			const dir = repoWithDeps();
			let cwd = "";
			await main([SHARED_FLAG, FULL_WITH_CAUSE], {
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

		it("REFUSES a bare --full, naming no reason, and never spawns vitest (#182)", async () => {
			const dir = repoWithDeps();
			let spawned = false;
			const code = await main([FULL_FLAG], {
				root: dir,
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: () => {
					spawned = true;
					return fakeChild({ code: 0 });
				},
			});
			expect(code).toBe(1);
			expect(spawned).toBe(false);
		});

		it("REFUSES --full=<cause> outside the six values, naming the bad word, and never spawns vitest (#182)", async () => {
			const dir = repoWithDeps();
			let spawned = false;
			const errChunks: string[] = [];
			const code = await main([`${FULL_FLAG}=bogus`], {
				root: dir,
				out: sink(),
				err: { write: (s: string) => errChunks.push(s) },
				fs: fakeFs(),
				spawnFn: () => {
					spawned = true;
					return fakeChild({ code: 0 });
				},
			});
			expect(code).toBe(1);
			expect(spawned).toBe(false);
			expect(errChunks.join("")).toContain("bogus");
		});

		it("names the six causes in the refusal", async () => {
			const dir = repoWithDeps();
			const errChunks: string[] = [];
			await main([FULL_FLAG], {
				root: dir,
				out: sink(),
				err: { write: (s: string) => errChunks.push(s) },
				fs: fakeFs(),
				spawnFn: () => fakeChild({ code: 0 }),
			});
			const text = errChunks.join("");
			for (const cause of FULL_CAUSES) expect(text).toContain(cause);
		});

		it("carries the diff the selection was computed from to the child, and nothing on a full run (#189)", async () => {
			const envOf = async (argv: string[], expand?: Expand) => {
				let env: Record<string, string> = {};
				await main(argv, {
					root: repoWithDeps(),
					out: sink(),
					err: sink(),
					fs: fakeFs(),
					...(expand ? { expand } : {}),
					spawnFn: (
						_bin: string,
						_a: string[],
						opts: { env: Record<string, string> },
					) => {
						env = opts.env;
						return fakeChild({ code: 0 });
					},
				});
				return env;
			};
			const fullEnv = await envOf([`${FULL_FLAG}=coverage`]);
			expect(readLaunch(fullEnv).changedPaths).toBeNull();
			expect(readLaunch(fullEnv).base).toBeNull();
			const narrowed = await envOf(["--changed", "HEAD"], () => ({
				argv: ["--passWithNoTests", "a.test.ts"],
				files: ["a.test.ts"],
				own: ["a.test.ts"],
				added: [],
				admissible: true,
				narrowed: false,
				changed: ["scripts/a.js", "docs/x.md"],
				base: "b".repeat(40),
				banner: "",
			}));
			expect(readLaunch(narrowed).changedPaths).toEqual([
				"scripts/a.js",
				"docs/x.md",
			]);
			expect(readLaunch(narrowed).base).toBe("b".repeat(40));
		});

		it("leaves a countable record of a refused launch, naming the refused word and why, rooted at the run's own tree (#182)", async () => {
			const dir = repoWithDeps();
			await main([`${FULL_FLAG}=bogus`], {
				root: dir,
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: () => fakeChild({ code: 0 }),
			});
			const markers = readMarkers({ root: dir, store: FAIL_STORE });
			const refusal = markers.find((m: { refused?: boolean }) => m.refused);
			expect(refusal).toMatchObject({
				refused: true,
				refusedWhy: "full-cause",
				refusedWord: `${FULL_FLAG}=bogus`,
			});
		});
	});
});
