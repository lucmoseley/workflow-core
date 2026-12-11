// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { identityRepoTemplate, mkScratchDir } from "./git-fixture.ts";
import { byId, citedIds, parseRegister } from "./rulings.mts";
import { settleRulingsConflicts } from "./rulings-merge.mts";
import { KEYS_REL, REGISTER_REL } from "./rulings-paths.mts";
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

const R1 = buildEntry("R1", { class: "evidence" });
const RETIRED_R1 = { ...R1, status: "superseded", supersededBy: "R11-1" };

const buildDraft = (statement: string): Draft => ({
	kind: "ruling",
	class: "binding",
	statement,
	wordsKind: "founder-words",
	confirmed: true,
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
	const texts = { register: jsonl([R1]), keys: "{}\n" };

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
	const theirs = buildEntry("R11-1");

	it("keeps both sides' new rows and a status flip made on one side", () => {
		const merged = settleRegister(
			jsonl([R1]),
			jsonl([R1, ours]),
			jsonl([RETIRED_R1, theirs]),
		);
		expect(merged).toBe(jsonl([RETIRED_R1, ours, theirs]));
	});

	it("merges two sides' changes to different fields of one row", () => {
		const confirmed = { ...R1, confirmed: false };
		const merged = settleRegister(
			jsonl([confirmed]),
			jsonl([{ ...confirmed, confirmed: true }]),
			jsonl([{ ...confirmed, class: "binding" }]),
		);
		expect(merged).toBe(jsonl([{ ...R1, class: "binding" }]));
	});

	it.each([
		[
			"one row's status moved two ways",
			jsonl([RETIRED_R1]),
			jsonl([{ ...R1, status: "reversed", supersededBy: "R12-1" }]),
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

	it("merges the watermark by source", () => {
		const buildMark = (issues: string | null, ledger: string | null) => ({
			watermark: { issues, ledger },
		});
		expect(
			settleRegister(
				jsonl([R1, buildMark(null, null)]),
				jsonl([R1, buildMark(null, null), ours]),
				jsonl([R1, buildMark("2026-12-01", null)]),
			),
		).toBe(
			jsonl([R1, buildMark(null, null), ours, buildMark("2026-12-01", null)]),
		);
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

	it("leaves the conflict, writing nothing, where one entry moved two ways", () => {
		startRepo();
		const flip = (branch: string, to: Row) => {
			git(["checkout", "-q", branch]);
			fs.writeFileSync(
				path.join(dir, REGISTER_REL),
				jsonl([to, buildEntry("R9-1")]),
			);
			git(["commit", "-qam", "flip"]);
		};
		flip("side", { ...R1, status: "reversed", supersededBy: "R9-1" });
		flip("main", { ...R1, status: "superseded", supersededBy: "R9-1" });
		const conflicted = mergeInto("main", "side");
		const before = fs.readFileSync(path.join(dir, REGISTER_REL), "utf8");
		expect(settleRulingsConflicts(buildTree(), conflicted, "ours")).toEqual(
			conflicted,
		);
		expect(fs.readFileSync(path.join(dir, REGISTER_REL), "utf8")).toBe(before);
	});
});
