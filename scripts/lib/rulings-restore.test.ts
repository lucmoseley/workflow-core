import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineTemplate, identityRepoTemplate } from "./git-fixture.ts";
import { keptSpawn } from "./kept-spawn.js";
import { loadRegister } from "./rulings.mts";
import {
	JUDGE_PROMPT,
	type Pair,
	promptDigest,
	quoteChecked,
	RESTORE_PROMPT,
	RESTORE_SCHEMA,
	type Verdict,
} from "./rulings-cut-judge.mts";
import {
	blindKey,
	bothReadersClear,
	candidatesAt,
	gateBar,
	gradeRefusal,
	pairsComplete,
	parseGrades,
	planRestore,
	readPairs,
	removedAt,
	restoreVerdicts,
	writeRestores,
} from "./rulings-restore.mts";

const line = (r: object) => `${JSON.stringify(r)}\n`;
const buildOption = (id: string, extra: object = {}) => ({
	id,
	wordsKind: "accepted-option",
	pick: "recommended",
	source: `workflow-core-tracker#${id.slice(1).split("-")[0]} Q1 (A)`,
	date: "2026-12-01",
	governs: [],
	keys: [],
	statement: `Statement of ${id}`,
	...extra,
});
const buildYes = (id: string, point: string): Verdict => ({
	id,
	keep: true,
	pick: "deliberate",
	point,
	reason: "he took a point",
});

describe("the restore's screen", () => {
	const current = [
		buildOption("R10-1", { statement: "Landing waits for CI." }),
	];
	type Option = ReturnType<typeof buildOption>;
	const screen = (
		candidates: Option[],
		inForce: Option[],
		pairs: readonly Pair[],
	) => {
		const plan = planRestore({
			removed: [],
			verdicts: new Map(),
			foreign: [],
			judgeKeeps: candidates.length,
			candidates,
			notes: [],
			current: inForce,
			pairs,
			ceiling: Number.POSITIVE_INFINITY,
		});
		expect(plan.refusal).toBeNull();
		return {
			restored: plan.write?.map((r) => r.id),
			dropped: plan.lines.filter((l) => / dropped by the /.test(l)),
		};
	};

	it("drops a restore a pair ties to an in-force entry, and the earlier of two restores that clash", () => {
		const candidates = [
			buildOption("R1-1", { statement: "a" }),
			buildOption("R2-1", { statement: "b" }),
			buildOption("R3-1", { statement: "c", date: "2026-12-02" }),
		];
		const { restored, dropped } = screen(candidates, current, [
			{ a: "R10-1", b: "R1-1", reason: "they clash" },
			{ a: "R3-1", b: "R2-1", reason: "later wins" },
		]);
		expect(restored).toEqual(["R3-1"]);
		expect(dropped).toEqual([
			expect.stringMatching(/^R1-1 dropped by the contradiction check: /),
			expect.stringMatching(/^R2-1 dropped by the contradiction check: /),
		]);
	});

	it("lets a restore stand when the later restore that clashes with it is itself dropped", () => {
		const candidates = [
			buildOption("R1-1", { statement: "a" }),
			buildOption("R2-1", { statement: "b", date: "2026-12-02" }),
		];
		const { restored, dropped } = screen(
			candidates,
			[buildOption("R9-1")],
			[
				{ a: "R2-1", b: "R9-1", reason: "in force wins" },
				{ a: "R1-1", b: "R2-1", reason: "later wins" },
			],
		);
		expect(restored).toEqual(["R1-1"]);
		expect(dropped).toEqual([expect.stringMatching(/^R2-1 dropped /)]);
	});

	it("drops a restore whose point an in-force entry or a later restore already states", () => {
		const candidates = [
			buildOption("R1-1", { statement: "landing  waits for CI." }),
			buildOption("R2-1", { statement: "Nights batch rounds." }),
			buildOption("R3-1", {
				statement: "Nights batch rounds.",
				date: "2026-12-05",
			}),
		];
		const { restored, dropped } = screen(candidates, current, []);
		expect(restored).toEqual(["R3-1"]);
		expect(dropped).toEqual([
			"R2-1 dropped by the twin check: R3-1 already states it",
			"R1-1 dropped by the twin check: R10-1 already states it",
		]);
	});
});

describe("the restore prompt", () => {
	it("carries R8209-1's trade-off sentence and not the rest of the bar", () => {
		const clause =
			"A yes to an option that takes a point on a trade-off the round states";
		expect(RESTORE_PROMPT).toContain(clause);
		expect(JUDGE_PROMPT).toContain(clause);
		expect(RESTORE_PROMPT).toContain("for at least one rival");
		expect(RESTORE_PROMPT).not.toContain("binding founder rulings");
		expect(RESTORE_PROMPT).not.toContain("code structure, mechanism");
	});
});

describe("the restore's quote check", () => {
	const round =
		"(A) Land now: **users see the fix today**, it [costs $40](https://x.test) a month, but CI may page twice.\n(B) Wait a week: no alerts, though the bug stays live for 7 days.";
	const check = (stakes?: { chosen: string; rival: string }) =>
		quoteChecked(
			[
				{
					...buildYes("R1-1", "Ship the fix now."),
					...(stakes ? { stakes } : {}),
				},
			],
			new Map([["R1-1", round]]),
		)[0];

	it("refuses a quote cut from inside a word or a bare number", () => {
		expect(
			check({ chosen: "sers see the fix", rival: "no alerts, though the bug" })
				?.keep,
		).toBe(false);
		expect(check({ chosen: "users see the fix today", rival: "7" })?.keep).toBe(
			false,
		);
	});

	it("asks the judge for both stakes on every verdict", () => {
		expect(RESTORE_SCHEMA.properties.verdicts.items.required).toContain(
			"stakes",
		);
	});

	it.each([
		[
			"prose quotes",
			"users see the fix today",
			"the bug stays live for 7 days",
		],
		["a short figure and a linked quote", "costs $40", "7 days"],
	])(
		"keeps a yes whose two quotes both appear in the round apart: %s",
		(_, chosen, rival) => {
			const v = check({ chosen, rival });
			expect(v?.keep).toBe(true);
			expect(v?.judgeKeep).toBe(true);
		},
	);

	it.each([
		[
			"a paraphrased side",
			{
				chosen: "users get the fix today",
				rival: "the bug stays live for 7 days",
			},
		],
		[
			"one side only, repeated",
			{ chosen: "users see the fix today", rival: "users see the fix today" },
		],
		[
			"one quote inside the other",
			{ chosen: "users see the fix today", rival: "the fix today" },
		],
		["a bare label", { chosen: "users see the fix today", rival: "no alerts" }],
		["no stakes at all", undefined],
	])("removes a yes on %s", (_, stakes) => {
		const v = check(stakes);
		expect(v?.keep).toBe(false);
		expect(v?.judgeKeep).toBe(true);
	});
});

describe("the restore's reader filter", () => {
	it("keeps a judge keep only where two readers both graded it clear", () => {
		const verdicts = new Map(
			["R1-1", "R2-1", "R3-1"].map((id) => [id, buildYes(id, `point ${id}`)]),
		);
		const buildGrade = (id: string, reader: string, g: string) => ({
			id,
			reader,
			grade: g,
		});
		const kept = bothReadersClear(verdicts, [
			buildGrade("R1-1", "a", "clear"),
			buildGrade("R1-1", "c", "clear"),
			buildGrade("R2-1", "a", "clear"),
			buildGrade("R2-1", "c", "borderline"),
			buildGrade("R3-1", "a", "clear"),
			buildGrade("R3-1", "a", "clear"),
		]);
		expect([...kept.values()].filter((v) => v.keep).map((v) => v.id)).toEqual([
			"R1-1",
		]);
		expect(kept.size).toBe(3);
	});
});

describe("the readers' grades", () => {
	const key = [
		{ sid: "T1", id: "R1-1" },
		{ sid: "T2", id: "R2-1" },
	];

	it("tags a key's ids by its id list, so artefacts read against another key are refused", () => {
		const [first] = blindKey(["R1-1", "R2-1"], "T");
		const [other] = blindKey(["R1-1", "R3-1"], "T");
		expect(first?.sid).toMatch(/^T1-[0-9a-f]{4}$/);
		expect(other?.sid).not.toBe(first?.sid);
		const tagged = blindKey(["R1-1", "R3-1"], "T");
		expect(() =>
			parseGrades(tagged, [
				buildArtefact("x", `${first?.sid} | clear | ok\n`),
				buildArtefact("y", `${first?.sid} | clear | ok\n`),
			]),
		).toThrow(/is not in the key/);
	});

	const buildArtefact = (reader: string, text: string) => ({
		reader,
		file: `${reader}.md`,
		text,
	});

	it("turns each reader's lines into one row per key id, across a reader's files", () => {
		const rows = parseGrades(key, [
			buildArtefact("x", "T1 | clear | both sides stated\n"),
			buildArtefact(
				"x",
				"T2 | no | a mechanism\nclear 1 / borderline 0 / no 1\n",
			),
			buildArtefact("y", "T1 | clear | ok\nT2 | borderline | thin\n"),
		]);
		expect(rows).toEqual([
			{ id: "R1-1", reader: "x", grade: "clear" },
			{ id: "R2-1", reader: "x", grade: "no" },
			{ id: "R1-1", reader: "y", grade: "clear" },
			{ id: "R2-1", reader: "y", grade: "borderline" },
		]);
	});

	it("refuses an ungraded id, a grade outside the three, an id the key lacks and a lone reader", () => {
		const parse =
			(...a: ReturnType<typeof buildArtefact>[]) =>
			() =>
				parseGrades(key, a);
		const y = buildArtefact("y", "T1 | clear | ok\nT2 | clear | ok\n");
		expect(parse(buildArtefact("x", "T1 | clear | ok\n"), y)).toThrow(
			/reader x grades no 1 key id\(s\) \(T2\)/,
		);
		expect(
			parse(buildArtefact("x", "T1 | Clear | ok\nT2 | clear | ok\n"), y),
		).toThrow(/T1 is graded "Clear"/);
		expect(
			parse(
				buildArtefact(
					"x",
					"T1 | clear | ok\nT2 | clear | ok\nS9 | clear | ok\n",
				),
				y,
			),
		).toThrow(/S9 is not in the key/);
		expect(parse(y)).toThrow(/1 reader\(s\) named/);
		expect(parseGrades(key, [y], 1)).toHaveLength(2);
	});

	it("leaves the restore refusing a grade row outside the three", () => {
		expect(
			gradeRefusal([{ id: "R1-1", reader: "x", grade: "clear" }]),
		).toBeNull();
		expect(gradeRefusal([{ id: "R1-1", reader: "x", grade: "Clear" }])).toMatch(
			/1 grade row/,
		);
	});
});

describe("the third reader's gate", () => {
	it("holds a full or larger sample to the fixed bar and scales it to a smaller one (#8386)", () => {
		expect(gateBar(40, 30, 40)).toBe(30);
		expect(gateBar(41, 30, 40)).toBe(30);
		expect(gateBar(12, 30, 40)).toBe(9);
		expect(gateBar(13, 30, 40)).toBe(10);
	});

	it("fails an empty sample", () => {
		expect(gateBar(0, 30, 40)).toBe(1);
	});
});

describe("the restore plan", () => {
	const removed = [buildOption("R1-1"), buildOption("R2-1")];
	const yes = buildYes("R1-1", "Landing waits up to an hour.");
	const no: Verdict = { ...buildYes("R2-1", ""), keep: false };
	const verdicts = new Map([
		["R1-1", yes],
		["R2-1", no],
	]);
	const base = {
		removed,
		verdicts,
		foreign: [],
		judgeKeeps: 1,
		candidates: [buildOption("R1-1", { statement: yes.point })],
		notes: [],
		current: [],
		pairs: [],
		ceiling: 1,
	};

	it("writes the screened restores within the ceiling", () => {
		const plan = planRestore(base);
		expect(plan.refusal).toBeNull();
		expect(plan.write?.map((r) => r.id)).toEqual(["R1-1"]);
	});

	it("counts the judge's keeps apart from the keeps both readers graded clear", () => {
		const plan = planRestore({ ...base, judgeKeeps: 2 });
		expect(plan.lines.slice(0, 2)).toEqual([
			"Judged 2 removed entr(ies): the judge kept 2 with a stated trade-off point, both sides quoted from the round.",
			"1 graded clear by both readers; 1 left out.",
		]);
	});

	it.each([
		[
			"a verdict judged under another prompt",
			{ foreign: ["R3-1"] },
			"not judged under the restore prompt",
		],
		[
			"a removed entry with no verdict",
			{ verdicts: new Map([["R1-1", yes]]) },
			"1 removed entr(ies) have no verdict (R2-1)",
		],
		[
			"no finished contradiction run",
			{ pairs: null },
			"no finished restore-contradictions run",
		],
		[
			"more restores than the ceiling",
			{ ceiling: 0 },
			"1 restores pass the ceiling of 0.",
		],
	])("writes nothing on %s", (_, change, says) => {
		const plan = planRestore({ ...base, ...change });
		expect(plan.write).toBeNull();
		expect(plan.refusal).toContain(says);
		expect(plan.refusal).toContain("Nothing written.");
	});

	it("takes only verdicts the restore prompt judged, and pairs only from a finished run over the same restores", () => {
		const buildRow = (prompt: string) => ({ ...yes, prompt });
		const { verdicts: kept, foreign } = restoreVerdicts([
			buildRow(promptDigest(RESTORE_PROMPT)),
			{ ...buildRow(promptDigest(JUDGE_PROMPT)), id: "R2-1" },
		]);
		expect([...kept.keys()]).toEqual(["R1-1"]);
		expect(foreign).toEqual(["R2-1"]);
		const pair = { a: "R1-1", b: "R9-1", reason: "clash" };
		const ids = new Set(["R1-1"]);
		expect(readPairs([pair], ids)).toBeNull();
		expect(
			readPairs([pair, pairsComplete(new Set(["R2-1"]), 1)], ids),
		).toBeNull();
		expect(readPairs([pair, pairsComplete(ids, 1)], ids)).toEqual([pair]);
	});
});

const configuredRepo = defineTemplate(identityRepoTemplate);

describe("the restore's input set and write", () => {
	let dir: string;
	beforeEach(() => {
		dir = configuredRepo.instantiate(
			fs.mkdtempSync(path.join(os.tmpdir(), "rulings-restore-")),
		);
	});
	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});
	const git = (...args: string[]) =>
		execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
			cwd: dir,
			encoding: "utf8",
		});
	const write = (rel: string, text: string) => {
		fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
		fs.writeFileSync(path.join(dir, rel), text);
	};
	const commit = (m: string) => {
		git("add", "-A");
		git("commit", "-qm", m);
		return git("rev-parse", "HEAD").trim();
	};

	it("takes live accepted options the cut removed and the register still lacks, in the cut schema", () => {
		const before = [
			buildOption("R1-1", { kind: "ruling", class: "evidence" }),
			buildOption("R2-1"),
			buildOption("R3-1", { kind: "delegated" }),
			buildOption("R4-1", { status: "superseded" }),
			buildOption("R5-1"),
			buildOption("R6-1"),
			{ ...buildOption("R7-1"), wordsKind: "founder-words" },
		]
			.map(line)
			.join("");
		const after = line(buildOption("R2-1"));
		const current = line(buildOption("R6-1"));
		write(".claude/rulings/register.jsonl", before);
		commit("before");
		write(".claude/rulings/register.jsonl", after);
		const cut = commit("cut");
		write(".claude/rulings/register.jsonl", current);
		const out = removedAt(dir, cut);
		expect(out.map((r) => r.id)).toEqual(["R1-1", "R5-1"]);
		expect(out[0]).not.toHaveProperty("class");
		expect(out[0]).not.toHaveProperty("kind");
	});

	it("refuses restore-read over a verdicts file that is not there, writing nothing (#8660)", () => {
		write(".claude/rulings/register.jsonl", line(buildOption("R1-1")));
		commit("before");
		write(".claude/rulings/register.jsonl", "");
		const cut = commit("cut");
		const env: NodeJS.ProcessEnv = { ...process.env };
		delete env.CLAUDE_PROJECT_DIR;
		const r = keptSpawn("boundary").spawnSync(
			process.execPath,
			[
				path.join(__dirname, "..", "cut-rulings-register.mts"),
				...["restore-read", "--cut", cut, "--verdicts", "gone.jsonl"],
				...["--out", "readers"],
			],
			{ cwd: dir, env, encoding: "utf8" },
		);
		expect(r.stderr).toContain("gone.jsonl: no such file");
		expect(r.status).not.toBe(0);
		expect(fs.existsSync(path.join(dir, "readers"))).toBe(false);
	});

	it("takes no removed entry a current entry names in supersedes", () => {
		write(
			".claude/rulings/register.jsonl",
			[buildOption("R1-1"), buildOption("R2-1")].map(line).join(""),
		);
		commit("before");
		write(".claude/rulings/register.jsonl", "");
		const cut = commit("cut");
		write(
			".claude/rulings/register.jsonl",
			line(buildOption("R3-1", { supersedes: ["R1-1"] })),
		);
		expect(removedAt(dir, cut).map((r) => r.id)).toEqual(["R2-1"]);
	});

	it("appends each restore as the point he took, under its original id, source, date and kept keys", () => {
		write(".claude/rulings/keys.json", '{"landing":[]}\n');
		write("docs/old.md", "# Old\n");
		const kept = buildOption("R1-1", { pick: "deliberate" });
		const gone = buildOption("R2-1", {
			class: "evidence",
			keys: ["landing", "retired-key"],
			governs: ["docs/old.md"],
		});
		write(".claude/rulings/register.jsonl", line(kept) + line(gone));
		commit("before");
		write(".claude/rulings/register.jsonl", line(kept));
		const cut = commit("cut");
		git("mv", "docs/old.md", "docs/new.md");
		commit("rename");
		const removed = removedAt(dir, cut);
		const { rows, notes } = candidatesAt(
			dir,
			removed,
			new Map([["R2-1", buildYes("R2-1", "Landing waits up to an hour.")]]),
		);
		expect(notes).toEqual([
			"R2-1: key retired-key is no longer in .claude/rulings/keys.json; left off",
		]);
		writeRestores(dir, rows);
		const reg = loadRegister(dir);
		expect(reg.faults).toEqual([]);
		const restored = fs
			.readFileSync(path.join(dir, ".claude/rulings/register.jsonl"), "utf8")
			.split("\n")
			.filter(Boolean)
			.map((l) => JSON.parse(l))
			.find((r) => r.id === "R2-1");
		expect(restored).toEqual({
			id: "R2-1",
			wordsKind: "accepted-option",
			pick: "deliberate",
			source: gone.source,
			date: gone.date,
			governs: ["docs/new.md"],
			keys: ["landing"],
			statement: "Landing waits up to an hour.",
		});
	});

	it("refuses to write over a register line it cannot read", () => {
		write(
			".claude/rulings/register.jsonl",
			`${line(buildOption("R1-1"))}{torn\n`,
		);
		expect(() => writeRestores(dir, [buildOption("R2-1")])).toThrow(
			/unreadable line/,
		);
		expect(
			fs.readFileSync(path.join(dir, ".claude/rulings/register.jsonl"), "utf8"),
		).toContain("{torn");
	});
});
