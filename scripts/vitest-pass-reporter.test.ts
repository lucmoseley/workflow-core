// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineTemplate } from "./lib/git-fixture.ts";
import { CACHED_ENV, writeCachedHandoff } from "./lib/pass-store.js";
import { present } from "./lib/present-testkit.ts";
import { fillRunReport, takeRunReport } from "./lib/suite-handoff.js";
import { stubLaunch } from "./lib/suite-handoff-testkit.ts";
import { readFailures, readMarkers } from "./lib/test-pass-marker.js";
import TestPassReporter from "./vitest-pass-reporter.js";

type State = "passed" | "skipped" | "failed";

const buildTestModule = (moduleId: string, states: State[]) => ({
	moduleId,
	children: {
		allTests: () => states.map((state) => ({ result: () => ({ state }) })),
	},
});

const buildWithSuiteHookError = <M extends { children: object }>(
	module: M,
) => ({
	...module,
	children: {
		...module.children,
		allSuites: () => [
			{ errors: () => [] },
			{ errors: () => [new Error("beforeAll")] },
		],
	},
});

const buildCtx = (over: Record<string, unknown> = {}) => ({
	config: { testNamePattern: undefined },
	filenamePattern: [],
	globTestSpecifications: async () => [
		{ moduleId: "a.test.ts" },
		{ moduleId: "b.test.ts" },
	],
	...over,
});

async function captured(body: () => Promise<void>) {
	const original = process.stdout.write.bind(process.stdout);
	const out: string[] = [];
	process.stdout.write = ((chunk: string) => {
		out.push(String(chunk));
		return true;
	}) as typeof process.stdout.write;
	try {
		await body();
	} finally {
		process.stdout.write = original;
	}
	return out.join("");
}

async function withStderr(
	write: (chunk: string) => boolean,
	body: () => Promise<string>,
) {
	const original = process.stderr.write.bind(process.stderr);
	process.stderr.write = write as typeof process.stderr.write;
	try {
		return await body();
	} finally {
		process.stderr.write = original;
	}
}

const run = async (
	reporter: TestPassReporter,
	modules: unknown[],
	reason = "passed",
	errors: unknown[] = [],
) => reporter.onTestRunEnd(modules, errors, reason);

const EMPTY_SELECTION_FILTER = "wfc-empty-selection";

beforeEach(() => {
	stubLaunch({});
});

afterEach(() => {
	takeRunReport();
});

describe("the verdict the reporter records", () => {
	it("is green only where the run passed with no unhandled error", async () => {
		const r = new TestPassReporter();
		r.onInit(buildCtx());
		await captured(() => run(r, [buildTestModule("a.test.ts", ["passed"])]));
		expect(takeRunReport().outcome).toBe(true);
	});

	it("is not green where an error landed outside any test", async () => {
		const r = new TestPassReporter();
		r.onInit(buildCtx());
		await captured(() =>
			run(r, [buildTestModule("a.test.ts", ["passed"])], "passed", [
				new Error("boom"),
			]),
		);
		expect(takeRunReport().outcome).toBe(false);
	});
});

describe("the scope the reporter records (mantahostels#1230)", () => {
	it("counts each test by the state it finished in", async () => {
		const r = new TestPassReporter();
		r.onInit(buildCtx());
		await captured(() =>
			run(r, [
				buildTestModule("a.test.ts", ["passed", "skipped"]),
				buildTestModule("b.test.ts", ["failed", "passed"]),
			]),
		);
		const scope = present(takeRunReport().scope);
		expect(scope).toMatchObject({
			tests: 4,
			passed: 2,
			skipped: 1,
			failed: 1,
			modulesRun: 2,
			modulesTotal: 2,
		});
	});

	it("counts one file run under two pools once, so a full run reads full", async () => {
		const r = new TestPassReporter();
		r.onInit(
			buildCtx({
				globTestSpecifications: async () => [
					{ moduleId: "a.test.ts" },
					{ moduleId: "a.test.ts" },
					{ moduleId: "b.test.ts" },
				],
			}),
		);
		await captured(() =>
			run(r, [
				buildTestModule("a.test.ts", ["passed"]),
				buildTestModule("a.test.ts", ["passed"]),
				buildTestModule("b.test.ts", ["passed"]),
			]),
		);
		const scope = present(takeRunReport().scope);
		expect(scope.modulesRun).toBe(2);
		expect(scope.modulesTotal).toBe(2);
	});

	it("carries the name filter and the path filters it was narrowed by", async () => {
		const r = new TestPassReporter();
		r.onInit(
			buildCtx({
				config: { testNamePattern: /ref/ },
				filenamePattern: ["a.test.ts"],
			}),
		);
		await captured(() => run(r, [buildTestModule("a.test.ts", ["passed"])]));
		const scope = present(takeRunReport().scope);
		expect(scope.nameFilter).toBe("/ref/");
		expect(scope.fileFilters).toEqual(["a.test.ts"]);
	});

	it("carries the --changed ref off the vitest config, which no path filter records", async () => {
		const r = new TestPassReporter();
		r.onInit(
			buildCtx({ config: { testNamePattern: undefined, changed: "HEAD~1" } }),
		);
		await captured(() => run(r, [buildTestModule("a.test.ts", ["passed"])]));
		expect(present(takeRunReport().scope).changed).toBe("HEAD~1");
	});

	it("carries a bare --changed flag as true, not just a ref string", async () => {
		const r = new TestPassReporter();
		r.onInit(
			buildCtx({ config: { testNamePattern: undefined, changed: true } }),
		);
		await captured(() => run(r, [buildTestModule("a.test.ts", ["passed"])]));
		expect(present(takeRunReport().scope).changed).toBe(true);
	});

	it("records no --changed ref where the config carried none", async () => {
		const r = new TestPassReporter();
		r.onInit(buildCtx());
		await captured(() => run(r, [buildTestModule("a.test.ts", ["passed"])]));
		expect(present(takeRunReport().scope).changed).toBeNull();
	});

	it("carries the --shard index and count off the vitest config", async () => {
		const r = new TestPassReporter();
		r.onInit(
			buildCtx({
				config: { testNamePattern: undefined, shard: { index: 2, count: 2 } },
			}),
		);
		await captured(() => run(r, [buildTestModule("a.test.ts", ["passed"])]));
		expect(present(takeRunReport().scope).shard).toEqual({
			index: 2,
			count: 2,
		});
	});

	it("records no shard on an unsharded run", async () => {
		const r = new TestPassReporter();
		r.onInit(buildCtx());
		await captured(() => run(r, [buildTestModule("a.test.ts", ["passed"])]));
		expect(present(takeRunReport().scope)).not.toHaveProperty("shard");
	});
});

describe("the line the reporter prints", () => {
	it("names the corpus denominator on a narrowed run", async () => {
		const r = new TestPassReporter();
		r.onInit(buildCtx({ filenamePattern: ["a.test.ts"] }));
		const out = await captured(() =>
			run(r, [buildTestModule("a.test.ts", ["passed", "skipped"])]),
		);
		expect(out).toContain("FILTERED RUN");
		expect(out).toContain("1 of 2 tests in 1 of 2 files");
	});

	it("says nothing at all on a full run", async () => {
		const r = new TestPassReporter();
		r.onInit(buildCtx());
		const out = await captured(() =>
			run(r, [
				buildTestModule("a.test.ts", ["passed"]),
				buildTestModule("b.test.ts", ["passed"]),
			]),
		);
		expect(out).toBe("");
	});
});

describe("a scope the reporter cannot read", () => {
	it("records none and says so, rather than throwing out of a green run", async () => {
		const r = new TestPassReporter();
		r.onInit(
			buildCtx({
				globTestSpecifications: async () => {
					throw new Error("glob refused");
				},
			}),
		);
		const out = await captured(() =>
			expect(
				run(r, [buildTestModule("a.test.ts", ["passed"])]),
			).resolves.toBeUndefined(),
		);
		const report = takeRunReport();
		expect(report.scope).toBeNull();
		expect(report.outcome).toBe(true);
		expect(out).toContain("SCOPE UNRECORDED (mantahostels#1230)");
	});

	it("still names the files the pass store cached on that line (#4894)", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cached-"));
		const source = {
			sha: "c".repeat(40),
			at: "2026-11-09T10:00:00.000Z",
			tree: null,
		};
		const env = writeCachedHandoff(
			[{ file: "b.test.ts", reads: ["b.test.ts"], source }],
			path.join(dir, "cached.json"),
		);
		vi.stubEnv(CACHED_ENV, present(env)[CACHED_ENV]);
		const r = new TestPassReporter();
		r.onInit(
			buildCtx({
				globTestSpecifications: async () => {
					throw new Error("glob refused");
				},
			}),
		);
		try {
			const out = await captured(() =>
				run(r, [buildTestModule("a.test.ts", ["passed"])]),
			);
			expect(out).toMatch(
				/SCOPE UNRECORDED .*glob refused; 1 cached, not run .*: b\.test\.ts/,
			);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("still records the verdict where a module refuses to enumerate its tests", async () => {
		const r = new TestPassReporter();
		r.onInit(buildCtx());
		await captured(() =>
			run(r, [
				{
					moduleId: "a.test.ts",
					children: {
						allTests: () => {
							throw new Error("collection refused");
						},
					},
				},
			]),
		);
		const report = takeRunReport();
		expect(report.scope).toBeNull();
		expect(report.outcome).toBe(true);
	});
});

describe("the failing files the reporter records (mantahostels#1942)", () => {
	const buildNamed = (moduleId: string, tests: [string, State][]) => ({
		moduleId,
		children: {
			allTests: () =>
				tests.map(([name, state]) => ({ name, result: () => ({ state }) })),
		},
	});

	it("names every failing file and test", async () => {
		const reporter = new TestPassReporter();
		reporter.onInit(buildCtx());
		await captured(() =>
			run(
				reporter,
				[
					buildNamed("a.test.ts", [
						["holds the line", "failed"],
						["is fine", "passed"],
					]),
					buildNamed("b.test.ts", [["also breaks", "failed"]]),
				],
				"failed",
			),
		);

		expect(takeRunReport().scope?.failures).toEqual([
			{ file: "a.test.ts", tests: ["holds the line"] },
			{ file: "b.test.ts", tests: ["also breaks"] },
		]);
	});

	it("groups several failures in one file under that one file", async () => {
		const reporter = new TestPassReporter();
		reporter.onInit(buildCtx());
		await captured(() =>
			run(
				reporter,
				[
					buildNamed("a.test.ts", [
						["first", "failed"],
						["second", "failed"],
					]),
				],
				"failed",
			),
		);

		expect(takeRunReport().scope?.failures).toEqual([
			{ file: "a.test.ts", tests: ["first", "second"] },
		]);
	});

	it("counts on a red the unhandled errors and the files that errored outside any test", async () => {
		const reporter = new TestPassReporter();
		reporter.onInit(buildCtx());
		await captured(() =>
			run(
				reporter,
				[
					buildTestModule("a.test.ts", ["failed"]),
					{
						...buildTestModule("b.test.ts", []),
						errors: () => [new Error("import")],
					},
				],
				"failed",
				[new Error("unhandled")],
			),
		);

		expect(takeRunReport().scope?.errors).toBe(2);
	});

	it("counts a file whose suite hook failed among the errors, though its tests read skipped (#7978)", async () => {
		const reporter = new TestPassReporter();
		reporter.onInit(buildCtx());
		await captured(() =>
			run(
				reporter,
				[
					buildWithSuiteHookError(
						buildTestModule("a.test.ts", ["skipped", "skipped", "passed"]),
					),
				],
				"failed",
			),
		);

		expect(takeRunReport().scope?.errors).toBe(1);
	});

	it("writes errors: 0 on a red with no module or unhandled error", async () => {
		const reporter = new TestPassReporter();
		reporter.onInit(buildCtx());
		await captured(() =>
			run(reporter, [buildTestModule("a.test.ts", ["failed"])], "failed"),
		);

		expect(takeRunReport().scope?.errors).toBe(0);
	});

	it("writes no failures key at all on a green run", async () => {
		const reporter = new TestPassReporter();
		reporter.onInit(buildCtx());
		await captured(() =>
			run(reporter, [buildTestModule("a.test.ts", ["passed", "passed"])]),
		);

		expect(present(takeRunReport().scope)).not.toHaveProperty("failures");
	});

	it("records a failing module with no id rather than throwing", async () => {
		const reporter = new TestPassReporter();
		reporter.onInit(buildCtx());
		await captured(() =>
			run(
				reporter,
				[
					{
						children: {
							allTests: () => [
								{
									name: "nameless module",
									result: () => ({ state: "failed" }),
								},
							],
						},
					},
				],
				"failed",
			),
		);

		expect(takeRunReport().scope?.failures).toEqual([
			{ file: "(unknown module)", tests: ["nameless module"] },
		]);
	});
});

describe("the run's start", () => {
	it("is stamped when a run begins", () => {
		const before = Date.now();

		new TestPassReporter().onTestRunStart();

		const stamped = present(takeRunReport().startedAtMs);
		expect(stamped).toBeGreaterThanOrEqual(before);
		expect(stamped).toBeLessThanOrEqual(Date.now());
	});

	it("re-stamps on every run, so a watch session's second re-run is not timed from its first", () => {
		const reporter = new TestPassReporter();

		reporter.onTestRunStart();
		const first = present(takeRunReport().startedAtMs);
		fillRunReport({ startedAtMs: first - 60_000 });
		reporter.onTestRunStart();

		expect(present(takeRunReport().startedAtMs)).toBeGreaterThan(
			first - 60_000,
		);
	});
});

describe("the run's span", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("is the monotonic time from the run's start to its end (#2829)", async () => {
		vi.useFakeTimers({ toFake: ["performance"] });
		const r = new TestPassReporter();
		r.onInit(buildCtx());
		r.onTestRunStart();
		vi.advanceTimersByTime(394_070);
		await captured(() => run(r, [buildTestModule("a.test.ts", ["passed"])]));

		expect(takeRunReport().elapsedMs).toBe(394_070);
	});

	it("is unknown where the run's start was never seen (#2829)", async () => {
		const r = new TestPassReporter();
		r.onInit(buildCtx());
		await captured(() => run(r, [buildTestModule("a.test.ts", ["passed"])]));

		expect(takeRunReport().elapsedMs).toBeNull();
	});
});

describe("whether a filtered run is admissible (mantahostels#2146, mantahostels#2207)", () => {
	it("records the launcher's flag on the scope", async () => {
		stubLaunch({ admissible: true });
		const r = new TestPassReporter();
		r.onInit(buildCtx({ filenamePattern: ["a.test.ts"] }));
		await captured(() => run(r, [buildTestModule("a.test.ts", ["passed"])]));
		expect(present(takeRunReport().scope).admissible).toBe(true);
	});

	it("leaves the field off where nothing set the flag", async () => {
		const r = new TestPassReporter();
		r.onInit(buildCtx({ filenamePattern: ["a.test.ts"] }));
		await captured(() => run(r, [buildTestModule("a.test.ts", ["passed"])]));
		expect(present(takeRunReport().scope)).not.toHaveProperty("admissible");
	});

	it("leaves the field off where the launch says not admissible", async () => {
		stubLaunch({ admissible: false });
		const r = new TestPassReporter();
		r.onInit(buildCtx({ filenamePattern: ["a.test.ts"] }));
		await captured(() => run(r, [buildTestModule("a.test.ts", ["passed"])]));
		expect(present(takeRunReport().scope)).not.toHaveProperty("admissible");
	});
});

describe("why a full run was full (mantahostels#3207)", () => {
	it("records the launcher's reason on the scope", async () => {
		stubLaunch({ full: true });
		const r = new TestPassReporter();
		r.onInit(buildCtx());
		await captured(() => run(r, [buildTestModule("a.test.ts", ["passed"])]));
		expect(present(takeRunReport().scope).full).toBe(true);
	});

	it("leaves the field off where nothing set the reason", async () => {
		const r = new TestPassReporter();
		r.onInit(buildCtx());
		await captured(() => run(r, [buildTestModule("a.test.ts", ["passed"])]));
		expect(present(takeRunReport().scope)).not.toHaveProperty("full");
	});
});

describe("why the SESSION typed --full=<cause> (#182)", () => {
	it("carries the session's cause beside the flag reason", async () => {
		stubLaunch({ full: true, fullCause: "coverage" });
		const r = new TestPassReporter();
		r.onInit(buildCtx());
		await captured(() => run(r, [buildTestModule("a.test.ts", ["passed"])]));
		const scope = present(takeRunReport().scope);
		expect(scope.full).toBe(true);
		expect(scope.fullCause).toBe("coverage");
	});

	it("records fullCause: null where the launch carries no cause", async () => {
		stubLaunch({ full: true });
		const r = new TestPassReporter();
		r.onInit(buildCtx());
		await captured(() => run(r, [buildTestModule("a.test.ts", ["passed"])]));
		expect(present(takeRunReport().scope).fullCause).toBeNull();
	});

	it("carries no fullCause at all where `full` itself is absent", async () => {
		stubLaunch({ fullCause: "coverage" });
		const r = new TestPassReporter();
		r.onInit(buildCtx());
		await captured(() => run(r, [buildTestModule("a.test.ts", ["passed"])]));
		expect(present(takeRunReport().scope)).not.toHaveProperty("fullCause");
	});
});

describe("which command started the run (mantahostels#2303)", () => {
	const scopeWith = async (launch: Record<string, unknown>) => {
		stubLaunch(launch);
		const r = new TestPassReporter();
		r.onInit(buildCtx({ filenamePattern: ["a.test.ts"] }));
		await captured(() => run(r, [buildTestModule("a.test.ts", ["passed"])]));
		return present(takeRunReport().scope);
	};

	it("records the route flag independently of the gate verdict", async () => {
		expect(await scopeWith({ viaChanged: true })).toMatchObject({
			viaChanged: true,
		});
	});

	it("tells a failed test:changed launch from a hand-typed file list", async () => {
		const failed = await scopeWith({ viaChanged: true, admissible: false });
		expect(failed.viaChanged).toBe(true);
		expect(failed).not.toHaveProperty("admissible");
		expect(await scopeWith({})).not.toHaveProperty("viaChanged");
	});

	it("leaves the field off where the launch says not via test:changed", async () => {
		expect(await scopeWith({ viaChanged: false })).not.toHaveProperty(
			"viaChanged",
		);
	});

	it("records a touched-test run, for the ledger's kind (#2930)", async () => {
		expect(await scopeWith({ touched: true })).toMatchObject({
			touched: true,
		});
		expect(await scopeWith({})).not.toHaveProperty("touched");
	});

	it("records the tests a touched run left to the lander, an empty list included, and none off any other run (#4967)", async () => {
		expect(
			await scopeWith({ touched: true, leftOut: ["lib/b.test.ts"] }),
		).toMatchObject({ leftOut: ["lib/b.test.ts"] });
		expect(await scopeWith({ touched: true, leftOut: [] })).toMatchObject({
			leftOut: [],
		});
		expect(await scopeWith({})).not.toHaveProperty("leftOut");
	});

	it("records a bounded touched run's pre-bound selection size, and none off an unbounded run (#5878)", async () => {
		expect(
			await scopeWith({
				touched: true,
				leftOut: ["lib/b.test.ts"],
				boundedFrom: 121,
			}),
		).toMatchObject({ leftOut: ["lib/b.test.ts"], boundedFrom: 121 });
		expect(
			await scopeWith({ touched: true, leftOut: [], boundedFrom: null }),
		).not.toHaveProperty("boundedFrom");
	});

	it("records the base a touched run's selection took, and none off any other run (#5320)", async () => {
		expect(
			await scopeWith({ touched: true, touchedBase: "head" }),
		).toMatchObject({ touchedBase: "head" });
		expect(
			await scopeWith({ touched: true, touchedBase: "merge-base" }),
		).toMatchObject({ touchedBase: "merge-base" });
		expect(await scopeWith({})).not.toHaveProperty("touchedBase");
	});

	it("records the admission weight the run carried, for the ledger (#2931)", async () => {
		expect(
			await scopeWith({ resolvedFiles: 485, wholeSlot: true }),
		).toMatchObject({ resolvedFiles: 485, wholeSlot: true });
		const part = await scopeWith({ resolvedFiles: 3, wholeSlot: false });
		expect(part).toMatchObject({ resolvedFiles: 3 });
		expect(part).not.toHaveProperty("wholeSlot");
		expect(await scopeWith({})).not.toHaveProperty("resolvedFiles");
	});
});

describe("the closure the reporter records (#189)", () => {
	let root: string;
	const dirs: string[] = [];
	afterEach(() => {
		for (const d of dirs.splice(0))
			fs.rmSync(d, { recursive: true, force: true });
	});

	interface Node {
		file: string | null;
		importedModules: Node[];
	}
	const buildNode = (
		file: string | null,
		...importedModules: Node[]
	): Node => ({
		file,
		importedModules,
	});

	function scratch(
		edges: Record<string, string[]>,
		graph: Record<string, Node> = {},
	) {
		root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "closure-")));
		dirs.push(root);
		fs.mkdirSync(path.join(root, "docs"));
		fs.writeFileSync(
			path.join(root, "docs", "test-read-edges.json"),
			JSON.stringify({ edges }),
		);
		const project = {
			vite: {
				environments: {
					ssr: { moduleGraph: { getModuleById: (id: string) => graph[id] } },
				},
			},
		};
		const buildWithProject = (moduleId: string, states: State[]) => ({
			...buildTestModule(moduleId, states),
			project,
		});
		return { withProject: buildWithProject };
	}

	const repoEdges: Record<string, string[]>[] = [
		{},
		{ "docs/x.md": ["a.test.ts"] },
	];
	const repoTemplate = defineTemplate(
		Object.fromEntries(
			repoEdges.map((edges) => [
				JSON.stringify(edges),
				(dir: string) => {
					const git = (...args: string[]) =>
						execFileSync("git", args, { cwd: dir, stdio: "ignore" });
					fs.mkdirSync(path.join(dir, "docs"));
					fs.writeFileSync(
						path.join(dir, "docs", "test-read-edges.json"),
						JSON.stringify({ edges }),
					);
					fs.writeFileSync(path.join(dir, ".gitignore"), ".claude/\n");
					git("init", "-q", ".");
					git(
						"-c",
						"user.email=t@example.com",
						"-c",
						"user.name=t",
						"add",
						".",
					);
					git(
						"-c",
						"user.email=t@example.com",
						"-c",
						"user.name=t",
						"commit",
						"-qm",
						"base",
					);
				},
			]),
		),
	);

	function scratchRepo(edges: Record<string, string[]> = {}) {
		const made = scratch(edges);
		repoTemplate.instantiate(root, JSON.stringify(edges));
		return made;
	}

	const vitest = (over: Record<string, unknown> = {}) =>
		buildCtx({
			config: { testNamePattern: undefined, root },
			vite: { config: { configFile: path.join(root, "vitest.config.ts") } },
			filenamePattern: ["a.test.ts"],
			...over,
		});

	it("records '*' for a full run without walking anything", async () => {
		scratch({});
		const r = new TestPassReporter();
		r.onInit(vitest({ filenamePattern: [] }));
		await captured(() =>
			run(r, [
				buildTestModule("a.test.ts", ["passed"]),
				buildTestModule("b.test.ts", ["passed"]),
			]),
		);
		expect(present(takeRunReport().attestation)).toEqual({ closure: "*" });
	});

	it("records the launch's base beside a full run's '*', so a full red can be classed (#3646)", async () => {
		scratch({});
		const r = new TestPassReporter();
		r.onInit(vitest({ filenamePattern: [] }));
		stubLaunch({ full: true, base: "b".repeat(40) });
		await captured(() =>
			run(r, [
				buildTestModule("a.test.ts", ["passed"]),
				buildTestModule("b.test.ts", ["passed"]),
			]),
		);
		expect(present(takeRunReport().attestation)).toEqual({
			closure: "*",
			base: "b".repeat(40),
		});
	});

	it("unions the graph walk, the manifest's mapped documents and the roots, repo-relative and sorted", async () => {
		const graph: Record<string, Node> = {};
		const { withProject } = scratch(
			{
				"docs/read-by-a.md": ["a.test.ts"],
				"docs/read-by-nobody-run.md": ["z.test.ts"],
			},
			graph,
		);
		const id = path.join(root, "a.test.ts");
		const helper = buildNode(path.join(root, "lib", "helper.ts"));
		const dep = buildNode(
			path.join(root, "node_modules", "vitest", "index.js"),
		);
		const outside = buildNode(path.join(os.tmpdir(), "outside.ts"));
		const cyclic = buildNode(id, helper, dep, outside);
		helper.importedModules.push(cyclic);
		graph[id] = cyclic;
		const r = new TestPassReporter();
		r.onInit(vitest());
		stubLaunch({ changedPaths: ["lib/helper.ts"], base: "b".repeat(40) });
		await captured(() => run(r, [withProject(id, ["passed"])]));
		expect(present(takeRunReport().attestation)).toEqual({
			closure: [
				"a.test.ts",
				"docs/read-by-a.md",
				"lib/helper.ts",
				"package.json",
				"vitest.config.ts",
			],
			selected: ["a.test.ts"],
			changedPaths: ["lib/helper.ts"],
			base: "b".repeat(40),
			imports: { "a.test.ts": ["lib/helper.ts"] },
			roots: ["package.json", "vitest.config.ts"],
		});
	});

	it("folds the files the launcher cached in as selected tests reading their source rows' inputs (#4790)", async () => {
		const graph: Record<string, Node> = {};
		const { withProject } = scratch({}, graph);
		const id = path.join(root, "a.test.ts");
		graph[id] = buildNode(id);
		const handoff = path.join(root, "cached.json");
		const source = {
			sha: "c".repeat(40),
			at: "2026-11-09T10:00:00.000Z",
			tree: null,
		};
		const env = writeCachedHandoff(
			[{ file: "b.test.ts", reads: ["b.test.ts", "lib/b.js"], source }],
			handoff,
		);
		vi.stubEnv(CACHED_ENV, present(env)[CACHED_ENV]);
		const r = new TestPassReporter();
		r.onInit(vitest());
		stubLaunch({ changedPaths: [], base: null });
		await captured(() => run(r, [withProject(id, ["passed"])]));
		expect(present(takeRunReport().attestation)).toMatchObject({
			closure: expect.arrayContaining(["a.test.ts", "b.test.ts", "lib/b.js"]),
			selected: ["a.test.ts", "b.test.ts"],
			imports: { "a.test.ts": [], "b.test.ts": ["lib/b.js"] },
			cached: [{ file: "b.test.ts", sha: source.sha, at: source.at }],
		});
	});

	it("names the cached files on its FILTERED RUN line, which a tail keeps (#4894)", async () => {
		const graph: Record<string, Node> = {};
		const { withProject } = scratch({}, graph);
		const id = path.join(root, "a.test.ts");
		graph[id] = buildNode(id);
		const handoff = path.join(root, "cached.json");
		const source = {
			sha: "c".repeat(40),
			at: "2026-11-09T10:00:00.000Z",
			tree: null,
		};
		const env = writeCachedHandoff(
			[{ file: "b.test.ts", reads: ["b.test.ts", "lib/b.js"], source }],
			handoff,
		);
		vi.stubEnv(CACHED_ENV, present(env)[CACHED_ENV]);
		const r = new TestPassReporter();
		r.onInit(vitest());
		stubLaunch({ changedPaths: [], base: null });
		const out = await captured(() => run(r, [withProject(id, ["passed"])]));
		expect(out).toMatch(/FILTERED RUN — .*1 cached, not run .*: b\.test\.ts/);
	});

	it("hands the pass store each file's own outcome and imports, and the config and setup closure (#4790)", async () => {
		const graph: Record<string, Node> = {};
		const { withProject } = scratch({}, graph);
		const a = path.join(root, "a.test.ts");
		const setup = path.join(root, "vitest.setup.ts");
		graph[a] = buildNode(a, buildNode(path.join(root, "lib", "helper.ts")));
		graph[setup] = buildNode(
			setup,
			buildNode(path.join(root, "lib", "env.ts")),
		);
		const r = new TestPassReporter();
		r.onInit(
			vitest({
				config: { testNamePattern: undefined, root, setupFiles: [setup] },
			}),
		);
		await captured(() =>
			run(
				r,
				[
					withProject(a, ["passed", "skipped"]),
					withProject(path.join(root, "b.test.ts"), ["passed", "failed"]),
				],
				"failed",
			),
		);
		expect(present(takeRunReport().files)).toEqual({
			results: [
				{ file: "a.test.ts", outcome: "pass", imports: ["lib/helper.ts"] },
				{ file: "b.test.ts", outcome: "fail", imports: [] },
			],
			shared: ["lib/env.ts", "vitest.config.ts", "vitest.setup.ts"],
			clean: true,
		});
	});

	it("hands the pass store a fail for a file whose suite hook failed, though its tests read skipped (#7978)", async () => {
		const { withProject } = scratch({});
		const r = new TestPassReporter();
		r.onInit(vitest({ config: { testNamePattern: undefined, root } }));
		await captured(() =>
			run(
				r,
				[
					buildWithSuiteHookError(
						withProject(path.join(root, "a.test.ts"), ["skipped", "passed"]),
					),
				],
				"failed",
			),
		);
		expect(present(takeRunReport().files).results).toEqual([
			{ file: "a.test.ts", outcome: "fail", imports: [] },
		]);
	});

	it.each([
		["interrupted", "interrupted", [], {}],
		["errored outside its files", "failed", [new Error("boom")], {}],
		["filtered by name", "passed", [], { testNamePattern: "only this" }],
		["stopped by a bail", "failed", [], { bail: 1 }],
		["updating snapshots", "passed", [], { update: true }],
	])(
		"marks a run %s as untrusted per file (#4790)",
		async (_name, reason, errors, config) => {
			const { withProject } = scratch({});
			const r = new TestPassReporter();
			r.onInit(
				vitest({ config: { testNamePattern: undefined, root, ...config } }),
			);
			await captured(() =>
				run(
					r,
					[withProject(path.join(root, "a.test.ts"), ["passed"])],
					reason,
					errors,
				),
			);
			expect(present(takeRunReport().files).clean).toBe(false);
		},
	);

	it("carries the manifest where a selected test reads it, as no root does (#799)", async () => {
		const { withProject } = scratch({
			"docs/test-read-edges.json": ["a.test.ts"],
		});
		const r = new TestPassReporter();
		r.onInit(vitest());
		await captured(() =>
			run(r, [withProject(path.join(root, "a.test.ts"), ["passed"])]),
		);
		expect(present(takeRunReport().attestation).closure).toContain(
			"docs/test-read-edges.json",
		);
	});

	it("records the instruments alone for a run that selected nothing (#189 §6)", async () => {
		scratchRepo({ "docs/x.md": ["a.test.ts"] });
		const r = new TestPassReporter();
		r.onInit(vitest({ filenamePattern: [EMPTY_SELECTION_FILTER] }));
		stubLaunch({ changedPaths: ["docs/notes.md"], base: "b".repeat(40) });
		await captured(() => run(r, []));
		const [marker] = readMarkers({ root });
		expect(marker).toMatchObject({
			closure: ["package.json", "vitest.config.ts"],
			selected: [],
			changedPaths: ["docs/notes.md"],
			base: "b".repeat(40),
		});
	});

	it("writes the marker itself for a run vitest gave no globalSetup (#189 §6)", async () => {
		scratchRepo();
		const r = new TestPassReporter();
		r.onInit(vitest({ filenamePattern: [EMPTY_SELECTION_FILTER] }));
		await captured(() => run(r, []));
		expect(readMarkers({ root })).toHaveLength(1);
		expect(readFailures({ root })).toHaveLength(0);
	});

	it("writes a red run that selected nothing to the fail store", async () => {
		scratchRepo();
		const r = new TestPassReporter();
		r.onInit(vitest({ filenamePattern: [EMPTY_SELECTION_FILTER] }));
		await withStderr(
			() => true,
			() => captured(() => run(r, [], "interrupted")),
		);
		expect(readMarkers({ root })).toHaveLength(0);
		expect(readFailures({ root })).toHaveLength(1);
	});

	it("leaves the write to the teardown where the run had a file", async () => {
		const { withProject } = scratchRepo();
		const r = new TestPassReporter();
		r.onInit(vitest());
		await captured(() =>
			run(r, [withProject(path.join(root, "a.test.ts"), ["passed"])]),
		);
		expect(readMarkers({ root })).toHaveLength(0);
		expect(takeRunReport().outcome).toBe(true);
	});

	it("says so, rather than throwing, where the empty-run write throws", async () => {
		scratchRepo();
		const r = new TestPassReporter();
		r.onInit(vitest({ filenamePattern: [EMPTY_SELECTION_FILTER] }));
		const out = await withStderr(
			() => {
				throw new Error("stderr closed");
			},
			() => captured(() => run(r, [], "interrupted")),
		);
		expect(out).toContain("MARKER UNWRITTEN (#189 §6)");
		expect(out).toContain("stderr closed");
	});

	it("still records the test itself and the manifest half where the graph has no node for it", async () => {
		const { withProject } = scratch({ "docs/x.md": ["a.test.ts"] });
		const r = new TestPassReporter();
		r.onInit(vitest());
		await captured(() =>
			run(r, [withProject(path.join(root, "a.test.ts"), ["passed"])]),
		);
		const got = present(takeRunReport().attestation);
		expect(got.closure).toContain("a.test.ts");
		expect(got.closure).toContain("docs/x.md");
		expect(got.changedPaths).toBeNull();
		expect(got.base).toBeNull();
	});

	it("records nothing and says so where the manifest cannot be read", async () => {
		const { withProject } = scratch({});
		fs.rmSync(path.join(root, "docs", "test-read-edges.json"));
		const r = new TestPassReporter();
		r.onInit(vitest());
		const out = await captured(() =>
			run(r, [withProject(path.join(root, "a.test.ts"), ["passed"])]),
		);
		const report = takeRunReport();
		expect(report.attestation).toBeNull();
		expect(out).toContain("CLOSURE UNRECORDED (#189)");
		expect(report.outcome).toBe(true);
	});

	it("records nothing where the manifest has no edges map, as the judge refuses it (#799)", async () => {
		const { withProject } = scratch({});
		fs.writeFileSync(path.join(root, "docs", "test-read-edges.json"), "{}");
		const r = new TestPassReporter();
		r.onInit(vitest());
		const out = await captured(() =>
			run(r, [withProject(path.join(root, "a.test.ts"), ["passed"])]),
		);
		expect(takeRunReport().attestation).toBeNull();
		expect(out).toContain("CLOSURE UNRECORDED (#189)");
	});

	it("never reddens the run: a reporter with no root records nothing and stays green", async () => {
		const r = new TestPassReporter();
		r.onInit(buildCtx({ filenamePattern: ["a.test.ts"] }));
		const out = await captured(() =>
			run(r, [buildTestModule("a.test.ts", ["passed"])]),
		);
		const report = takeRunReport();
		expect(report.attestation).toBeNull();
		expect(out).toContain("CLOSURE UNRECORDED (#189)");
		expect(report.outcome).toBe(true);
	});
});
