// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	AT,
	AT_MS,
	checkout,
	dir,
	holdPidfile,
	LATER,
	readControl,
	refillCommandSandbox,
	run,
	runAt,
	runEnv,
} from "./lib/refill-command-testkit.ts";
import { withPanelSource } from "./lib/refill-commands.js";

refillCommandSandbox();

describe("the ticked set and the mode (#3862)", () => {
	const writeControl = (scope: Record<string, unknown>) =>
		fs.writeFileSync(
			path.join(dir, ".refill-loop-control.json"),
			JSON.stringify({ runFrom: 1, seats: [], scope }),
		);
	const reposOf = async () => {
		const { repos } = JSON.parse((await run("status", "--json")).stdout);
		return repos as {
			name: string;
			root: string;
			ticked: boolean;
			disabled: string | null;
		}[];
	};
	const namesTicked = async () =>
		(await reposOf()).filter((r) => r.ticked).map((r) => r.name);

	let core: string;
	let manta: string;
	beforeEach(() => {
		core = checkout("core");
		manta = checkout("manta");
		writeControl({ mode: "normal", repos: [core], goal: null });
	});

	it("flips the mode either way, leaving the ticked repos and printing only the change", async () => {
		const away = await run("set", "--away");
		expect(away.status).toBe(0);
		expect(away.stdout).toContain("mode:      away");
		expect(away.stdout).not.toContain("repos:");
		expect(readControl().scope).toMatchObject({
			mode: "away",
			repos: [core],
		});
		expect(await namesTicked()).toEqual(["core"]);
		await run("set", "--normal");
		expect(readControl().scope).toEqual({
			mode: "normal",
			repos: [core],
			goal: null,
		});
	});

	it("records when away was switched on, a repeat keeping it, and drops it on normal", async () => {
		const switched = await runAt(AT, "set", "--away");
		expect(switched.status).toBe(0);
		expect(switched.stdout).toContain("mode:      away");
		const { away } = readControl();
		expect(away).toEqual({ since: AT_MS });

		await run("set", "--away");
		expect(readControl().away).toEqual(away);

		await run("set", "--normal");
		expect(readControl().away).toBeUndefined();
		expect(
			JSON.parse((await run("status", "--json")).stdout).awaySince,
		).toBeNull();
	});

	it("reads in status --json the sessions handed off since this switch", async () => {
		await run("set", "--away");
		const { since } = readControl().away;
		const state = path.join(dir, ".refill-loop-state.json");
		const status = async () =>
			JSON.parse((await run("status", "--json")).stdout);
		fs.writeFileSync(
			state,
			JSON.stringify({ launches: [], handedOff: { from: since, count: 2 } }),
		);
		expect(await status()).toMatchObject({
			mode: "away",
			awaySince: since,
			handedOffSinceAway: 2,
		});

		fs.writeFileSync(
			state,
			JSON.stringify({
				launches: [],
				handedOff: { from: since - 1, count: 2 },
			}),
		);
		expect((await status()).handedOffSinceAway).toBe(0);

		await run("set", "--normal");
		expect((await status()).handedOffSinceAway).toBe(0);
	});

	it("keeps a running away mode's switch across a start", async () => {
		await run("set", "--away");
		const { away } = readControl();
		holdPidfile();
		const r = await run("start");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("refill loop running: pid");
		expect(readControl().away).toEqual(away);
	});

	it("ticks, unticks and replaces the set in either mode, the mode untouched", async () => {
		for (const mode of ["normal", "away"]) {
			writeControl({
				mode,
				repos: [core],
				goal: {
					form: "issues",
					text: "9",
					refs: [{ repo: "core", number: 9 }],
					setAt: 1,
				},
			});
			const r = await run("set", "--tick", "manta");
			expect(r.status).toBe(0);
			expect(r.stdout).toContain("repos:     core, manta");
			expect(readControl().scope).toMatchObject({
				mode,
				repos: [core, manta],
				goal: { refs: [{ repo: "core", number: 9 }] },
			});
			expect((await run("set", "--untick", "core")).status).toBe(0);
			expect(readControl().scope.repos).toEqual([manta]);
			const whole = await run("set", "--repos", "core", "--repos", "manta");
			expect(whole.status).toBe(0);
			expect(readControl().scope.repos).toEqual([core, manta]);
			expect(readControl().scope.mode).toBe(mode);
		}
	});

	it("records each scope write's time, source and repos before and after, in the record and the log (#7430)", async () => {
		await runEnv(
			{ WFC_NOW: AT, CLAUDE_CODE_SESSION_ID: "s1" },
			"set",
			"--tick",
			"manta",
		);
		await runEnv(
			{ WFC_NOW: LATER, ...(withPanelSource({}) as Record<string, string>) },
			"set",
			"--untick",
			"core",
		);
		await run("set", "--away");
		await run("set", "--tick", "manta");
		const record = fs
			.readFileSync(path.join(dir, ".refill-scope-changes.jsonl"), "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		expect(record).toEqual([
			{
				at: AT,
				source: "set from a command in session s1",
				before: [core],
				after: [core, manta],
			},
			{
				at: LATER,
				source: "set from the panel",
				before: [core, manta],
				after: [manta],
			},
		]);
		expect(
			fs.readFileSync(path.join(dir, ".refill-loop.log"), "utf8"),
		).toContain(
			`scope change by set from the panel: unticked ${core}; repos before [${core}, ${manta}], after [${manta}]`,
		);
	});

	it("says a tick already held changes nothing, and touches the wake", async () => {
		const r = await run("set", "--tick", "core");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("unchanged: repos core");
		expect(
			fs.readFileSync(path.join(dir, ".refill-loop-wake"), "utf8"),
		).toMatch(/^\d{13}/);
	});

	it("takes a pause, a mode and a tick in one call", async () => {
		const r = await run("set", "--pause", "--away", "--tick", "manta");
		expect(r.status).toBe(0);
		const control = readControl();
		expect(control.paused.by).toBe("founder");
		expect(control.scope).toMatchObject({
			mode: "away",
			repos: [core, manta],
		});
	});

	it("says a change holds from the next start on a loop with no process", async () => {
		const r = await run("set", "--tick", "manta");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("not running; this holds from its next start");
	});

	it("refuses a tick of what is no candidate or is opted out, naming why and writing nothing", async () => {
		checkout("books", { refillLoop: false });
		fs.mkdirSync(path.join(dir, "linked", ".claude"), { recursive: true });
		fs.writeFileSync(path.join(dir, "linked", ".git"), "gitdir: /x\n");
		fs.writeFileSync(
			path.join(dir, "linked", ".claude", "workflow-core.json"),
			"{}\n",
		);
		const before = readControl();
		for (const [flag, name, why] of [
			["--tick", "nowhere", "nowhere is no workflow-core checkout"],
			["--tick", "../core", "../core is no workflow-core checkout"],
			["--tick", "books", "books cannot be ticked: refillLoop: false"],
			["--tick", "linked", "linked is not a main checkout"],
			["--repos", "books", "books cannot be ticked: refillLoop: false"],
			["--untick", "nowhere", "nowhere is no workflow-core checkout"],
		]) {
			const r = await run("set", flag, name);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(why);
			expect(r.stderr).toContain("usage:");
			expect(readControl()).toEqual(before);
		}
	});

	it("unticks a ticked checkout that has since opted out", async () => {
		const books = checkout("books");
		writeControl({ mode: "normal", repos: [core, books], goal: null });
		fs.writeFileSync(
			path.join(books, ".claude", "workflow-core.json"),
			`${JSON.stringify({ refillLoop: false })}\n`,
		);
		expect((await run("set", "--untick", "books")).status).toBe(0);
		expect(readControl().scope.repos).toEqual([core]);
	});

	it("refuses flags that contradict, or none", async () => {
		for (const [argv, why] of [
			[["set"], "set names no field"],
			[["set", "--away", "--normal"], "one of --away and --normal"],
			[
				["set", "--repos", "core", "--tick", "manta"],
				"--repos is the whole set",
			],
			[["set", "--tick", "core", "--untick", "core"], "core is both"],
		] as const) {
			const r = await run(...argv);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(why);
			expect(r.stderr).toContain("usage:");
		}
	});

	it("lists every candidate in status --json, with why any is disabled, and leaves a later one unticked and unserved", async () => {
		checkout("books", { refillLoop: false });
		expect((await run("set", "--away")).status).toBe(0);
		checkout("later");
		const rows = await reposOf();
		expect(rows).toEqual(
			expect.arrayContaining([
				{ name: "core", root: core, ticked: true, disabled: null },
				{ name: "manta", root: manta, ticked: false, disabled: null },
				{
					name: "books",
					root: path.join(dir, "books"),
					ticked: false,
					disabled: "refillLoop: false",
				},
				{
					name: "later",
					root: path.join(dir, "later"),
					ticked: false,
					disabled: null,
				},
			]),
		);
		expect(JSON.parse((await run("status", "--json")).stdout).mode).toBe(
			"away",
		);
		expect((await run("status")).stdout).toContain("repos:     core\n");
	});

	it("keeps an emptied away set empty when a checkout appears later", async () => {
		writeControl({ mode: "away", repos: [core], goal: null });
		expect((await run("set", "--untick", "core")).status).toBe(0);
		checkout("later");
		expect(await namesTicked()).toEqual([]);
		expect((await run("status")).stdout).toContain("repos:     none\n");
	});
});
