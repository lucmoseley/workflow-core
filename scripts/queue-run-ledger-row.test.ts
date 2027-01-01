// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readText } from "./lib/file-read.js";
import { committedRepoTemplate, defineTemplate } from "./lib/git-fixture.ts";
import { buildFixture, tick } from "./lib/queue-run-testkit.ts";
import { SUITE_NOT_RUN_EXIT } from "./lib/suite-output.js";
import { main } from "./queue-run.js";

const committedRepo = defineTemplate(committedRepoTemplate);

describe("queue-run.js", () => {
	describe("the run-ledger row a test command leaves (#8401)", () => {
		const buildWorld = (extra: object = {}) => {
			const f = buildFixture();
			const root = committedRepo.instantiate(path.join(f.dir, "host"));
			const ledger = path.join(root, ".claude/tmp/markers/.test-runs.jsonl");
			let nowMs = Date.parse("2026-12-20T10:00:00Z");
			return {
				f,
				ledger,
				pass: (ms: number) => {
					nowMs += ms;
				},
				rows: () => {
					const read = readText(ledger);
					return read.state === "read"
						? read.data
								.split("\n")
								.filter(Boolean)
								.map((l: string) => JSON.parse(l))
						: [];
				},
				options: f.options({
					ledgerRoot: root,
					worktree: { toplevel: root, cwd: root },
					gateLog: path.join(f.dir, "gate-runs.jsonl"),
					clock: () => nowMs,
					monoClock: () => nowMs,
					...extra,
				}),
			};
		};
		const EmptyTree = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
		const GateTree = "a".repeat(40);
		type Ending = [number | null, string | null];
		const runOf = async (
			argv: string[],
			[code, signal]: Ending = [0, null],
		) => {
			const w = buildWorld({
				inSuite: () => false,
				gateChargeMb: 2100,
				ticket: 1,
			});
			const done = main(argv, w.options);
			await tick();
			w.pass(5000);
			const child = w.f.spawned[0].child;
			child.emit("spawn");
			w.pass(2500);
			child.emit("exit", code, signal);
			await done;
			return w.rows();
		};

		it("times the command from its spawn, and names its session, commit, tree and words", async () => {
			vi.stubEnv("WFC_LANDER_RUN", "");
			const rows = await runOf(["--", "node", "--test", "a.test.js"]);
			expect(rows).toEqual([
				expect.objectContaining({
					startedAt: "2026-12-20T10:00:05.000Z",
					at: "2026-12-20T10:00:07.500Z",
					durationMs: 2500,
					kind: "named",
					verdict: "green",
					suite: "node-test",
					session: "s1",
					lander: false,
					sha: expect.stringMatching(/^[0-9a-f]{40}$/),
					treeAtEnd: EmptyTree,
					argv: ["node", "--test", "a.test.js"],
					wholeSlot: false,
					repo: "host",
				}),
			]);
		});

		it("reads a run stopped by a signal as killed, though it exits 1 (#8660)", async () => {
			const w = buildWorld({ inSuite: () => false, ticket: 1 });
			const done = main(["--", "node", "--test", "a.test.js"], w.options);
			await tick();
			const { child } = w.f.spawned[0];
			child.emit("spawn");
			w.f.signals.emit("SIGTERM");
			child.emit("exit", 1, null);
			await done;
			expect(w.rows()).toEqual([
				expect.objectContaining({ verdict: "killed" }),
			]);
		});

		it("reads a run that exits 0 after a signal as green (#8660)", async () => {
			const w = buildWorld({ inSuite: () => false, ticket: 1 });
			const done = main(["--", "node", "--test", "a.test.js"], w.options);
			await tick();
			const { child } = w.f.spawned[0];
			child.emit("spawn");
			w.f.signals.emit("SIGTERM");
			child.emit("exit", 0, null);
			await done;
			expect(w.rows()).toEqual([expect.objectContaining({ verdict: "green" })]);
		});

		it("writes no ledger under a directory that is no checkout (#8660)", async () => {
			const w = buildWorld({ inSuite: () => false, ticket: 1 });
			const bare = path.join(w.f.dir, "no-repo");
			fs.mkdirSync(bare);
			const done = main(["--", "pytest"], { ...w.options, ledgerRoot: bare });
			await tick();
			const { child } = w.f.spawned[0];
			child.emit("spawn");
			child.emit("exit", 0, null);
			await done;
			expect(fs.existsSync(path.join(bare, ".claude"))).toBe(false);
		});

		it.each([
			{ ends: "exit 0", ending: [0, null], verdict: "green" },
			{ ends: "exit 1", ending: [1, null], verdict: "red" },
			{ ends: "SIGTERM", ending: [null, "SIGTERM"], verdict: "killed" },
			{ ends: "a shell's 143", ending: [143, null], verdict: "killed" },
			{ ends: "timeout's 124", ending: [124, null], verdict: "killed" },
		] as { ends: string; ending: Ending; verdict: string }[])(
			"reads $ends as $verdict",
			async ({ ending, verdict }) => {
				expect(await runOf(["--", "pytest"], ending)).toEqual([
					expect.objectContaining({ verdict }),
				]);
			},
		);

		it.each([
			["python3 -m unittest tests.test_a", "unittest", "named", false],
			["python3 -m unittest discover tests", "unittest", "full", true],
			["timeout 300 python3 -m pytest -q tests/", "pytest", "pytest", true],
			["npm run test:py", "pytest", "pytest", true],
			["python3 test/check-flow.test.py", "other", "named", false],
		])(
			"logs `%s` as suite %s, kind %s, whole slot %s",
			async (command, suite, kind, wholeSlot) => {
				vi.stubEnv("WFC_LANDER_RUN", "");
				expect(await runOf(["--", ...command.split(" ")])).toEqual([
					expect.objectContaining({ suite, kind, wholeSlot }),
				]);
			},
		);

		it.each([
			"npm run py",
			"npm test",
			"npm test -- --lf",
			"timeout 300 npm run py",
		])(
			"logs `%s` on a script running the pytest wrapper as pytest (#8737)",
			async (command) => {
				const w = buildWorld({ inSuite: () => false, ticket: 1 });
				const body = "node scripts/run-pytest.js";
				fs.writeFileSync(
					path.join(w.f.dir, "host", "package.json"),
					JSON.stringify({ scripts: { py: body, test: body } }),
				);
				vi.stubEnv("CLAUDE_PROJECT_DIR", path.join(w.f.dir, "host"));
				const done = main(["--", ...command.split(" ")], w.options);
				await tick();
				const { child } = w.f.spawned[0];
				child.emit("spawn");
				child.emit("exit", 0, null);
				await done;
				expect(w.rows()).toEqual([
					expect.objectContaining({ suite: "pytest", kind: "pytest" }),
				]);
			},
		);

		it("logs a commit gate's command, a lander's as its full run", async () => {
			vi.stubEnv("WFC_LANDER_RUN", "1");
			expect(
				await runOf(["--gate", "--tree", GateTree, "--", "node --test tests/"]),
			).toEqual([
				expect.objectContaining({
					suite: "node-test",
					kind: "lander",
					lander: true,
					argv: ["node --test tests/"],
				}),
			]);
		});

		it.each([
			["a type-check", ["--tsc", "--", "npx", "tsc"], [0, null]],
			["a seated driver", ["--seat", "--", "node", "mutate.js"], [0, null]],
			[
				"a run its runner refused",
				["--", "npm", "run", "test:py"],
				[SUITE_NOT_RUN_EXIT, null],
			],
		] as [string, string[], Ending][])(
			"writes no row for %s",
			async (_what, argv, ending) => {
				expect(await runOf(argv, ending)).toEqual([]);
			},
		);

		it("writes no row for a command that never started", async () => {
			const w = buildWorld();
			const done = main(["--", "pytest"], w.options);
			await tick();
			w.f.spawned[0].child.emit("error", new Error("spawn pytest ENOENT"));
			await done;
			expect(w.rows()).toEqual([]);
		});

		const signedBy = async (ledgerOf: (own: string) => string) => {
			const w = buildWorld();
			const outer = path.join(w.f.dir, "outer-note");
			vi.stubEnv("WFC_RUN_ROW_NOTE", outer);
			const done = main(["--", "npm", "run", "test:py"], w.options);
			await tick();
			const { child, opts } = w.f.spawned[0];
			child.emit("spawn");
			const note = opts.env?.WFC_RUN_ROW_NOTE as string;
			fs.appendFileSync(note, `${ledgerOf(w.ledger)}\n`);
			child.emit("exit", 0, null);
			await done;
			expect(fs.existsSync(path.dirname(note))).toBe(false);
			return { ...w, outer };
		};

		it("leaves the row to a runner that logged its own, and tells the queue around it", async () => {
			const w = await signedBy((own) => own);
			expect(w.rows()).toEqual([]);
			expect(fs.readFileSync(w.outer, "utf8")).toBe(`${w.ledger}\n`);
		});

		it("still writes its row where the child logged to another repo's ledger", async () => {
			const w = await signedBy(() => "/elsewhere/.test-runs.jsonl");
			expect(w.rows()).toHaveLength(1);
		});

		it("says a runner's own row will show twice where no note file would make", async () => {
			const w = buildWorld();
			vi.stubEnv("TMPDIR", path.join(w.f.dir, "gone"));
			const done = main(["--", "npm", "run", "test:py"], w.options);
			await tick();
			const { child, opts } = w.f.spawned[0];
			child.emit("spawn");
			child.emit("exit", 0, null);
			expect(await done).toBe(0);
			expect(opts.env?.WFC_RUN_ROW_NOTE).toBeUndefined();
			expect(w.rows()).toHaveLength(1);
			expect(w.f.err.join("")).toMatch(
				/no run-row file would make .* will show twice in the run ledger/,
			);
		});

		it("says so where the ledger cannot be written", async () => {
			const w = buildWorld();
			fs.mkdirSync(w.ledger, { recursive: true });
			const done = main(["--", "pytest"], w.options);
			await tick();
			w.f.spawned[0].child.emit("spawn");
			w.f.spawned[0].child.emit("exit", 0, null);
			expect(await done).toBe(0);
			expect(w.f.err.join("")).toMatch(/this run was not recorded on/);
		});
	});
});
