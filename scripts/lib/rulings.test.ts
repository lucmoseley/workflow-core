// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mkScratchDir } from "./git-fixture.ts";
import {
	closeAdvice,
	commitVerdict,
	filingVerdict,
	headingsAt,
	isInert,
	KEYS_REL,
	loadRegister,
	match,
	parseRegister,
	parseRulings,
	REGISTER_REL,
	readArtefact,
	renderInForce,
	unsweptSearch,
	watermarkLine,
} from "./rulings.js";

const KEYS = {
	"form-video": ["narrated", "silent clip", "voiceover"],
	dose: ["squeezes", "reps"],
};

type Row = Record<string, unknown>;

const buildEntry = (id: string, over: Row = {}): Row => ({
	id,
	kind: "ruling",
	class: "binding",
	statement: `statement of ${id}`,
	wordsKind: "founder-words",
	confirmed: true,
	source: "acme/widgets#1 Q1 (A)",
	date: "2026-12-01",
	governs: [],
	keys: [],
	status: "in-force",
	...over,
});

const reg = (rows: Row[], keys: object = KEYS) =>
	parseRegister(
		rows.map((r) => JSON.stringify(r)).join("\n"),
		JSON.stringify(keys),
	);

const COMPLETE = { watermark: { issues: "complete", ledger: "complete" } };

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0))
		fs.rmSync(d, { recursive: true, force: true });
});

describe("loading the register", () => {
	it("reads a repo with no register as empty and inert", () => {
		const root = mkScratchDir("rulings-");
		dirs.push(root);
		const r = loadRegister(root);
		expect(r.entries).toEqual([]);
		expect(isInert(r)).toBe(true);
	});

	it("reads the register and key list from their fixed paths", () => {
		const root = mkScratchDir("rulings-");
		dirs.push(root);
		fs.mkdirSync(path.join(root, path.dirname(REGISTER_REL)), {
			recursive: true,
		});
		fs.writeFileSync(
			path.join(root, REGISTER_REL),
			`${JSON.stringify(buildEntry("R1", { keys: ["dose"] }))}\n`,
		);
		fs.writeFileSync(path.join(root, KEYS_REL), JSON.stringify(KEYS));
		const r = loadRegister(root);
		expect(r.faults).toEqual([]);
		expect(r.entries.map((e) => e.id)).toEqual(["R1"]);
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
		[
			"one holding only a pending entry",
			[buildEntry("R1", { status: "pending" })],
			true,
		],
		["one in-force entry", [buildEntry("R1")], false],
		["a malformed line beside nothing in force", ["{not json"], false],
	])("is inert on %s: %s", (_name, rows, inert) => {
		const text = rows
			.map((r) => (typeof r === "string" ? r : JSON.stringify(r)))
			.join("\n");
		expect(isInert(parseRegister(text, JSON.stringify(KEYS)))).toBe(inert);
	});

	it.each([
		["a bad id", buildEntry("12"), "id must be R<n>"],
		[
			"a missing statement",
			buildEntry("R1", { statement: "" }),
			"statement must be non-empty text",
		],
		[
			"an unknown key",
			buildEntry("R1", { keys: ["colour"] }),
			`key colour is not in ${KEYS_REL}`,
		],
		[
			"a binding delegated entry",
			buildEntry("R1", { kind: "delegated", wordsKind: undefined }),
			"a delegated entry is always class evidence",
		],
		[
			"a delegated entry with keys",
			buildEntry("R1", {
				kind: "delegated",
				class: "evidence",
				wordsKind: undefined,
				keys: ["dose"],
			}),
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
		expect(unsweptSearch(r)).toBeNull();
	});

	it("names the unswept range of closed issues to search", () => {
		const r = reg([{ watermark: { issues: "2026-10-01", ledger: null } }]);
		expect(unsweptSearch(r)).toContain("closed before 2026-10-01");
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
		buildEntry("R4", {
			kind: "delegated",
			class: "evidence",
			wordsKind: undefined,
			governs: ["plan/"],
		}),
		buildEntry("R5", { governs: ["guides/page.html"] }),
	]);
	const ids = (es: { id: string }[]) => es.map((e) => e.id);
	const buildArt = (over: object) => ({
		cited: [],
		touches: [],
		keys: [],
		body: "",
		...over,
	});

	it.each([
		["a cited in-force id", buildArt({ cited: ["R1"] }), [], [], []],
		["a cited superseded id", buildArt({ cited: ["R2"] }), [], ["R2>R3"], []],
		["a cited unknown id", buildArt({ cited: ["R9"] }), [], [], ["R9"]],
		[
			"a whole file whose heading is governed",
			buildArt({
				touches: [{ path: "docs/practice/video.md", headings: null }],
			}),
			["R1"],
			[],
			[],
		],
		[
			"the governed heading",
			buildArt({
				touches: [
					{ path: "docs/practice/video.md", headings: ["Form  video"] },
				],
			}),
			["R1"],
			[],
			[],
		],
		[
			"another heading in the same file",
			buildArt({
				touches: [{ path: "docs/practice/video.md", headings: ["Sources"] }],
			}),
			[],
			[],
			[],
		],
		[
			"a file under a governed folder",
			buildArt({ touches: [{ path: "plan/ramp.md", headings: null }] }),
			["R4"],
			[],
			[],
		],
		[
			"a heading in a governed non-markdown file",
			buildArt({
				touches: [{ path: "guides/page.html", headings: ["Side plank"] }],
			}),
			["R5"],
			[],
			[],
		],
		["a declared key", buildArt({ keys: ["dose"] }), ["R3"], [], []],
	])("matches %s", (_name, a, ...want) => {
		const [required, stale, unknown] = want;
		const m = match(r, a);
		expect(ids(m.required)).toEqual(required);
		expect(m.stale.map((s) => `${s.id}>${s.successor?.id}`)).toEqual(stale);
		expect(m.unknown).toEqual(unknown);
	});

	it("advises on a synonym hit with no declared key", () => {
		const m = match(
			r,
			buildArt({ body: "Pick a Silent clip for the stretch." }),
		);
		expect(m.required).toEqual([]);
		expect(m.advisories.map((a) => [a.key, a.hits, ids(a.entries)])).toEqual([
			["form-video", ["silent clip"], ["R1"]],
		]);
	});

	it("gives no advisory on a key the artefact declares", () => {
		const m = match(
			r,
			buildArt({ keys: ["form-video"], body: "a narrated video" }),
		);
		expect(m.advisories).toEqual([]);
		expect(ids(m.required)).toEqual(["R1"]);
	});
});

describe("the Rulings: grammar", () => {
	it.each([
		[
			"honoured ids",
			"Rulings: R1, R12 (form video aloud)",
			{ honoured: ["R1", "R12"] },
		],
		[
			"each departure effect",
			"Rulings: R1, R2 departed — superseded: newer study, R3 departed -- modified: kept the goal, R4 departed – distinguished: a different page",
			{
				honoured: ["R1"],
				departed: ["R2:superseded", "R3:modified", "R4:distinguished"],
			},
		],
		[
			"none with keys",
			"**Rulings:** none — keys checked: dose, form-video",
			{ none: ["dose", "form-video"] },
		],
		[
			"two lines read together",
			"Rulings: R1\nRulings: R2",
			{ honoured: ["R1", "R2"] },
		],
	] as [
		string,
		string,
		{ honoured?: string[]; departed?: string[]; none?: string[] },
	][])("parses %s", (_name, text, want) => {
		const line = parseRulings(text);
		expect(line?.errors).toEqual([]);
		expect(line?.honoured.map((h) => h.id)).toEqual(want.honoured ?? []);
		expect(line?.departed.map((d) => `${d.id}:${d.effect}`)).toEqual(
			want.departed ?? [],
		);
		expect(line?.none).toEqual(want.none ?? null);
	});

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
	])("rejects %s", (_name, text, error) => {
		expect(parseRulings(text)?.errors.join("\n")).toContain(error);
	});

	it("reads no line as null", () => {
		expect(parseRulings("Body.")).toBeNull();
	});

	it("reads the Keys: and Paths: lines", () => {
		const { artefact } = readArtefact(
			"Keys: dose, form-video\n**Paths:** `plan/ramp.md`, docs/x.md#Gate\n",
		);
		expect(artefact.keys).toEqual(["dose", "form-video"]);
		expect(artefact.touches).toEqual([
			{ path: "plan/ramp.md", headings: null },
			{ path: "docs/x.md", headings: ["Gate"] },
		]);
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
			"R1 is binding, so it cannot be departed from",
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

	it("passes anything on an inert register", () => {
		expect(filingVerdict(reg([]), "No line at all.")).toEqual({
			refusals: [],
			advisories: [],
			match: null,
		});
	});

	it("refuses every filing while the register is malformed", () => {
		const bad = parseRegister("{oops", "{}");
		expect(
			filingVerdict(bad, "Rulings: none — keys checked: x").refusals[0],
		).toContain("the register is malformed");
	});
});

describe("the commit verdict", () => {
	const r = reg([
		buildEntry("R1", {
			governs: ["docs/practice/video.md"],
			statement: "Every move's video explains form aloud.",
		}),
		buildEntry("R2", {
			kind: "delegated",
			class: "evidence",
			wordsKind: undefined,
			governs: ["plan/ramp.md"],
			status: "superseded",
			supersededBy: "R3",
		}),
		buildEntry("R3", {
			kind: "delegated",
			class: "evidence",
			wordsKind: undefined,
			governs: ["plan/ramp.md"],
		}),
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
	it("prints every in-force ruling with the watermark, delegated entries left out", () => {
		const r = reg([
			buildEntry("R1"),
			buildEntry("R2", { status: "superseded", supersededBy: "R1" }),
			buildEntry("R3", {
				kind: "delegated",
				class: "evidence",
				wordsKind: undefined,
				governs: ["a.md"],
			}),
			buildEntry("R4", { confirmed: false, wordsKind: "founder-prose" }),
		]);
		const out = renderInForce(r);
		expect(out.count).toBe(2);
		expect(out.text).toContain("R1 (binding)");
		expect(out.text).toContain(
			'R4 (binding) — "statement of R4" — acme/widgets#1 Q1 (A) [unconfirmed]',
		);
		expect(out.text).not.toContain("R2");
		expect(out.text).not.toContain("R3");
		expect(out.text).toContain("Back-fill incomplete");
		expect(out.oversize).toBe(false);
	});

	it("warns past 600 entries", () => {
		const rows = Array.from({ length: 601 }, (_, i) =>
			buildEntry(`R${i + 1}`, { statement: "x" }),
		);
		expect(renderInForce(reg([...rows, COMPLETE])).oversize).toBe(true);
	});

	it("warns past about 50k tokens", () => {
		const rows = Array.from({ length: 300 }, (_, i) =>
			buildEntry(`R${i + 1}`, { statement: "y".repeat(700) }),
		);
		const out = renderInForce(reg([...rows, COMPLETE]));
		expect(out.count).toBe(300);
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
