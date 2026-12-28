// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { identityRepoTemplate, mkScratchDir } from "./git-fixture.ts";
import { byId, citedIds, parseRegister } from "./rulings.mts";
import { settleRulingsConflicts } from "./rulings-merge.mts";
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
} from "./rulings-paths.mts";
import { buildEntry, type Row, writeRegister } from "./rulings-testkit.ts";
import {
	type Draft,
	NO_RESERVE,
	planWrite,
	readTexts,
	writeTexts,
} from "./rulings-write.mts";

const R1 = buildEntry("R1");

const buildDraft = (statement: string): Draft => ({
	statement,
	wordsKind: "founder-words",
	source: "acme/widgets#10 Q1 (A)",
	date: "2026-12-11",
	governs: ["a.md"],
	keys: [],
});

const LISTED = { git: ["branch"], landing: ["push"] };

function settleStages(
	file: string,
	base: string,
	trunk: string,
	branch: string,
): string | null {
	const root = mkScratchDir("rulings-stages-");
	try {
		writeRegister(root, [], LISTED);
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

	describe("one entry's governed paths, changed on both sides (#8589)", () => {
		const settle = (base: string[], trunk: string[], branch: string[]) =>
			settleRegister(
				...([base, trunk, branch].map((governs) =>
					jsonl([buildEntry("R4", { governs })]),
				) as [string, string, string]),
			);
		const buildMerged = (...governs: string[]) =>
			jsonl([buildEntry("R4", { governs })]);

		it("keeps the path each side added", () => {
			expect(settle(["a"], ["a", "b"], ["a", "c"])).toBe(
				buildMerged("a", "b", "c"),
			);
		});

		it("drops what either side dropped, and keeps a move beside an addition", () => {
			expect(settle(["a", "b"], ["a2", "b"], ["a", "b", "c"])).toBe(
				buildMerged("a2", "b", "c"),
			);
			expect(settle(["a", "b", "c"], ["b", "c"], ["a", "c"])).toBe(
				buildMerged("c"),
			);
		});

		it.each([
			["one path moved to two places", ["a"], ["b"], ["c"]],
			["drops that together leave none", ["a", "b"], ["a"], ["b"]],
		])("leaves %s for a hand merge", (_, base, trunk, branch) => {
			expect(settle(base, trunk, branch)).toBeNull();
		});
	});

	describe("one entry's keys, changed on both sides (#8635)", () => {
		const settle = (base: string[], trunk: string[], branch: string[]) =>
			settleRegister(
				...([base, trunk, branch].map((keys) =>
					jsonl([buildEntry("R4", { keys })]),
				) as [string, string, string]),
			);

		it("keeps the key each side added to an entry that had none", () => {
			expect(settle([], ["git"], ["landing"])).toBe(
				jsonl([buildEntry("R4", { keys: ["git", "landing"] })]),
			);
		});

		it("leaves drops that together leave none for a hand merge", () => {
			expect(settle(["git", "landing"], ["git"], ["landing"])).toBeNull();
		});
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

	const { git, readRel, settle, mergeInto, settleCapturingStderr } =
		buildMergeKit(() => dir);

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
			expect(settle(conflicted, trunk)).toEqual([]);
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
		expect(settle(conflicted)).toEqual([]);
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
		expect(settle(conflicted)).toEqual(["a.md"]);
		expect(git(["diff", "--name-only", "--diff-filter=U"]).trim()).toBe("a.md");
	});

	function writePaid(branch: string, rows: readonly Row[]) {
		git(["checkout", "-q", branch]);
		fs.mkdirSync(path.join(dir, path.dirname(PAID_REL)), { recursive: true });
		fs.writeFileSync(path.join(dir, PAID_REL), jsonl(rows));
		git(["add", "--", PAID_REL]);
		git(["commit", "-qm", "record a paid round"]);
	}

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
			expect(settle(conflicted, trunk)).toEqual([]);
			expect(readRel(PAID_REL)).toBe(
				jsonl([
					buildPaidRow("base"),
					buildPaidRow("main"),
					buildPaidRow("side"),
				]),
			);
		},
	);

	it("keeps both sessions' appended delegated-ledger rows", () => {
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
		write("main", [buildDelegatedEntry("R9-1")]);
		git(["branch", "-f", "side", "main"]);
		write("side", [buildDelegatedEntry("R9-1"), buildDelegatedEntry("R9-3")]);
		write("main", [buildDelegatedEntry("R9-1"), buildDelegatedEntry("R9-2")]);
		const conflicted = mergeInto("main", "side");
		expect(conflicted).toEqual([DELEGATED_REL]);
		expect(settle(conflicted)).toEqual([]);
		expect(readRel(DELEGATED_REL)).toBe(
			jsonl([
				buildDelegatedEntry("R9-1"),
				buildDelegatedEntry("R9-2"),
				buildDelegatedEntry("R9-3"),
			]),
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
		expect(settle(conflicted)).toEqual([]);
		expect(ids().entries.map((e) => e.id)).toEqual(["R1", "R11-1", "R10-1"]);
		expect(readRel(PAID_REL)).toBe(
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
			const before = readRel(PAID_REL);
			const { left, said } = settleCapturingStderr(conflicted);
			expect(left).toEqual(conflicted);
			expect(said).toBe(
				`${PAID_REL}: a row or key changed both ways, so it is left for a hand merge\n`,
			);
			expect(readRel(PAID_REL)).toBe(before);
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
		const before = readRel(REGISTER_REL);
		expect(settle(conflicted)).toEqual(conflicted);
		expect(readRel(REGISTER_REL)).toBe(before);
	});
});
