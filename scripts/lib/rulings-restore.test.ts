import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initGitRepo, mkScratchDir } from "./git-fixture.ts";
import { loadRegister } from "./rulings.mts";
import {
	JUDGE_PROMPT,
	RESTORE_PROMPT,
	type Verdict,
} from "./rulings-cut-judge.mts";
import {
	candidatesAt,
	removedAt,
	screenRestores,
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

	it("drops a restore a pair ties to an in-force entry, and the earlier of two restores that clash", () => {
		const candidates = [
			buildOption("R1-1", { statement: "a" }),
			buildOption("R2-1", { statement: "b" }),
			buildOption("R3-1", { statement: "c", date: "2026-12-02" }),
		];
		const { restored, dropped } = screenRestores(candidates, current, [
			{ a: "R10-1", b: "R1-1", reason: "they clash" },
			{ a: "R3-1", b: "R2-1", reason: "later wins" },
		]);
		expect(restored.map((r) => r.id)).toEqual(["R3-1"]);
		expect(dropped.map((d) => [d.id, d.by])).toEqual([
			["R1-1", "contradiction"],
			["R2-1", "contradiction"],
		]);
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
		const { restored, dropped } = screenRestores(candidates, current, []);
		expect(restored.map((r) => r.id)).toEqual(["R3-1"]);
		expect(dropped).toEqual([
			{ id: "R2-1", by: "twin", why: "R3-1 already states it" },
			{ id: "R1-1", by: "twin", why: "R10-1 already states it" },
		]);
	});
});

describe("the restore prompt", () => {
	it("carries R8209-1's trade-off sentence and not the rest of the bar", () => {
		const clause =
			"A yes to an option that takes a point on a trade-off the round states";
		expect(RESTORE_PROMPT).toContain(clause);
		expect(JUDGE_PROMPT).toContain(clause);
		expect(RESTORE_PROMPT).not.toContain("binding founder rulings");
		expect(RESTORE_PROMPT).not.toContain("code structure, mechanism");
	});
});

describe("the restore's input set and write", () => {
	let dir: string;
	let hooks: string;
	beforeEach(() => {
		dir = mkScratchDir("rulings-restore-");
		hooks = mkScratchDir("rulings-restore-hooks-");
		initGitRepo(dir, hooks);
	});
	afterEach(() => {
		for (const d of [dir, hooks])
			fs.rmSync(d, { recursive: true, force: true });
	});
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, encoding: "utf8" });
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
});
