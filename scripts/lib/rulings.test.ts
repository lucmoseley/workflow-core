// @vitest-environment node
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { mkScratchDir } from "./git-fixture.ts";
import {
	closeAdvice,
	commitVerdict,
	filingVerdict,
	headingsAt,
	isInert,
	loadRegister,
	OVERSIZE_TOKENS,
	type Register,
	renderInForce,
	reviewEntries,
	watermarkLine,
} from "./rulings.mts";
import {
	buildDelegated,
	buildEntry,
	buildRegister,
	type Row,
} from "./rulings-testkit.ts";

const KEYS = {
	"form-video": ["narrated", "silent clip", "voiceover"],
	dose: ["squeezes", "reps"],
};

const reg = (rows: readonly (Row | string)[], keys: object = KEYS): Register =>
	buildRegister(rows, keys);

const COMPLETE = { watermark: { issues: "complete", ledger: "complete" } };
const ids = (es: readonly { id: string }[]) => es.map((e) => e.id);

describe("loading the register", () => {
	it("reads a repo with no register as empty and inert", () => {
		const root = mkScratchDir("rulings-");
		const r = loadRegister(root);
		fs.rmSync(root, { recursive: true, force: true });
		expect(r.entries).toEqual([]);
		expect(isInert(r)).toBe(true);
	});

	it("reads the register and key list from their fixed paths", () => {
		const r = reg([buildEntry("R1", { keys: ["dose"] })]);
		expect(r.faults).toEqual([]);
		expect(ids(r.entries)).toEqual(["R1"]);
		expect(isInert(r)).toBe(false);
	});

	it.each([
		["an empty register", [], true],
		[
			"one holding only superseded entries",
			[
				buildEntry("R1", { status: "superseded", supersededBy: "R2" }),
				buildEntry("R2", { status: "reversed", supersededBy: "R1" }),
			],
			true,
		],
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
			"a binding delegated entry",
			buildEntry("R1", { kind: "delegated", wordsKind: undefined }),
			"a delegated entry is always class evidence",
		],
		[
			"a delegated entry with keys",
			buildDelegated("R1", { keys: ["dose"] }),
			"a delegated entry carries no keys",
		],
		[
			"a superseded entry naming no successor",
			buildEntry("R1", { status: "superseded" }),
			"a superseded entry names its successor in supersededBy",
		],
		[
			"a bad date",
			buildEntry("R1", { date: "1 Dec" }),
			"date must be YYYY-MM-DD",
		],
	])("refuses an entry with %s", (_name, row, fault) => {
		const r = reg([row]);
		expect(r.entries).toEqual([]);
		expect(r.faults.join("\n")).toContain(fault);
	});

	it("names a successor the register does not hold", () => {
		const r = reg([
			buildEntry("R1", { status: "superseded", supersededBy: "R9" }),
		]);
		expect(r.faults).toEqual(["R1's successor R9 is not in the register"]);
	});
});

describe("the back-fill watermark", () => {
	it.each([
		[[], "closed issues not swept; the delegated-decision ledger not swept"],
		[
			[{ watermark: { issues: "2026-10-01", ledger: "complete" } }],
			"closed issues swept back to 2026-10-01; the delegated-decision ledger complete",
		],
	])("reports an incomplete back-fill: %j", (rows, said) => {
		const r = reg([buildEntry("R1"), ...rows]);
		expect(watermarkLine(r)).toContain(said);
	});

	it("says nothing once back-fill is complete", () => {
		const r = reg([buildEntry("R1"), COMPLETE]);
		expect(watermarkLine(r)).toBeNull();
	});

	it("names the unswept range of closed issues to search", () => {
		const r = reg([{ watermark: { issues: "2026-10-01", ledger: null } }]);
		expect(renderInForce(r).text).toContain("closed before 2026-10-01");
	});
});

describe("the four-layer matcher", () => {
	const r = reg([
		buildEntry("R1", {
			keys: ["form-video"],
			governs: ["docs/practice/video.md#Form video"],
		}),
		buildEntry("R2", { status: "superseded", supersededBy: "R3" }),
		buildEntry("R3", { keys: ["dose"] }),
		buildDelegated("R4", { governs: ["plan/ramp.md"] }),
		buildEntry("R5", { governs: ["guides/page.html"] }),
	]);

	it.each([
		["a cited in-force id", "Rulings: R1", [], [], []],
		["a cited superseded id", "Rulings: R2", [], ["R2>R3"], []],
		["a cited unknown id", "Rulings: R9", [], [], ["R9"]],
		[
			"a whole file whose heading is governed",
			"Paths: docs/practice/video.md",
			["R1"],
			[],
			[],
		],
		[
			"the governed heading",
			"Paths: docs/practice/video.md#Form  video",
			["R1"],
			[],
			[],
		],
		[
			"another heading in the same file",
			"Paths: docs/practice/video.md#Sources",
			[],
			[],
			[],
		],
		["a governed file", "Paths: plan/ramp.md", ["R4"], [], []],
		["a file beside a governed one", "Paths: plan/routine.md", [], [], []],
		[
			"a heading in a governed non-markdown file",
			"Paths: guides/page.html#Side plank",
			["R5"],
			[],
			[],
		],
		["a declared key", "Keys: dose", ["R3"], [], []],
	])("matches %s", (_name, body, ...want) => {
		const [required, stale, unknown] = want;
		const m = filingVerdict(r, body).match;
		expect(ids(m?.required ?? [])).toEqual(required);
		expect(m?.stale.map((s) => `${s.id}>${s.successor?.id}`)).toEqual(stale);
		expect(m?.unknown).toEqual(unknown);
	});

	it("advises on a synonym hit with no declared key", () => {
		const m = filingVerdict(r, "Pick a Silent clip for the stretch.").match;
		expect(m?.required).toEqual([]);
		expect(m?.advisories.map((a) => [a.key, a.hits, ids(a.entries)])).toEqual([
			["form-video", ["silent clip"], ["R1"]],
		]);
	});

	it("gives no advisory on a key the artefact declares", () => {
		const m = filingVerdict(r, "Keys: form-video\na narrated video").match;
		expect(m?.advisories).toEqual([]);
		expect(ids(m?.required ?? [])).toEqual(["R1"]);
	});

	it("carries the watermark while back-fill is incomplete", () => {
		expect(filingVerdict(r, "Keys: dose").match?.watermark).toContain(
			"Back-fill incomplete",
		);
	});
});

describe("the Rulings: grammar", () => {
	const r = reg([
		...["R1", "R2", "R3", "R4", "R12"].map((id) =>
			buildEntry(id, { class: "evidence" }),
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
			"Rulings: R1, R2 departed — superseded: newer study, R3 departed -- modified: kept the goal, R4 departed – distinguished: a different page",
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
			expect(filingVerdict(r, text).refusals).toEqual([]);
			const read = reviewEntries(r, [], text);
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
			"Rulings: R2 departed — ignored: why",
			"is not one of superseded",
		],
		[
			"none beside an id",
			"Rulings: R1\nRulings: none — keys checked: dose",
			"names no entry",
		],
		["no line", "Body.", "carries no `Rulings:` line"],
	])("rejects %s", (_name, text, error) => {
		expect(filingVerdict(r, text).refusals.join("\n")).toContain(error);
	});

	it("reads the Keys: and Paths: lines", () => {
		const withPaths = reg([
			buildEntry("R3", { keys: ["dose"] }),
			buildDelegated("R4", { governs: ["plan/ramp.md"] }),
			buildEntry("R6", { governs: ["docs/x.md#Gate"] }),
			buildEntry("R7", { governs: ["docs/x.md#Other"] }),
		]);
		const m = filingVerdict(
			withPaths,
			"Keys: dose\n**Paths:** `plan/ramp.md`, docs/x.md#Gate\n",
		).match;
		expect(ids(m?.required ?? [])).toEqual(["R3", "R4", "R6"]);
	});
});

describe("the filing verdict", () => {
	const r = reg([
		buildEntry("R1", { keys: ["form-video"] }),
		buildEntry("R2", { status: "superseded", supersededBy: "R3" }),
		buildEntry("R3", { class: "evidence", keys: ["dose"] }),
	]);

	it.each([
		["no line", "Keys: dose\n", "carries no `Rulings:` line"],
		[
			"an omitted entry",
			"Keys: dose, form-video\nRulings: R3\n",
			"leaves out R1",
		],
		[
			"a superseded id",
			"Rulings: R2\n",
			"R2 is superseded; cite its successor R3",
		],
		[
			"a binding departure",
			"Keys: form-video\nRulings: R1 departed — modified: shorter clip\n",
			"R1 binds fully, means included, so it cannot be departed from",
		],
		[
			"none on a matched key",
			"Keys: dose\nRulings: none — keys checked: dose\n",
			"leaves out R3",
		],
		[
			"none on an unlisted key",
			"Rulings: none — keys checked: colour\n",
			"key colour is not in",
		],
		[
			"a declared key not in the list",
			"Keys: form-vid\nRulings: none — keys checked: dose\n",
			"key form-vid on the Keys: line is not in .claude/rulings/keys.json",
		],
	])("refuses %s", (_name, body, said) => {
		expect(filingVerdict(r, body).refusals.join("\n")).toContain(said);
	});

	it.each([
		["the matched ids", "Keys: dose, form-video\nRulings: R1, R3\n"],
		[
			"an evidence departure",
			"Keys: dose\nRulings: R3 departed — superseded: a newer protocol\n",
		],
		["none with keys", "Rulings: none — keys checked: dose, form-video\n"],
	])("passes %s", (_name, body) => {
		expect(filingVerdict(r, body).refusals).toEqual([]);
	});

	it.each([
		[
			"a Keys: line inside a fenced block",
			"```yaml\nKeys: [dose]\n```\nRulings: none — keys checked: dose\n",
		],
		[
			"a lower-case keys: line",
			"keys: [dose]\nRulings: none — keys checked: dose\n",
		],
	])("reads no declared key from %s", (_name, body) => {
		expect(filingVerdict(r, body).refusals).toEqual([]);
	});

	it("advises, never refuses, on a synonym-only hit", () => {
		const v = filingVerdict(
			r,
			"Count the squeezes.\nRulings: none — keys checked: form-video\n",
		);
		expect(v.refusals).toEqual([]);
		expect(v.advisories.join("\n")).toContain(
			'"squeezes" but declares no key dose',
		);
	});

	it("gives no advisory on a key a none line lists as checked", () => {
		const v = filingVerdict(
			r,
			"Count the squeezes in a silent clip.\nRulings: none — keys checked: dose, form-video\n",
		);
		expect(v.refusals).toEqual([]);
		expect(v.advisories).toEqual([]);
	});

	it("names an advisory's entries by id alone", () => {
		const [advice] = filingVerdict(
			r,
			"Count the squeezes.\nRulings: none — keys checked: form-video\n",
		).advisories;
		expect(advice).toMatch(/declare it and name R3\b/);
		expect(advice).not.toContain("statement of R3");
	});

	it("names at most ten ids on one advisory, counting the rest", () => {
		const many = Array.from({ length: 12 }, (_, i) =>
			buildEntry(`R${i + 1}`, { keys: ["dose"] }),
		);
		const [advice] = filingVerdict(
			reg(many),
			"Count the squeezes.\nRulings: none — keys checked: form-video\n",
		).advisories;
		expect(advice).not.toContain("R11");
		expect(advice).toContain(
			"R10 and 2 more under key dose in .claude/rulings/register.jsonl",
		);
	});

	it("passes anything on an inert register", () => {
		expect(filingVerdict(reg([]), "No line at all.")).toEqual({
			refusals: [],
			advisories: [],
			match: null,
		});
	});

	it("refuses every filing while the register is malformed", () => {
		expect(
			filingVerdict(reg(["{oops"], {}), "Rulings: none — keys checked: x")
				.refusals[0],
		).toContain("the register is malformed");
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
		commitVerdict(
			r,
			touched,
			`Edit\n\nRulings: ${others(id)}, ${id} ${departure}\n`,
		).refusals.join("\n");
	const filing = (id: string, departure: string) =>
		filingVerdict(
			r,
			`Paths: a.md\nRulings: ${others(id)}, ${id} ${departure}\n`,
		).refusals.join("\n");

	it.each([
		["commit", commit],
		["filing", filing],
	] as const)(
		"passes a %s departing from a recommended pick's means with a stated reason",
		(_name, verdict) => {
			expect(
				verdict(
					"R2",
					"departed from its means — modified: a cheaper check keeps the goal",
				),
			).toBe("");
		},
	);

	it.each([
		[
			"a recommended pick's goal",
			"R2",
			"departed — superseded: the goal no longer fits",
			"R2 binds on the goal, limit or preference it settles",
		],
		[
			"a founder-words entry's means",
			"R1",
			"departed from its means — modified: cheaper",
			"R1 binds fully",
		],
		[
			"a founder-prose entry",
			"R5",
			"departed — modified: cheaper",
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
		expect(filing(id, departure)).toContain(said);
	});

	it("labels an entry binding on its goal in what it prints", () => {
		expect(renderInForce(r).text).toContain("R2 (binding on its goal)");
		expect(renderInForce(r).text).toContain("R3 (binding)");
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

describe("the commit verdict", () => {
	const r = reg([
		buildEntry("R1", {
			governs: ["docs/practice/video.md"],
			statement: "Every move's video explains form aloud.",
		}),
		buildDelegated("R2", {
			governs: ["plan/ramp.md"],
			status: "superseded",
			supersededBy: "R3",
		}),
		buildDelegated("R3", { governs: ["plan/ramp.md"] }),
	]);
	const touch = (p: string) => [{ path: p, headings: null }];

	it("refuses a governed commit with no trailer", () => {
		expect(
			commitVerdict(r, touch("docs/practice/video.md"), "Edit\n").refusals[0],
		).toContain("carries no `Rulings:` trailer naming R1");
	});

	it("passes a governed commit naming each governing entry", () => {
		expect(
			commitVerdict(r, touch("docs/practice/video.md"), "Edit\n\nRulings: R1\n")
				.refusals,
		).toEqual([]);
	});

	it("names a delegated entry as governing", () => {
		expect(
			commitVerdict(
				r,
				touch("plan/ramp.md"),
				"Edit\n\nRulings: R1\n",
			).refusals.join(),
		).toContain("leaves out R3");
	});

	it("refuses a superseded id, naming its successor", () => {
		expect(
			commitVerdict(
				r,
				touch("plan/ramp.md"),
				"Edit\n\nRulings: R2, R3\n",
			).refusals.join(),
		).toContain("R2 is superseded; cite its successor R3");
	});

	it("passes an ungoverned commit with no trailer", () => {
		expect(commitVerdict(r, touch("src/a.js"), "Edit\n").refusals).toEqual([]);
	});

	it("passes an ungoverned commit quoting a free-form Rulings: line", () => {
		expect(
			commitVerdict(
				r,
				touch("src/a.js"),
				"Edit\n\n**Rulings:** none — the register holds no entry yet\n",
			).refusals,
		).toEqual([]);
	});

	it("still refuses a superseded id on an ungoverned commit", () => {
		expect(
			commitVerdict(r, touch("src/a.js"), "Edit\n\nRulings: R2\n").refusals,
		).toEqual([
			expect.stringContaining("R2 is superseded; cite its successor R3"),
		]);
	});
});

describe("the close advisory", () => {
	const r = reg([
		buildEntry("R1", {
			keys: ["form-video"],
			statement: "Every move's video explains form aloud.",
		}),
		buildEntry("R2", { governs: ["guides/page.html"] }),
	]);

	it("lists the entries on the ticket's keys and paths", () => {
		const text = closeAdvice(
			r,
			"Keys: form-video\nPaths: guides/page.html\n",
			"Pick: a clip (no voice).",
		);
		expect(text).toContain("R1 (binding; keys: form-video)");
		expect(text).toContain("R2 (binding; governs: guides/page.html)");
	});

	it("says nothing where no entry matches", () => {
		expect(closeAdvice(r, "Body.", "Done.")).toBeNull();
	});

	it("says nothing on an inert register", () => {
		expect(closeAdvice(reg([]), "Keys: form-video", "Done.")).toBeNull();
	});
});

describe("the whole in-force render", () => {
	it("prints every in-force ruling compactly with the watermark and unswept search, delegated entries left out", () => {
		const r = reg([
			buildEntry("R1", { keys: ["form-video"], governs: ["a.md"] }),
			buildEntry("R2", { status: "superseded", supersededBy: "R1" }),
			buildDelegated("R3", { governs: ["a.md"] }),
			buildEntry("R4", { wordsKind: "founder-prose" }),
		]);
		const out = renderInForce(r);
		expect(out.count).toBe(2);
		expect(out.text).toContain('  R1 (binding) — "statement of R1"\n');
		expect(out.text).toContain('  R4 (binding) — "statement of R4"\n');
		expect(out.text).not.toContain("form-video");
		expect(out.text).not.toContain("acme/widgets#1");
		expect(out.text).not.toContain("R2");
		expect(out.text).not.toContain("R3");
		expect(out.text).toContain("Back-fill incomplete");
		expect(out.text).toContain("Search every closed issue on this subject");
		expect(out.oversize).toBe(false);
	});

	it("leaves the watermark and search out once the back-fill is complete", () => {
		const out = renderInForce(reg([buildEntry("R1"), COMPLETE]));
		expect(out.text).not.toContain("Back-fill incomplete");
		expect(out.text).not.toContain("Search");
	});

	it("counts entries alone as no reason to warn", () => {
		const rows = Array.from({ length: 1000 }, (_, i) =>
			buildEntry(`R${i + 1}`, { statement: "x" }),
		);
		expect(renderInForce(reg([...rows, COMPLETE])).oversize).toBe(false);
	});

	it("warns past OVERSIZE_TOKENS of the compact set", () => {
		const rows = Array.from({ length: 900 }, (_, i) =>
			buildEntry(`R${i + 1}`, { statement: "y".repeat(700) }),
		);
		const out = renderInForce(reg([...rows, COMPLETE]));
		expect(out.count).toBe(900);
		expect(out.tokens).toBeGreaterThan(OVERSIZE_TOKENS);
		expect(out.oversize).toBe(true);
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
});
