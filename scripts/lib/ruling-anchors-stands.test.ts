// @vitest-environment node
import { describe, expect, it } from "vitest";
import { anchorVerdict } from "./ruling-anchors.mts";
import {
	buildDelegatedRow,
	buildEntry,
	buildRegister,
	type Row,
} from "./rulings-testkit.ts";

const anchor = (id: string) => ["ruling", id].join(":");
const TIES = ".claude/rulings/anchors.jsonl";
const LEDGER = ".claude/rulings/delegated.jsonl";
const HEAD = buildRegister(
	[
		buildEntry("R1", { wordsKind: "accepted-option", pick: "recommended" }),
		buildEntry("R2", { wordsKind: "accepted-option", pick: "deliberate" }),
		buildEntry("R3"),
	],
	{},
);
const DELEGATED = "R5-1";

const buildDiff = (removed: string[], added: string[]) =>
	[
		"diff --git a/dose.js b/dose.js",
		"--- a/dose.js",
		"+++ b/dose.js",
		`@@ -1,${removed.length} +1,${added.length} @@`,
		...removed.map((l) => `-${l}`),
		...added.map((l) => `+${l}`),
		"",
	].join("\n");

type Tree = Record<string, string>;

function verdict(
	stands: string,
	diff: string,
	head: Tree = {},
	index: Tree = head,
) {
	const row = `${buildDelegatedRow(DELEGATED)}\n`;
	const trees: Record<"head" | "index", Tree> = {
		head: { [LEDGER]: row, ...head },
		index: { [LEDGER]: row, ...index },
	};
	return anchorVerdict({
		diff,
		message: `Rename the reader\n\n${stands}\n`,
		head: HEAD,
		staged: HEAD,
		override: new Set(),
		read: (side, file) => trees[side][file] ?? "",
	});
}

const buildLine = (params: string, id: string) =>
	`function dose(${params}) { // ${anchor(id)}`;
const buildEdit = (id: string) =>
	buildDiff([buildLine("day", id)], [buildLine("date", id)]);
const WHY = "the parameter is renamed";

describe("a Stands: line on a changed anchored line (#8464)", () => {
	it.each(["R1", DELEGATED])("passes an edit to a line %s anchors", (id) => {
		const bare = verdict("", buildEdit(id));
		expect(bare.refusals).toEqual([
			expect.stringContaining(`governed by ${id}`),
		]);
		for (const dash of ["—", "–", "-", "--"]) {
			const v = verdict(`Stands: ${id} ${dash} ${WHY}`, buildEdit(id));
			expect([v.refusals, v.nonPasses, v.checked]).toEqual([
				[],
				[{ ids: [id], outcome: "stands" }],
				1,
			]);
		}
	});

	it("passes a decision only the staged ledger holds", () => {
		const row = `${buildDelegatedRow("R6-1")}\n`;
		const v = verdict(
			`Stands: R6-1 — ${WHY}`,
			buildEdit("R6-1"),
			{},
			{ [LEDGER]: row },
		);
		expect(v.refusals).toEqual([]);
	});

	it.each(["R2", "R3"])("refuses fully binding %s, naming the split", (id) => {
		const v = verdict(`Stands: ${id} — ${WHY}`, buildEdit(id));
		expect(v.nonPasses).toEqual([{ ids: [id], outcome: "refused" }]);
		expect(v.refusals).toEqual([
			expect.stringMatching(/binds fully.*commit a split/),
		]);
	});

	it("refuses a dropped anchor and a deleted line", () => {
		const stands = `Stands: R1 — ${WHY}`;
		const dropped = buildDiff(
			[buildLine("day", "R1")],
			["function dose(date) {", "// other"],
		);
		for (const diff of [dropped, buildDiff([buildLine("day", "R1")], [])])
			expect(verdict(stands, diff).refusals).toEqual([
				expect.stringContaining("carries its anchor"),
			]);
	});

	it.each([
		"Stands: R1",
		"Stands: R1 —",
		`Stands: R1: ${WHY}`,
		`Stands: R1, ${DELEGATED} — ${WHY}`,
		"Stands: R1 — -",
		"Stands: R1 — .",
		"Stands: R1 — <what changed>",
		"Stands: R1 — <what changed>.",
		"Stands: R1 — `<what changed>`",
	])("refuses the malformed %j, saying how one reads (#8660)", (line) => {
		expect(verdict(line, buildEdit("R1")).refusals).toEqual([
			expect.stringContaining("does not read as the guide's Stands: line"),
		]);
	});

	it("does not take one id's line for another's", () => {
		expect(
			verdict(`Stands: R1 — ${WHY}`, buildEdit("R11")).refusals,
		).not.toEqual([]);
		expect(
			verdict(`Stands: R1 — ${WHY}`, buildEdit(DELEGATED)).refusals,
		).toEqual([expect.stringContaining(`governed by ${DELEGATED}`)]);
	});

	it("refuses an anchor moved off its edited line onto an unchanged one", () => {
		const v = verdict(
			`Stands: R1 — ${WHY}`,
			buildDiff(
				[buildLine("day", "R1"), "start();"],
				["function dose(date) {", `start(); // ${anchor("R1")}`],
			),
		);
		expect(v.nonPasses).toEqual([{ ids: ["R1"], outcome: "refused" }]);
	});

	it("needs an added line for each changed line of one id", () => {
		const stands = `Stands: R1 — ${WHY}`;
		const two = [buildLine("day", "R1"), `const MAX = 4; // ${anchor("R1")}`];
		expect(
			verdict(stands, buildDiff(two, [buildLine("date", "R1")])).nonPasses,
		).toEqual([
			{ ids: ["R1"], outcome: "stands" },
			{ ids: ["R1"], outcome: "refused" },
		]);
		expect(
			verdict(
				stands,
				buildDiff(two, [
					buildLine("date", "R1"),
					`const LIMIT = 4; // ${anchor("R1")}`,
				]),
			).refusals,
		).toEqual([]);
	});

	it("does not take another line's twin or split part as the edited line", () => {
		const stands = `Stands: R1 — ${WHY}`;
		const moved = `const MAX = 4; // ${anchor("R1")}`;
		expect(
			verdict(stands, buildDiff([buildLine("day", "R1"), moved], [moved]))
				.refusals,
		).toHaveLength(1);
		const whole = `One rule. Two rules. ${anchor("R1")}`;
		const parts = ["One rule.", `Two rules. ${anchor("R1")}`];
		expect(
			verdict(stands, buildDiff([buildLine("day", "R1"), whole], parts))
				.refusals,
		).toHaveLength(1);
	});

	it("takes one line for two ids it carries, each named on its own Stands: line", () => {
		const both = (params: string) =>
			`${buildLine(params, "R1")} ${anchor(DELEGATED)}`;
		const diff = buildDiff([both("day")], [both("date")]);
		const one = verdict(`Stands: R1 — ${WHY}`, diff);
		expect(one.nonPasses).toEqual([
			{ ids: ["R1"], outcome: "stands" },
			{ ids: [DELEGATED], outcome: "refused" },
		]);
		expect(
			verdict(`Stands: R1 — ${WHY}\nStands: ${DELEGATED} — ${WHY}`, diff)
				.refusals,
		).toEqual([]);
	});
});

const jsonl = (rows: Row[]) =>
	rows.map((r) => `${JSON.stringify(r)}\n`).join("");
const buildTied = (lines: string[], tied: string[], id = "R1"): Tree => ({
	"rules.md": `# Rules\n${lines.join("\n")}\n`,
	[TIES]: jsonl(tied.map((text) => ({ path: "rules.md", text, ids: [id] }))),
});

describe("a Stands: line on a sidecar row (#8464)", () => {
	const before = "Dose is 20 a day.";
	const after = "The dose is 20 a day.";
	const stands = `Stands: R1 — ${WHY}`;

	it("passes a reworded line whose row follows it", () => {
		const head = buildTied([before], [before]);
		const index = buildTied([after], [after]);
		expect(verdict("", "", head, index).refusals).toHaveLength(1);
		const v = verdict(stands, "", head, index);
		expect([v.refusals, v.nonPasses]).toEqual([
			[],
			[{ ids: ["R1"], outcome: "stands" }],
		]);
	});

	it("refuses a dropped row, a fully binding id and a row moved to a line already there", () => {
		const head = buildTied([before], [before]);
		expect(
			verdict(stands, "", head, buildTied([after], [])).refusals,
		).toHaveLength(1);
		expect(
			verdict(stands, "", head, buildTied([], ["# Rules"])).refusals,
		).toHaveLength(1);
		expect(
			verdict(
				`Stands: R2 — ${WHY}`,
				"",
				buildTied([before], [before], "R2"),
				buildTied([after], [after], "R2"),
			).refusals,
		).toEqual([expect.stringContaining("binds fully")]);
	});

	it("needs a staged row for each changed row of one id", () => {
		const head = buildTied(
			[before, "Take it early."],
			[before, "Take it early."],
		);
		expect(
			verdict(stands, "", head, buildTied([after], [after])).nonPasses,
		).toEqual([
			{ ids: ["R1"], outcome: "stands" },
			{ ids: ["R1"], outcome: "refused" },
		]);
	});

	it("needs an added line for an anchored line and another line's row (#8660)", () => {
		const inline = (text: string) => `${text} // ${anchor("R1")}`;
		const tied = "Take it early.";
		const head = buildTied([inline(before), tied], [tied]);
		const index = buildTied([inline(after)], [inline(after)]);
		const diff = buildDiff([inline(before), tied], [inline(after)]).replaceAll(
			"dose.js",
			"rules.md",
		);
		expect(verdict(stands, diff, head, index).nonPasses).toEqual([
			{ ids: ["R1"], outcome: "stands" },
			{ ids: ["R1"], outcome: "refused" },
		]);
	});

	it("takes one added line for one line anchored both ways (#8660)", () => {
		const inline = (text: string) => `${text} // ${anchor("R1")}`;
		const head = buildTied([inline(before)], [inline(before)]);
		const index = buildTied([inline(after)], [inline(after)]);
		const diff = buildDiff([inline(before)], [inline(after)]).replaceAll(
			"dose.js",
			"rules.md",
		);
		expect(verdict(stands, diff, head, index).refusals).toEqual([]);
	});

	it("refuses a pointer row: its value is what the ruling set", () => {
		const buildCfg = (dose: number): Tree => ({
			"cfg.json": `{ "dose": ${dose} }\n`,
			[TIES]: jsonl([{ path: "cfg.json", pointer: "/dose", ids: ["R1"] }]),
		});
		expect(verdict(stands, "", buildCfg(20), buildCfg(10)).refusals).toEqual([
			expect.stringContaining("value is what the ruling set"),
		]);
	});
});
