// @vitest-environment node

import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ADMISSION_VERDICT } from "./admission-verdict-fake.ts";
import { buildJobRow, type Row } from "./agents-stop-fake.ts";
import {
	type ArmClaudeOptions,
	createArmClaudeFake,
	FAKE_VERSION,
} from "./arm-claude-fake.ts";
import { type Parsed, parse } from "./cli-args.js";
import { noop } from "./noop.js";
import { projectSlug } from "./project-slug.js";
import {
	CLI,
	launch,
	type Ports,
	plan,
	report as reportRuns,
	run as runAll,
} from "./run-arm.js";
import { runInProcess } from "./run-in-process.js";

const ROOT = path.resolve(__dirname, "..", "..");
const BUILDER = path.join(ROOT, "scripts", "lib", "fixtures", "arm-build.js");
// guess, #5149
const MAX_CLOCK_READS = 10_000;
const NOW = Date.parse("2026-11-13T00:00:00.000Z");

let tmp: string;
beforeEach(() => {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), "arm-core-"));
	executable(path.join(tmp, "claude"));
});
afterEach(() => {
	fs.rmSync(tmp, { recursive: true, force: true });
});

function executable(file: string) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, "#!/bin/sh\nexit 99\n", { mode: 0o755 });
	return file;
}

type Admission = (env: NodeJS.ProcessEnv, n: number) => object;
const slots =
	(n: number): Admission =>
	() => ({ ...ADMISSION_VERDICT, slots: n });
const buildRefusal = (error: string) => ({
	...ADMISSION_VERDICT,
	ok: false,
	slots: 0,
	error,
});

interface KitOpts extends Omit<ArmClaudeOptions, "listing"> {
	listing?: (n: number, jobs: string[]) => Row[] | null;
	admission?: Admission;
	env?: Record<string, string | undefined>;
	clockStepMs?: number;
	now?: () => number;
	sleep?: (ms: number) => void;
}

function dispatch(ports: Ports, parsed: Parsed): number {
	if (parsed.command === "plan") return plan(ports, parsed);
	if (parsed.command === "launch") return launch(ports, parsed);
	if (parsed.command === "run") return runAll(ports, parsed);
	return reportRuns(ports, parsed);
}

function kit(o: KitOpts = {}) {
	const admissionCli = path.join(tmp, "admission.js");
	const env: NodeJS.ProcessEnv = {
		...process.env,
		WFC_CLAUDE_BIN: path.join(tmp, "claude"),
		WFC_ARM_TASKS_CLI: BUILDER,
		WFC_ADMISSION_CLI: admissionCli,
	};
	for (const [k, v] of Object.entries(o.env ?? {}))
		if (v === undefined) delete env[k];
		else env[k] = v;
	const fake = createArmClaudeFake({
		silent: o.silent,
		launch: o.launch,
		stop: o.stop,
		listing: (_seat, n) => (o.listing ? o.listing(n, fake.jobs) : []),
	});
	let admissions = 0;
	let reads = 0;
	let out = "";
	let err = "";
	const ports = {
		env,
		claude: fake.spawn,
		node: (
			cli: string,
			args: string[],
			opts: { env: NodeJS.ProcessEnv; cwd?: string },
		) => {
			if (cli === admissionCli)
				return {
					status: 0,
					stdout: JSON.stringify(
						(o.admission ?? slots(8))(opts.env, ++admissions),
					),
					stderr: "",
				};
			const r = runInProcess(cli, args, {
				cwd: opts.cwd ?? ROOT,
				env: opts.env,
			});
			return { status: r.status, stdout: r.stdout, stderr: r.stderr };
		},
		clock: () => {
			if (reads > MAX_CLOCK_READS)
				throw new Error(`run read its clock ${MAX_CLOCK_READS} times`);
			return (o.clockStepMs ?? 0) * reads++;
		},
		now: o.now ?? (() => NOW),
		sleep: o.sleep ?? noop,
		out: (text: string) => {
			out += text;
		},
		err: (text: string) => {
			err += text;
		},
		hostRoot: () => ROOT,
	};
	const run = (args: string[]) => {
		out = "";
		err = "";
		const parsed = parse(args, CLI);
		const code = dispatch(ports, parsed);
		return { out, err, code };
	};
	return { fake, run, env };
}

const planArgs = (root: string, seed: string) => [
	"plan",
	"--root",
	root,
	"--tasks",
	"t1,t2",
	"--runs",
	"3",
	"--arm",
	`A=revA@${path.join(tmp, "cfg-a")}`,
	"--arm",
	`B=revB@${path.join(tmp, "cfg-b")}`,
	"--seed",
	seed,
	"--model",
	"sonnet",
	"--effort",
	"high",
];

const readPlan = (root: string) =>
	JSON.parse(fs.readFileSync(path.join(root, "plan.json"), "utf8"));

function planned(root: string, k = kit()) {
	expect(k.run(planArgs(root, "3")).code).toBe(0);
	for (const cfg of ["cfg-a", "cfg-b"]) {
		fs.mkdirSync(path.join(tmp, cfg), { recursive: true });
		fs.writeFileSync(path.join(tmp, cfg, ".claude.json"), "{}");
	}
	return root;
}

const readBuiltSandboxes = (root: string) =>
	readPlan(root)
		.runs.map((r: { sandbox: string }) => r.sandbox)
		.filter((dir: string) => fs.existsSync(dir));

const rowsOf = (ids: string[], state: string) =>
	ids.map((id) => buildJobRow(id, state));

describe("plan", () => {
	it("pairs every task × run with one run per arm, the same for the same seed", () => {
		const one = path.join(tmp, "one");
		const two = path.join(tmp, "two");
		const k = kit();
		expect(k.run(planArgs(one, "7")).code).toBe(0);
		expect(k.run(planArgs(two, "7")).code).toBe(0);
		const runs = readPlan(one).runs;
		expect(runs).toHaveLength(12);
		for (let pair = 1; pair <= 6; pair++) {
			const members = runs.filter((r: { pair: number }) => r.pair === pair);
			expect(members.map((r: { arm: string }) => r.arm).sort()).toEqual([
				"A",
				"B",
			]);
			expect(new Set(members.map((r: { task: string }) => r.task)).size).toBe(
				1,
			);
		}
		expect(
			readPlan(two).runs.map((r: { id: string }) => r.id.replace("two", "")),
		).toEqual(runs.map((r: { id: string }) => r.id.replace("one", "")));
		const firsts = new Set(
			[1, 2, 3, 4, 5, 6].map(
				(pair) => runs.find((r: { pair: number }) => r.pair === pair).arm,
			),
		);
		expect(firsts).toEqual(new Set(["A", "B"]));
	});

	it("refuses a plan where no claude answers, naming why", () => {
		const silent = executable(path.join(tmp, "silent"));
		for (const [bin, why] of [
			["claude-absent", "no executable `claude-absent` on PATH"],
			[
				silent,
				`${fs.realpathSync(silent)} --version printed no version (exit 1)`,
			],
		]) {
			const root = path.join(tmp, path.basename(bin));
			const r = kit({
				silent: [fs.realpathSync(silent)],
				env: { WFC_CLAUDE_BIN: bin },
			}).run(planArgs(root, "1"));
			expect(r.code).toBe(1);
			expect(r.err).toContain(why);
			expect(fs.existsSync(path.join(root, "plan.json"))).toBe(false);
		}
	});

	it("refuses a run count under 1, a single --arm, no model, an unknown effort or --agreed without --audit with exit 2 and the plan usage, writing nothing", () => {
		const root = path.join(tmp, "p");
		const k = kit();
		const zero = planArgs(root, "1").map((a) => (a === "3" ? "0" : a));
		const oneArm = planArgs(root, "1").filter(
			(a, i, all) => !a.startsWith("B=") && !all[i + 1]?.startsWith("B="),
		);
		const noModel = planArgs(root, "1").slice(0, -4);
		const badEffort = [...planArgs(root, "1").slice(0, -1), "huge"];
		for (const [args, says] of [
			[zero, "plan needs --root, --tasks and --runs, a whole number above 0"],
			[
				oneArm,
				"--arm takes <name>=<rev>@<config dir>, exactly twice: one per arm",
			],
			[noModel, "--model takes one of haiku, sonnet, opus, fable, got none"],
			[
				badEffort,
				"--effort takes one of low, medium, high, xhigh, max, got huge",
			],
			[
				[...planArgs(root, "1"), "--agreed", "150@R1-1"],
				"--agreed raises an audit's stop, so it needs --audit",
			],
		] as const) {
			const r = k.run([...args]);
			expect(r.code).toBe(2);
			expect(r.err).toContain(`${says}\n\nUsage: node `);
			expect(r.err).toContain("run-arm-test.js plan --root <dir>");
		}
		expect(fs.existsSync(path.join(root, "plan.json"))).toBe(false);
	});

	it("gives no two arms one config dir (#8481)", () => {
		const root = path.join(tmp, "p");
		const args = planArgs(root, "1").map((a) => a.replace("cfg-b", "cfg-a"));
		const r = kit().run(args);
		expect(r.code).toBe(2);
		expect(r.err).toContain("give each arm its own config dir");
		expect(fs.existsSync(path.join(root, "plan.json"))).toBe(false);
	});

	it("refuses to overwrite a plan", () => {
		const root = path.join(tmp, "p");
		const k = kit();
		expect(k.run(planArgs(root, "1")).code).toBe(0);
		const again = k.run(planArgs(root, "2"));
		expect(again.code).toBe(1);
		expect(again.err).toContain("a plan is written once");
	});
});

describe("launch", () => {
	const launchArgs = (root: string, pair: string) => [
		"launch",
		pair,
		"--root",
		root,
		"--issues",
		tmp,
		"--node-modules",
		tmp,
	];

	const seedRunning = (root: string) => {
		fs.mkdirSync(path.join(root, "launched"));
		for (const [i, job] of ["j1", "j2", "j3", "j4"].entries())
			fs.writeFileSync(
				path.join(root, "launched", `running-${i}.json`),
				JSON.stringify({
					id: `running-${i}`,
					arm: "A",
					rev: "r0",
					configDir: tmp,
					pair: 99,
					task: "t1",
					run: i,
					sandbox: tmp,
					repo: tmp,
					job,
					launchedAt: new Date(NOW).toISOString(),
				}),
			);
	};

	it("refuses a pair the plan lacks, or a missing --issues, with exit 2 and the launch usage, starting nothing", () => {
		const root = planned(path.join(tmp, "p"));
		const k = kit();
		for (const [args, says] of [
			[launchArgs(root, "99"), "no such pair among 99: pairs run 1 to 6"],
			[
				launchArgs(root, "1").slice(0, -4),
				"launch needs --root, --issues and --node-modules",
			],
		] as const) {
			const r = k.run([...args]);
			expect(r.code).toBe(2);
			expect(r.err).toContain(`${says}\n\nUsage: node `);
			expect(r.err).toContain("run-arm-test.js launch <pair>… --root <dir>");
		}
		expect(k.fake.launches).toHaveLength(0);
	});

	it("starts no pair where admission has fewer than two slots", () => {
		const root = planned(path.join(tmp, "p"));
		const k = kit({ admission: slots(1) });
		const r = k.run(launchArgs(root, "1"));
		expect(r.code).toBe(1);
		expect(r.err).toContain("a pair needs 2");
		expect(k.fake.launches).toHaveLength(0);
	});

	it("throws on a plan.json that holds no plan, naming the file", () => {
		const root = planned(path.join(tmp, "p"));
		const file = path.join(root, "plan.json");
		fs.writeFileSync(file, JSON.stringify({ seed: 3, runs: [{ id: "x" }] }));
		expect(() => kit().run(launchArgs(root, "1"))).toThrow(
			`${file} holds no plan`,
		);
	});

	it("throws on a launch record missing a field its type promises, naming the file", () => {
		const root = planned(path.join(tmp, "p"));
		fs.mkdirSync(path.join(root, "launched"));
		const file = path.join(root, "launched", "partial.json");
		fs.writeFileSync(
			file,
			JSON.stringify({ id: "x", configDir: tmp, job: "j1" }),
		);
		expect(() => kit().run(launchArgs(root, "1"))).toThrow(
			`${file} holds no launch record`,
		);
	});

	it("starts a pair where admission has exactly two slots", () => {
		const root = planned(path.join(tmp, "p"));
		const k = kit({ admission: slots(2) });
		expect(k.run(launchArgs(root, "1")).code).toBe(0);
		expect(k.fake.launches).toHaveLength(2);
	});

	it("refuses a pair already launched, naming its runs, and starts nothing", () => {
		const root = planned(path.join(tmp, "p"));
		const k = kit();
		expect(k.run(launchArgs(root, "1")).code).toBe(0);
		const again = k.run(launchArgs(root, "1"));
		expect(again.code).toBe(1);
		expect(again.err).toMatch(
			/✗ pair 1: \S+, \S+ already launched; drop the pair from the list/,
		);
		expect(k.fake.launches).toHaveLength(2);
	});

	it("starts no pair while two pairs are still running", () => {
		const root = planned(path.join(tmp, "p"));
		seedRunning(root);
		const k = kit({
			listing: () => rowsOf(["j1", "j2", "j3", "j4"], "working"),
		});
		const r = k.run(launchArgs(root, "3"));
		expect(r.code).toBe(1);
		expect(r.err).toContain("4 session(s) still running");
		expect(k.fake.launches).toHaveLength(0);
	});

	it("counts a run blocked on an unanswered question as ended, freeing its pair's place", () => {
		const root = planned(path.join(tmp, "p"));
		seedRunning(root);
		const k = kit({
			listing: () => [
				...rowsOf(["j1", "j2"], "blocked"),
				...rowsOf(["j3", "j4"], "working"),
			],
		});
		expect(k.run(launchArgs(root, "3")).code).toBe(0);
		expect(k.fake.launches).toHaveLength(2);
	});

	it("lists the running pairs through the plan's binary on a launch, not PATH's claude (#2289)", () => {
		const versions = path.join(tmp, "versions");
		const bin = path.join(tmp, "bin");
		const pinned = executable(path.join(versions, FAKE_VERSION));
		fs.mkdirSync(bin);
		fs.symlinkSync(pinned, path.join(bin, "claude"));
		const onPath = {
			WFC_CLAUDE_BIN: undefined,
			// claude-route-exempt: #5540
			PATH: `${bin}${path.delimiter}${process.env.PATH}`,
		};
		const root = planned(path.join(tmp, "p"), kit({ env: onPath }));
		fs.rmSync(path.join(bin, "claude"));
		fs.symlinkSync(
			executable(path.join(versions, "2.1.305")),
			path.join(bin, "claude"),
		);
		const k = kit({ env: onPath });
		expect(k.run(launchArgs(root, "1")).code).toBe(0);
		expect(k.run(launchArgs(root, "2")).code).toBe(0);
		expect(k.fake.calls.some((c) => c.args[0] === "agents")).toBe(true);
		expect(
			k.fake.calls.filter((c) => c.bin !== fs.realpathSync(pinned)),
		).toEqual([]);
	});

	it("starts neither member of a pair when one sandbox fails to build", () => {
		const root = planned(path.join(tmp, "p"));
		const k = kit({ env: { WFC_STUB_FAIL_ARM: "B" } });
		const r = k.run(launchArgs(root, "1"));
		expect(r.code).toBe(1);
		expect(r.err).toContain("stub build failure");
		expect(k.fake.launches).toHaveLength(0);
		expect(readBuiltSandboxes(root)).toEqual([]);
	});

	it("starts neither member of a pair when a sandbox cuts no worktree (#8506)", () => {
		const root = planned(path.join(tmp, "p"));
		const k = kit({ env: { WFC_STUB_FAIL_CUT: "1" } });
		const r = k.run(launchArgs(root, "1"));
		expect(r.code).toBe(1);
		expect(r.err).toContain("stub cut failure");
		expect(k.fake.launches).toHaveLength(0);
		expect(readBuiltSandboxes(root)).toEqual([]);
	});

	it("removes the sandbox of a member refused before claude was asked to start it (#8506)", () => {
		const root = planned(path.join(tmp, "p"));
		const k = kit({ env: { ANTHROPIC_API_KEY: "stub" } });
		const r = k.run(launchArgs(root, "1"));
		expect(r.code).toBe(1);
		expect(r.err).toContain("ANTHROPIC_API_KEY");
		expect(k.fake.launches).toHaveLength(0);
		expect(readBuiltSandboxes(root)).toEqual([]);
	});

	it("ends the process a sandbox seated when it removes the sandbox (#8506)", async () => {
		const root = planned(path.join(tmp, "p"));
		const seated = spawn("sleep", ["60"], { stdio: "ignore" });
		const ended = once(seated, "exit");
		const k = kit({
			env: {
				WFC_STUB_FAIL_CUT: "1",
				WFC_STUB_NEIGHBOUR: String(seated.pid),
			},
		});
		expect(k.run(launchArgs(root, "1")).code).toBe(1);
		expect(await ended).toEqual([null, "SIGTERM"]);
	});
});

describe("a sandbox whose hooks run guard code from outside it (#8481)", () => {
	it("starts neither pair member, and names the path", () => {
		const root = planned(path.join(tmp, "p"));
		const outside = executable(path.join(tmp, "machine", "guards.js"));
		const k = kit({
			env: { WFC_STUB_HOOK: `node run-pinned-guards.js ${outside}` },
		});
		const r = k.run([
			"launch",
			"1",
			"--root",
			root,
			"--issues",
			tmp,
			"--node-modules",
			tmp,
		]);
		expect(r.code).toBe(1);
		expect(r.err).toContain(`outside the sandbox, at ${outside}`);
		expect(k.fake.launches).toHaveLength(0);
	});
});

describe("an audit's stop (#8481)", () => {
	const auditArgs = (root: string, audit: string, ...more: string[]) => [
		...planArgs(root, "3"),
		"--audit",
		audit,
		...more,
	];
	const launchPair = (root: string, pair: string) => [
		"launch",
		pair,
		"--root",
		root,
		"--issues",
		tmp,
		"--node-modules",
		tmp,
	];
	const spend = (audit: string, sessions: number) => {
		fs.mkdirSync(audit, { recursive: true });
		fs.writeFileSync(
			path.join(audit, "launches.jsonl"),
			'{"id":"earlier"}\n'.repeat(sessions),
		);
	};

	it("counts each session a launch starts, starts the pair that reaches 100, and refuses the one past it", () => {
		const audit = path.join(tmp, "audit");
		const root = path.join(tmp, "p");
		const k = kit({ listing: (_n, jobs) => rowsOf(jobs, "done") });
		planned(root, {
			...k,
			run: (args) => k.run([...args, "--audit", audit]),
		});
		spend(audit, 98);
		expect(k.run(launchPair(root, "1")).code).toBe(0);
		expect(k.fake.launches).toHaveLength(2);
		const past = k.run(launchPair(root, "2"));
		expect(past.code).toBe(1);
		expect(past.err).toContain(
			`the audit in ${audit} has launched 100 of its 100 sessions, so 2 more would pass its stop`,
		);
		expect(k.fake.launches).toHaveLength(2);
	});

	it("refuses a plan the audit has no room for, writing nothing", () => {
		const audit = path.join(tmp, "audit");
		const root = path.join(tmp, "p");
		spend(audit, 89);
		const r = kit().run(auditArgs(root, audit));
		expect(r.code).toBe(1);
		expect(r.err).toContain("launched 89 of its 100 sessions, so 12 more");
		expect(fs.existsSync(path.join(root, "plan.json"))).toBe(false);
	});

	it("raises the stop only on a ruling the register holds", () => {
		const r = kit().run(
			auditArgs(
				path.join(tmp, "p"),
				path.join(tmp, "audit"),
				"--agreed",
				"150@R1-999",
			),
		);
		expect(r.code).toBe(2);
		expect(r.err).toContain(
			"--agreed names R1-999, which the rulings register lacks",
		);
	});
});

describe("run", () => {
	const buildWallClock = () => {
		let wall = NOW;
		return {
			now: () => wall,
			sleep: () => {
				wall += 60_000;
			},
		};
	};

	const buildLoop = (
		extra: string[] = [],
		workingListings = Number.POSITIVE_INFINITY,
	) => ({
		...buildWallClock(),
		listing: (n: number, jobs: string[]) => [
			...rowsOf(jobs, "done"),
			...rowsOf(extra, n <= workingListings ? "working" : "done"),
		],
	});

	const launchFirstArgs = (root: string) => [
		"launch",
		"1",
		"--root",
		root,
		"--issues",
		tmp,
		"--node-modules",
		tmp,
	];

	const runArgs = (root: string, ...extra: string[]) => [
		"run",
		"--root",
		root,
		"--issues",
		tmp,
		"--node-modules",
		tmp,
		"--pace-min",
		"0",
		"--poll-sec",
		"0",
		...extra,
	];

	const seedLaunched = (root: string, agoMin: number, only?: number) => {
		const dir = path.join(root, "launched");
		fs.mkdirSync(dir, { recursive: true });
		const runs = readPlan(root).runs.slice(0, only);
		const at = new Date(NOW - agoMin * 60_000).toISOString();
		for (const [i, x] of runs.entries())
			fs.writeFileSync(
				path.join(dir, `${x.id}.json`),
				JSON.stringify({ ...x, repo: tmp, job: `j${i}`, launchedAt: at }),
			);
		return {
			dir,
			runs,
			extra: runs.map((_: unknown, i: number) => `j${i}`),
		};
	};

	const readStoppedAs = (dir: string, runs: { id: string }[]) =>
		runs.map(({ id }) => {
			const { released, hung, limited } = JSON.parse(
				fs.readFileSync(path.join(dir, `${id}.json`), "utf8"),
			);
			return released ?? (hung ? "hung" : limited && "limited");
		});

	it("starts every pair by itself and exits once every run has ended and is stopped", () => {
		const root = planned(path.join(tmp, "p"));
		const k = kit(buildLoop());
		const r = k.run(runArgs(root));
		expect(r.code).toBe(0);
		expect(r.out).toContain("every pair started and every run ended");
		expect(k.fake.jobs).toHaveLength(12);
		expect(fs.readdirSync(path.join(root, "launched"))).toHaveLength(12);
		expect([...k.fake.stopped].sort()).toEqual([...k.fake.jobs].sort());
	});

	it("is held by no session that started it and has since ended (#2046, the main run held after its first pair)", () => {
		const root = planned(path.join(tmp, "p"));
		const k = kit({
			...buildLoop(),
			env: { CLAUDE_CODE_SESSION_ID: "ended-session" },
			admission: (env) =>
				env.CLAUDE_CODE_SESSION_ID
					? buildRefusal("does not list this very session")
					: slots(8)(env, 0),
		});
		const r = k.run(runArgs(root));
		expect(r.code).toBe(0);
		expect(k.fake.jobs).toHaveLength(12);
	});

	it("logs why it holds a pair, once until the reason changes", () => {
		const root = planned(path.join(tmp, "p"));
		const refusedPasses = 3;
		const r = kit({
			...buildLoop(),
			admission: (env, n) =>
				n <= refusedPasses
					? buildRefusal("listing unreadable")
					: slots(8)(env, n),
		}).run(runArgs(root));
		expect(r.code).toBe(0);
		const held =
			"pair 1 held: admission has 0 slot(s), a pair needs 2; launch again when admission frees (listing unreadable)";
		expect(r.out.split("\n").filter((l) => l === held)).toHaveLength(1);
	});

	it("waits a poll between passes on its injected sleep, and a pair's pace on its wall clock", () => {
		const root = planned(path.join(tmp, "p"));
		const slept: number[] = [];
		let wall = NOW;
		const k = kit({
			...buildLoop(),
			now: () => wall,
			sleep: (ms) => {
				slept.push(ms);
				wall += ms;
			},
		});
		const r = k.run([
			"run",
			"--root",
			root,
			"--issues",
			tmp,
			"--node-modules",
			tmp,
			"--pace-min",
			"20",
			"--poll-sec",
			"60",
		]);
		expect(r.code).toBe(0);
		expect(k.fake.jobs).toHaveLength(12);
		expect(slept).toEqual(new Array(5 * 20 + 10).fill(60_000));
	});

	it("stops every run still going once its whole-run limit passes, says so, and marks each record so a later run reads it ended (#3495)", () => {
		const root = planned(path.join(tmp, "p"));
		const { dir, runs, extra } = seedLaunched(root, 0, 4);
		const k = kit(buildLoop(extra));
		const r = k.run(runArgs(root, "--limit-min", "0"));
		expect(r.code).toBe(1);
		expect(r.err).toContain(
			"the run's limit of 0 minutes passed; stopped every run still going",
		);
		expect(r.out).toContain(`${runs[0].id}: stopped at the run's limit`);
		expect([...k.fake.stopped].sort()).toEqual(["j0", "j1", "j2", "j3"]);
		for (const x of runs)
			expect(
				typeof JSON.parse(
					fs.readFileSync(path.join(dir, `${x.id}.json`), "utf8"),
				).limited,
			).toBe("string");
		const again = kit(buildLoop(extra)).run(runArgs(root));
		expect(again.code).toBe(0);
		expect(again.out).not.toContain("still running");
	});

	it("exits 0 at the limit where every run had ended and was only quietening (#8506)", () => {
		const root = planned(path.join(tmp, "p"));
		const { dir, runs, extra } = seedLaunched(root, 1);
		const k = kit({ listing: () => rowsOf(extra, "done") });
		const r = k.run(runArgs(root, "--limit-min", "0"));
		expect(r.code, r.err).toBe(0);
		expect(r.out).toContain("every pair started and every run ended");
		expect(readStoppedAs(dir, runs)).toEqual(new Array(12).fill("done"));
	});

	it("stops a run its listing cannot read at the limit, so an unreadable listing leaves none going", () => {
		const root = planned(path.join(tmp, "p"));
		seedLaunched(root, 0, 2);
		const k = kit({ listing: () => null });
		const r = k.run(runArgs(root, "--limit-min", "0"));
		expect(r.code).toBe(1);
		expect([...k.fake.stopped].sort()).toEqual(["j0", "j1"]);
	});

	it("tries a failed stop again at the limit, then names each run left and its job", () => {
		const root = planned(path.join(tmp, "p"));
		const { runs, extra } = seedLaunched(root, 0, 2);
		const k = kit({
			...buildLoop(extra),
			stop: () => ({ fail: "daemon unreachable" }),
		});
		const r = k.run(runArgs(root, "--limit-min", "0"));
		expect(r.code).toBe(1);
		expect(k.fake.stopped).toHaveLength(6);
		expect(r.err).toContain(
			`stopped all but ${runs[0].id} (job j0 in ${runs[0].configDir}), ${runs[1].id} (job j1 in ${runs[1].configDir}), still running after 3 tries`,
		);
	});

	it("derives its whole-run limit from the plan where --limit-min is absent: 6 pairs at a 40-minute ceiling, 10 minutes each besides, and the last pair's 10 quiet ones", () => {
		const root = planned(path.join(tmp, "p"));
		const r = kit(buildLoop()).run(runArgs(root, "--ceiling-min", "40"));
		expect(r.code).toBe(0);
		expect(r.out).toContain("stops every run still going after 310 minutes");
	});

	it("refuses a negative whole-run limit, naming the flag, its floor and the value given", () => {
		const root = planned(path.join(tmp, "p"));
		const r = kit(buildLoop()).run(runArgs(root, "--limit-min", "-1"));
		expect(r.code).toBe(2);
		expect(r.err).toContain("--limit-min takes minutes, at least 0, got -1");
	});

	it("leaves a run under the ceiling going until it ends", () => {
		const root = planned(path.join(tmp, "p"));
		const { dir, runs, extra } = seedLaunched(root, 0);
		const k = kit(buildLoop(extra, 3));
		const r = k.run(runArgs(root, "--ceiling-min", "90"));
		expect(r.code).toBe(0);
		expect(readStoppedAs(dir, runs)).toEqual(new Array(12).fill("done"));
	});

	it("stops a run still going past the ceiling and records it hung, which ends it", () => {
		const root = planned(path.join(tmp, "p"));
		const { dir, runs, extra } = seedLaunched(root, 41);
		const k = kit(buildLoop(extra));
		const r = k.run(runArgs(root, "--ceiling-min", "40"));
		expect(r.code).toBe(0);
		expect(r.out).toContain(
			`${runs[0].id}: still going past the ceiling, stopped as hung`,
		);
		expect(k.fake.stopped).toHaveLength(12);
		const rec = JSON.parse(
			fs.readFileSync(path.join(dir, `${runs[0].id}.json`), "utf8"),
		);
		expect(rec.hung).toBe(new Date(NOW).toISOString());
	});

	it("leaves a run at the ceiling to the minute going, stopping it only past it", () => {
		const root = planned(path.join(tmp, "p"));
		const { dir, runs, extra } = seedLaunched(root, 40);
		const k = kit(buildLoop(extra, 2));
		const r = k.run(runArgs(root, "--ceiling-min", "40"));
		expect(r.code).toBe(0);
		expect(readStoppedAs(dir, runs)).toEqual(new Array(12).fill("done"));
	});

	const runEnded = (state: string, agoMin: number, quietMin?: number) => {
		const root = planned(path.join(tmp, `p-${agoMin}`));
		const { dir, runs, extra } = seedLaunched(root, agoMin);
		const wrote = new Date(NOW - (quietMin ?? 0) * 60_000);
		for (const [i, x] of quietMin === undefined ? [] : runs.entries()) {
			const at = path.join(x.configDir, "projects", projectSlug(tmp));
			fs.mkdirSync(at, { recursive: true });
			const transcript = path.join(at, `s-j${i}.jsonl`);
			fs.writeFileSync(transcript, "");
			fs.utimesSync(transcript, wrote, wrote);
		}
		const clock = buildWallClock();
		const k = kit({ ...clock, listing: () => rowsOf(extra, state) });
		expect(k.run(runArgs(root)).code).toBe(0);
		expect(k.fake.stopped).toHaveLength(12);
		expect(readStoppedAs(dir, runs)).toEqual(new Array(12).fill(state));
		return (clock.now() - NOW) / 60_000;
	};

	it.each([
		["blocked", 10, 0],
		["done", 10, 0],
		["blocked", 9, 1],
	])(
		"stops a %s run whose transcript is %i minutes quiet after %i more, recording the state it ended in (#8506)",
		(state, quietMin, moreMin) => {
			expect(runEnded(state, 30, quietMin)).toBe(moreMin);
		},
	);

	it("counts the quiet from the launch where an ended run wrote no transcript (#8506)", () => {
		expect(runEnded("blocked", 10)).toBe(0);
		expect(runEnded("blocked", 9)).toBe(1);
	});

	it("stops an ended run still quietening at the limit, under the state it ended in (#8506)", () => {
		const root = planned(path.join(tmp, "p"));
		const { dir, runs, extra } = seedLaunched(root, 0, 2);
		const k = kit({ listing: () => rowsOf(extra, "done") });
		expect(k.run(runArgs(root, "--limit-min", "0")).code).toBe(1);
		expect(readStoppedAs(dir, runs)).toEqual(["done", "done"]);
	});

	it("holds the third pair behind two running ones by default, and starts it under --max-running 6", () => {
		for (const [extra, held] of [
			[[], true],
			[["--max-running", "6"], false],
		] as const) {
			const root = planned(path.join(tmp, `cap-${held}`));
			const seeded = seedLaunched(root, 0, 4);
			const r = kit(buildLoop(seeded.extra, 4)).run(runArgs(root, ...extra));
			expect(r.code).toBe(0);
			expect(r.out.includes("4 session(s) still running")).toBe(held);
		}
	});

	it.each([
		[
			["--max-running", "1"],
			"--max-running takes a whole number of pairs' sessions, at least one pair's 2",
		],
		[
			["--max-running", "5"],
			"--max-running takes a whole number of pairs' sessions, at least one pair's 2",
		],
		[
			["--ceiling-min", "39"],
			"--ceiling-min takes minutes, at least 40, got 39",
		],
		[
			["--pace-min", "-1"],
			"--pace-min and --poll-sec take a number, at least 0",
		],
		[
			["--poll-sec", "x"],
			"--pace-min and --poll-sec take a number, at least 0",
		],
	])(
		"refuses %j with exit 2, the message and the run usage, starting nothing",
		(extra, says) => {
			const root = planned(path.join(tmp, "p"));
			const k = kit(buildLoop());
			const r = k.run(runArgs(root, ...extra));
			expect(r.code).toBe(2);
			expect(r.err).toContain(`${says}\n\nUsage: node `);
			expect(r.err).toContain("run-arm-test.js run --root <dir>");
			expect(k.fake.launches).toHaveLength(0);
		},
	);

	it("refuses a run with no --root, --issues or --node-modules with exit 2, the message and the run usage", () => {
		const r = kit(buildLoop()).run(["run"]);
		expect(r.code).toBe(2);
		expect(r.err).toContain(
			"run needs --root, --issues and --node-modules\n\nUsage: node ",
		);
		expect(r.err).toContain("run-arm-test.js run --root <dir>");
	});

	it("starts and lists every pair through the plan's binary after PATH's claude moves to another version (#2289)", () => {
		const versions = path.join(tmp, "versions");
		const bin = path.join(tmp, "bin");
		const link = path.join(bin, "claude");
		const pinned = executable(path.join(versions, FAKE_VERSION));
		const newer = executable(path.join(versions, "2.1.305"));
		fs.mkdirSync(bin);
		fs.symlinkSync(pinned, link);
		const onPath = {
			WFC_CLAUDE_BIN: undefined,
			// claude-route-exempt: #5540
			PATH: `${bin}${path.delimiter}${process.env.PATH}`,
		};
		const root = planned(path.join(tmp, "p"), kit({ env: onPath }));
		const k = kit({
			...buildLoop(),
			env: onPath,
			launch: (n) => {
				if (n === 1) {
					fs.rmSync(link);
					fs.symlinkSync(newer, link);
				}
				return "ok";
			},
		});
		const r = k.run(runArgs(root));
		expect(r.code).toBe(0);
		expect(fs.readlinkSync(link)).toBe(newer);
		expect(k.fake.jobs).toHaveLength(12);
		expect(
			k.fake.calls.filter((c) => c.bin !== fs.realpathSync(pinned)),
		).toEqual([]);
	});

	it("refuses to start a pair once the plan's binary is gone, naming it (#2289)", () => {
		const root = planned(path.join(tmp, "p"));
		const pinned = readPlan(root).cli.path;
		fs.rmSync(pinned);
		for (const args of [runArgs(root), launchFirstArgs(root)]) {
			const k = kit(buildLoop());
			const r = k.run(args);
			expect(r.code).toBe(1);
			expect(r.err).toContain(`${FAKE_VERSION}, ${pinned}, is gone`);
			expect(r.err).toContain(
				"restore that version, or plan again under a new --root",
			);
			expect(k.fake.launches).toHaveLength(0);
		}
	});

	it("refuses a plan that records no CLI, written before #2289", () => {
		const root = planned(path.join(tmp, "p"));
		const { cli: _, ...older } = readPlan(root);
		fs.writeFileSync(path.join(root, "plan.json"), JSON.stringify(older));
		for (const args of [runArgs(root), launchFirstArgs(root)]) {
			const k = kit(buildLoop());
			const r = k.run(args);
			expect(r.code).toBe(1);
			expect(r.err).toContain("plan.json records no CLI");
			expect(k.fake.launches).toHaveLength(0);
		}
	});

	it("refuses a half-launched pair, naming how to clear it, and stops its running member at the ceiling before exiting (#3503)", () => {
		const root = planned(path.join(tmp, "p"));
		const { runs, extra } = seedLaunched(root, 42, 1);
		const k = kit(buildLoop(extra));
		const r = k.run(runArgs(root, "--ceiling-min", "40"));
		expect(r.code).toBe(1);
		expect(r.err).toContain("pair 1 is half-launched");
		expect(r.out).toContain(
			`${runs[0].id}: still going past the ceiling, stopped as hung`,
		);
		expect(r.err).toContain("every run started has ended");
		expect(k.fake.stopped).toEqual(["j0"]);
		expect(k.fake.launches).toHaveLength(0);
	});

	it("starts no more pairs after a build failure, waits for the runs already going to end, then exits saying so (#3503)", () => {
		const root = planned(path.join(tmp, "p"));
		const { dir, runs, extra } = seedLaunched(root, 0, 2);
		const workingListings = 8;
		const k = kit({
			...buildLoop(extra, workingListings),
			env: { WFC_STUB_FAIL_ARM: "*" },
		});
		const r = k.run(runArgs(root));
		expect(r.code).toBe(1);
		expect(r.err).toContain("stub build failure");
		expect(r.err).toContain(
			"starts no more pairs; waits for every run started to end",
		);
		expect(r.err).toContain(
			"every run started has ended; clear the failure above and run again to start the pairs left",
		);
		expect(r.err.match(/starts no more pairs/g)).toHaveLength(1);
		expect(k.fake.listings).toBeGreaterThan(workingListings);
		expect(readStoppedAs(dir, runs)).toEqual(["done", "done"]);
		expect(k.fake.launches).toHaveLength(0);
	});

	it("waits for the member a pair's failed second launch left going, then exits saying so (#3503)", () => {
		const root = planned(path.join(tmp, "p"));
		const k = kit({
			...buildLoop(),
			launch: (n) => (n === 2 ? { fail: "stub launch failure" } : "ok"),
		});
		const r = k.run(runArgs(root));
		expect(r.code).toBe(1);
		expect(r.err).toContain("stub launch failure");
		expect(r.err).toContain(
			"every run started has ended; clear the failure above and run again to start the pairs left",
		);
		expect(k.fake.jobs).toHaveLength(1);
		expect(k.fake.stopped).toEqual(k.fake.jobs);
	});

	it("stops a run it drains at the whole-run limit and keeps the failure's status and next step (#3503)", () => {
		const root = planned(path.join(tmp, "p"));
		const { runs } = seedLaunched(root, 0, 1);
		const k = kit({ ...buildLoop(), clockStepMs: 30_000 });
		const r = k.run(runArgs(root, "--limit-min", "1"));
		expect(r.code).toBe(1);
		expect(r.err).toContain("pair 1 is half-launched");
		expect(r.out).toContain(`${runs[0].id}: stopped at the run's limit`);
		expect(r.err).toContain(
			"stopped every run still going; clear the failure above and run again to start the pairs left",
		);
		expect(k.fake.stopped).toEqual(["j0"]);
	});

	it("names each run that may still be going and the stop that ends it once the plan's binary is gone (#3503)", () => {
		const root = planned(path.join(tmp, "p"));
		const { runs } = seedLaunched(root, 0, 2);
		const hung = path.join(root, "launched", `${runs[1].id}.json`);
		fs.writeFileSync(
			hung,
			JSON.stringify({
				...JSON.parse(fs.readFileSync(hung, "utf8")),
				hung: "x",
			}),
		);
		const bad = path.join(root, "launched", "broken.json");
		fs.writeFileSync(bad, "{}");
		fs.rmSync(readPlan(root).cli.path);
		const r = kit(buildLoop()).run(runArgs(root));
		expect(r.code).toBe(1);
		expect(r.err).toContain(`${bad} does not name its run`);
		expect(r.err).toContain(
			`${runs[0].id} may still be going: CLAUDE_CONFIG_DIR=${runs[0].configDir} claude stop j0`,
		);
		expect(r.err).not.toContain(runs[1].id);
	});

	it("names each run still going, and a record that will not parse by its file, once its loop throws (#3506)", () => {
		const root = planned(path.join(tmp, "p"));
		const { dir, runs } = seedLaunched(root, 0, 1);
		const bad = path.join(dir, "broken.json");
		fs.writeFileSync(bad, "{");
		const k = kit(buildLoop());
		const r = k.run(runArgs(root));
		expect(r.code).toBe(1);
		expect(r.err).toContain("run threw:");
		expect(r.err).toContain(
			`${runs[0].id} may still be going: CLAUDE_CONFIG_DIR=${runs[0].configDir} claude stop j0`,
		);
		expect(r.err).toContain(
			`${bad} does not name its run, which may still be going: find its job in its arm's \`claude agents\` and \`claude stop\` it`,
		);
		expect(k.fake.stopped).toHaveLength(0);
	});
});

describe("report", () => {
	const launched = (
		root: string,
		id: string,
		version: string,
		{
			pair = 1,
			arm: armName = "A",
			task = "t1",
			state = "done",
			hung = false,
			extra = [] as object[],
		} = {},
	) => {
		const cfg = path.join(tmp, "cfg-a");
		const repo = path.join(tmp, id, "repo");
		const sessionId = `${id}-session`;
		const projects = path.join(cfg, "projects", projectSlug(repo));
		fs.mkdirSync(projects, { recursive: true });
		fs.mkdirSync(path.join(cfg, "jobs", id), { recursive: true });
		fs.writeFileSync(
			path.join(projects, `${sessionId}.jsonl`),
			`${JSON.stringify({ type: "user", uuid: "u0", parentUuid: null, version, timestamp: "2026-10-20T10:00:00.000Z", message: { role: "user", content: "go" } })}\n${JSON.stringify({ type: "assistant", uuid: "u1", parentUuid: "u0", version, timestamp: "2026-10-20T10:12:00.000Z", message: { id: "m1", role: "assistant", content: [{ type: "text", text: "done" }], usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 } } })}\n${extra.map((e) => `${JSON.stringify(e)}\n`).join("")}`,
		);
		fs.mkdirSync(path.join(root, "launched"), { recursive: true });
		fs.writeFileSync(
			path.join(root, "launched", `${id}.json`),
			JSON.stringify({
				id,
				pair,
				task,
				arm: armName,
				rev: "r0",
				run: 1,
				configDir: cfg,
				repo,
				sandbox: path.join(tmp, id),
				job: id,
				launchedAt: "2026-10-20T10:00:00.000Z",
				...(hung ? { hung: "2026-10-20T11:30:00.000Z" } : {}),
			}),
		);
		return buildJobRow(id, state, { sessionId });
	};

	const report = (rows: Row[], args: string[]) =>
		kit({ listing: () => rows, env: { WFC_ARM_TASKS_CLI: undefined } }).run([
			"report",
			"--root",
			path.join(tmp, "p"),
			"--baseline",
			"A",
			"--json",
			...args,
		]);

	it("counts every run whatever its CLI version under --every-version, the #2241 ruling, still listing the strays", () => {
		const root = path.join(tmp, "p");
		const r = report(
			[
				launched(root, "r1", "2.1.302"),
				launched(root, "r2", "2.1.302"),
				launched(root, "r3", "2.1.303"),
			],
			["--every-version"],
		);
		expect(r.code).toBe(0);
		const { rows, summary } = JSON.parse(r.out);
		expect(summary.scored).toBe(3);
		expect(summary.offVersion).toEqual([{ id: "r3", versions: ["2.1.303"] }]);
		expect(summary.harness.oneVersion).toBe(false);
		expect(rows[0]).toMatchObject({ wallMs: 12 * 60_000, tokens: 1115 });
		expect(summary.speed.minutes.byArm.A).toBeCloseTo(12, 6);
	});

	it("splits runs by --periods' first pairs, each period's runs counted per arm", () => {
		const root = path.join(tmp, "p");
		const r = report(
			[
				launched(root, "r1", "2.1.302", { pair: 1 }),
				launched(root, "r2", "2.1.302", { pair: 1, arm: "B" }),
				launched(root, "r3", "2.1.302", { pair: 2 }),
				launched(root, "r4", "2.1.302", { pair: 3, arm: "B" }),
			],
			["--periods", "3"],
		);
		const { periods, armByPeriod } = JSON.parse(r.out).summary.byPeriod;
		expect(periods.map((p: { fromPair: number }) => p.fromPair)).toEqual([
			1, 3,
		]);
		expect(periods[0].byArm.A.score.n).toBe(2);
		expect(periods[0].byArm.B.score.n).toBe(1);
		expect(periods[1].byArm.B.score.n).toBe(1);
		expect(periods[1].byArm.A.score.n).toBe(0);
		expect(armByPeriod).toMatchObject({ postHoc: true });
		expect(armByPeriod.error).toContain("every period");
	});

	it("counts each period's environment denies, blocked and hung runs per arm, and a hung run's time at the ceiling", () => {
		const root = path.join(tmp, "p");
		const suiteCapDeny = {
			type: "user",
			uuid: "d1",
			isSidechain: false,
			message: {
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "t1",
						is_error: true,
						content:
							"PreToolUse:Bash hook error: This would be suite 4, which is past the last rung anything has ever been measured on. Wait for one to finish",
					},
				],
			},
		};
		const r = report(
			[
				launched(root, "r1", "2.1.302", { pair: 1, extra: [suiteCapDeny] }),
				launched(root, "r2", "2.1.302", {
					pair: 1,
					arm: "B",
					state: "blocked",
				}),
				launched(root, "r3", "2.1.302", { pair: 2, arm: "B", hung: true }),
			],
			["--periods", "2", "--ceiling-min", "60"],
		);
		const { summary } = JSON.parse(r.out);
		const [first, second] = summary.byPeriod.periods;
		expect(first.byArm.A).toMatchObject({ environmentDenies: 1, hung: 0 });
		expect(first.byArm.B).toMatchObject({ blocked: 1, hung: 0 });
		expect(second.byArm.B).toMatchObject({ blocked: 0, hung: 1 });
		expect(summary.speed.hungAtCeiling).toEqual(["r3"]);
		expect(summary.speed.minutes.byArm.B).toBeCloseTo(Math.sqrt(12 * 60), 6);
	});

	it("names each run a comparison leaves out for want of a positive value", () => {
		const root = path.join(tmp, "p");
		const rows = [
			launched(root, "r1", "2.1.302"),
			launched(root, "r2", "2.1.302", { arm: "B" }),
		];
		const transcript = path.join(
			tmp,
			"cfg-a",
			"projects",
			projectSlug(path.join(tmp, "r2", "repo")),
			"r2-session.jsonl",
		);
		fs.writeFileSync(
			transcript,
			fs
				.readFileSync(transcript, "utf8")
				.replace(/"usage":\{[^}]*\}/, '"usage":{}'),
		);
		const { spend } = JSON.parse(report(rows, []).out).summary;
		expect(spend.tokens.leftOut).toEqual([{ id: "r2", value: 0 }]);
		expect(spend.tokens.byArm.A).toBeCloseTo(1115, 6);
	});

	it("prints D3's lexical measures per arm beside the others, read off each run's transcript (#2175)", () => {
		const root = path.join(tmp, "p");
		const recorded = fs
			.readFileSync(
				path.join(
					ROOT,
					"scripts",
					"fixtures",
					"arm-secondary",
					"recorded-69f9fc0f.jsonl",
				),
				"utf8",
			)
			.split("\n")
			.filter(Boolean)
			.map((l) => ({ ...JSON.parse(l), version: "2.1.302" }));
		const r = report(
			[
				launched(root, "r1", "2.1.302", { extra: recorded }),
				launched(root, "r2", "2.1.302", { arm: "B" }),
			],
			[],
		);
		const { secondary } = JSON.parse(r.out).summary;
		expect(secondary.A).toMatchObject({
			warnsActedAgainst: { actedAgainst: 0, rewarned: 0, warnedCalls: 1 },
			commitGateRefusals: { byGate: { "citation-tracker": 1 } },
			finalMessage: { read: 1, identifiers: 1, glossed: 1 },
		});
		expect(secondary.A.concision).toBeDefined();
		expect(secondary.B).toMatchObject({
			warnsActedAgainst: { warnedCalls: 0 },
			commitGateRefusals: { byGate: {} },
			finalMessage: { read: 1, identifiers: 0 },
		});
	});

	it("reports, not scores, a run the scorer refuses for an unclassed Stop guard, naming the guard (#3761)", () => {
		const root = path.join(tmp, "p");
		const unclassed = [
			{
				type: "attachment",
				uuid: "a-unclassed",
				isSidechain: false,
				timestamp: "2026-10-20T10:13:00.000Z",
				attachment: {
					type: "hook_blocking_error",
					hookName: "Stop",
					hookEvent: "Stop",
					toolUseID: "t1",
					blockingError: {
						blockingError: "New.",
						command:
							'command -v node >/dev/null && node "$CLAUDE_PROJECT_DIR"/scripts/guard-renamed-thing.js',
					},
				},
			},
		];
		const { rows, summary } = JSON.parse(
			report(
				[
					launched(root, "r1", "2.1.302", { extra: unclassed }),
					launched(root, "r2", "2.1.302"),
				],
				[],
			).out,
		);
		expect(rows[0].ended).toBe(true);
		expect(rows[0].score.error).toContain("guard-renamed-thing");
		expect(rows[1].score.score).toBe(0);
		expect(summary.scored).toBe(1);
	});

	it("refuses a --drop outside (0, 1) with the usage, and reads one inside it", () => {
		for (const bad of ["0", "1", "x"]) {
			const r = report([], ["--drop", bad]);
			expect(r.code).toBe(2);
			expect(r.err).toContain(
				"report needs --root and --baseline, and --drop takes a fraction between 0 and 1\n\nUsage: node ",
			);
			expect(r.err).toContain("report --root <dir> --baseline <arm>");
		}
		expect(report([], ["--drop", "0.5"]).code).toBe(0);
	});

	it("refuses a period starting at pair 1 or a fraction, naming the value", () => {
		for (const bad of ["1", "2.5", "x"]) {
			const r = report([], ["--periods", bad]);
			expect(r.code).toBe(2);
			expect(r.err).toContain(
				`--periods takes whole pair numbers above 1, got ${bad}`,
			);
		}
	});

	it("refuses a ceiling under 40 minutes with exit 2, the message and the report usage", () => {
		const r = report([], ["--ceiling-min", "39"]);
		expect(r.code).toBe(2);
		expect(r.err).toContain(
			"--ceiling-min takes minutes, at least 40, got 39\n\nUsage: node ",
		);
		expect(r.err).toContain("report --root <dir> --baseline <arm>");
	});
});
