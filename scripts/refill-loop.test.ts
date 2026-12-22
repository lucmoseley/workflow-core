// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { readText } from "./lib/file-read.js";
import { buildPrintedAnswer, stubGhRoutes } from "./lib/gh-stub.ts";
import {
	AT,
	AT_MS,
	checkout,
	dir,
	holdPidfile,
	readControl,
	refillCommandSandbox,
	run,
	runAt,
	runEnv,
	SCRIPT,
} from "./lib/refill-command-testkit.ts";
import { runInProcessAsync } from "./lib/run-in-process.js";

refillCommandSandbox();

describe("start", () => {
	it("overtakes a pending stop, moving the run's start, rather than starting a second", async () => {
		const pid = holdPidfile();
		fs.writeFileSync(
			path.join(dir, ".refill-loop-control.json"),
			JSON.stringify({ runFrom: 1, stopRequested: true, seats: [] }),
		);
		const r = await runAt(AT, "start");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(`refill loop running: pid ${pid}`);
		expect(readControl().runFrom).toBe(AT_MS);
		expect(readControl().stopRequested).toBe(false);
		expect(fs.existsSync(path.join(dir, ".refill-loop.log"))).toBe(false);
	});

	it("takes its seats from ~/.claude/refill-seats, in order", async () => {
		holdPidfile();
		fs.mkdirSync(path.join(dir, ".claude"));
		fs.writeFileSync(
			path.join(dir, ".claude", "refill-seats"),
			"# failover order\n/s/.claude3\n\n/s/.claude2\n",
		);
		await run("start");
		expect(readControl().seats).toEqual(["/s/.claude3", "/s/.claude2"]);
	});

	it("lists only the plan seats, overflow seats being read each tick", async () => {
		holdPidfile();
		fs.mkdirSync(path.join(dir, ".claude"));
		fs.writeFileSync(
			path.join(dir, ".claude", "refill-seats"),
			"~/.claude2\n~/.claude2 api key=K grant=200 cycle-day=20\n",
		);
		await run("start");
		expect(readControl().seats).toEqual([path.join(dir, ".claude2")]);
	});

	it("refuses a malformed overflow line, naming it, and writes no control", async () => {
		holdPidfile();
		fs.mkdirSync(path.join(dir, ".claude"));
		fs.writeFileSync(
			path.join(dir, ".claude", "refill-seats"),
			"~/.claude2\n~/.claude2 api key=K grant=200\n",
		);
		const r = await run("start");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			`${path.join(dir, ".claude", "refill-seats")}:2: missing cycle-day=`,
		);
		expect(fs.existsSync(path.join(dir, ".refill-loop-control.json"))).toBe(
			false,
		);
	});

	it("falls back to the seat it ran on alone", async () => {
		holdPidfile();
		const r = await run("start");
		expect(r.status).toBe(0);
		expect(readControl().seats).toEqual([path.join(dir, ".claude3")]);
	});

	it("falls back to ~/.claude where CLAUDE_CONFIG_DIR is unset", async () => {
		holdPidfile();
		const r = await runInProcessAsync(SCRIPT, ["start"], {
			cwd: dir,
			env: {
				...Object.fromEntries(
					Object.entries(process.env).filter(
						([k]) => k !== "CLAUDE_CONFIG_DIR",
					),
				),
				WFC_REFILL_DIR: dir,
				CLAUDE_PROJECT_DIR: dir,
				HOME: dir,
				WFC_CLAUDE_BIN: path.join(dir, "no-claude"),
			},
		});
		expect(r.status).toBe(0);
		expect(readControl().seats).toEqual([path.join(dir, ".claude")]);
	});

	it("takes an empty CLAUDE_CONFIG_DIR as unset, as Claude Code 2.1.341 reads it (#7387)", async () => {
		holdPidfile();
		const r = await runEnv({ CLAUDE_CONFIG_DIR: "" }, "start");
		expect(r.status).toBe(0);
		expect(readControl().seats).toEqual([path.join(dir, ".claude")]);
	});
});

describe("start ensures a process runs (#3868)", () => {
	const controlFile = () => path.join(dir, ".refill-loop-control.json");
	const paused = { by: "founder", at: 7 };
	const goal = {
		form: "issues",
		text: "manta#5",
		refs: [{ repo: "manta", number: 5 }],
		setAt: 3,
	};
	let core: string;
	let manta: string;
	const writeStored = (extra: object = {}) =>
		fs.writeFileSync(
			controlFile(),
			JSON.stringify({
				runFrom: 5,
				stopRequested: false,
				seats: ["/seat"],
				scope: { mode: "away", repos: [manta], goal },
				...extra,
			}),
		);
	const stubbedGh = () =>
		stubGhRoutes(dir, {
			"issue view 500 *": buildPrintedAnswer(
				JSON.stringify({ state: "CLOSED" }),
			),
			"issue view *": buildPrintedAnswer(JSON.stringify({ state: "OPEN" })),
		}).env;
	const start = (...argv: string[]) =>
		runEnv({ ...stubbedGh(), CLAUDE_PROJECT_DIR: core }, "start", ...argv);
	const noProcessStarted = () => {
		const read = readText(path.join(dir, ".refill-loop.log"));
		const lines = read.state === "read" ? read.data.split("\n") : [];
		expect(
			lines.filter((l) => l !== "" && !l.includes(" scope change by ")),
		).toEqual([]);
	};
	const Unchecked =
		"core is unchecked on the panel: the loop does not serve it";

	beforeEach(() => {
		core = checkout("core");
		manta = checkout("manta");
	});

	it("writes a fresh control only where none exists: this checkout and each named", async () => {
		holdPidfile();
		const r = await start("--repo", "manta", "--goal", "core#116,manta#117");
		expect(r.status).toBe(0);
		expect(readControl().scope).toEqual({
			mode: "normal",
			repos: [core, manta],
			goal: {
				form: "issues",
				text: "core#116,manta#117",
				refs: [
					{ repo: "core", number: 116 },
					{ repo: "manta", number: 117 },
				],
				setAt: expect.any(Number),
			},
		});
		expect(r.stdout).toContain("mode:      normal");
		expect(r.stdout).not.toContain(Unchecked);
	});

	it.each([["start"], ["start --unless-stopped"]])(
		"%s on a live loop changes nothing, its own repo left unticked",
		async (typed) => {
			const pid = holdPidfile();
			writeStored({ paused });
			const before = fs.readFileSync(controlFile(), "utf8");
			const r = await start(...typed.split(" ").slice(1));
			expect(r.status).toBe(0);
			expect(r.stdout).toContain(`refill loop running: pid ${pid}`);
			expect(r.stdout).toContain("paused by founder at");
			expect(r.stdout).toContain("mode:      away");
			expect(r.stdout).toContain(Unchecked);
			expect(fs.readFileSync(controlFile(), "utf8")).toBe(before);
			expect(fs.existsSync(path.join(dir, ".refill-loop-wake"))).toBe(false);
		},
	);

	it("ticks what --repo names and replaces the goal with --goal, and nothing else", async () => {
		holdPidfile();
		writeStored({ paused });
		const r = await start(
			"--unless-stopped",
			"--repo",
			"core",
			"--goal",
			"core#9",
		);
		expect(r.status).toBe(0);
		expect(r.stdout).not.toContain(Unchecked);
		expect(readControl()).toMatchObject({
			runFrom: 5,
			paused,
			seats: ["/seat"],
			scope: {
				mode: "away",
				repos: [manta, core],
				goal: { refs: [{ repo: "core", number: 9 }] },
			},
		});
		expect(
			fs.readFileSync(path.join(dir, ".refill-loop-wake"), "utf8"),
		).toMatch(/^\d{13}/);
	});

	it("takes a walk as --goal, keeping its form", async () => {
		holdPidfile();
		writeStored({ paused });
		const r = await start("--repo", "core", "--goal", "drain core#9");
		expect(r.status).toBe(0);
		expect(readControl().scope.goal).toMatchObject({
			form: "drain",
			text: "drain core#9",
			refs: [{ repo: "core", number: 9 }],
		});
	});

	it("refuses what `set` refuses, naming it with the usage and writing nothing", async () => {
		checkout("books", { refillLoop: false });
		holdPidfile();
		writeStored();
		const before = fs.readFileSync(controlFile(), "utf8");
		for (const [argv, names] of [
			[["--repo", "nowhere"], "nowhere is no workflow-core checkout"],
			[["--repo", "../etc"], "../etc is no workflow-core checkout"],
			[["--repo", "books"], "books cannot be ticked: refillLoop: false"],
			[["--goal", "soon"], "--goal takes issue refs"],
			[["--goal", "manta#500"], "manta#500"],
			[["--goal", "core#9"], "tick core first"],
			[["--goal", "#9", "--repo", "core"], "write <repo>#9"],
		] as const) {
			const r = await start(...argv);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(names);
			expect(r.stderr).toContain("usage:");
			expect(fs.readFileSync(controlFile(), "utf8")).toBe(before);
		}
	});

	it("takes a bare #N where one repo is ticked", async () => {
		holdPidfile();
		writeStored();
		expect((await start("--goal", "#9")).status).toBe(0);
		expect(readControl().scope.goal.refs).toEqual([
			{ repo: "manta", number: 9 },
		]);
	});

	describe("--unless-stopped", () => {
		it("leaves a stopped loop stopped, and says so", async () => {
			writeStored({ stopRequested: true, stopRequestedAt: 6, paused });
			const before = fs.readFileSync(controlFile(), "utf8");
			const r = await start("--unless-stopped");
			expect(r.status).toBe(0);
			expect(r.stdout).toContain(
				"refill loop stopped at 1970-01-01T00:00:00.006Z: left stopped",
			);
			expect(r.stdout).toContain(Unchecked);
			expect(fs.readFileSync(controlFile(), "utf8")).toBe(before);
			noProcessStarted();
		});

		it("takes its flags on a stopped loop, which stays stopped", async () => {
			writeStored({ stopRequested: true, stopRequestedAt: 6 });
			const r = await start("--unless-stopped", "--repo", "core");
			expect(r.status).toBe(0);
			expect(r.stdout).toContain("left stopped");
			expect(readControl()).toMatchObject({
				stopRequested: true,
				stopRequestedAt: 6,
				scope: { mode: "away", repos: [manta, core], goal },
			});
			noProcessStarted();
		});

		it("leaves a pending stop to end the loop, printing it", async () => {
			holdPidfile();
			writeStored({ stopRequested: true, stopRequestedAt: 6 });
			const r = await start("--unless-stopped");
			expect(r.status).toBe(0);
			expect(r.stdout).toContain("stops:     at its next tick, on request");
			expect(readControl().stopRequested).toBe(true);
		});

		it("refuses a damaged control, leaving its bytes", async () => {
			fs.writeFileSync(controlFile(), "{ garbled");
			const r = await start("--unless-stopped");
			expect(r.status).toBe(1);
			expect(r.stderr).toContain("is damaged");
			expect(fs.readFileSync(controlFile(), "utf8")).toBe("{ garbled");
			noProcessStarted();
		});

		it("refuses a stop with no control left, writing none", async () => {
			fs.writeFileSync(
				path.join(dir, ".refill-loop-state.json"),
				JSON.stringify({
					stopped: { at: 6, reason: "explicit", detail: "asked" },
				}),
			);
			const r = await start("--unless-stopped");
			expect(r.status).toBe(1);
			expect(r.stderr).toContain("holds no stored settings");
			expect(fs.existsSync(controlFile())).toBe(false);
			noProcessStarted();
		});
	});

	it("names a damaged control a plain start replaces", async () => {
		holdPidfile();
		fs.writeFileSync(controlFile(), "{ garbled");
		const r = await start();
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/is damaged.*; fresh settings written/);
		expect(readControl().scope.repos).toEqual([core]);
	});

	describe("from a checkout opted out of the loop", () => {
		const startOptedOut = (...argv: string[]) =>
			runEnv(
				{
					...stubbedGh(),
					CLAUDE_PROJECT_DIR: checkout("books", { refillLoop: false }),
				},
				"start",
				...argv,
			);

		it("still sends its flags to a loop with stored settings", async () => {
			holdPidfile();
			writeStored();
			const r = await startOptedOut("--unless-stopped", "--repo", "core");
			expect(r.status).toBe(0);
			expect(r.stdout).toContain("refill loop running: pid");
			expect(readControl().scope.repos).toEqual([manta, core]);
		});

		it("writes no fresh control ticking itself", async () => {
			const r = await startOptedOut();
			expect(r.status).toBe(0);
			expect(r.stdout).toContain("this checkout is not served");
			expect(fs.existsSync(controlFile())).toBe(false);
		});
	});
});

describe("the command line", () => {
	it("refuses an unknown command, naming it, with the usage", async () => {
		const r = await run("go");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("unknown command: go");
		expect(r.stderr).toContain("start | stop | set | status | dry-run");
	});

	it("refuses a stray flag or no command at all", async () => {
		expect((await run("status", "--now")).status).toBe(2);
		expect((await run()).status).toBe(2);
	});
});
