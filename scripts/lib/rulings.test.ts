// @vitest-environment node
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { mkScratchDir } from "./git-fixture.ts";
import {
	commitVerdict,
	describeEntry,
	filingRead,
	headingsAt,
	isInert,
	loadRegister,
	type Register,
	reviewEntries,
	type Touch,
	watermarkLine,
} from "./rulings.mts";
import { buildEntry, buildRegister, type Row } from "./rulings-testkit.ts";

const KEYS = {
	"form-video": ["narrated", "silent clip", "voiceover"],
	dose: ["squeezes", "reps"],
};

const reg = (rows: readonly (Row | string)[], keys: object = KEYS): Register =>
	buildRegister(rows, keys);

const COMPLETE = { watermark: { issues: "complete" } };
const ids = (es: readonly { id: string }[]) => es.map((e) => e.id);

const nearVerdict = (
	r: Register,
	touched: readonly Touch[],
	message: string,
	ledgerIds?: ReadonlySet<string>,
) =>
	commitVerdict(r, {
		touched,
		nearIds: new Set(r.entries.map((e) => e.id)),
		message,
		isShown: () => false,
		ledgerIds,
	});

describe("loading the register", () => {
	it("reads a repo with no register as empty and inert", () => {
		const root = mkScratchDir("rulings-");
		const r = loadRegister(root);
		fs.rmSync(root, { recursive: true, force: true });
		expect(r.entries).toEqual([]);
		expect(isInert(r)).toBe(true);
	});

	it("reads the ids an entry overturned from supersedes, and refuses one that is not a list of ids", () => {
		expect(
			reg([buildEntry("R2", { supersedes: ["R1", "R7-3"] })]).faults,
		).toEqual([]);
		expect(
			reg([buildEntry("R2", { supersedes: ["one"] })]).faults.join(),
		).toContain(
			"supersedes, where present, lists the ids the entry overturned",
		);
	});

	it("reads a governs element naming a file, a directory or a pointer into one", () => {
		expect(
			reg([
				buildEntry("R1", {
					governs: [
						"CLAUDE.md",
						"LICENSE",
						"app/best-hostels-in/[place]/page.tsx",
						"scripts/lib/",
						"docs/plan.md#Step 1 (about 19 Dec, in London)",
						".claude/workflow-core.json#/modules",
					],
				}),
			]).faults,
		).toEqual([]);
	});

	it("refuses an in-force entry another in-force entry supersedes, and holds only the later in force", () => {
		const r = reg([buildEntry("R1"), buildEntry("R2", { supersedes: ["R1"] })]);
		expect(ids(r.entries)).toEqual(["R2"]);
		expect(r.faults).toEqual([
			expect.stringContaining(
				"register.jsonl:1: R1 is superseded by R2 and must be deleted: in workflow-core, merge origin/main",
			),
		]);
	});

	it("reads the register and key list from their fixed paths", () => {
		const r = reg([buildEntry("R1", { keys: ["dose"] })]);
		expect(r.faults).toEqual([]);
		expect(ids(r.entries)).toEqual(["R1"]);
		expect(isInert(r)).toBe(false);
	});

	it.each([
		["an empty register", [], true],
		["one in-force entry", [buildEntry("R1")], false],
		["a malformed line beside nothing in force", ["{not json"], false],
	] as [string, (Row | string)[], boolean][])(
		"is inert on %s: %s",
		(_name, rows, inert) => {
			expect(isInert(reg(rows))).toBe(inert);
		},
	);

	it.each([
		["a bad id", buildEntry("12"), "id must be R<ticket>-<k>"],
		[
			"a missing statement",
			buildEntry("R1", { statement: "" }),
			"statement must be non-empty text",
		],
		[
			"an unknown key",
			buildEntry("R1", { keys: ["colour"] }),
			"key colour is not in .claude/rulings/keys.json",
		],
		[
			"no wordsKind",
			buildEntry("R1", { wordsKind: undefined }),
			"wordsKind must be one of founder-words, accepted-option, founder-prose",
		],
		[
			"a bad date",
			buildEntry("R1", { date: "1 Dec" }),
			"date must be YYYY-MM-DD",
		],
		[
			"a governs element naming no path",
			buildEntry("R1", {
				governs: ["docs/plan.md#Step 1", "in London at the dumbbell entries"],
			}),
			'governs element "in London at the dumbbell entries" names no path',
		],
		[
			"a governs pointer with no path before it",
			buildEntry("R1", { governs: ["#/limits/max"] }),
			'governs element "#/limits/max" names no path',
		],
	])("refuses an entry with %s", (_name, row, fault) => {
		const r = reg([row]);
		expect(r.entries).toEqual([]);
		expect(r.faults.join("\n")).toContain(fault);
	});

	it("refuses an entry carrying any field the register no longer holds, with one fault naming them all", () => {
		const r = reg([
			buildEntry("R1", {
				kind: "binding",
				class: "binding",
				status: "in-force",
				supersededBy: "R2",
			}),
		]);
		expect(r.entries).toEqual([]);
		expect(r.faults).toEqual([
			expect.stringContaining(
				"register.jsonl:1: it carries kind, class, status, supersededBy, which the register no longer holds",
			),
		]);
	});

	it("refuses a watermark that still carries a ledger mark", () => {
		const r = reg([
			buildEntry("R1"),
			{ watermark: { issues: "complete", ledger: "complete" } },
		]);
		expect(r.faults).toEqual([
			expect.stringContaining(
				"register.jsonl:2: the watermark holds only issues",
			),
		]);
	});
});

describe("the back-fill watermark", () => {
	it.each([
		[[], "(closed issues not swept)"],
		[
			[{ watermark: { issues: "2026-10-01" } }],
			"(closed issues swept back to 2026-10-01)",
		],
	])("reports an incomplete back-fill: %j", (rows, said) => {
		const r = reg([buildEntry("R1"), ...rows]);
		expect(watermarkLine(r)).toContain(said);
	});

	it("says nothing once back-fill is complete", () => {
		const r = reg([buildEntry("R1"), COMPLETE]);
		expect(watermarkLine(r)).toBeNull();
	});
});

describe("the four-layer matcher", () => {
	const r = reg([
		buildEntry("R1", {
			keys: ["form-video"],
			governs: ["docs/practice/video.md#Form video"],
		}),
		buildEntry("R3", { keys: ["dose"] }),
		buildEntry("R4", { governs: ["plan/ramp.md"] }),
		buildEntry("R5", { governs: ["guides/page.html"] }),
	]);

	it.each([
		["a cited in-force id", "Rulings: R1", []],
		[
			"a whole file whose heading is governed",
			"Paths: docs/practice/video.md",
			["R1"],
		],
		[
			"the governed heading",
			"Paths: docs/practice/video.md#Form  video",
			["R1"],
		],
		[
			"another heading in the same file",
			"Paths: docs/practice/video.md#Sources",
			[],
		],
		["a governed file", "Paths: plan/ramp.md", ["R4"]],
		["a file beside a governed one", "Paths: plan/routine.md", []],
		[
			"a heading in a governed non-markdown file",
			"Paths: guides/page.html#Side plank",
			["R5"],
		],
		["a declared key", "Keys: dose", ["R3"]],
	])("matches %s", (_name, body, required) => {
		expect(ids(filingRead(r, body).entries)).toEqual(required);
	});

	it("advises on a synonym hit with no declared key", () => {
		const read = filingRead(r, "Pick a Silent clip for the stretch.");
		expect(read.entries).toEqual([]);
		expect(read.advisories).toEqual([
			'the body says "silent clip" but declares no key form-video; if it is on that subject, declare it and read R1',
		]);
	});

	it("gives no advisory on a key the artefact declares", () => {
		const read = filingRead(r, "Keys: form-video\na narrated video");
		expect(read.advisories).toEqual([]);
		expect(ids(read.entries)).toEqual(["R1"]);
	});

	it("carries the watermark while back-fill is incomplete", () => {
		expect(filingRead(r, "Keys: dose").watermark).toContain(
			"Back-fill incomplete",
		);
	});
});

describe("the Rulings: grammar", () => {
	const goalOnly = { wordsKind: "accepted-option", pick: "recommended" };
	const r = reg([
		...["R1", "R2", "R3", "R4", "R12"].map((id) => buildEntry(id, goalOnly)),
		COMPLETE,
	]);
	const governed = reg([
		...["R1", "R2"].map((id) =>
			buildEntry(id, { ...goalOnly, governs: ["g.md"] }),
		),
		COMPLETE,
	]);

	it.each([
		[
			"honoured ids",
			"Rulings: R1, R12 (form video aloud)",
			{ named: ["R1", "R12"] },
		],
		[
			"each departure effect",
			"Rulings: R1, R2 departed from its means — superseded: newer study, R3 departed from its means -- modified: kept the goal, R4 departed from its means – distinguished: a different page",
			{
				named: ["R1", "R2", "R3", "R4"],
				departed: ["R2:superseded", "R3:modified", "R4:distinguished"],
			},
		],
		[
			"none with keys",
			"**Rulings:** none — keys checked: dose, form-video",
			{},
		],
		[
			"two lines read together",
			"Rulings: R1\nRulings: R2",
			{ named: ["R1", "R2"] },
		],
	] as [string, string, { named?: string[]; departed?: string[] }][])(
		"accepts %s",
		(_name, text, want) => {
			const read = reviewEntries(r, [], [text]);
			expect(ids(read.entries)).toEqual(want.named ?? []);
			expect(read.departed.map((d) => `${d.id}:${d.effect}`)).toEqual(
				want.departed ?? [],
			);
		},
	);

	it.each([
		["a malformed item", "Rulings: #387", '"#387" is not an entry id'],
		[
			"an unknown effect",
			"Rulings: R2 departed from its means — ignored: why",
			"is not one of superseded",
		],
		[
			"none beside an id",
			"Rulings: R1\nRulings: none — keys checked: dose",
			"names no entry",
		],
		["no line", "Body.", "carries no `Rulings:` trailer"],
	])(
		"rejects %s on a commit touching a governed path",
		(_name, text, error) => {
			const touched = [{ path: "g.md", headings: null }];
			expect(
				nearVerdict(governed, touched, text).refusals.join("\n"),
			).toContain(error);
		},
	);

	it("reads the Keys: and Paths: lines", () => {
		const withPaths = reg([
			buildEntry("R3", { keys: ["dose"] }),
			buildEntry("R4", { governs: ["plan/ramp.md"] }),
			buildEntry("R6", { governs: ["docs/x.md#Gate"] }),
			buildEntry("R7", { governs: ["docs/x.md#Other"] }),
		]);
		const read = filingRead(
			withPaths,
			"Keys: dose\n**Paths:** `plan/ramp.md`, docs/x.md#Gate\n",
		);
		expect(ids(read.entries)).toEqual(["R3", "R4", "R6"]);
	});
});

describe("the filing read", () => {
	const r = reg([
		buildEntry("R1", { keys: ["form-video"] }),
		buildEntry("R3", { keys: ["dose"], supersedes: ["R2"] }),
	]);

	it("refuses a declared key the key list does not hold", () => {
		expect(filingRead(r, "Keys: form-vid\n").refusals).toEqual([
			"key form-vid on the Keys: line is not in .claude/rulings/keys.json",
		]);
	});

	it.each([
		["no line", "Keys: dose\n"],
		["an omitted entry", "Keys: dose, form-video\nRulings: R3\n"],
		["a superseded id", "Rulings: R2\n"],
		[
			"a binding departure",
			"Keys: form-video\nRulings: R1 departed from its means — modified: shorter clip\n",
		],
		[
			"none on a matched key",
			"Keys: dose\nRulings: none — keys checked: dose\n",
		],
	])("refuses nothing over its Rulings: line: %s", (_name, body) => {
		expect(filingRead(r, body).refusals).toEqual([]);
	});

	it.each([
		["a Keys: line inside a fenced block", "```yaml\nKeys: [dose]\n```\n"],
		["a lower-case keys: line", "keys: [dose]\n"],
	])("reads no declared key from %s", (_name, body) => {
		expect(filingRead(r, body).entries).toEqual([]);
	});

	it("advises, never refuses, on a synonym-only hit", () => {
		const read = filingRead(r, "Count the squeezes.\n");
		expect(read.refusals).toEqual([]);
		expect(read.advisories.join("\n")).toContain(
			'"squeezes" but declares no key dose',
		);
	});

	it("gives no advisory on a key a none line lists as checked", () => {
		const read = filingRead(
			r,
			"Count the squeezes in a silent clip.\nRulings: none — keys checked: dose, form-video\n",
		);
		expect(read.advisories).toEqual([]);
	});

	it("names an advisory's entries by id alone", () => {
		const [advice] = filingRead(r, "Count the squeezes.\n").advisories;
		expect(advice).toMatch(/declare it and read R3\b/);
		expect(advice).not.toContain("statement of R3");
	});

	it("names at most ten ids on one advisory, counting the rest", () => {
		const many = Array.from({ length: 12 }, (_, i) =>
			buildEntry(`R${i + 1}`, { keys: ["dose"] }),
		);
		const [advice] = filingRead(reg(many), "Count the squeezes.\n").advisories;
		expect(advice).not.toContain("R11");
		expect(advice).toContain(
			"R10 and 2 more under key dose in .claude/rulings/register.jsonl",
		);
	});

	it("reads nothing on an inert register", () => {
		expect(filingRead(reg([]), "No line at all.")).toEqual({
			refusals: [],
			advisories: [],
			entries: [],
			watermark: null,
		});
	});

	it("advises, never refuses, while the register is malformed", () => {
		const read = filingRead(reg(["{oops"], {}), "Body.");
		expect(read.refusals).toEqual([]);
		expect(read.advisories[0]).toContain("the rulings register is malformed");
	});
});

describe("how hard an accepted option binds (#8143)", () => {
	const r = reg([
		buildEntry("R1", { governs: ["a.md"] }),
		buildEntry("R2", {
			governs: ["a.md"],
			wordsKind: "accepted-option",
			pick: "recommended",
		}),
		buildEntry("R3", {
			governs: ["a.md"],
			wordsKind: "accepted-option",
			pick: "deliberate",
		}),
		buildEntry("R4", { governs: ["a.md"], wordsKind: "accepted-option" }),
		buildEntry("R5", { governs: ["a.md"], wordsKind: "founder-prose" }),
	]);
	const touched = [{ path: "a.md", headings: null }];
	const others = (except: string) =>
		["R1", "R2", "R3", "R4", "R5"].filter((id) => id !== except).join(", ");
	const commit = (id: string, departure: string) =>
		nearVerdict(
			r,
			touched,
			`Edit\n\nRulings: ${others(id)}, ${id} ${departure}\n`,
		).refusals.join("\n");
	it("passes a commit departing from a recommended pick's means with a stated reason", () => {
		expect(
			commit(
				"R2",
				"departed from its means — modified: a cheaper check keeps the goal",
			),
		).toBe("");
	});

	it.each([
		[
			"a founder-words entry's means",
			"R1",
			"departed from its means — modified: cheaper",
			"R1 binds fully",
		],
		[
			"a founder-prose entry",
			"R5",
			"departed from its means — modified: cheaper",
			"R5 binds fully",
		],
		[
			"a deliberate pick's means",
			"R3",
			"departed from its means — modified: cheaper",
			"R3 binds fully",
		],
		[
			"an accepted option recorded with no pick",
			"R4",
			"departed from its means — modified: cheaper",
			"R4 binds fully",
		],
	])("refuses a departure from %s", (_name, id, departure, said) => {
		expect(commit(id, departure)).toContain(said);
	});

	it("labels an entry binding on its goal in what it prints", () => {
		const said = filingRead(r, "Paths: a.md\n").entries.map(describeEntry);
		expect(said.join("\n")).toContain("R2 (binding on its goal;");
		expect(said.join("\n")).toContain("R3 (binding;");
	});

	it.each([
		[
			"a pick on a founder-words entry",
			buildEntry("R1", { pick: "recommended" }),
		],
		[
			"an unknown pick",
			buildEntry("R1", { wordsKind: "accepted-option", pick: "yes" }),
		],
	])("refuses %s", (_name, row) => {
		expect(reg([row]).faults.join()).toContain(
			"pick is one of recommended, deliberate",
		);
	});
});

describe("an uncut register (#8367)", () => {
	const old = reg([
		...[1, 2].map((n) =>
			buildEntry(`R${n}`, { kind: "binding", wordsKind: "old-kind" }),
		),
		{ watermark: { issues: "complete", ledger: "complete" } },
		"{oops",
	]);
	const touch = [{ path: "notes.txt", headings: null }];

	it("folds every fault of an entry carrying removed fields into one line naming the upgrade step, keeping other faults", () => {
		const { refusals } = nearVerdict(old, touch, "Edit\n");
		expect(refusals).toEqual([
			expect.stringContaining("3 rows carry fields it no longer holds"),
			expect.stringContaining("register.jsonl:4 is not a JSON object"),
		]);
		expect(refusals[0]).toContain("rulingsCut");
		expect(refusals[0]).toContain("rulings-review.mts HEAD");
	});

	it("names a lone uncut entry in the singular", () => {
		const one = reg([buildEntry("R1", { kind: "binding" })]);
		expect(nearVerdict(one, touch, "Edit\n").refusals).toEqual([
			expect.stringContaining("1 row carries fields it no longer holds"),
		]);
	});

	it("folds them the same way in the filing read's advisories", () => {
		expect(filingRead(old, "Body.").advisories).toEqual([
			expect.stringContaining("3 rows carry fields it no longer holds"),
			expect.stringContaining("register.jsonl:4 is not a JSON object"),
		]);
	});
});

describe("the commit verdict", () => {
	const r = reg([
		buildEntry("R1", {
			governs: ["docs/practice/video.md"],
			statement: "Every move's video explains form aloud.",
		}),
		buildEntry("R3", { governs: ["plan/ramp.md"], supersedes: ["R2"] }),
	]);
	const touch = (p: string) => [{ path: p, headings: null }];

	it("refuses a governed commit with no trailer", () => {
		expect(
			nearVerdict(r, touch("docs/practice/video.md"), "Edit\n").refusals[0],
		).toContain("carries no `Rulings:` trailer naming R1");
	});

	it("names the successor of a superseded, deleted id the trailer still cites", () => {
		const next = reg([
			buildEntry("R2", { governs: ["g.md"], supersedes: ["R1"] }),
			COMPLETE,
		]);
		expect(
			nearVerdict(next, touch("g.md"), "Edit\n\nRulings: R1, R2\n").refusals,
		).toEqual([
			expect.stringContaining(
				"R1 was superseded and deleted: name its successor R2",
			),
		]);
	});

	it("names a delegated decision's id on the trailer as the ledger's, and any other unknown id as not in the register (#8360)", () => {
		expect(
			nearVerdict(
				r,
				touch("docs/practice/video.md"),
				"Edit\n\nRulings: R1, R1242-1, R9\n",
				new Set(["R1242-1"]),
			).refusals,
		).toEqual([
			expect.stringContaining(
				"R1242-1 is a delegated decision, held by .claude/rulings/delegated.jsonl",
			),
			"R9 is not in the register",
		]);
	});

	it("passes a governed commit naming each governing entry", () => {
		expect(
			nearVerdict(r, touch("docs/practice/video.md"), "Edit\n\nRulings: R1\n")
				.refusals,
		).toEqual([]);
	});

	it("names a governing entry the trailer leaves out", () => {
		expect(
			nearVerdict(
				r,
				touch("plan/ramp.md"),
				"Edit\n\nRulings: R1\n",
			).refusals.join(),
		).toContain("leaves out R3");
	});

	it("passes an ungoverned commit with no trailer", () => {
		expect(nearVerdict(r, touch("src/a.js"), "Edit\n").refusals).toEqual([]);
	});

	it("passes an ungoverned commit quoting a free-form Rulings: line", () => {
		expect(
			nearVerdict(
				r,
				touch("src/a.js"),
				"Edit\n\n**Rulings:** none — the register holds no entry yet\n",
			).refusals,
		).toEqual([]);
	});

	it("still refuses a superseded id on an ungoverned commit", () => {
		expect(
			nearVerdict(r, touch("src/a.js"), "Edit\n\nRulings: R2\n").refusals,
		).toEqual([
			expect.stringContaining(
				"R2 was superseded and deleted: name its successor R3",
			),
		]);
	});
});

describe("the commit verdict's split between naming and reading (#8553)", () => {
	const r = reg([
		buildEntry("R1", { governs: ["a.md"] }),
		buildEntry("R2", { governs: ["a.md"] }),
		buildEntry("R3", { governs: ["a.md"] }),
		buildEntry("R4", { governs: ["b.md"] }),
	]);
	const split = (message: string, near: string[], shown: string[] = []) => {
		const v = commitVerdict(r, {
			touched: [{ path: "a.md", headings: null }],
			nearIds: new Set(near),
			message,
			isShown: (e) => shown.includes(e.id),
		});
		return {
			refusals: v.refusals.length,
			toName: ids(v.toName),
			toRead: ids(v.toRead),
		};
	};

	it("owes a trailer only for the rulings near the change, and a read for the rest", () => {
		expect(split("Edit\n", ["R1", "R4"])).toEqual({
			refusals: 1,
			toName: ["R1"],
			toRead: ["R2", "R3"],
		});
	});

	it("counts a ruling the message names, or departs from, as read", () => {
		expect(split("Edit\n\nRulings: R1, R2\n", ["R1"])).toEqual({
			refusals: 0,
			toName: [],
			toRead: ["R3"],
		});
	});

	it("asks for no read of a shown ruling, and still owes a near one its name", () => {
		expect(split("Edit\n", ["R1"], ["R1", "R2", "R3"])).toEqual({
			refusals: 1,
			toName: ["R1"],
			toRead: [],
		});
	});
});

describe("the sections a change falls in", () => {
	const doc =
		"intro\n# Gate\nline a\n## Form video\nline b\nline c\n# Sources\nline d\n";
	it.each([
		[[1], []],
		[[3], ["Gate"]],
		[[5, 6], ["Form video"]],
		[[4], ["Form video"]],
		[[8, 99], ["Sources"]],
	])("maps lines %j to %j", (lines, want) => {
		expect(headingsAt(doc, lines)).toEqual(want);
	});

	it("reads no heading inside a fenced code block", () => {
		const fenced = "# Gate\n```sh\n# not a heading\n```\nline a\n";
		expect(headingsAt(fenced, [3, 5])).toEqual(["Gate"]);
	});
});
