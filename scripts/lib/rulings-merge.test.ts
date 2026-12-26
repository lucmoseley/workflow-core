// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { identityRepoTemplate, mkScratchDir } from "./git-fixture.ts";
import { byId, citedIds, parseRegister } from "./rulings.mts";
import { settleRulingsConflicts } from "./rulings-merge.mts";
import {
	DELEGATED_REL,
	KEYS_REL,
	PAID_REL,
	REGISTER_REL,
	RETIRED_REL,
} from "./rulings-paths.mts";
import { buildEntry, type Row, writeRegister } from "./rulings-testkit.ts";
import {
	type Draft,
	NO_RESERVE,
	planWrite,
	readTexts,
	writeTexts,
} from "./rulings-write.mts";

const jsonl = (rows: readonly Row[]) =>
	rows.map((r) => `${JSON.stringify(r)}\n`).join("");

const R1 = buildEntry("R1");

const buildDraft = (statement: string): Draft => ({
	statement,
	wordsKind: "founder-words",
	source: "acme/widgets#10 Q1 (A)",
	date: "2026-12-11",
	governs: [],
	keys: [],
});

function settleStages(
	file: string,
	base: string,
	trunk: string,
	branch: string,
): string | null {
	const root = mkScratchDir("rulings-stages-");
	try {
		fs.mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
		const stages: Record<string, string> = { 1: base, 2: trunk, 3: branch };
		const git = (args: string[]) => {
			if (args[0] === "ls-files")
				return ["1", "2", "3"].map((n) => `100644 0 ${n}\t${file}`).join("\n");
			if (args[0] === "show")
				return stages[String(args[1]).split(":")[1] ?? ""] ?? "";
			return "";
		};
		const left = settleRulingsConflicts({ root, git }, [file], "ours");
		return left.length > 0
			? null
			: fs.readFileSync(path.join(root, file), "utf8");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
}

const settleRegister = (base: string, trunk: string, branch: string) =>
	settleStages(REGISTER_REL, base, trunk, branch);
const settleKeys = (base: string, trunk: string, branch: string) =>
	settleStages(KEYS_REL, base, trunk, branch);

describe("minting ids (#7822)", () => {
	const texts = { register: jsonl([R1]), keys: "{}\n", retired: "" };

	it("keys each id to the ticket that mints it, so two tickets on one register state never share one", () => {
		const a = planWrite(
			texts,
			{ drafts: [buildDraft("a"), buildDraft("b")] },
			10,
			NO_RESERVE,
		);
		const b = planWrite(texts, { drafts: [buildDraft("c")] }, 11, NO_RESERVE);
		expect("ids" in a && a.ids).toEqual(["R10-1", "R10-2"]);
		expect("ids" in b && b.ids).toEqual(["R11-1"]);
	});

	it("counts on from the ticket's own last id", () => {
		const first = planWrite(
			texts,
			{ drafts: [buildDraft("a")] },
			10,
			NO_RESERVE,
		);
		if (!("texts" in first)) throw new Error(first.faults.join("\n"));
		const again = planWrite(
			first.texts,
			{ drafts: [buildDraft("b")] },
			10,
			NO_RESERVE,
		);
		expect("ids" in again && again.ids).toEqual(["R10-2"]);
	});

	it("reads both id forms on a Rulings: line", () => {
		expect(citedIds("Rulings: R10-2, R4 (the ±5 s ruling)")).toEqual([
			"R10-2",
			"R4",
		]);
	});
});

describe("settleRegister", () => {
	const ours = buildEntry("R10-1");
	const overturning = buildEntry("R11-1", { supersedes: ["R1"] });

	it("keeps both sides' new rows and an entry one side deleted on superseding it", () => {
		const merged = settleRegister(
			jsonl([R1]),
			jsonl([R1, ours]),
			jsonl([overturning]),
		);
		expect(merged).toBe(jsonl([ours, overturning]));
	});

	it("merges two sides' changes to different fields of one row", () => {
		const merged = settleRegister(
			jsonl([R1]),
			jsonl([{ ...R1, statement: "edited" }]),
			jsonl([{ ...R1, governs: ["a.md"] }]),
		);
		expect(merged).toBe(
			jsonl([{ ...R1, statement: "edited", governs: ["a.md"] }]),
		);
	});

	it.each([
		[
			"one row edited on one side and deleted on the other",
			jsonl([{ ...R1, statement: "edited" }]),
			jsonl([overturning]),
		],
		[
			"one id added with two contents",
			jsonl([R1, ours]),
			jsonl([R1, { ...ours, statement: "other" }]),
		],
		["a side that is no register", jsonl([R1, ours]), "not json\n"],
	])("refuses %s", (_name, o, t) => {
		expect(settleRegister(jsonl([R1]), o, t)).toBeNull();
	});

	it("keeps the ids each side added to one entry's supersedes (#8445)", () => {
		const [R2, R3] = [buildEntry("R2"), buildEntry("R3")];
		const buildAdded = (...ids: string[]) =>
			buildEntry("R4", { supersedes: ids });
		expect(
			settleRegister(
				jsonl([R1, R2, R3, buildAdded("R9")]),
				jsonl([R1, R3, buildAdded("R9", "R2")]),
				jsonl([R1, R2, buildAdded("R9", "R3")]),
			),
		).toBe(jsonl([R1, buildAdded("R9", "R2", "R3")]));
	});

	it("drops a superseded entry the other side only added ids to (#8445)", () => {
		const next = buildEntry("R4", { supersedes: ["R9"] });
		const later = buildEntry("R5", { supersedes: ["R4"] });
		const base = jsonl([R1, buildEntry("R2"), next]);
		const added = jsonl([R1, { ...next, supersedes: ["R9", "R2"] }]);
		const ended = jsonl([R1, buildEntry("R2"), later]);
		expect(settleRegister(base, added, ended)).toBe(jsonl([R1, later]));
		expect(settleRegister(base, ended, added)).toBe(jsonl([R1, later]));
	});

	it("merges the watermark by source", () => {
		const buildMark = (issues: string | null) => ({ watermark: { issues } });
		expect(
			settleRegister(
				jsonl([R1, buildMark(null)]),
				jsonl([R1, buildMark(null), ours]),
				jsonl([R1, buildMark("2026-12-01")]),
			),
		).toBe(jsonl([R1, buildMark(null), ours, buildMark("2026-12-01")]));
	});
});

describe("settleKeys", () => {
	it("keeps each side's new key", () => {
		expect(
			settleKeys(
				'{"a":["x"]}',
				'{"a":["x"],"b":["y"]}',
				'{"a":["x"],"c":["z"]}',
			),
		).toBe(`${JSON.stringify({ a: ["x"], b: ["y"], c: ["z"] }, null, "\t")}\n`);
	});

	it("refuses one key given two synonym lists", () => {
		expect(settleKeys("{}", '{"b":["y"]}', '{"b":["z"]}')).toBeNull();
	});
});

describe("settleRulingsConflicts on a real merge", () => {
	let dir = "";
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	const git = (args: string[]) => {
		const r = spawnSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
			cwd: dir,
			encoding: "utf8",
		});
		if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
		return r.stdout;
	};

	function record(
		branch: string,
		issue: number,
		statement: string,
		keys?: Record<string, string[]>,
	): string {
		git(["checkout", "-q", branch]);
		const w = planWrite(
			readTexts(dir),
			{
				drafts: [{ ...buildDraft(statement), keys: Object.keys(keys ?? {}) }],
				newKeys: keys,
			},
			issue,
			NO_RESERVE,
		);
		if (!("texts" in w)) throw new Error(w.faults.join("\n"));
		writeTexts(dir, w.texts);
		git(["add", "--", REGISTER_REL, KEYS_REL]);
		git(["commit", "-qm", `Record a ruling\n\nRulings: ${w.ids.join(", ")}`]);
		return git(["rev-parse", "HEAD"]).trim();
	}

	function startRepo(rows: readonly Row[] = [R1]) {
		dir = mkScratchDir("rulings-merge-");
		identityRepoTemplate(dir);
		fs.writeFileSync(path.join(dir, "a.md"), "a\n");
		if (rows.length > 0) writeRegister(dir, rows, {});
		git(["add", "."]);
		git(["commit", "-qm", "init"]);
		git(["branch", "side"]);
	}

	const buildTree = () => ({ root: dir, git });

	function mergeInto(into: string, from: string): string[] {
		git(["checkout", "-q", into]);
		const merge = spawnSync(
			"git",
			[
				"-c",
				"core.hooksPath=/dev/null",
				"merge",
				"--no-ff",
				"--no-commit",
				from,
			],
			{ cwd: dir, encoding: "utf8" },
		);
		expect(merge.status).not.toBe(0);
		return git(["diff", "--name-only", "--diff-filter=U"])
			.split("\n")
			.filter(Boolean);
	}

	function settleHeard(conflicted: readonly string[]) {
		const writeSync = fs.writeSync;
		const stderr = vi
			.spyOn(fs, "writeSync")
			.mockImplementation((...args) =>
				args[0] === 2
					? String(args[1]).length
					: Reflect.apply(writeSync, fs, args),
			);
		try {
			const left = settleRulingsConflicts(buildTree(), conflicted, "ours");
			const said = stderr.mock.calls
				.filter(([fd]) => fd === 2)
				.map(([, bytes]) => String(bytes))
				.join("");
			return { left, said };
		} finally {
			stderr.mockRestore();
		}
	}

	const ids = () => {
		const { register, keys } = readTexts(dir);
		const reg = parseRegister(register, keys);
		expect(reg.faults).toEqual([]);
		return reg;
	};

	it.each([
		["a batch takes a member in", "main", "side", "ours"],
		["a session takes main in", "side", "main", "theirs"],
	] as const)(
		"lands two branches recorded from one register state, main's rows first, where %s",
		(_name, into, from, trunk) => {
			startRepo();
			const sideSha = record("side", 10, "the side branch's ruling", {
				voice: ["narrated"],
			});
			record("main", 11, "main's ruling", { dose: ["reps"] });
			const conflicted = mergeInto(into, from);
			expect(conflicted.sort()).toEqual([KEYS_REL, REGISTER_REL].sort());
			expect(settleRulingsConflicts(buildTree(), conflicted, trunk)).toEqual(
				[],
			);
			git(["commit", "-q", "--no-edit"]);
			const reg = ids();
			expect(reg.entries.map((e) => e.id)).toEqual(["R1", "R11-1", "R10-1"]);
			expect(Object.keys(reg.keys).sort()).toEqual(["dose", "voice"]);
			const sideTrailer = citedIds(git(["log", "-1", "--format=%B", sideSha]));
			expect(byId(reg, sideTrailer[0] ?? "")?.statement).toBe(
				"the side branch's ruling",
			);
		},
	);

	it("settles a register both branches started from nothing", () => {
		startRepo([]);
		record("side", 10, "the side branch's ruling");
		record("main", 11, "main's ruling");
		const conflicted = mergeInto("main", "side");
		expect(settleRulingsConflicts(buildTree(), conflicted, "ours")).toEqual([]);
		expect(ids().entries.map((e) => e.id)).toEqual(["R11-1", "R10-1"]);
	});

	it("settles the rulings files and hands back every other conflicted file", () => {
		startRepo();
		const edit = (branch: string, text: string) => {
			git(["checkout", "-q", branch]);
			fs.writeFileSync(path.join(dir, "a.md"), text);
			git(["commit", "-qam", "edit a"]);
		};
		record("side", 10, "the side branch's ruling");
		edit("side", "side\n");
		record("main", 11, "main's ruling");
		edit("main", "main\n");
		const conflicted = mergeInto("main", "side");
		expect(settleRulingsConflicts(buildTree(), conflicted, "ours")).toEqual([
			"a.md",
		]);
		expect(git(["diff", "--name-only", "--diff-filter=U"]).trim()).toBe("a.md");
	});

	const buildPaidRow = (session: string) => ({
		source: "acme/widgets#10 Q1",
		why: "ledgered",
		session,
		at: "2026-12-20T10:00:00.000Z",
	});

	function writePaid(branch: string, rows: readonly Row[]) {
		git(["checkout", "-q", branch]);
		fs.mkdirSync(path.join(dir, path.dirname(PAID_REL)), { recursive: true });
		fs.writeFileSync(path.join(dir, PAID_REL), jsonl(rows));
		git(["add", "--", PAID_REL]);
		git(["commit", "-qm", "record a paid round"]);
	}

	const paidText = () => fs.readFileSync(path.join(dir, PAID_REL), "utf8");

	it.each([
		["main", "side", "ours"],
		["side", "main", "theirs"],
	] as const)(
		"keeps both appended paid rows, main's first, merging %s from %s as %s trunk",
		(into, from, trunk) => {
			startRepo();
			writePaid("main", [buildPaidRow("base")]);
			git(["branch", "-f", "side", "main"]);
			writePaid("side", [buildPaidRow("base"), buildPaidRow("side")]);
			writePaid("main", [buildPaidRow("base"), buildPaidRow("main")]);
			const conflicted = mergeInto(into, from);
			expect(conflicted).toEqual([PAID_REL]);
			expect(settleRulingsConflicts(buildTree(), conflicted, trunk)).toEqual(
				[],
			);
			expect(paidText()).toBe(
				jsonl([
					buildPaidRow("base"),
					buildPaidRow("main"),
					buildPaidRow("side"),
				]),
			);
		},
	);

	it("keeps both sessions' appended delegated-ledger rows", () => {
		const buildRow = (id: string) => ({
			id,
			issue: 9,
			comment: `https://example.test/9#${id}`,
			governs: ["docs/a.md#Rules, with a comma"],
		});
		const write = (branch: string, rows: readonly Row[]) => {
			git(["checkout", "-q", branch]);
			fs.mkdirSync(path.join(dir, path.dirname(DELEGATED_REL)), {
				recursive: true,
			});
			fs.writeFileSync(path.join(dir, DELEGATED_REL), jsonl(rows));
			git(["add", "--", DELEGATED_REL]);
			git(["commit", "-qm", "record a delegated decision"]);
		};
		startRepo();
		write("main", [buildRow("R9-1")]);
		git(["branch", "-f", "side", "main"]);
		write("side", [buildRow("R9-1"), buildRow("R9-3")]);
		write("main", [buildRow("R9-1"), buildRow("R9-2")]);
		const conflicted = mergeInto("main", "side");
		expect(conflicted).toEqual([DELEGATED_REL]);
		expect(settleRulingsConflicts(buildTree(), conflicted, "ours")).toEqual([]);
		expect(fs.readFileSync(path.join(dir, DELEGATED_REL), "utf8")).toBe(
			jsonl([buildRow("R9-1"), buildRow("R9-2"), buildRow("R9-3")]),
		);
	});

	it("settles a register and a paid conflict in one merge", () => {
		startRepo();
		record("side", 10, "the side branch's ruling");
		writePaid("side", [buildPaidRow("side")]);
		record("main", 11, "main's ruling");
		writePaid("main", [buildPaidRow("main")]);
		const conflicted = mergeInto("main", "side");
		expect(conflicted).toContain(PAID_REL);
		expect(conflicted).toContain(REGISTER_REL);
		expect(settleRulingsConflicts(buildTree(), conflicted, "ours")).toEqual([]);
		expect(ids().entries.map((e) => e.id)).toEqual(["R1", "R11-1", "R10-1"]);
		expect(paidText()).toBe(
			jsonl([buildPaidRow("main"), buildPaidRow("side")]),
		);
	});

	it.each([
		["changed", [{ ...buildPaidRow("base"), at: "2026-12-21T00:00:00.000Z" }]],
		["removed", []],
	] as const)(
		"leaves every conflicted file for a hand merge where one side's paid row is %s",
		(_name, edited) => {
			startRepo();
			writePaid("main", [buildPaidRow("base")]);
			git(["branch", "-f", "side", "main"]);
			record("side", 10, "the side branch's ruling");
			writePaid("side", [...edited, buildPaidRow("side")]);
			record("main", 11, "main's ruling");
			writePaid("main", [buildPaidRow("base"), buildPaidRow("main")]);
			const conflicted = mergeInto("main", "side");
			expect(conflicted).toContain(PAID_REL);
			const before = paidText();
			const { left, said } = settleHeard(conflicted);
			expect(left).toEqual(conflicted);
			expect(said).toBe(
				`${PAID_REL}: a row or key changed both ways, so it is left for a hand merge\n`,
			);
			expect(paidText()).toBe(before);
		},
	);

	it("leaves the conflict, writing nothing, where one side edits an entry the other deleted", () => {
		startRepo();
		const rewrite = (branch: string, rows: Row[]) => {
			git(["checkout", "-q", branch]);
			fs.writeFileSync(path.join(dir, REGISTER_REL), jsonl(rows));
			git(["commit", "-qam", "rewrite"]);
		};
		rewrite("side", [buildEntry("R9-1", { supersedes: ["R1"] })]);
		rewrite("main", [{ ...R1, statement: "edited" }]);
		const conflicted = mergeInto("main", "side");
		const before = fs.readFileSync(path.join(dir, REGISTER_REL), "utf8");
		expect(settleRulingsConflicts(buildTree(), conflicted, "ours")).toEqual(
			conflicted,
		);
		expect(fs.readFileSync(path.join(dir, REGISTER_REL), "utf8")).toBe(before);
	});

	// #8552
	describe("with several merge bases", () => {
		const readText = (rel: string) =>
			fs.readFileSync(path.join(dir, rel), "utf8");

		function commitOn(parents: readonly string[], rel: string, text: string) {
			git(["checkout", "-q", "--detach", String(parents[0])]);
			fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
			fs.writeFileSync(path.join(dir, rel), text);
			git(["add", "--", rel]);
			const tree = git(["write-tree"]).trim();
			const sha = git([
				"commit-tree",
				tree,
				...parents.flatMap((p) => ["-p", p]),
				"-m",
				`write ${rel}`,
			]).trim();
			git(["reset", "-q", "--hard", sha]);
			return sha;
		}

		const writePaidOn = (parents: readonly string[], ...sessions: string[]) =>
			commitOn(parents, PAID_REL, jsonl(sessions.map(buildPaidRow)));

		const mergeBases = (a: string, b: string) =>
			git(["merge-base", "--all", a, b]).split("\n").filter(Boolean).sort();

		function setBranches(main: string, side: string, bases: string[]) {
			git(["branch", "-f", "main", main]);
			git(["branch", "-f", "side", side]);
			expect(mergeBases("main", "side")).toEqual([...bases].sort());
		}

		interface Texts {
			start: string;
			a: string;
			b: string;
			main: string;
			side: string;
		}

		function crossBranches(rel: string, texts: Texts) {
			startRepo();
			const start = commitOn(["HEAD"], rel, texts.start);
			const a = commitOn([start], rel, texts.a);
			const b = commitOn([start], rel, texts.b);
			setBranches(
				commitOn([a, b], rel, texts.main),
				commitOn([b, a], rel, texts.side),
				[a, b],
			);
		}

		const buildDelegatedRow = (id: string): Row => ({
			id,
			issue: 9,
			comment: `https://example.test/9#${id}`,
			governs: [],
		});
		const buildRegisterRow = (id: string): Row => buildEntry(id);
		const Appended = [
			[PAID_REL, buildPaidRow],
			[DELEGATED_REL, buildDelegatedRow],
		] as const;
		const Ledgers = [...Appended, [REGISTER_REL, buildRegisterRow]] as const;
		const Start = "R1";
		const A = "R2-1";
		const B = "R3-1";
		const Main = "R4-1";
		const Side = "R5-1";

		const crossAppends = (
			rel: string,
			build: (id: string) => Row,
			mainStart: readonly Row[] = [build(Start)],
			sideStart: readonly Row[] = [build(Start)],
		) =>
			crossBranches(rel, {
				start: jsonl([build(Start)]),
				a: jsonl([Start, A].map(build)),
				b: jsonl([Start, B].map(build)),
				main: jsonl([...mainStart, ...[A, B, Main].map(build)]),
				side: jsonl([...sideStart, ...[B, A, Side].map(build)]),
			});

		it.each(
			Ledgers.flatMap(([rel, build]) => [
				[rel, "main", "side", build] as const,
				[rel, "side", "main", build] as const,
			]),
		)(
			"keeps every row of %s once, main's first, merging into %s from %s",
			(rel, into, from, build) => {
				const trunk = into === "main" ? "ours" : "theirs";
				crossAppends(rel, build);
				const conflicted = mergeInto(into, from);
				expect(conflicted).toEqual([rel]);
				expect(settleRulingsConflicts(buildTree(), conflicted, trunk)).toEqual(
					[],
				);
				expect(readText(rel)).toBe(jsonl([Start, A, B, Main, Side].map(build)));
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
			const conflicted = mergeInto("main", "side");
			expect(conflicted).toEqual([rel]);
			expect(settleRulingsConflicts(buildTree(), conflicted, "ours")).toEqual(
				[],
			);
			expect(readText(rel)).toBe(buildMap(1, 2, 3, 4, 5));
		});

		it.each(
			Appended.flatMap(([rel, build]) => [
				[rel, "changed", build, [{ ...build(Start), edited: true }]] as const,
				[rel, "removed", build, []] as const,
			]),
		)(
			"leaves %s for a hand merge where one side's base row is %s",
			(rel, _name, build, sideStart) => {
				crossAppends(rel, build, [build(Start)], sideStart);
				const conflicted = mergeInto("main", "side");
				const before = readText(rel);
				expect(settleHeard(conflicted)).toEqual({
					left: [rel],
					said: `${rel}: a row or key changed both ways, so it is left for a hand merge\n`,
				});
				expect(readText(rel)).toBe(before);
			},
		);

		const buildEdited = (statement: string): Row => ({ ...R1, statement });

		it("leaves a register row the two sides changed differently for a hand merge", () => {
			crossAppends(
				REGISTER_REL,
				buildRegisterRow,
				[buildEdited("main's")],
				[buildEdited("the side's")],
			);
			const conflicted = mergeInto("main", "side");
			expect(settleHeard(conflicted)).toEqual({
				left: [REGISTER_REL],
				said: `${REGISTER_REL}: a row or key changed both ways, so it is left for a hand merge\n`,
			});
		});

		it("takes a register row's change made on one side only", () => {
			crossAppends(
				REGISTER_REL,
				buildRegisterRow,
				[R1],
				[buildEdited("the side's")],
			);
			const conflicted = mergeInto("main", "side");
			expect(settleRulingsConflicts(buildTree(), conflicted, "ours")).toEqual(
				[],
			);
			expect(readText(REGISTER_REL)).toBe(
				jsonl([
					buildEdited("the side's"),
					...[A, B, Main, Side].map(buildRegisterRow),
				]),
			);
		});

		it("says the merge bases do not fold where they changed one row differently", () => {
			crossBranches(REGISTER_REL, {
				start: jsonl([R1]),
				a: jsonl([buildEdited("a")]),
				b: jsonl([buildEdited("b")]),
				main: jsonl([buildEdited("a"), buildEntry(Main)]),
				side: jsonl([buildEdited("a"), buildEntry(Side)]),
			});
			const conflicted = mergeInto("main", "side");
			expect(settleHeard(conflicted)).toEqual({
				left: [REGISTER_REL],
				said: `${REGISTER_REL}: its merge bases do not fold into one, so it is left for a hand merge\n`,
			});
		});

		it("settles where the merge bases themselves have two merge bases", () => {
			startRepo();
			const start = writePaidOn(["HEAD"], "start");
			const a = writePaidOn([start], "start", "a");
			const b = writePaidOn([start], "start", "b");
			const c = writePaidOn([a, b], "start", "a", "b", "c");
			const d = writePaidOn([b, a], "start", "b", "a", "d");
			expect(mergeBases(c, d)).toEqual([a, b].sort());
			setBranches(
				writePaidOn([c, d], "start", "a", "b", "c", "d", "main"),
				writePaidOn([d, c], "start", "b", "a", "d", "c", "side"),
				[c, d],
			);
			const conflicted = mergeInto("main", "side");
			expect(settleRulingsConflicts(buildTree(), conflicted, "ours")).toEqual(
				[],
			);
			expect(paidText()).toBe(
				jsonl(["start", "a", "b", "c", "d", "main", "side"].map(buildPaidRow)),
			);
		});

		it("settles over three merge bases", () => {
			startRepo();
			const start = writePaidOn(["HEAD"], "start");
			const bases = ["a", "b", "c"].map((s) =>
				writePaidOn([start], "start", s),
			);
			setBranches(
				writePaidOn(bases, "start", "a", "b", "c", "main"),
				writePaidOn([...bases].reverse(), "start", "c", "b", "a", "side"),
				bases,
			);
			const conflicted = mergeInto("main", "side");
			expect(settleRulingsConflicts(buildTree(), conflicted, "ours")).toEqual(
				[],
			);
			expect(paidText()).toBe(
				jsonl(["start", "a", "b", "c", "main", "side"].map(buildPaidRow)),
			);
		});
	});
});
