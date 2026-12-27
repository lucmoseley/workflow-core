// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defineTemplate, mkScratchDir } from "./git-fixture.ts";
import { noop } from "./noop.js";
import {
	type Arm,
	dispatch,
	gateSetOf,
	type Ports,
	type RowApart,
	type RowRan,
} from "./precommit-dispatch.js";
import { readStaged } from "./precommit-dispatch-ports.js";
import { buildRepoPorts, STOPPED_LINE } from "./precommit-gate-testkit.ts";
import { GATES } from "./precommit-gates.js";
import { signalStatus } from "./signal-status.js";

interface StubRow {
	id: string;
	lander?: "every" | "merge" | "batch" | "none";
	arm: Arm;
	when?: {
		routes?: string[];
		unlessRoutes?: string[];
		facts?: string[];
		unlessFacts?: string[];
	};
	needs?: string[];
	policy: "gate" | "warn";
	quietPass?: boolean;
	perCommit?: true;
	result?: { exit: number; stdout?: string; stderr?: string };
	throws?: "load" | "run";
}

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0))
		fs.rmSync(d, { recursive: true, force: true });
});

const git = (dir: string, ...args: string[]) =>
	execFileSync("git", args, { cwd: dir, encoding: "utf8" });

const SEEDED = defineTemplate((dir) => {
	git(dir, "init", "-q", ".");
	git(dir, "config", "user.email", "test@example.com");
	git(dir, "config", "user.name", "test");
	fs.writeFileSync(path.join(dir, "seed.txt"), "seed\n");
	git(dir, "add", "--", "seed.txt");
	git(dir, "commit", "-qm", "init");
});

function repo(
	committed: Record<string, string>,
	staged: Record<string, string | null>,
): string {
	const parent = mkScratchDir("precommit-dispatch-");
	dirs.push(parent);
	const dir = fs.realpathSync(SEEDED.instantiate(path.join(parent, "repo")));
	const write = (files: Record<string, string | null>) => {
		for (const [rel, body] of Object.entries(files)) {
			const abs = path.join(dir, rel);
			if (body === null) {
				git(dir, "rm", "-q", "--", rel);
				continue;
			}
			fs.mkdirSync(path.dirname(abs), { recursive: true });
			fs.writeFileSync(abs, body);
			git(dir, "add", "--", rel);
		}
	};
	if (Object.keys(committed).length > 0) {
		write(committed);
		git(dir, "commit", "-qm", "committed");
	}
	write(staged);
	return dir;
}

const buildRow = (id: string, more: Partial<StubRow> = {}): StubRow => ({
	id,
	lander: "batch",
	arm: { always: true },
	policy: "gate",
	result: { exit: 0, stdout: `${id} out\n`, stderr: `${id} err\n` },
	...more,
});

async function run(
	rows: StubRow[],
	opts: {
		dir?: string;
		gates?: "commit" | "range" | "all" | "merge" | "batch";
		computed?: Record<string, string[] | Error>;
		signalIn?: string;
		stagedFails?: "git" | "signal";
		route?: string | null | Error;
		facts?: string[];
		voice?: { hook: string; noun: string };
	} = {},
) {
	let stagedReads = 0;
	const dir = opts.dir ?? repo({}, { "a.txt": "a\n" });
	const ran: string[] = [];
	let caught: number | null =
		opts.stagedFails === "signal" ? signalStatus("SIGTERM") : null;
	let out = "";
	let err = "";
	const exit = await dispatch({
		rows,
		gates: opts.gates ?? "all",
		...(opts.voice && { voice: opts.voice }),
		ports: buildRepoPorts(dir, {
			staged: () => {
				stagedReads++;
				if (opts.stagedFails) throw new Error("git will not list them");
				return readStaged(dir);
			},
			...("route" in opts && {
				route: () => {
					if (opts.route instanceof Error) throw opts.route;
					return opts.route ?? null;
				},
			}),
			fact: (name: string) => opts.facts?.includes(name) ?? false,
			computed: (name: string) => {
				const list = opts.computed?.[name] ?? [];
				if (list instanceof Error) throw list;
				return list;
			},
			load: (r: StubRow) => {
				if (r.throws === "load") throw new Error(`${r.id} will not load`);
				return () => {
					ran.push(r.id);
					if (r.id === opts.signalIn) caught = signalStatus("SIGTERM");
					if (r.throws === "run") throw new Error(`${r.id} blew up`);
					return {
						exit: r.result?.exit ?? 0,
						stdout: r.result?.stdout ?? "",
						stderr: r.result?.stderr ?? "",
					};
				};
			},
			write: (fd: number, text: string) => {
				if (fd === 1) out += text;
				else err += text;
			},
			interrupted: async () => caught,
		}),
	});
	return { exit, ran, out, err, stagedReads };
}

describe("arming", () => {
	it("runs an always row on any commit", async () => {
		expect((await run([buildRow("a")])).ran).toEqual(["a"]);
	});

	it("runs a pattern row only where a staged path matches", async () => {
		const rows = [
			buildRow("docs", { arm: { pattern: /^docs\// } }),
			buildRow("app", { arm: { pattern: /^app\// } }),
		];
		const dir = repo({}, { "docs/a.md": "a\n" });
		expect((await run(rows, { dir })).ran).toEqual(["docs"]);
	});

	it("arms on a rename's old path, as staged_names' --no-renames does (#1483)", async () => {
		const dir = repo({ "docs/a.md": "a\n" }, {});
		execFileSync("git", ["mv", "docs/a.md", "b.md"], { cwd: dir });
		const r = await run([buildRow("docs", { arm: { pattern: /^docs\// } })], {
			dir,
		});
		expect(r.ran).toEqual(["docs"]);
	});

	it("runs a computed row where a member of its list is staged, and not otherwise", async () => {
		const rows = [buildRow("pool", { arm: { computed: "pool" } })];
		const dir = repo({}, { "CLAUDE.md": "x\n" });
		expect(
			(await run(rows, { dir, computed: { pool: ["CLAUDE.md"] } })).ran,
		).toEqual(["pool"]);
		expect(
			(await run(rows, { dir, computed: { pool: ["AGENTS.md"] } })).ran,
		).toEqual([]);
	});

	it("runs a pattern row on its computed list too, where no path matches the pattern", async () => {
		const rows = [
			buildRow("budget", { arm: { pattern: /^docs\//, computed: "pool" } }),
		];
		const dir = repo({}, { "STYLE.md": "x\n" });
		expect(
			(await run(rows, { dir, computed: { pool: ["STYLE.md"] } })).ran,
		).toEqual(["budget"]);
		expect((await run(rows, { dir })).ran).toEqual([]);
		const docs = repo({}, { "docs/a.md": "x\n" });
		expect((await run(rows, { dir: docs })).ran).toEqual(["budget"]);
	});

	it("refuses as the row's BROKEN where its computed list cannot be read, arming the row on no guess", async () => {
		const r = await run(
			[buildRow("lister", { arm: { computed: "gone" } }), buildRow("after")],
			{ computed: { gone: new Error("the lister is gone") } },
		);
		expect(r.exit).toBe(2);
		expect(r.err).toBe(
			"pre-commit: the lister gate could not load: the lister is gone\nafter err\n",
		);
		expect(r.ran).toEqual(["after"]);
	});

	it("goes on past a warn row whose computed list cannot be read, naming it", async () => {
		const r = await run(
			[
				buildRow("lister", { arm: { computed: "gone" }, policy: "warn" }),
				buildRow("after"),
			],
			{ computed: { gone: new Error("the lister is gone") } },
		);
		expect(r.exit).toBe(0);
		expect(r.err).toContain(
			"pre-commit: the lister gate could not load: the lister is gone\n",
		);
		expect(r.ran).toEqual(["after"]);
	});

	it("narrows a live row to added or modified paths still on disk, as armed_live does", async () => {
		const live = [buildRow("wf", { arm: { pattern: /^wf\//, live: true } })];
		const added = repo({}, { "wf/a.yml": "a\n" });
		expect((await run(live, { dir: added })).ran).toEqual(["wf"]);

		const deleted = repo({ "wf/a.yml": "a\n" }, { "wf/a.yml": null });
		expect((await run(live, { dir: deleted })).ran).toEqual([]);

		const gone = repo({}, { "wf/a.yml": "a\n" });
		fs.rmSync(path.join(gone, "wf/a.yml"));
		expect((await run(live, { dir: gone })).ran).toEqual([]);
	});

	it("leaves workflow-permissions unarmed where a commit deletes the last workflow", async () => {
		const gate = GATES.find((g) => g.id === "workflow-permissions");
		expect(gate).toBeDefined();
		const rows = [buildRow("workflow-permissions", { arm: gate?.arm as Arm })];
		const wf = ".github/workflows/ci.yml";
		const deleted = repo({ [wf]: "on: push\n" }, { [wf]: null });
		expect((await run(rows, { dir: deleted })).ran).toEqual([]);
		const edited = repo({ [wf]: "on: push\n" }, { [wf]: "on: pull_request\n" });
		expect((await run(rows, { dir: edited })).ran).toEqual([
			"workflow-permissions",
		]);
	});

	it("arms ts-module-loads on an added program, and not on an edit, a move or a core-owned add: #8267 (a move and a core-owned add armed it)", async () => {
		const gate = GATES.find((g) => g.id === "ts-module-loads");
		expect(gate).toBeDefined();
		const rows = [buildRow("ts-module-loads", { arm: gate?.arm as Arm })];
		const program = "scripts/lib/x.js";
		const added = repo({}, { [program]: "x\n" });
		expect((await run(rows, { dir: added })).ran).toEqual(["ts-module-loads"]);
		const edited = repo({ [program]: "x\n" }, { [program]: "y\n" });
		expect((await run(rows, { dir: edited })).ran).toEqual([]);
		const moved = repo(
			{ [program]: "x\n" },
			{
				[program]: null,
				"scripts/lib/y.js": "x\n",
			},
		);
		expect((await run(rows, { dir: moved })).ran).toEqual([]);
		const core = repo({}, { "scripts/lib/resolve-core.js": "x\n" });
		expect((await run(rows, { dir: core })).ran).toEqual([]);
	});
});

describe("order and output", () => {
	it("runs rows in registry order, each one's output written as it finishes", async () => {
		const r = await run([buildRow("one"), buildRow("two"), buildRow("three")]);
		expect(r.ran).toEqual(["one", "two", "three"]);
		expect(r.out).toBe("one out\ntwo out\nthree out\n");
		expect(r.err).toBe("one err\ntwo err\nthree err\n");
	});

	it("runs every row past a gating red, exiting with the first red's code", async () => {
		const r = await run([
			buildRow("red", { result: { exit: 7, stderr: "FAIL: 1 finding(s)\n" } }),
			buildRow("between"),
			buildRow("broken", { result: { exit: 2, stderr: "BROKEN\n" } }),
		]);
		expect(r.exit).toBe(7);
		expect(r.ran).toEqual(["red", "between", "broken"]);
		expect(r.err).toBe("FAIL: 1 finding(s)\nbetween err\nBROKEN\n");
	});

	it("names a row as not run where one it needs refused, and runs it where that one passed", async () => {
		const reader = buildRow("reader", { needs: ["source"] });
		const refused = await run([
			buildRow("source", { result: { exit: 1 } }),
			reader,
			buildRow("after"),
		]);
		expect(refused.exit).toBe(1);
		expect(refused.ran).toEqual(["source", "after"]);
		expect(refused.err).toBe(
			"pre-commit: not run: the reader gate, which needs the source gate above to pass.\nafter err\n",
		);
		const passed = await run([buildRow("source"), reader]);
		expect(passed.ran).toEqual(["source", "reader"]);
	});

	it("passes when every armed row passes", async () => {
		expect((await run([buildRow("one"), buildRow("two")])).exit).toBe(0);
	});
});

describe("the exit alphabet", () => {
	it.each([
		[1, "FAIL"],
		[2, "BROKEN"],
		[7, "a program's own code"],
		[130, "128 + SIGINT"],
	])("exits %i on a row exiting it (%s)", async (code) => {
		const r = await run([
			buildRow("red", { result: { exit: code } }),
			buildRow("x"),
		]);
		expect(r.exit).toBe(code);
		expect(r.ran).toEqual(["red", "x"]);
	});
});

describe("a caught signal (#5188)", () => {
	it("lets the row it lands in finish, writing its output, and runs no row after", async () => {
		const r = await run([buildRow("one"), buildRow("hit"), buildRow("after")], {
			signalIn: "hit",
		});
		expect(r.exit).toBe(signalStatus("SIGTERM"));
		expect(r.ran).toEqual(["one", "hit"]);
		expect(r.err).toBe(`one err\nhit err\n${STOPPED_LINE}`);
	});

	it("exits 128 + n where it lands in the last row, which passed", async () => {
		const r = await run([buildRow("one"), buildRow("last")], {
			signalIn: "last",
		});
		expect(r.exit).toBe(signalStatus("SIGTERM"));
		expect(r.ran).toEqual(["one", "last"]);
	});

	it("outranks the red of the row it lands in, and of a warn row", async () => {
		const red = await run(
			[buildRow("hit", { result: { exit: 1 } }), buildRow("after")],
			{
				signalIn: "hit",
			},
		);
		expect(red.exit).toBe(signalStatus("SIGTERM"));
		const warn = await run(
			[
				buildRow("hit", { policy: "warn", result: { exit: 2 } }),
				buildRow("after"),
			],
			{ signalIn: "hit" },
		);
		expect(warn.exit).toBe(signalStatus("SIGTERM"));
		expect(warn.ran).toEqual(["hit"]);
	});
});

describe("rows run side by side", () => {
	const buildHeldRows = () => {
		const waiting = new Map<string, (judged: RowApart) => void>();
		const started: string[] = [];
		const judge = (row: { id: string }) =>
			new Promise<RowApart>((resolve) => {
				started.push(row.id);
				waiting.set(row.id, resolve);
			});
		const finish = async (id: string, ran: Partial<RowRan> = {}) => {
			waiting.get(id)?.({
				heard: [],
				verdict: { exit: 0, said: [[1, `${id}\n`]], stopped: null, ...ran },
			});
			await new Promise(setImmediate);
		};
		return { started, judge, finish };
	};

	const start = async (
		rows: StubRow[],
		atOnce: number,
		interrupted: () => Promise<number | null> = async () => null,
	) => {
		const { started, judge, finish } = buildHeldRows();
		let out = "";
		let err = "";
		const done = dispatch({
			rows,
			gates: "all",
			ports: {
				...buildRepoPorts(repo({}, {}), {
					load: () => {
						throw new Error("a row apart is not loaded here");
					},
					write: (fd: number, text: string) => {
						if (fd === 1) out += text;
						else err += text;
					},
					interrupted,
				}),
				apart: { atOnce, run: judge },
			},
		});
		await new Promise(setImmediate);
		return { started, finish, done, out: () => out, err: () => err };
	};

	const buildRows = (...ids: string[]) => ids.map((id) => buildRow(id));

	it("starts no more than its limit at once, and prints in row order whichever ends first", async () => {
		const r = await start(buildRows("a", "b", "c"), 2);
		expect(r.started).toEqual(["a", "b"]);
		await r.finish("b");
		expect(r.started).toEqual(["a", "b", "c"]);
		expect(r.out()).toBe("");
		await r.finish("a");
		expect(r.out()).toBe("a\nb\n");
		await r.finish("c");
		expect(await r.done).toBe(0);
		expect(r.out()).toBe("a\nb\nc\n");
	});

	it("exits with the first red in row order, not the first to end", async () => {
		const r = await start(buildRows("a", "b"), 2);
		await r.finish("b", { exit: 2 });
		await r.finish("a", { exit: 1 });
		expect(await r.done).toBe(1);
	});

	it("holds a row that needs another until every row ahead has ended", async () => {
		const rows = [
			...buildRows("a", "b"),
			buildRow("c", { needs: ["a"] }),
			buildRow("d"),
		];
		const r = await start(rows, 4);
		expect(r.started).toEqual(["a", "b"]);
		await r.finish("a", { exit: 1 });
		await r.finish("b");
		expect(r.started).toEqual(["a", "b", "d"]);
		await r.finish("d");
		expect(await r.done).toBe(1);
		expect(r.err()).toContain("the c gate, which needs the a gate above");
	});

	it("starts no row after a signal, and prints what the rows in hand found", async () => {
		const caught = [false];
		const r = await start(buildRows("a", "b", "c"), 2, async () =>
			caught[0] ? 143 : null,
		);
		caught[0] = true;
		await r.finish("a", { exit: 1 });
		await r.finish("b");
		expect(await r.done).toBe(143);
		expect(r.started).toEqual(["a", "b"]);
		expect(r.out()).toBe("a\nb\n");
	});

	it("stops on a signal only a row's own process caught", async () => {
		const r = await start(buildRows("a", "b"), 1);
		await r.finish("a", { stopped: 130 });
		expect(await r.done).toBe(130);
		expect(r.started).toEqual(["a"]);
	});

	it("starts no row where a signalled row's verdict lands while the dispatcher reads its own signals (#8611)", async () => {
		const reads: PromiseWithResolvers<null>[] = [];
		const r = await start(buildRows("a", "b", "c"), 2, () => {
			const read = Promise.withResolvers<null>();
			reads.push(read);
			if (reads.length !== 3) read.resolve(null);
			return read.promise;
		});
		await r.finish("a");
		expect(reads).toHaveLength(3);
		await r.finish("b", { stopped: 130 });
		reads[2]?.resolve(null);
		await new Promise(setImmediate);
		expect(r.started).toEqual(["a", "b"]);
		expect(await r.done).toBe(130);
	});
});

describe("the failure policy", () => {
	it("refuses BROKEN on a gate row that throws, naming it, and runs the rows after", async () => {
		const r = await run([
			buildRow("crash", { throws: "run" }),
			buildRow("after"),
		]);
		expect(r.exit).toBe(2);
		expect(r.err).toBe(
			"pre-commit: the crash gate threw: crash blew up\nafter err\n",
		);
		expect(r.ran).toEqual(["crash", "after"]);
	});

	it("refuses BROKEN on a gate row whose module will not load, naming it", async () => {
		const r = await run([
			buildRow("gone", { throws: "load" }),
			buildRow("after"),
		]);
		expect(r.exit).toBe(2);
		expect(r.err).toBe(
			"pre-commit: the gone gate could not load: gone will not load\nafter err\n",
		);
		expect(r.ran).toEqual(["after"]);
	});

	it.each([
		["drops a quiet row's pass", { exit: 0, stdout: "OK: 12 B\n" }, 0, ""],
		[
			"prints a quiet row's pass that WARNs",
			{ exit: 0, stdout: "OK: 12 B\n", stderr: "WARN: over cap\n" },
			0,
			"OK: 12 B\nWARN: over cap\n",
		],
		[
			"prints a quiet row's FAIL and refuses with its code",
			{ exit: 1, stderr: "FAIL: over cap\n" },
			1,
			"FAIL: over cap\n",
		],
		[
			"prints a quiet row's BROKEN and refuses with its code",
			{ exit: 2, stderr: "BROKEN: no git\n" },
			2,
			"BROKEN: no git\n",
		],
	])("%s", async (_name, result, exit, printed) => {
		const r = await run([buildRow("budget", { quietPass: true, result })]);
		expect(r.exit).toBe(exit);
		expect(r.out + r.err).toBe(printed);
	});

	it("prints a warn row's red and goes on, never refusing", async () => {
		const r = await run([
			buildRow("drift", {
				policy: "warn",
				result: { exit: 2, stderr: "BROKEN: drift\n" },
			}),
			buildRow("after"),
		]);
		expect(r.exit).toBe(0);
		expect(r.err).toBe("BROKEN: drift\nafter err\n");
		expect(r.ran).toEqual(["drift", "after"]);
	});

	it.each(["load", "run"] as const)(
		"prints one line for a warn row that throws at %s and goes on",
		async (at) => {
			const r = await run([
				buildRow("drift", { policy: "warn", throws: at }),
				buildRow("after"),
			]);
			expect(r.exit).toBe(0);
			expect(r.err.split("\n")[0]).toMatch(/^pre-commit: the drift gate /);
			expect(r.ran).toContain("after");
		},
	);
});

describe("the lander sets (#4545)", () => {
	const rows = [
		buildRow("every", { lander: "every" }),
		buildRow("merge", { lander: "merge" }),
		buildRow("batch", { lander: "batch" }),
		buildRow("none", { lander: "none" }),
	];

	it.each([
		["all", ["every", "merge", "batch", "none"]],
		["merge", ["every", "merge"]],
		["batch", ["every", "batch"]],
	] as const)("--gates=%s runs %j", async (gates, expected) => {
		expect((await run(rows, { gates })).ran).toEqual(expected);
	});

	it.each([
		[undefined, "commit"],
		["commit", "commit"],
		["range", "range"],
		["all", "all"],
		["tested", "all"],
		["merge", "merge"],
		["batch", "batch"],
		["other", null],
	] as const)("reads --gates=%s as the %s set", (value, set) => {
		expect(gateSetOf(value)).toBe(set);
	});
});

describe("the commit and range sets (#8106)", () => {
	const rows = [
		buildRow("every-commit", { lander: "every", perCommit: true }),
		buildRow("every", { lander: "every" }),
		buildRow("merge", { lander: "merge" }),
		buildRow("batch-commit", { lander: "batch", perCommit: true }),
		buildRow("batch", { lander: "batch" }),
		buildRow("none", { lander: "none" }),
		buildRow("unlanded"),
	].map((r) => (r.id === "unlanded" ? { ...r, lander: undefined } : r));

	it.each([
		["commit", ["every-commit", "batch-commit"]],
		["range", ["every", "merge", "batch", "none", "unlanded"]],
		[
			"all",
			[
				"every-commit",
				"every",
				"merge",
				"batch-commit",
				"batch",
				"none",
				"unlanded",
			],
		],
		["merge", ["every-commit", "every", "merge", "unlanded"]],
		["batch", ["every-commit", "every", "batch-commit", "batch", "unlanded"]],
	] as const)("--gates=%s runs %j", async (gates, expected) => {
		expect((await run(rows, { gates })).ran).toEqual(expected);
	});

	it("marks main-checkout-commit and review-hold per commit, and no other row", () => {
		expect(GATES.filter((g) => g.perCommit).map((g) => g.id)).toEqual([
			"main-checkout-commit",
			"review-hold",
		]);
	});
});

describe("a staged list git will not name", () => {
	const onPaths = buildRow("a", { arm: { pattern: /./ } });

	it("refuses with exit 1 and the staged port's message, running no row", async () => {
		const r = await run([buildRow("always"), onPaths], { stagedFails: "git" });
		expect(r.exit).toBe(1);
		expect(r.ran).toEqual([]);
		expect(r.err).toBe("pre-commit: git will not list them\n");
	});

	it("exits 128 + n, saying a signal stopped it, where one killed git", async () => {
		const r = await run([onPaths], { stagedFails: "signal" });
		expect(r.exit).toBe(signalStatus("SIGTERM"));
		expect(r.ran).toEqual([]);
		expect(r.err).toBe(STOPPED_LINE);
	});
});

describe("the staged port, read only where a row arms on a path", () => {
	it("never reads it where every row arms always", async () => {
		const r = await run([buildRow("a"), buildRow("b")], { stagedFails: "git" });
		expect(r.exit).toBe(0);
		expect(r.ran).toEqual(["a", "b"]);
		expect(r.stagedReads).toBe(0);
	});

	it("reads it once, before any row, where one row arms on a path", async () => {
		const r = await run([
			buildRow("a"),
			buildRow("docs", { arm: { pattern: /^d/ } }),
		]);
		expect(r.ran).toEqual(["a"]);
		expect(r.stagedReads).toBe(1);
	});

	async function postCommit(
		rows: StubRow[],
		paths: Partial<Pick<Ports<StubRow>, "staged" | "computed" | "exists">> = {},
	) {
		const ran: string[] = [];
		let err = "";
		const exit = await dispatch({
			rows,
			gates: "all",
			voice: { hook: "post-commit", noun: "step" },
			ports: {
				...paths,
				load: (r: StubRow) => () => {
					ran.push(r.id);
					return { exit: 0, stdout: "", stderr: "" };
				},
				write: (fd: number, text: string) => {
					if (fd === 2) err += text;
				},
				interrupted: async () => null,
			},
		});
		return { exit, ran, err };
	}

	it("runs every always row where the hook passes no path port", async () => {
		expect(await postCommit([buildRow("a"), buildRow("b")])).toEqual({
			exit: 0,
			ran: ["a", "b"],
			err: "",
		});
	});

	it("refuses BROKEN, exit 2, running no row, where a row arms on a path and the hook passes no staged port", async () => {
		expect(
			await postCommit([
				buildRow("a"),
				buildRow("docs", { arm: { pattern: /^d/ } }),
			]),
		).toEqual({
			exit: 2,
			ran: [],
			err: "post-commit: a row arms on a path, and this hook passes no staged port\n",
		});
	});

	it("refuses BROKEN, exit 2, running no row, where a row arms on a path and the hook passes no computed port", async () => {
		expect(
			await postCommit(
				[buildRow("a"), buildRow("docs", { arm: { pattern: /^d/ } })],
				{
					staged: () => [],
					exists: () => true,
				},
			),
		).toEqual({
			exit: 2,
			ran: [],
			err: "post-commit: a row arms on a path, and this hook passes no computed port\n",
		});
	});
});

describe("route arming", () => {
	const rows = [
		buildRow("unless-replay", { when: { unlessRoutes: ["replay"] } }),
		buildRow("unless-replay-or-merge", {
			when: { unlessRoutes: ["replay", "merge"] },
		}),
		buildRow("cherry-pick-only", { when: { routes: ["cherry-pick"] } }),
		buildRow("any-route"),
	];

	it.each([
		["commit", ["unless-replay", "unless-replay-or-merge", "any-route"]],
		["merge", ["unless-replay", "any-route"]],
		["rebase", ["any-route"]],
		["cherry-pick", ["cherry-pick-only", "any-route"]],
	])("on a %s runs %j", async (route, ran) => {
		expect((await run(rows, { route })).ran).toEqual(ran);
	});

	it("stands every route-narrowed row down where the route will not read", async () => {
		expect((await run(rows, { route: null })).ran).toEqual(["any-route"]);
	});

	it("stands every route-narrowed row down where the route port throws, saying so once", async () => {
		const r = await run(rows, {
			route: new Error("no git dir\nat stack"),
			voice: { hook: "post-commit", noun: "step" },
		});
		expect(r).toMatchObject({ exit: 0, ran: ["any-route"] });
		expect(r.err.split("\n")[0]).toBe(
			"post-commit: the commit route would not read (no git dir), so every step that arms on a route stood down.",
		);
	});

	it("fails the run on a misspelt route name a matching one ahead of it would hide", async () => {
		await expect(
			run(
				[buildRow("typo", { when: { routes: ["cherry-pick", "replays"] } })],
				{
					route: "cherry-pick",
				},
			),
		).rejects.toThrow("commit-route.js: 'replays' names no route or route set");
	});

	it("fails the run where a row names no route or route set", async () => {
		await expect(
			run([buildRow("typo", { when: { unlessRoutes: ["replays"] } })], {
				route: "commit",
			}),
		).rejects.toThrow("commit-route.js: 'replays' names no route or route set");
	});

	it("reads the post-commit stand-down set by name", async () => {
		const gated = [
			buildRow("gated", { when: { unlessRoutes: ["post-commit-stand-down"] } }),
		];
		expect((await run(gated, { route: "bisect" })).ran).toEqual([]);
		expect((await run(gated, { route: "commit" })).ran).toEqual(["gated"]);
	});
});

describe("hook-fact arming", () => {
	const rows = [
		buildRow("message", { when: { facts: ["message-given"] } }),
		buildRow("no-stamp", { when: { unlessFacts: ["stamp-matches"] } }),
		buildRow("both", {
			when: { facts: ["message-given"], unlessFacts: ["stamp-matches"] },
		}),
	];

	it.each([
		[[], ["no-stamp"]],
		[["message-given"], ["message", "no-stamp", "both"]],
		[["message-given", "stamp-matches"], ["message"]],
		[["stamp-matches"], []],
	])("with facts %j runs %j", async (facts, ran) => {
		expect((await run(rows, { facts })).ran).toEqual(ran);
	});

	it("fails the run where a row arms on a fact and the hook passes no fact port", async () => {
		const dir = repo({}, { "a.txt": "a\n" });
		await expect(
			dispatch({
				rows: [buildRow("message", { when: { facts: ["message-given"] } })],
				gates: "all",
				ports: buildRepoPorts(dir, {
					load: () => () => ({ exit: 0, stdout: "", stderr: "" }),
					write: noop,
					interrupted: async () => null,
				}),
			}),
		).rejects.toThrow(
			"row message arms on the fact 'message-given', and this hook passes no fact port",
		);
	});

	it("names the hook and its noun in a crash line", async () => {
		const r = await run(
			[buildRow("report", { policy: "warn", throws: "run" }), buildRow("next")],
			{ voice: { hook: "post-commit", noun: "step" } },
		);
		expect(r.exit).toBe(0);
		expect(r.ran).toEqual(["report", "next"]);
		expect(r.err).toContain(
			"post-commit: the report step threw: report blew up\n",
		);
	});
});
