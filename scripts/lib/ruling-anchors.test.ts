// @vitest-environment node
import { describe, expect, it } from "vitest";
import { anchorVerdict, type Side } from "./ruling-anchors.mts";
import { buildEntry, buildRegister, type Row } from "./rulings-testkit.ts";

const anchor = (id: string) => ["ruling", id].join(":");

const TIES = ".claude/rulings/anchors.jsonl";
const LINE = "Dose is **20** a day.";
const RULES = `# Rules\n\n${LINE}\n`;
const REGISTER = buildRegister([buildEntry("R1"), buildEntry("R2")], {});

type Tree = Record<string, string>;

const buildTie = (over: Row = {}): Row => ({
	path: "rules.md",
	text: LINE,
	ids: ["R1"],
	...over,
});
const jsonl = (rows: readonly Row[]) =>
	rows.map((r) => `${JSON.stringify(r)}\n`).join("");

function verdict(
	head: Tree,
	index: Tree,
	opts: {
		message?: string;
		override?: string[];
		staged?: typeof REGISTER;
	} = {},
) {
	const trees: Record<Side, Tree> = { head, index };
	return anchorVerdict({
		diff: "",
		message: opts.message ?? "Rework the rules\n",
		head: REGISTER,
		staged: opts.staged ?? REGISTER,
		ledgerIds: new Set(),
		override: new Set(opts.override ?? []),
		read: (side, file) => trees[side][file] ?? "",
	});
}

const buildSeeded = (
	rows: readonly Row[] = [buildTie()],
	body = RULES,
): Tree => ({
	[TIES]: jsonl(rows),
	"rules.md": body,
});

describe("the ruling-anchor sidecar (#8219)", () => {
	it("passes a moved and re-indented line, and a rename whose row follows", () => {
		const head = buildSeeded();
		expect(
			verdict(
				head,
				buildSeeded(undefined, "\n   Dose  is **20** a day.\n# Rules\n"),
			).refusals,
		).toEqual([]);
		expect(
			verdict(head, {
				[TIES]: jsonl([buildTie({ path: "law.md" })]),
				"law.md": RULES,
			}).refusals,
		).toEqual([]);
	});

	it("refuses a rename whose row stays behind", () => {
		const v = verdict(buildSeeded(), {
			[TIES]: jsonl([buildTie()]),
			"law.md": RULES,
		});
		expect(v.refusals).toEqual([
			expect.stringMatching(
				/^rules\.md: `Dose is \*\*20\*\* a day\.` \(.*no longer at its path\) — governed by R1/,
			),
		]);
	});

	it("refuses a reworded or deleted line under an unchanged row, and logs it", () => {
		const reworded = verdict(
			buildSeeded(),
			buildSeeded(undefined, "Dose is **10** a day.\n"),
		);
		expect(reworded.refusals).toHaveLength(1);
		expect(reworded.nonPasses).toEqual([{ ids: ["R1"], outcome: "refused" }]);
		expect(
			verdict(buildSeeded(), buildSeeded(undefined, "# Rules\n")).refusals,
		).toHaveLength(1);
	});

	it("refuses a row whose text changed, and passes it under the founder's override", () => {
		const index = buildSeeded(
			[buildTie({ text: "Dose is **10** a day." })],
			"Dose is **10** a day.\n",
		);
		expect(verdict(buildSeeded(), index).refusals).toEqual([
			expect.stringContaining(
				`rules.md: \`${LINE}\` (${TIES}) — governed by R1`,
			),
		]);
		const v = verdict(buildSeeded(), index, { override: ["R1"] });
		expect([v.refusals, v.nonPasses]).toEqual([
			[],
			[{ ids: ["R1"], outcome: "override" }],
		]);
	});

	it("refuses a dropped row, and passes a supersession only with a staged row carrying the new id", () => {
		expect(verdict(buildSeeded(), buildSeeded([])).refusals).toEqual([
			expect.stringContaining("governed by R1"),
		]);
		const message = "Halve the dose\n\nSupersedes: R1 -> R2\n";
		const staged = buildRegister(
			[buildEntry("R2", { supersedes: ["R1"] })],
			{},
		);
		const untied = verdict(
			buildSeeded(),
			buildSeeded([], "Dose is **10** a day.\n"),
			{
				message,
				staged,
			},
		);
		expect(untied.refusals).toEqual([
			expect.stringContaining(`no staged ${TIES} row carries R2`),
		]);
		const tied = verdict(
			buildSeeded(),
			buildSeeded(
				[buildTie({ text: "Dose is **10** a day.", ids: ["R2"] })],
				"Dose is **10** a day.\n",
			),
			{ message, staged },
		);
		expect([tied.refusals, tied.nonPasses]).toEqual([
			[],
			[{ ids: ["R1"], outcome: "superseded" }],
		]);
	});

	it("refuses a new row whose line is not at its path, and passes one whose line is", () => {
		const head = { "rules.md": RULES };
		const stale = verdict(
			head,
			buildSeeded([buildTie({ text: "Dose is **30** a day.", ids: ["R5-1"] })]),
		);
		expect([stale.refusals, stale.nonPasses]).toEqual([
			[expect.stringContaining(`a new ${TIES} row whose line does not occur`)],
			[{ ids: ["R5-1"], outcome: "refused" }],
		]);
		expect(
			verdict(head, buildSeeded([buildTie({ ids: ["R5-1"] })])).refusals,
		).toEqual([]);
	});

	it("counts rows naming one line against its occurrences", () => {
		const rows = [buildTie(), buildTie({ ids: ["R2"] })];
		const twice = `${LINE}\n${LINE}\n`;
		const head = buildSeeded(rows, twice);
		expect(
			verdict(head, buildSeeded(rows, `# Rules\n${twice}`)).refusals,
		).toEqual([]);
		expect(verdict(head, buildSeeded(rows, RULES)).refusals).toEqual([
			expect.stringContaining("governed by R1"),
			expect.stringContaining("governed by R2"),
		]);
	});

	it("refuses a malformed row", () => {
		const v = verdict(
			buildSeeded(),
			buildSeeded([
				buildTie(),
				buildTie({ ids: ["R0"] }),
				{ path: "rules.md", ids: ["R1"] },
				buildTie({ line: 3 }),
			]),
		);
		expect(v.refusals).toEqual([
			`${TIES} line 2: ids must be a non-empty list, each R<ticket>-<k> or R<n>`,
			`${TIES} line 3: a row carries exactly one of text and pointer`,
			`${TIES} line 4: unknown field(s) line`,
		]);
	});

	it("refuses a changed value at a tied JSON pointer and passes a pointer move", () => {
		const head = {
			[TIES]: jsonl([{ path: "cfg.json", pointer: "/dose", ids: ["R1"] }]),
			"cfg.json": '{ "dose": 20, "other": 1 }\n',
		};
		expect(
			verdict(head, { ...head, "cfg.json": '{ "dose": 10, "other": 1 }\n' })
				.refusals,
		).toEqual([expect.stringContaining("cfg.json#/dose")]);
		expect(
			verdict(head, {
				[TIES]: jsonl([
					{ path: "cfg.json", pointer: "/limits/dose", ids: ["R1"] },
				]),
				"cfg.json": '{ "limits": { "dose": 20 }, "other": 2 }\n',
			}).refusals,
		).toEqual([]);
	});

	it("refuses a new pointer row naming no value", () => {
		const v = verdict(
			{ "cfg.json": '{ "dose": 20 }\n' },
			{
				[TIES]: jsonl([{ path: "cfg.json", pointer: "/limit", ids: ["R3"] }]),
				"cfg.json": '{ "dose": 20 }\n',
			},
		);
		expect(v.refusals).toEqual([
			expect.stringContaining("pointer names no value"),
		]);
	});

	it("refuses a re-pointed tie whose new spot already held its line or value", () => {
		const other = "other.md";
		const text = verdict(
			{ ...buildSeeded(), [other]: RULES },
			{
				[TIES]: jsonl([buildTie({ path: other })]),
				"rules.md": "Dose is **10** a day.\n",
				[other]: RULES,
			},
		);
		expect(text.refusals).toEqual([expect.stringContaining("governed by R1")]);
		const ties = (pointer: string) =>
			jsonl([{ path: "cfg.json", pointer, ids: ["R1"] }]);
		const value = verdict(
			{ [TIES]: ties("/dose"), "cfg.json": '{ "dose": 20, "max": 20 }\n' },
			{ [TIES]: ties("/max"), "cfg.json": '{ "dose": 10, "max": 20 }\n' },
		);
		expect(value.refusals).toEqual([expect.stringContaining("cfg.json#/dose")]);
	});

	it("refuses a new stale row carrying an already-tied id, even under the override", () => {
		const v = verdict(
			buildSeeded(),
			buildSeeded([buildTie(), buildTie({ text: "Dose is **30** a day." })]),
			{ override: ["R1"] },
		);
		expect(v.refusals).toEqual([
			expect.stringContaining(`a new ${TIES} row whose line does not occur`),
		]);
	});

	it("passes a departure only with an effect the trailer parser takes (#8334)", () => {
		const head = buildRegister(
			[buildEntry("R1", { wordsKind: "accepted-option", pick: "recommended" })],
			{},
		);
		const diff = [
			"diff --git a/rules.md b/rules.md",
			"--- a/rules.md",
			"+++ b/rules.md",
			"@@ -3 +3 @@",
			`-Dose is **20** a day. ${anchor("R1")}`,
			`+Dose is **10** a day. ${anchor("R1")}`,
			"",
		].join("\n");
		const depart = (effect: string) =>
			anchorVerdict({
				diff,
				message: `Halve the dose\n\nRulings: R1 departed from its means — ${effect}: keeps the goal\n`,
				head,
				staged: head,
				ledgerIds: new Set(),
				override: new Set(),
				read: () => "",
			}).nonPasses;
		expect(depart("none")).toEqual([{ ids: ["R1"], outcome: "refused" }]);
		for (const effect of ["superseded", "modified", "distinguished"])
			expect(depart(effect)).toEqual([{ ids: ["R1"], outcome: "departed" }]);
	});

	it("refuses an overridden line change whose row keeps the old text, and passes it re-anchored (#8334)", () => {
		const body = "Dose is **10** a day.\n";
		const left = verdict(buildSeeded(), buildSeeded(undefined, body), {
			override: ["R1"],
		});
		expect(left.refusals).toEqual([
			expect.stringMatching(/governed by R1.*set the row's text/),
		]);
		const moved = verdict(
			buildSeeded(),
			buildSeeded([buildTie({ text: "Dose is **10** a day." })], body),
			{ override: ["R1"] },
		);
		expect(moved.refusals).toEqual([]);
	});

	it("reports a row already stale at HEAD without refusing, and lets a commit re-tie it (#8334)", () => {
		const body = "# Rules\n\nDose is **10** a day.\n";
		const head = buildSeeded(undefined, body);
		const touched = verdict(head, buildSeeded(undefined, `${body}More.\n`));
		expect([touched.refusals, touched.reports]).toEqual([
			[],
			[expect.stringContaining(`rules.md: \`${LINE}\``)],
		]);
		const retied = verdict(
			head,
			buildSeeded([buildTie({ text: "Dose is **10** a day." })], body),
		);
		expect([retied.refusals, retied.reports, retied.nonPasses]).toEqual([
			[],
			[],
			[],
		]);
		expect(
			verdict(
				buildSeeded([buildTie(), buildTie({ text: "# Rules" })], body),
				buildSeeded([buildTie({ text: "# Rules" })], body),
			).refusals,
		).toEqual([expect.stringContaining("governed by R1")]);
		expect(
			verdict(head, buildSeeded([buildTie({ text: "Gone." })], body)).refusals,
		).toEqual([
			expect.stringContaining(`a new ${TIES} row whose line does not occur`),
		]);
	});
});
