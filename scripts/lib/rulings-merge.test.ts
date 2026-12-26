// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	defineKeyedTemplate,
	identityRepoTemplate,
	mkScratchDir,
} from "./git-fixture.ts";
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
		if (r.status !== 0)
			throw Object.assign(new Error(`git ${args.join(" ")}: ${r.stderr}`), {
				status: r.status,
			});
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

	function settleCapturingStderr(conflicted: readonly string[]) {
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

	const readRel = (rel: string) => fs.readFileSync(path.join(dir, rel), "utf8");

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
			expect(readRel(PAID_REL)).toBe(
				jsonl([
					buildPaidRow("base"),
					buildPaidRow("main"),
					buildPaidRow("side"),
				]),
			);
		},
	);

	const buildDelegatedRow = (id: string): Row => ({
		id,
		issue: 9,
		comment: `https://example.test/9#${id}`,
		governs: ["docs/a.md#Rules, with a comma"],
	});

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
		write("main", [buildDelegatedRow("R9-1")]);
		git(["branch", "-f", "side", "main"]);
		write("side", [buildDelegatedRow("R9-1"), buildDelegatedRow("R9-3")]);
		write("main", [buildDelegatedRow("R9-1"), buildDelegatedRow("R9-2")]);
		const conflicted = mergeInto("main", "side");
		expect(conflicted).toEqual([DELEGATED_REL]);
		expect(settleRulingsConflicts(buildTree(), conflicted, "ours")).toEqual([]);
		expect(readRel(DELEGATED_REL)).toBe(
			jsonl([
				buildDelegatedRow("R9-1"),
				buildDelegatedRow("R9-2"),
				buildDelegatedRow("R9-3"),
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
		expect(settleRulingsConflicts(buildTree(), conflicted, "ours")).toEqual([]);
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
		expect(settleRulingsConflicts(buildTree(), conflicted, "ours")).toEqual(
			conflicted,
		);
		expect(readRel(REGISTER_REL)).toBe(before);
	});

	// #8552
	describe("with several merge bases", () => {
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

		const readRevs = (args: string[]) =>
			git(args).split("\n").filter(Boolean).sort();

		function startHistory(
			rel: string,
			history: History,
			bases: readonly string[],
		) {
			dir = mkScratchDir("rulings-merge-");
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
			[DELEGATED_REL, buildDelegatedRow],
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
			expect(settleRulingsConflicts(buildTree(), conflicted, "ours")).toEqual(
				[],
			);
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
				expect(settleRulingsConflicts(buildTree(), conflicted, trunk)).toEqual(
					[],
				);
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
			jsonl([...kept, ...more.map(buildDelegatedRow)]);
		const rows = ["R1", "R2-1", "R3-1", "R4-1", "R5-1"].map(buildDelegatedRow);
		const edited = [
			{ ...buildDelegatedRow("R1"), governs: ["docs/b.md"] },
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
				{ ...buildDelegatedRow("R5-1"), governs: ["docs/c.md"] },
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
});
