// @vitest-environment node

import cp, { type ExecFileSyncOptions } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { changedFlag, expandChanged } from "./lib/changed-selection.js";
import { mkScratchDir } from "./lib/git-fixture.ts";
import type { PartAdmission } from "./lib/part-suite-peak.js";
import { present } from "./lib/present-testkit.ts";
import { render as renderReadEdges } from "./lib/read-edges-render.js";
import { MEMORY_ENV } from "./lib/run-memory.js";
import type { SpawnCall } from "./lib/run-vitest-testkit.ts";
import {
	dirs,
	FULL_FLAG,
	fakeFs,
	firstCall,
	isolateEach,
	PACKAGE_JSON,
	qdir,
	REPO_ROOT,
	readJsonl,
	renderFails,
	repo,
	SHARED_FLAG,
	spawnReturning,
	underOuterLaunch,
} from "./lib/run-vitest-testkit.ts";
import { launchEnv, readLaunch } from "./lib/suite-handoff.js";
import type { GateReads } from "./lib/suite-queue.js";
import { EDGES_FILE, isFullRun } from "./lib/test-pass-marker.js";
import { START_MARK_ENV } from "./lib/tree-drift.js";
import { main } from "./run-vitest.js";

isolateEach();

const EMPTY_SELECTION_FILTER = "wfc-empty-selection";

const firstCallIfAny = (calls: SpawnCall[]) =>
	calls.length > 0 ? firstCall(calls) : { args: undefined, env: undefined };

const world = (
	before: { changed: string[]; selects: string[] },
	after: { changed: string[]; selects: string[] },
) => {
	let moved = false;
	const listed: string[][] = [];
	const fn = (file: string, args: string[]) => {
		const now = moved ? after : before;
		if (file === "git") {
			if (args[0] === "rev-parse") return moved ? "bbb\n" : "aaa\n";
			if (args[0] === "diff") return `${now.changed.join("\n")}\n`;
			return "";
		}
		listed.push(args);
		return `${now.selects.join("\n")}\n`;
	};
	return {
		fn,
		listed,
		move: () => {
			moved = true;
		},
	};
};

const refillWorld = () => {
	let listed = 0;
	let moved = false;
	const fn = (_file: string, args: string[]) => {
		if (args[0] === "rev-parse") return moved ? "bbb\n" : "aaa\n";
		if (args[0] === "diff")
			return moved ? "docs/fixture-untested.md\n" : "docs/fixture-doc.md\n";
		if (args[0] !== "list") return "";
		listed += 1;
		return listed === 2 ? "\n" : "a.test.ts\n";
	};
	return {
		fn,
		move: () => {
			moved = true;
		},
	};
};

const pushWorld = (ref = "origin/main") => {
	let pushed = false;
	const diffs: Record<string, string> = {
		staleBase: "docs/fixture-doc.md",
		pushedBase: "docs/fixture-untested.md",
	};
	const answers = new Map<string, (args: string[]) => string>([
		[
			"rev-parse",
			(args) =>
				args.includes(ref)
					? `${pushed ? "pushedTip" : "staleTip"}\n`
					: "head\n",
		],
		["merge-base", () => `${pushed ? "pushedBase" : "staleBase"}\n`],
		["diff", (args) => `${diffs[args.at(-1) ?? ""] ?? "scripts/lib/x.js"}\n`],
	]);
	const fn = (_file: string, args: string[]) => {
		const answer = answers.get(args[0] ?? "");
		if (answer) return answer(args);
		return args.includes("staleBase") ? "a.test.ts\n" : "\n";
	};
	return {
		fn,
		push: () => {
			pushed = true;
		},
	};
};

describe("`--changed`, expanded against the read graph (mantahostels#2095)", () => {
	const fullSuiteCost = /~\d+s wall run/;

	function exec({
		changed = [] as string[],
		selects = [] as string[],
		throws = false,
	}) {
		const calls: string[][] = [];
		const fn = (file: string, args: string[]) => {
			calls.push([file, ...args]);
			if (throws) throw new Error("boom");
			return `${(args[0] === "diff" ? changed : selects).join("\n")}\n`;
		};
		return { fn, calls };
	}

	const plan = (
		argv: string[],
		edges: Record<string, string[]>,
		io: ReturnType<typeof exec>,
		err: { write: (s: string) => unknown } = { write: () => true },
	) =>
		expandChanged(argv, {
			root: "/repo",
			bin: "/repo/node_modules/.bin/vitest",
			execFn: io.fn,
			loadEdges: () => edges,
			err,
		});

	describe("finding the flag", () => {
		it("reads a bare --changed as taking no ref", () => {
			expect(changedFlag(["--changed"])).toEqual({
				at: 0,
				span: 1,
				ref: null,
			});
		});

		it("takes the following word as the ref", () => {
			expect(changedFlag(["--reporter", "dot", "--changed", "HEAD~2"])).toEqual(
				{ at: 2, span: 2, ref: "HEAD~2" },
			);
		});

		it("does not swallow a following FLAG as the ref", () => {
			expect(changedFlag(["--changed", "--reporter"])).toEqual({
				at: 0,
				span: 1,
				ref: null,
			});
		});

		it("reads the --changed=<ref> spelling", () => {
			expect(changedFlag(["--changed=origin/main"])).toEqual({
				at: 0,
				span: 1,
				ref: "origin/main",
			});
		});

		it("is null where argv carries no --changed at all", () => {
			expect(changedFlag(["run", "-t", "corpus"])).toBeNull();
		});
	});

	it("leaves an argv without --changed entirely alone", () => {
		expect(plan(["-t", "corpus"], {}, exec({}))).toBeNull();
	});

	it("adds the runtime readers of a changed document to vitest's own selection", () => {
		const got = present(
			plan(
				["--changed"],
				{ "docs/fixture-map.md": ["a.test.ts", "b.test.ts"] },
				exec({ changed: ["docs/fixture-map.md"], selects: [] }),
			),
		);
		expect(got.own).toEqual([]);
		expect(got.added).toEqual(["a.test.ts", "b.test.ts"]);
		expect(got.files).toEqual(["a.test.ts", "b.test.ts"]);
	});

	it("does not double-count a file vitest already selected", () => {
		const got = present(
			plan(
				["--changed"],
				{ "docs/fixture-map.md": ["a.test.ts", "b.test.ts"] },
				exec({ changed: ["docs/fixture-map.md"], selects: ["a.test.ts"] }),
			),
		);
		expect(got.own).toEqual(["a.test.ts"]);
		expect(got.added).toEqual(["b.test.ts"]);
		expect(got.files).toEqual(["a.test.ts", "b.test.ts"]);
	});

	it("changes nothing about the ordinary path: a source file with no manifest entry selects exactly what vitest selected", () => {
		const got = present(
			plan(
				["--changed"],
				{ "docs/fixture-map.md": ["a.test.ts"] },
				exec({
					changed: ["scripts/thing.js"],
					selects: ["scripts/thing.test.ts"],
				}),
			),
		);
		expect(got.added).toEqual([]);
		expect(got.files).toEqual(["scripts/thing.test.ts"]);
	});

	it("names the added files and the document each one reads, apart from vitest's own count", () => {
		const got = present(
			plan(
				["--changed"],
				{ "docs/fixture-doc.md": ["b.test.ts"] },
				exec({ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] }),
			),
		);
		expect(got.banner).toContain("1 from vitest's import graph");
		expect(got.banner).toContain("1 added from the read graph");
		expect(got.banner).toContain("+ b.test.ts — reads docs/fixture-doc.md");
		expect(got.banner).not.toContain("+ a.test.ts");
	});

	it("counts the readers it does not list, rather than printing all of them", () => {
		const many = Array.from({ length: 20 }, (_, i) => `t${i}.test.ts`);
		const got = present(
			plan(
				["--changed"],
				{ "docs/fixture-doc.md": many },
				exec({ changed: ["docs/fixture-doc.md"] }),
			),
		);
		expect(got.banner).toContain("… and 8 more");
		expect(got.files).toHaveLength(20);
	});

	it("hands vitest the file list in place of the flag, keeping every other argument", () => {
		const got = present(
			plan(
				["--reporter", "dot", "--changed", "HEAD~1", "--bail", "1"],
				{ "docs/fixture-doc.md": ["b.test.ts"] },
				exec({ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] }),
			),
		);
		expect(got.argv).toEqual([
			"--reporter",
			"dot",
			"--bail",
			"1",
			"--passWithNoTests",
			"a.test.ts",
			"b.test.ts",
		]);
		expect(got.argv).not.toContain("--changed");
		expect(got.argv).not.toContain("HEAD~1");
	});

	it("asks git alone about the ref, keeping renames and deletions on its side, and hands vitest the paths (#6638)", () => {
		const io = exec({ changed: ["docs/fixture-doc.md"], selects: [] });
		plan(["--changed", "HEAD~3"], {}, io);
		expect(io.calls[0]).toEqual([
			"git",
			"diff",
			"--name-only",
			"--no-renames",
			"HEAD~3",
		]);
		const list = present(io.calls.find((c) => c[1] === "list"));
		expect(list.slice(0, 3)).toEqual([
			"/repo/node_modules/.bin/vitest",
			"list",
			"--filesOnly",
		]);
		expect(list).not.toContain("--changed");
	});

	it("says so and runs nothing where the diff reaches no test file at all", () => {
		const got = present(
			plan(["--changed"], {}, exec({ changed: ["docs/fixture-untested.md"] })),
		);
		expect(got.files).toEqual([]);
		expect(got.banner).toContain("Nothing to run");
	});

	describe("the package.json warning (mantahostels#2132)", () => {
		it("warns, naming the whole-suite consequence and its wall cost, where the diff touches package.json", () => {
			const got = present(
				plan(
					["--changed"],
					{ "docs/fixture-doc.md": ["b.test.ts"] },
					exec({
						changed: [PACKAGE_JSON, "docs/fixture-doc.md"],
						selects: ["a.test.ts"],
					}),
				),
			);
			expect(got.banner).toContain("package.json");
			expect(got.banner).toContain("whole suite");
			expect(got.banner).toMatch(fullSuiteCost);
		});

		it("says nothing where the diff does not touch package.json", () => {
			const got = present(
				plan(
					["--changed"],
					{ "docs/fixture-doc.md": ["b.test.ts"] },
					exec({ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] }),
				),
			);
			expect(got.banner).not.toContain("package.json");
		});

		it("does not change the selection, only the banner", () => {
			const withPkg = present(
				plan(
					["--changed"],
					{ "docs/fixture-doc.md": ["b.test.ts"] },
					exec({
						changed: [PACKAGE_JSON, "docs/fixture-doc.md"],
						selects: ["a.test.ts"],
					}),
				),
			);
			const without = present(
				plan(
					["--changed"],
					{ "docs/fixture-doc.md": ["b.test.ts"] },
					exec({ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] }),
				),
			);
			expect(withPkg.files).toEqual(without.files);
			expect(withPkg.argv).toEqual(without.argv);
		});

		it("still warns where the diff reaches no test file at all", () => {
			const got = present(
				plan(["--changed"], {}, exec({ changed: [PACKAGE_JSON] })),
			);
			expect(got.banner).toContain("package.json");
			expect(got.banner).toContain("Nothing to run");
		});
	});

	it("falls open to today's behaviour where the manifest cannot be read, and says which command fixes it", () => {
		const said: string[] = [];
		const got = expandChanged(["--changed"], {
			root: "/repo",
			execFn: exec({}).fn,
			loadEdges: () => {
				throw new Error("ENOENT");
			},
			err: { write: (s: string) => said.push(s) },
		});
		expect(got).toBeNull();
		expect(said.join("")).toContain("generate-test-read-edges.js");
		expect(said.join("")).not.toContain("package.json");
	});

	it("says nothing about package.json where the manifest cannot be read but the diff does not touch it either", () => {
		const said: string[] = [];
		const got = expandChanged(["--changed"], {
			root: "/repo",
			execFn: exec({ changed: ["docs/fixture-doc.md"] }).fn,
			loadEdges: () => {
				throw new Error("ENOENT");
			},
			err: { write: (s: string) => said.push(s) },
		});
		expect(got).toBeNull();
		expect(said.join("")).not.toContain("package.json");
	});

	it("still says the manifest is unreadable even where the diff itself cannot be read either (mantahostels#2151)", () => {
		const said: string[] = [];
		const got = expandChanged(["--changed"], {
			root: "/repo",
			execFn: exec({ throws: true }).fn,
			loadEdges: () => {
				throw new Error("ENOENT");
			},
			err: { write: (s: string) => said.push(s) },
		});
		expect(got).toBeNull();
		expect(said.join("")).not.toContain("package.json");
		expect(said.join("")).toContain("generate-test-read-edges.js");
	});

	it("still warns on package.json where the manifest itself cannot be read, naming its wall cost and offering the read-edge regenerate command (mantahostels#2151)", () => {
		const said: string[] = [];
		const got = expandChanged(["--changed"], {
			root: "/repo",
			execFn: exec({ changed: [PACKAGE_JSON] }).fn,
			loadEdges: () => {
				throw new Error("ENOENT");
			},
			err: { write: (s: string) => said.push(s) },
		});
		expect(got).toBeNull();
		expect(said.join("")).toContain("package.json");
		expect(said.join("")).toMatch(fullSuiteCost);
		expect(said.join("")).toContain("generate-test-read-edges.js");
	});

	it("throws, naming the cause, where git or vitest will not answer (#2698)", () => {
		expect(() => plan(["--changed"], {}, exec({ throws: true }))).toThrow(
			"--changed could not be expanded",
		);
	});

	it("still records NO full certificate: the union lands in fileFilters (mantahostels#1230)", () => {
		const got = present(
			plan(
				["--changed"],
				{ "docs/fixture-doc.md": ["b.test.ts"] },
				exec({ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] }),
			),
		);
		expect(
			isFullRun({
				sha: "x",
				scope: {
					nameFilter: null,
					fileFilters: got.files,
					changed: null,
					modulesRun: 2,
					modulesTotal: 2,
					tests: 2,
					skipped: 0,
				},
			}),
		).toBe(false);
	});

	it("selects the live manifest's readers of a tracked document — not 0, and not the whole suite", () => {
		expect(EDGES_FILE).toBe("docs/test-read-edges.json");

		const edges = JSON.parse(
			fs.readFileSync(
				path.join(REPO_ROOT, "docs/test-read-edges.json"),
				"utf8",
			),
		).edges;
		const doc = Object.keys(edges).sort(
			(a, b) => edges[b].length - edges[a].length,
		)[0];
		if (!doc) throw new Error("the live manifest records no readers at all");
		const got = present(
			plan(["--changed"], edges, exec({ changed: [doc], selects: [] })),
		);
		expect(got.files).toEqual(edges[doc]);
		expect(got.files.length).toBeGreaterThan(0);
		const distinctReaders = new Set(Object.values(edges).flat());
		expect(got.files.length).toBeLessThan(distinctReaders.size);
	});

	it("hands the union to vitest through main, with the flag gone", async () => {
		const { spawnFn, calls } = spawnReturning({ code: 0 });
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await main(["--changed"], {
				spawnFn,
				root: repo(),
				fs: fakeFs(),
				execFn: exec({
					changed: ["docs/fixture-doc.md"],
					selects: ["a.test.ts"],
				}).fn,
				loadEdges: () => ({ "docs/fixture-doc.md": ["b.test.ts"] }),
				out: { write: () => true },
			});
		} finally {
			stdout.mockRestore();
		}
		const { args } = firstCall(calls);
		expect(args).toEqual([
			"run",
			"--passWithNoTests",
			"a.test.ts",
			"b.test.ts",
		]);
	});

	it("selects every reader of a checker-only file on `--changed`, which the touched run's rule never reaches (#4967)", async () => {
		const anchors = ".claude/guard-registry-anchors.json";
		const { spawnFn, calls } = spawnReturning({ code: 0 });
		await main(["--changed"], {
			spawnFn,
			root: repo(),
			fs: fakeFs(),
			execFn: exec({ changed: [anchors] }).fn,
			loadEdges: () => ({
				[anchors]: ["b.test.ts", "scripts/check-guard-registry.test.ts"],
			}),
			out: { write: () => true },
		});
		const { args } = firstCall(calls);
		expect(args).toEqual([
			"run",
			"--passWithNoTests",
			"b.test.ts",
			"scripts/check-guard-registry.test.ts",
		]);
	});

	it("runs on a filter matching nothing where the union is empty, so a certificate is still written (#189 §6)", async () => {
		const { spawnFn, calls } = spawnReturning({ code: 0 });
		await expect(
			main(["--changed"], {
				spawnFn,
				root: repo(),
				fs: fakeFs(),
				execFn: exec({ changed: ["docs/fixture-untested.md"] }).fn,
				loadEdges: () => ({}),
				out: { write: () => true },
			}),
		).resolves.toBe(0);
		const { args } = firstCall(calls);
		expect(args).toEqual(["run", "--passWithNoTests", EMPTY_SELECTION_FILTER]);
	});

	describe("under --queue, selected before the queue is joined (#1016)", () => {
		const launch = async (
			argv: string[],
			{
				changed = [] as string[],
				selects = [] as string[],
				edges = {} as Record<string, string[]>,
				gateRead = undefined as
					| ((
							command: string | null,
							weight: unknown,
							climb: number,
							reads: GateReads,
					  ) => null)
					| undefined,
				root = repo(),
			} = {},
		) => {
			const { spawnFn, calls } = spawnReturning({ code: 0 });
			const joined = vi.fn();
			const gate = vi.fn(() => null);
			const out: string[] = [];
			const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
			let code: number;
			try {
				code = await main(argv, {
					spawnFn,
					root,
					fs: fakeFs(),
					execFn: exec({ changed, selects }).fn,
					loadEdges: () => edges,
					renderEdges: () => ({}),
					out: { write: (s: string) => out.push(s) },
					queueDir: qdir(),
					queueFs: { ...fs, writeFileSync: joined },
					...(gateRead ? { gateRead } : { gate }),
				});
			} finally {
				stdout.mockRestore();
			}
			return {
				code,
				joined,
				gate,
				out: out.join(""),
				...firstCallIfAny(calls),
			};
		};

		it("never joins the queue where the selection is empty, and says so", async () => {
			const got = await launch(["--queue", "--changed"], {
				changed: ["docs/fixture-untested.md"],
			});
			expect(got.joined).not.toHaveBeenCalled();
			expect(got.gate).not.toHaveBeenCalled();
			expect(got.code).toBe(0);
			expect(got.out).toMatch(
				/reaches no test file, so this run skips the queue \(#1016\)\.\n/,
			);
		});

		it("hands the child what an unqueued empty run does, so its certificate reads the same", async () => {
			const queued = await launch(["--queue", "--changed"], {
				changed: ["docs/fixture-untested.md"],
			});
			const unqueued = await launch(["--changed"], {
				changed: ["docs/fixture-untested.md"],
			});
			expect(queued.args).toEqual([
				"run",
				"--passWithNoTests",
				EMPTY_SELECTION_FILTER,
			]);
			expect(queued.args).toEqual(unqueued.args);
			const readLaunchSansArgv = (env: Record<string, string>) => {
				expect(env.NODE_COMPILE_CACHE).toBe(
					path.join(env.TMPDIR, "node-compile-cache"),
				);
				const { argv: _argv, ...recorded } = readLaunch(env);
				const rest = Object.fromEntries(
					Object.entries(env).filter(
						([k]) =>
							!(k in launchEnv({})) &&
							k !== START_MARK_ENV &&
							k !== "TMPDIR" &&
							k !== "NODE_COMPILE_CACHE" &&
							k !== MEMORY_ENV,
					),
				);
				return { launch: recorded, rest };
			};
			expect(readLaunchSansArgv(present(queued.env))).toEqual(
				readLaunchSansArgv(present(unqueued.env)),
			);
		});

		it("still queues, then runs, a selection that is not empty", async () => {
			const got = await launch(["--queue", "--changed"], {
				changed: ["docs/fixture-doc.md"],
				selects: ["a.test.ts"],
			});
			expect(got.joined).toHaveBeenCalledTimes(1);
			expect(got.gate).toHaveBeenCalled();
			expect(got.out).not.toMatch(/skips the queue/);
			expect(got.args).toEqual(["run", "--passWithNoTests", "a.test.ts"]);
		});

		it("runs only its selection where npm's argv carries a second bare -- before --queue (#2181)", async () => {
			const runs = {
				retest: ["--retest", "a.test.ts", "--", "--queue"],
				adopt: ["--adopt", "docs/fixture-doc.md", "--", "--queue"],
				changed: ["--changed", "HEAD~1", "--", "--queue"],
			};
			for (const [source, argv] of Object.entries(runs)) {
				const got = await launch(argv, {
					changed: ["docs/fixture-doc.md"],
					selects: ["a.test.ts"],
				});
				expect(got.joined, source).toHaveBeenCalledTimes(1);
				expect(got.args, source).toEqual([
					"run",
					...(source === "retest" ? ["--maxWorkers=1"] : []),
					"--passWithNoTests",
					"a.test.ts",
					"--",
				]);
			}
		});

		it("queues a run naming its own test files, the gate asked about those files", async () => {
			const gateRead = vi.fn((_command: string | null) => null);
			const got = await launch(["--queue", "a.test.ts", "-t", "two words"], {
				gateRead,
			});
			expect(got.joined).toHaveBeenCalledTimes(1);
			expect(gateRead).toHaveBeenCalledWith(
				"node run-vitest.js a.test.ts -t 'two words'",
				{ resolvedFiles: 1, wholeSlot: false },
				0,
				{ onAdmission: expect.any(Function) },
			);
			expect(got.args).toContain("a.test.ts");
		});

		it("records in its run file how the queue's gate admitted it, peak or ladder (#5366)", async () => {
			const peak: PartAdmission = {
				mode: "peak",
				kind: "named",
				sizedBy: "named",
				bucket: "1",
				p99Mb: 609,
				rungMb: 1750,
				climbMb: 0,
				samples: 683,
				perFileMb: 0,
			};
			const ladder: PartAdmission = {
				mode: "ladder",
				cause: "thin",
				kind: "named",
				bucket: "1",
				rungMb: 3650,
				climbMb: 0,
			};
			for (const admission of [peak, ladder]) {
				const got = await launch(["--queue", "a.test.ts"], {
					gateRead: (
						_command: string | null,
						_weight: unknown,
						_climb: number,
						reads: GateReads,
					) => {
						reads.onAdmission?.(admission);
						return null;
					},
				});
				const runFile = JSON.parse(
					fs.readFileSync(String(present(got.env)[MEMORY_ENV]), "utf8"),
				);
				expect(runFile).toMatchObject({ mode: admission.mode, admission });
			}
		});

		it("still queues a --full run, which selects nothing to probe", async () => {
			const got = await launch([
				"--queue",
				SHARED_FLAG,
				`${FULL_FLAG}=coverage`,
			]);
			expect(got.joined).toHaveBeenCalledTimes(1);
			expect(got.out).not.toMatch(/skips the queue/);
		});

		describe("and re-checked while it waits (#1158)", () => {
			const queued = async (
				w: ReturnType<typeof world>,
				{ edges = {}, still = false } = {},
			) => {
				const { spawnFn } = spawnReturning({ code: 0 });
				const out: string[] = [];
				let polls = 0;
				const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
				try {
					await main(["--queue", "--changed"], {
						spawnFn,
						root: repo(),
						fs: fakeFs(),
						execFn: w.fn,
						loadEdges: () => edges,
						renderEdges: () => ({}),
						out: { write: (line: string) => out.push(line) },
						err: { write: () => true },
						queueDir: qdir(),
						gate: () => (polls < 2 ? { limb: "count" } : null),
						sleepFn: () => {
							polls += 1;
							if (!still) w.move();
							return Promise.resolve();
						},
					});
				} finally {
					stdout.mockRestore();
				}
				return { said: out.join(""), listings: w.listed.length };
			};

			it("takes the probe and the re-check from the prober it is handed (#7328)", async () => {
				const w = world(
					{ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] },
					{ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] },
				);
				const probe = vi.fn(() => ({
					source: null,
					argv: ["--changed"],
					allCached: false,
					weight: { resolvedFiles: null, wholeSlot: true },
				}));
				const emptied = vi.fn(() => "the prober's own source");
				const out: string[] = [];
				let polls = 0;
				const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
				try {
					await main(["--queue", "--changed"], {
						spawnFn: spawnReturning({ code: 0 }).spawnFn,
						root: repo(),
						fs: fakeFs(),
						execFn: w.fn,
						out: { write: (line: string) => out.push(line) },
						err: { write: () => true },
						queueDir: qdir(),
						prober: { probe, emptied },
						gate: () => (polls < 2 ? { limb: "count" } : null),
						sleepFn: () => {
							polls += 1;
							w.move();
							return Promise.resolve();
						},
					});
				} finally {
					stdout.mockRestore();
				}
				expect(probe).toHaveBeenCalledTimes(1);
				expect(emptied).toHaveBeenCalled();
				expect(out.join("")).toMatch(
					/the prober's own source reaches no test file, so this run leaves the queue/,
				);
			});

			it("waits unprobed and still runs where its prober answers no plan (#7328)", async () => {
				const w = world(
					{ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] },
					{ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] },
				);
				const { spawnFn, calls } = spawnReturning({ code: 0 });
				const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
				let code: number;
				try {
					code = await main(["--queue", "--changed"], {
						spawnFn,
						root: repo(),
						fs: fakeFs(),
						execFn: w.fn,
						loadEdges: () => ({}),
						renderEdges: () => ({}),
						out: { write: () => true },
						err: { write: () => true },
						queueDir: qdir(),
						prober: { probe: () => null, emptied: () => null },
						gate: () => null,
					});
				} finally {
					stdout.mockRestore();
				}
				expect(code).toBe(0);
				expect(calls).toHaveLength(1);
			});

			it("runs no probe while HEAD and origin/main stand still", async () => {
				const w = world(
					{ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] },
					{ changed: [], selects: [] },
				);
				const got = await queued(w, { still: true });
				expect(got.listings).toBe(2);
				expect(got.said).not.toMatch(/leaves the queue/);
			});

			it("leaves the queue, naming what emptied, once a move leaves the diff reaching no test", async () => {
				const w = world(
					{ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] },
					{ changed: ["docs/fixture-untested.md"], selects: [] },
				);
				const got = await queued(w);
				expect(got.said).toMatch(
					/the diff against HEAD reaches no test file, so this run leaves the queue/,
				);
			});

			it("logs the hold a wait was polled on where its re-check fails (#4765)", async () => {
				const w = world(
					{ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] },
					{ changed: ["docs/fixture-untested.md"], selects: [] },
				);
				const execFn = (file: string, args: string[]) => {
					if (file !== "git" && w.listed.length > 0)
						throw new Error("vitest list failed");
					return w.fn(file, args);
				};
				const queueLog = path.join(qdir(), "exits.jsonl");
				const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
				try {
					await main(["--queue", "--changed"], {
						spawnFn: spawnReturning({ code: 0 }).spawnFn,
						root: repo(),
						fs: fakeFs(),
						execFn,
						loadEdges: () => ({}),
						renderEdges: () => ({}),
						out: { write: () => true },
						err: { write: () => true },
						queueDir: qdir(),
						queueLog,
						gate: () => ({
							limb: "memory",
							mb: 5000,
							rungMb: 4000,
							climbMb: 1500,
						}),
						sleepFn: () => {
							w.move();
							return Promise.resolve();
						},
					});
				} finally {
					stdout.mockRestore();
				}
				expect(readJsonl(queueLog)).toMatchObject([
					{ reason: "refused", climbMb: 1500 },
				]);
			});

			it("skips the probe where a moved diff still touches code or a manifest reader", async () => {
				for (const [changed, edges] of [
					[["scripts/lib/x.js"], {}],
					[["docs/read.md"], { "docs/read.md": ["a.test.ts"] }],
				] as const) {
					const w = world(
						{ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] },
						{ changed: [...changed], selects: [] },
					);
					const got = await queued(w, { edges });
					expect(got.listings).toBe(2);
					expect(got.said).not.toMatch(/leaves the queue/);
				}
			});

			it("joins the queue again, and waits for the gate, where a commit refills the selection after it left", async () => {
				const w = refillWorld();
				const { spawnFn, calls } = spawnReturning({ code: 0 });
				const joined = vi.fn();
				let polls = 0;
				const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
				try {
					await main(["--queue", "--changed"], {
						spawnFn,
						root: repo(),
						fs: fakeFs(),
						execFn: w.fn,
						loadEdges: () => ({}),
						renderEdges: () => ({}),
						out: { write: () => true },
						err: { write: () => true },
						queueDir: qdir(),
						queueFs: { ...fs, writeFileSync: joined },
						gate: () => (polls < 3 ? { limb: "count" } : null),
						sleepFn: () => {
							polls += 1;
							w.move();
							return Promise.resolve();
						},
					});
				} finally {
					stdout.mockRestore();
				}
				expect(joined).toHaveBeenCalledTimes(2);
				expect(calls).toHaveLength(1);
				expect(calls[0]?.[1]).toEqual([
					"run",
					"--passWithNoTests",
					"a.test.ts",
				]);
			});

			it("logs the leave as an empty exit, and the rejoined wait as a line of its own (#1215)", async () => {
				const w = refillWorld();
				const { spawnFn } = spawnReturning({ code: 0 });
				const queueLog = path.join(qdir(), "exits.jsonl");
				let polls = 0;
				const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
				try {
					await main(["--queue", "--changed"], {
						spawnFn,
						root: repo(),
						fs: fakeFs(),
						execFn: w.fn,
						loadEdges: () => ({}),
						renderEdges: () => ({}),
						out: { write: () => true },
						err: { write: () => true },
						queueDir: qdir(),
						queueFs: { ...fs, writeFileSync: vi.fn() },
						queueLog,
						gate: () => (polls < 3 ? { limb: "count" } : null),
						sleepFn: () => {
							polls += 1;
							w.move();
							return Promise.resolve();
						},
					});
				} finally {
					stdout.mockRestore();
				}
				expect(readJsonl(queueLog)).toMatchObject([
					{ reason: "left", empty: true, kind: "changed" },
					{ reason: "opened", empty: false, kind: "changed", slotFree: false },
				]);
			});

			it("leaves a shut queue and runs the empty selection once its diff empties mid-wait", async () => {
				const w = world(
					{ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] },
					{ changed: ["docs/fixture-untested.md"], selects: [] },
				);
				const { spawnFn, calls } = spawnReturning({ code: 0 });
				const loadHold = vi.fn(() => Promise.resolve(true));
				const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
				try {
					await main(["--queue", "--changed"], {
						spawnFn,
						root: repo(),
						fs: fakeFs(),
						execFn: w.fn,
						loadEdges: () => ({}),
						renderEdges: () => ({}),
						out: { write: () => true },
						err: { write: () => true },
						queueDir: qdir(),
						queueFs: { ...fs, writeFileSync: vi.fn() },
						gate: () => ({ limb: "count" }),
						sleepFn: () => {
							w.move();
							return Promise.resolve();
						},
						loadHold,
					});
				} finally {
					stdout.mockRestore();
				}
				expect(loadHold).not.toHaveBeenCalled();
				expect(calls[0]?.[1]).toEqual([
					"run",
					"--passWithNoTests",
					EMPTY_SELECTION_FILTER,
				]);
			});

			it("leaves on the bare run, before the gate opens, once a push moves origin/main to a base the diff empties against (#2408)", async () => {
				const root = repo();
				fs.writeFileSync(path.join(root, "a.test.ts"), "");
				const buildEdges = () => ({ "docs/fixture-doc.md": ["a.test.ts"] });
				const w = pushWorld("origin/main");
				const { spawnFn, calls } = spawnReturning({ code: 0 });
				const loadHold = vi.fn(() => Promise.resolve(true));
				const out: string[] = [];
				let polls = 0;
				const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
				try {
					await main(["--queue", SHARED_FLAG], {
						spawnFn,
						root,
						fs: fakeFs(),
						execFn: w.fn,
						loadEdges: buildEdges,
						renderEdges: buildEdges,
						out: { write: (s: string) => out.push(s) },
						err: { write: () => true },
						queueDir: qdir(),
						queueFs: { ...fs, writeFileSync: vi.fn() },
						gate: () => (polls < 5 ? { limb: "count" } : null),
						sleepFn: () => {
							polls += 1;
							w.push();
							return Promise.resolve();
						},
						loadHold,
					});
				} finally {
					stdout.mockRestore();
				}
				expect(out.join("")).toMatch(
					/diff against pushedBase reaches no test file/,
				);
				expect(loadHold).not.toHaveBeenCalled();
				expect(calls).toEqual([]);
			});
		});
	});
});

describe("whether a filtered run is admissible (mantahostels#2146, mantahostels#2207)", () => {
	const exec = () => (_file: string, args: string[]) =>
		`${(args[0] === "diff" ? ["docs/thing.md"] : ["a.test.ts"]).join("\n")}\n`;

	const plan = (argv: string[], fresh: boolean) =>
		expandChanged(argv, {
			root: "/repo",
			bin: "/repo/node_modules/.bin/vitest",
			execFn: exec(),
			loadEdges: () => ({}),
			renderEdges: fresh ? () => ({}) : renderFails,
			err: { write: () => true },
		});

	it("is admissible where the read graph renders", () => {
		expect(plan(["--changed"], true)?.admissible).toBe(true);
	});

	it("hands the diff the selection was computed from back to the caller, and the base it diffed against (#189 §7)", () => {
		const got = present(plan(["--changed"], true));
		expect(got.changed).toEqual(["docs/thing.md"]);
		expect(got.base).toBe("HEAD");
		expect(plan(["--changed", "e".repeat(40)], true)?.base).toBe(
			"e".repeat(40),
		);
	});

	it("resolves a named ref to the sha it stood at, so a moved HEAD cannot shift the base (#189 §7)", () => {
		const sha = "f".repeat(40);
		const got = present(
			expandChanged(["--changed", "HEAD~1"], {
				root: "/repo",
				bin: "/repo/node_modules/.bin/vitest",
				execFn: (_file: string, args: string[]) => {
					if (args[0] === "rev-parse") return `${sha}\n`;
					if (args[0] === "diff") return "docs/thing.md\n";
					return "a.test.ts\n";
				},
				loadEdges: () => ({}),
				renderEdges: () => ({}),
				err: { write: () => true },
			}),
		);
		expect(got.base).toBe(sha);
	});

	it("is not where the read graph will not render (#998)", () => {
		expect(plan(["--changed"], false)?.admissible).toBe(false);
	});

	it("still is where --changed was given a ref, which is the same command", () => {
		expect(plan(["--changed", "HEAD~3"], true)?.admissible).toBe(true);
	});

	it("refuses anything narrowed past the diff, recognised flag or not", () => {
		for (const extra of [["-t", "some name"], ["--project=x"]]) {
			expect(plan(["--changed", ...extra], true)?.admissible).toBe(false);
		}
	});

	it("refuses a flag that narrows nothing, rather than maintaining a safe list", () => {
		expect(plan(["--changed", "--reporter=dot"], true)?.admissible).toBe(false);
	});

	it("renders the real read graph by default, and a tree git cannot list attests nothing", () => {
		const got = present(
			expandChanged(["--changed"], {
				root: fs.mkdtempSync(path.join(os.tmpdir(), "no-manifest-")),
				bin: "/repo/node_modules/.bin/vitest",
				execFn: exec(),
				loadEdges: () => ({}),
				err: { write: () => true },
			}),
		);
		expect(got.admissible).toBe(false);
	});

	it("selects an unedited test through an edge only the live render holds, and stays admissible (#998)", () => {
		const dir = repo();
		const git = (...a: string[]) => cp.execFileSync("git", a, { cwd: dir });
		const put = (file: string, body: string) => {
			fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
			fs.writeFileSync(path.join(dir, file), body);
		};
		put("scripts/reader.test.ts", 'process.cwd(); read("docs/new.md");');
		put(EDGES_FILE, renderReadEdges(dir).text);
		git("add", "-A");
		git("commit", "-q", "-m", "base");
		expect(
			JSON.parse(fs.readFileSync(path.join(dir, EDGES_FILE), "utf8")).edges,
		).toEqual({});
		put("docs/new.md", "a neighbour's staged document\n");
		git("add", "docs/new.md");

		const got = present(
			expandChanged(["--changed"], {
				root: dir,
				bin: path.join(dir, "node_modules", ".bin", "vitest"),
				execFn: (file: string, args: string[], opts: ExecFileSyncOptions) =>
					file === "git" ? cp.execFileSync(file, args, opts) : "",
				err: { write: () => true },
			}),
		);
		expect(got.added).toEqual(["scripts/reader.test.ts"]);
		expect(got.admissible).toBe(true);
		expect(got.banner).toContain(
			"+ scripts/reader.test.ts — reads docs/new.md",
		);
	});

	it("says an empty selection has nothing to run, and owes no full run (#189 §6)", () => {
		const got = present(
			expandChanged(["--changed"], {
				root: "/repo",
				bin: "/repo/node_modules/.bin/vitest",
				execFn: () => "\n",
				loadEdges: () => ({}),
				renderEdges: () => ({}),
				err: { write: () => true },
			}),
		);
		expect(got.banner).toContain("Nothing to run.");
		expect(got.banner).not.toContain("--full=<cause>");
	});

	async function envFor(admissible: boolean | null) {
		const { spawnFn, calls } = spawnReturning({});
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		await main([SHARED_FLAG, "--changed"], {
			root: repo(),
			expand:
				admissible === null
					? () => null
					: () => ({
							argv: ["a.test.ts"],
							files: ["a.test.ts"],
							own: ["a.test.ts"],
							added: [],
							admissible,
							narrowed: false,
							changed: [],
							base: null,
							banner: "selection\n",
						}),
			spawnFn,
		});
		stdout.mockRestore();
		return firstCall(calls).env;
	}

	it("carries the verdict across the spawn, which is the only way the reporter learns it", async () => {
		expect(readLaunch(await envFor(true)).admissible).toBe(true);
	});

	it("clears the flag rather than omitting it, so an outer run cannot lend it", async () => {
		const got = await underOuterLaunch({ admissible: true }, async () => [
			await envFor(false),
			await envFor(null),
		]);
		for (const env of got) expect(readLaunch(env).admissible).toBe(false);
	});
});

describe("`--adopt`, the adoption run (#1213)", () => {
	function harness(edges: Record<string, string[]> = {}) {
		const written = new Map<string, string>();
		const calls: string[][] = [];
		const fsFake = {
			readFileSync: () => "",
			writeFileSync: (f: string, text: string) => {
				written.set(f, text);
			},
			unlinkSync: (f: string) => written.delete(f),
		};
		let listed = "scripts/a.test.ts\n";
		const execFn = (_file: string, args: string[]) => {
			calls.push(args);
			if (args[0] !== "list") return "";
			if (listed === "throw") throw new Error("Unknown option `--adopt`");
			return listed;
		};
		const err: string[] = [];
		const plan = (argv: string[], render = () => ({})) =>
			expandChanged(argv, {
				root: "/repo",
				bin: "/repo/node_modules/.bin/vitest",
				execFn,
				fs: fsFake,
				probeConfig: "/tmp/probe.mts",
				loadEdges: () => edges,
				renderEdges: render,
				err: { write: (t: string) => err.push(t) },
			});
		return {
			plan,
			calls,
			written,
			fsFake,
			err,
			list: (out: string) => {
				listed = out;
			},
		};
	}

	it("selects the named paths' readers, and attests exactly those paths", () => {
		const h = harness({ "docs/x.md": ["scripts/reader.test.ts"] });
		let config = "";
		h.fsFake.writeFileSync = (_f: string, text: string) => {
			config = text;
		};
		const got = present(
			h.plan(["--adopt", "lib/a.js", "docs/x.md", "lib/a.js"]),
		);
		expect(got.changed).toEqual(["lib/a.js", "docs/x.md"]);
		expect(got.files).toEqual(["scripts/a.test.ts", "scripts/reader.test.ts"]);
		expect(got.admissible).toBe(true);
		expect(got.base).toBeNull();
		expect(got.argv).not.toContain("--adopt");
		expect(got.argv).not.toContain("lib/a.js");
		expect(config).toContain('related: ["/repo/lib/a.js","/repo/docs/x.md"]');
		const list = h.calls.find((a) => a[0] === "list");
		expect(list).toEqual(["list", "--filesOnly", "--config", "/tmp/probe.mts"]);
		expect(h.calls.some((a) => a[0] === "diff")).toBe(false);
	});

	it("removes its scratch config", () => {
		const h = harness();
		h.plan(["--adopt", "lib/a.js"]);
		expect(h.written.size).toBe(0);
	});

	it("is not admissible with another word beside it, with no path, or where the read graph will not render", () => {
		const h = harness();
		expect(h.plan(["--adopt", "lib/a.js", "-t", "foo"])?.admissible).toBe(
			false,
		);
		expect(h.plan(["--adopt"])?.admissible).toBe(false);
		expect(h.plan(["--adopt", "lib/a.js"], renderFails)?.admissible).toBe(
			false,
		);
	});

	it("throws the listing's own error where the listing throws (#2698)", () => {
		const h = harness();
		h.list("throw");
		expect(() => h.plan(["--adopt", "lib/a.js"])).toThrow(
			"--adopt could not be expanded: Unknown option `--adopt`",
		);
		expect(h.written.size).toBe(0);
	});

	it("skips the queue on an empty selection, naming the adopted path list where a diff names its base (#1016)", async () => {
		const probeConfig = path.join(mkScratchDir("adopt-probe-"), "probe.mts");
		dirs.push(path.dirname(probeConfig));
		const joined = vi.fn();
		const out: string[] = [];
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await main(["--queue", SHARED_FLAG, "--adopt", "docs/x.md"], {
				root: repo(),
				fs: fakeFs(),
				spawnFn: spawnReturning({}).spawnFn,
				execFn: () => "",
				loadEdges: () => ({}),
				renderEdges: () => ({}),
				probeConfig,
				out: { write: (line: string) => out.push(line) },
				queueDir: qdir(),
				queueFs: { ...fs, writeFileSync: joined },
				queueLog: null,
			});
		} finally {
			stdout.mockRestore();
		}
		expect(joined).not.toHaveBeenCalled();
		expect(out.join("")).toContain(
			"--queue: the adopted path list reaches no test file, so this run skips the queue",
		);
		expect(fs.existsSync(probeConfig)).toBe(false);
	});

	it("hands the spawned child the adopted paths and the gate flag, and no base", async () => {
		const h = harness();
		const { spawnFn, calls } = spawnReturning({});
		await main([SHARED_FLAG, "--adopt", "lib/a.js"], {
			root: repo(),
			expand: (argv: string[]) => h.plan(argv),
			out: { write: () => true },
			spawnFn,
		});
		const { args, env: seen } = firstCall(calls);
		expect(readLaunch(seen).admissible).toBe(true);
		expect(readLaunch(seen).changedPaths).toEqual(["lib/a.js"]);
		expect(readLaunch(seen).base).toBeNull();
		expect(args).toContain("scripts/a.test.ts");
		expect(args).not.toContain("--adopt");
	});

	async function adoptLaunch(
		argv: string[],
		loadEdges: () => Record<string, string[]>,
		{ code = 0, closed = 0 } = {},
	) {
		let shut = closed;
		const sleepFn = vi.fn(() => Promise.resolve());
		const probeConfig = path.join(mkScratchDir("adopt-queue-"), "probe.mts");
		dirs.push(path.dirname(probeConfig));
		const { spawnFn, calls } = spawnReturning({ code });
		const joined = vi.fn();
		const err: string[] = [];
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			const got = await main(argv, {
				spawnFn,
				root: repo(),
				fs: fakeFs(),
				execFn: (_f: string, words: string[]) =>
					words[0] === "list" ? "scripts/a.test.ts\n" : "",
				loadEdges,
				renderEdges: () => ({}),
				probeConfig,
				out: { write: () => true },
				err: { write: (s: string) => err.push(s) },
				queueDir: qdir(),
				queueFs: { ...fs, writeFileSync: joined },
				queueLog: null,
				gate: () => (shut-- > 0 ? { limb: "count" } : null),
				sleepFn,
			});
			return {
				code: got,
				joined,
				sleepFn,
				...firstCallIfAny(calls),
				err: err.join(""),
			};
		} finally {
			stdout.mockRestore();
		}
	}

	it("waits its turn with --queue after its paths, then runs the adoption and nothing else (#2715)", async () => {
		const got = await adoptLaunch(
			["--adopt", "docs/x.md", "--queue"],
			() => ({ "docs/x.md": ["scripts/reader.test.ts"] }),
			{ closed: 2 },
		);
		expect(got.code).toBe(0);
		expect(got.joined).toHaveBeenCalledTimes(1);
		expect(got.sleepFn).toHaveBeenCalledTimes(2);
		expect(got.args).toEqual([
			"run",
			"--passWithNoTests",
			"scripts/a.test.ts",
			"scripts/reader.test.ts",
		]);
		expect(readLaunch(got.env).admissible).toBe(true);
		expect(readLaunch(got.env).changedPaths).toEqual(["docs/x.md"]);
	});

	it("refuses, spawning nothing, where the manifest cannot be read, rather than handing vitest `--adopt` (#2715)", async () => {
		for (const argv of [
			["--adopt", "docs/x.md"],
			["--adopt", "docs/x.md", "--queue"],
		]) {
			const got = await adoptLaunch(argv, () => {
				throw new Error("ENOENT");
			});
			expect(got.code, argv.join(" ")).toBe(1);
			expect(got.args, argv.join(" ")).toBeUndefined();
			expect(got.err).toContain("NARROWING FAILED, SO NOTHING RAN");
			expect(got.err).toContain("generate-test-read-edges.js");
		}
	});

	it("passes the spawned vitest's non-zero exit back", async () => {
		const got = await adoptLaunch(["--adopt", "docs/x.md"], () => ({}), {
			code: 1,
		});
		expect(got.code).toBe(1);
	});
});
