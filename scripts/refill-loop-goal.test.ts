// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { buildPrintedAnswer, stubGhRoutes } from "./lib/gh-stub.ts";
import {
	AT,
	AT_MS,
	dir,
	readControl,
	refillCommandSandbox,
	run,
	runEnv,
} from "./lib/refill-command-testkit.ts";
import { writeCheckout } from "./lib/refill-loop-fixture.ts";

refillCommandSandbox();

describe("the goal (#3864)", () => {
	const writeControl = (scope: object) =>
		fs.writeFileSync(
			path.join(dir, ".refill-loop-control.json"),
			JSON.stringify({ runFrom: 1, seats: [], scope }),
		);
	const fakeGh = () =>
		stubGhRoutes(dir, {
			"issue view 404 *": {
				status: 1,
				stdout: "",
				stderr: "GraphQL: Could not resolve to an issue\n",
			},
			"issue view 500 *": buildPrintedAnswer(
				JSON.stringify({ state: "CLOSED" }),
			),
			"issue view *": buildPrintedAnswer(JSON.stringify({ state: "OPEN" })),
		}).env;
	const setGoalEnv = (extra: Record<string, string>, ...argv: string[]) =>
		runEnv({ ...fakeGh(), ...extra }, "set", ...argv);
	const setGoal = (...argv: string[]) => setGoalEnv({}, ...argv);
	const buildRef = (repo: string, number: number) => ({ repo, number });

	let core: string;
	let manta: string;
	beforeEach(() => {
		core = writeCheckout(dir, "core");
		manta = writeCheckout(dir, "manta");
		writeControl({ mode: "normal", repos: [core], goal: null });
	});

	it("stores bare numbers against the one ticked repo, with the text as typed", async () => {
		const r = await setGoalEnv({ WFC_NOW: AT }, "--goal", "2518,#2520");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			'goal:      issues "2518,#2520": core#2518, core#2520',
		);
		const { goal } = readControl().scope;
		expect(goal).toMatchObject({
			form: "issues",
			text: "2518,#2520",
			refs: [buildRef("core", 2518), buildRef("core", 2520)],
		});
		expect(goal.setAt).toBe(AT_MS);
	});

	it("takes a goal joined to its flag, as the panel sends it, so typed words reach no other flag", async () => {
		const stored = await setGoal("--goal=drain #5");
		expect(stored.status).toBe(0);
		expect(readControl().scope.goal).toMatchObject({
			form: "drain",
			text: "drain #5",
		});
		for (const typed of ["--pause", "--help", "--", ""]) {
			const r = await setGoal(`--goal=${typed}`);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("--goal takes issue refs");
		}
		expect(readControl().paused).toBeUndefined();
		expect(readControl().scope.goal).toMatchObject({ text: "drain #5" });
	});

	it("stores refs in two ticked repos and carries them on status --json", async () => {
		writeControl({ mode: "normal", repos: [core, manta], goal: null });
		expect((await setGoal("--goal", "core#1,manta#2")).status).toBe(0);
		const { goal } = JSON.parse((await run("status", "--json")).stdout);
		expect(goal).toMatchObject({
			form: "issues",
			text: "core#1,manta#2",
			refs: [buildRef("core", 1), buildRef("manta", 2)],
		});
	});

	it("reports the last read's set and counts, and when the goal finished (#3866)", async () => {
		writeControl({ mode: "normal", repos: [core], goal: null });
		expect((await setGoal("--goal", "drain #5")).status).toBe(0);
		const { setAt } = readControl().scope.goal;
		const write = (goalProgress: object) =>
			fs.writeFileSync(
				path.join(dir, ".refill-loop-state.json"),
				JSON.stringify({ goalProgress }),
			);
		const fresh = JSON.parse((await run("status", "--json")).stdout).goal;
		expect(fresh).toMatchObject({ form: "drain", open: null, doneAt: null });
		const set = [{ repo: "o/core", number: 6, title: "t" }];
		write({ setAt, set, takeable: 1, running: 0, readAt: 1, doneAt: null });
		expect(
			JSON.parse((await run("status", "--json")).stdout).goal,
		).toMatchObject({
			set,
			open: 1,
			takeable: 1,
			running: 0,
			readAt: 1,
			doneAt: null,
		});
		expect((await run("status")).stdout).toContain(
			"— 1 open, 1 takeable, 0 running",
		);
		write({ setAt, set: [], takeable: 0, running: 0, readAt: 2, doneAt: 2 });
		expect(
			JSON.parse((await run("status", "--json")).stdout).goal,
		).toMatchObject({ open: 0, doneAt: 2, form: "drain" });
		expect((await run("status")).stdout).toContain(
			"— done 1970-01-01T00:00:00.002Z; running bare",
		);
	});

	it("judges a ref on the set the same call leaves", async () => {
		const r = await setGoal("--tick", "manta", "--goal", "manta#2");
		expect(r.status).toBe(0);
		expect(readControl().scope).toMatchObject({
			repos: [core, manta],
			goal: { refs: [buildRef("manta", 2)] },
		});
		const refused = await setGoal("--untick", "manta", "--goal", "manta#3");
		expect(refused.status).toBe(2);
		expect(refused.stderr).toContain("manta, which is not ticked");
		expect(readControl().scope.repos).toEqual([core, manta]);
	});

	it("judges refs on the repos served, not a ticked one whose config faults (#4185)", async () => {
		const books = writeCheckout(dir, "books", { refillLoop: "false" });
		writeControl({ mode: "normal", repos: [core, books], goal: null });
		expect((await setGoal("--goal", "#5")).status).toBe(0);
		expect(readControl().scope.goal).toMatchObject({
			refs: [buildRef("core", 5)],
		});
		const refused = await setGoal("--goal", "books#5");
		expect(refused.status).toBe(2);
		expect(refused.stderr).toContain(
			'books#5 is in books, which the loop does not serve: "refillLoop" is not a boolean',
		);
		expect(readControl().scope.goal).toMatchObject({
			refs: [buildRef("core", 5)],
		});
	});

	it.each([
		[
			"a bare #N with two repos ticked",
			"#5",
			"#5 names no repo with 2 repos served; write <repo>#5",
		],
		[
			"an unticked repo's ref",
			"books#5",
			"books, which is not ticked; tick books first",
		],
		["a closed issue", "core#500", "core#500 is closed"],
		["an unknown issue", "core#404", "Could not resolve to an issue"],
		["no ref at all", "drain", "--goal takes issue refs"],
		["a walk of two", "drain core#1,core#2", "drain or unblock with one"],
		["a walk in an unticked repo", "drain books#5", "tick books first"],
	])("refuses %s, naming why and writing nothing", async (_, typed, why) => {
		writeControl({ mode: "normal", repos: [core, manta], goal: null });
		const before = readControl();
		const r = await setGoal("--goal", typed);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(why);
		expect(readControl()).toEqual(before);
	});

	it.each(["drain", "unblock"])(
		"stores a %s as its form and ref, not its numbers",
		async (form) => {
			writeControl({ mode: "normal", repos: [core], goal: null });
			const r = await setGoal("--goal", `${form} #2518`);
			expect(r.status).toBe(0);
			expect(readControl().scope.goal).toMatchObject({
				form,
				text: `${form} #2518`,
				refs: [buildRef("core", 2518)],
			});
		},
	);

	it("refuses the same way on a confirmed topic's issues", async () => {
		const r = await setGoal(
			"--goal-issues",
			"manta#5",
			"--goal-text",
			"faster tests",
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("manta, which is not ticked");
	});

	it("stores a confirmed topic's set with the text it came from", async () => {
		const r = await setGoal(
			"--goal-issues",
			"core#7,#8",
			"--goal-text",
			"issues that make the test suite faster",
		);
		expect(r.status).toBe(0);
		expect(readControl().scope.goal).toMatchObject({
			form: "topic",
			text: "issues that make the test suite faster",
			refs: [buildRef("core", 7), buildRef("core", 8)],
		});
	});

	it("refuses goal flags that do not go together", async () => {
		for (const [argv, why] of [
			[["--goal", "1", "--clear-goal"], "one of --goal and --clear-goal"],
			[
				["--goal", "1", "--goal-issues", "2", "--goal-text", "t"],
				"one of --goal and --goal-issues",
			],
			[["--goal-issues", "1"], "--goal-issues and --goal-text go together"],
			[["--goal-text", "t"], "--goal-issues and --goal-text go together"],
			[["--goal-issues", "1", "--goal-text", " "], "--goal-text is empty"],
		] as const) {
			const r = await setGoal(...argv);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(why);
		}
	});

	it("leaves the loop bare on --clear-goal, and says a repeat changes nothing", async () => {
		await setGoal("--goal", "1");
		const cleared = await setGoal("--clear-goal");
		expect(cleared.status).toBe(0);
		expect(cleared.stdout).toContain("goal:      none");
		expect(readControl().scope.goal).toBeNull();
		expect(readControl().scope.repos).toEqual([core]);
		expect((await setGoal("--clear-goal")).stdout).toContain(
			"unchanged: goal none",
		);
	});

	it("names a garbled goal on stderr at status --json, its stdout still one object", async () => {
		writeControl({ mode: "normal", repos: [core], goal: "soon" });
		const r = await run("status", "--json");
		expect(JSON.parse(r.stdout).goal).toBeNull();
		expect(r.stderr).toContain("goal is garbled");
	});

	it("keeps a repeated goal's time", async () => {
		const goal = {
			form: "issues",
			text: "1",
			refs: [buildRef("core", 1)],
			setAt: 7,
		};
		writeControl({ mode: "normal", repos: [core], goal });
		const r = await setGoal("--goal", "1");
		expect(r.stdout).toContain("unchanged: goal:");
		expect(readControl().scope.goal.setAt).toBe(7);
	});
});
