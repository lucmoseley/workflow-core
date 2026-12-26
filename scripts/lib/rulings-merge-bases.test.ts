// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import {
	defineKeyedTemplate,
	identityRepoTemplate,
	mkScratchDir,
} from "./git-fixture.ts";
import {
	buildDelegatedEntry,
	buildMergeKit,
	buildPaidRow,
	jsonl,
} from "./rulings-merge-testkit.ts";
import {
	DELEGATED_REL,
	KEYS_REL,
	PAID_REL,
	REGISTER_REL,
	RETIRED_REL,
} from "./rulings-paths.mts";
import { buildEntry, type Row } from "./rulings-testkit.ts";

const R1 = buildEntry("R1");

// #8552
describe("settleRulingsConflicts with several merge bases", () => {
	type History = Record<string, { on: readonly string[]; text: string }>;

	const buildData = (text: string) =>
		`data ${Buffer.byteLength(text)}\n${text}\n`;

	const buildStream = (rel: string, history: History) =>
		Object.entries(history)
			.map(([name, { on, text }]) =>
				[
					`commit refs/heads/${name}\n`,
					"committer t <t@t> 1766000000 +0000\n",
					buildData(name),
					...on.map(
						(parent, i) =>
							`${i === 0 ? "from" : "merge"} refs/heads/${parent}\n`,
					),
					`M 100644 inline ${rel}\n`,
					buildData(text),
				].join(""),
			)
			.join("\n");

	const repos = defineKeyedTemplate(
		({ stream }: { stream: string }) =>
			(at) => {
				identityRepoTemplate(at);
				execFileSync("git", ["fast-import", "--quiet"], {
					cwd: at,
					input: stream,
				});
				execFileSync("git", ["reset", "-q", "--hard"], { cwd: at });
			},
	);

	let dir = "";
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
	const { git, readRel, settle, mergeInto, settleCapturingStderr } =
		buildMergeKit(() => dir);

	const readRevs = (args: string[]) =>
		git(args).split("\n").filter(Boolean).sort();

	function startHistory(
		rel: string,
		history: History,
		bases: readonly string[],
	) {
		dir = mkScratchDir("rulings-merge-bases-");
		repos.instantiate(dir, { stream: buildStream(rel, history) });
		expect(readRevs(["merge-base", "--all", "main", "side"])).toEqual(
			readRevs(["rev-parse", ...bases]),
		);
	}

	interface Texts {
		start: string;
		a: string;
		b: string;
		main: string;
		side: string;
	}

	const crossBranches = (rel: string, texts: Texts) =>
		startHistory(
			rel,
			{
				start: { on: [], text: texts.start },
				a: { on: ["start"], text: texts.a },
				b: { on: ["start"], text: texts.b },
				main: { on: ["a", "b"], text: texts.main },
				side: { on: ["b", "a"], text: texts.side },
			},
			["a", "b"],
		);

	const buildRegisterRow = (id: string): Row => buildEntry(id);
	const appended = [
		[PAID_REL, buildPaidRow],
		[DELEGATED_REL, buildDelegatedEntry],
	] as const;
	const ledgers = [...appended, [REGISTER_REL, buildRegisterRow]] as const;

	const crossAppends = (
		rel: string,
		build: (id: string) => Row,
		starts: { main: readonly Row[]; side: readonly Row[] },
	) =>
		crossBranches(rel, {
			start: jsonl([build("R1")]),
			a: jsonl(["R1", "R2-1"].map(build)),
			b: jsonl(["R1", "R3-1"].map(build)),
			main: jsonl([...starts.main, ...["R2-1", "R3-1", "R4-1"].map(build)]),
			side: jsonl([...starts.side, ...["R3-1", "R2-1", "R5-1"].map(build)]),
		});

	function expectSettled(rel: string, text: string) {
		const conflicted = mergeInto("main", "side");
		expect(conflicted).toEqual([rel]);
		expect(settle(conflicted)).toEqual([]);
		expect(readRel(rel)).toBe(text);
	}

	function expectLeft(rel: string, stopped: string) {
		const conflicted = mergeInto("main", "side");
		const before = readRel(rel);
		expect(settleCapturingStderr(conflicted)).toEqual({
			left: [rel],
			said: `${rel}: ${stopped}, so it is left for a hand merge\n`,
		});
		expect(readRel(rel)).toBe(before);
	}

	const bothWays = "a row or key changed both ways";
	const unfolded = "its merge bases do not fold into one";

	it.each(
		ledgers.flatMap(([rel, build]) => [
			[rel, "main", "side", build] as const,
			[rel, "side", "main", build] as const,
		]),
	)(
		"keeps every row of %s once, main's first, merging into %s from %s",
		(rel, into, from, build) => {
			crossAppends(rel, build, { main: [build("R1")], side: [build("R1")] });
			const conflicted = mergeInto(into, from);
			expect(conflicted).toEqual([rel]);
			const trunk = into === "main" ? "ours" : "theirs";
			expect(settle(conflicted, trunk)).toEqual([]);
			expect(readRel(rel)).toBe(
				jsonl(["R1", "R2-1", "R3-1", "R4-1", "R5-1"].map(build)),
			);
		},
	);

	it.each([
		[KEYS_REL, (n: number): unknown => [`synonym ${n}`]],
		[RETIRED_REL, (n: number): unknown => n],
	] as const)("keeps each side's additions to %s", (rel, build) => {
		const buildMap = (...ns: number[]) =>
			`${JSON.stringify(Object.fromEntries(ns.map((n) => [n, build(n)])), null, "\t")}\n`;
		crossBranches(rel, {
			start: buildMap(1),
			a: buildMap(1, 2),
			b: buildMap(1, 3),
			main: buildMap(1, 2, 3, 4),
			side: buildMap(1, 2, 3, 5),
		});
		expectSettled(rel, buildMap(1, 2, 3, 4, 5));
	});

	it.each(
		appended.flatMap(([rel, build]) => [
			[rel, "changed", build, [{ ...build("R1"), edited: true }]] as const,
			[rel, "removed", build, []] as const,
		]),
	)(
		"leaves %s for a hand merge where one side's base row is %s",
		(rel, _name, build, side) => {
			crossAppends(rel, build, { main: [build("R1")], side });
			expectLeft(rel, bothWays);
		},
	);

	const buildEdited = (statement: string): Row => ({ ...R1, statement });

	it("leaves a register row the two sides changed differently for a hand merge", () => {
		crossAppends(REGISTER_REL, buildRegisterRow, {
			main: [buildEdited("main's")],
			side: [buildEdited("the side's")],
		});
		expectLeft(REGISTER_REL, bothWays);
	});

	it("takes a register row's change made on one side only", () => {
		const edited = buildEdited("the side's");
		crossAppends(REGISTER_REL, buildRegisterRow, {
			main: [R1],
			side: [edited],
		});
		expectSettled(
			REGISTER_REL,
			jsonl([
				edited,
				...["R2-1", "R3-1", "R4-1", "R5-1"].map(buildRegisterRow),
			]),
		);
	});

	it("says the merge bases do not fold where they changed one row differently", () => {
		const kept = buildEdited("a");
		crossBranches(REGISTER_REL, {
			start: jsonl([R1]),
			a: jsonl([kept]),
			b: jsonl([buildEdited("b")]),
			main: jsonl([kept, buildEntry("R4-1")]),
			side: jsonl([kept, buildEntry("R5-1")]),
		});
		expectLeft(REGISTER_REL, unfolded);
	});

	const buildDelegated = (kept: readonly Row[], ...more: string[]) =>
		jsonl([...kept, ...more.map(buildDelegatedEntry)]);
	const rows = ["R1", "R2-1", "R3-1", "R4-1", "R5-1"].map(buildDelegatedEntry);
	const edited = [
		{ ...buildDelegatedEntry("R1"), governs: ["docs/b.md"] },
		...rows.slice(1),
	];

	it("settles where one merge base edited an appended row and the other appended", () => {
		crossBranches(DELEGATED_REL, {
			start: buildDelegated(rows),
			a: buildDelegated(edited),
			b: buildDelegated(rows, "R8-1"),
			main: buildDelegated(edited, "R8-1", "R6-1"),
			side: buildDelegated(edited, "R8-1", "R7-1"),
		});
		expectSettled(
			DELEGATED_REL,
			buildDelegated(edited, "R8-1", "R6-1", "R7-1"),
		);
	});

	it("names the changed row where the merge bases do not fold but git merged them", () => {
		const twice = [
			...edited.slice(0, -1),
			{ ...buildDelegatedEntry("R5-1"), governs: ["docs/c.md"] },
		];
		crossBranches(DELEGATED_REL, {
			start: buildDelegated(rows),
			a: buildDelegated(edited),
			b: buildDelegated(rows, "R8-1"),
			main: buildDelegated(edited, "R8-1", "R6-1"),
			side: buildDelegated(twice, "R8-1", "R7-1"),
		});
		expectLeft(DELEGATED_REL, bothWays);
	});

	it("takes a row one deeper merge base edited and the other left alone", () => {
		startHistory(
			DELEGATED_REL,
			{
				start: { on: [], text: buildDelegated(rows) },
				a: { on: ["start"], text: buildDelegated(edited) },
				b: { on: ["start"], text: buildDelegated(rows) },
				c: { on: ["a", "b"], text: buildDelegated(edited, "R6-1") },
				d: { on: ["b", "a"], text: buildDelegated(edited, "R7-1") },
				main: {
					on: ["c", "d"],
					text: buildDelegated(edited, "R6-1", "R7-1", "R8-1"),
				},
				side: {
					on: ["d", "c"],
					text: buildDelegated(edited, "R7-1", "R6-1", "R9-1"),
				},
			},
			["c", "d"],
		);
		expectSettled(
			DELEGATED_REL,
			buildDelegated(edited, "R6-1", "R7-1", "R8-1", "R9-1"),
		);
	});

	const buildPaid = (on: readonly string[], ...sessions: string[]) => ({
		on,
		text: jsonl(sessions.map(buildPaidRow)),
	});

	it("settles where the merge bases themselves have two merge bases", () => {
		startHistory(
			PAID_REL,
			{
				start: buildPaid([], "start"),
				a: buildPaid(["start"], "start", "a"),
				b: buildPaid(["start"], "start", "b"),
				c: buildPaid(["a", "b"], "start", "a", "b", "c"),
				d: buildPaid(["b", "a"], "start", "b", "a", "d"),
				main: buildPaid(["c", "d"], "start", "a", "b", "c", "d", "main"),
				side: buildPaid(["d", "c"], "start", "b", "a", "d", "c", "side"),
			},
			["c", "d"],
		);
		expectSettled(
			PAID_REL,
			jsonl(["start", "a", "b", "c", "d", "main", "side"].map(buildPaidRow)),
		);
	});

	it("settles over three merge bases", () => {
		startHistory(
			PAID_REL,
			{
				start: buildPaid([], "start"),
				a: buildPaid(["start"], "start", "a"),
				b: buildPaid(["start"], "start", "b"),
				c: buildPaid(["start"], "start", "c"),
				main: buildPaid(["a", "b", "c"], "start", "a", "b", "c", "main"),
				side: buildPaid(["c", "b", "a"], "start", "c", "b", "a", "side"),
			},
			["a", "b", "c"],
		);
		expectSettled(
			PAID_REL,
			jsonl(["start", "a", "b", "c", "main", "side"].map(buildPaidRow)),
		);
	});

	it("settles where the merge bases share no ancestor", () => {
		startHistory(
			PAID_REL,
			{
				a: buildPaid([], "a"),
				b: buildPaid([], "b"),
				main: buildPaid(["a", "b"], "a", "b", "main"),
				side: buildPaid(["b", "a"], "b", "a", "side"),
			},
			["a", "b"],
		);
		expectSettled(
			PAID_REL,
			jsonl(["a", "b", "main", "side"].map(buildPaidRow)),
		);
	});
});
