// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { anchorVerdict } from "./ruling-anchors.mts";
import { commitVerdict, headingsAt, loadRegister } from "./rulings.mts";
import { checkRulingsFiling } from "./rulings-filing.mts";
import { DELEGATED_REL } from "./rulings-paths.mts";

// #7507 #7511
const FIXTURE = path.join(__dirname, "..", "fixtures", "rulings-replay");
const REGISTER = loadRegister(FIXTURE);
const NOTE = fs.readFileSync(
	path.join(
		__dirname,
		"..",
		"fixtures",
		"rulings-replay",
		"learning-curation.md",
	),
	"utf8",
);
const RAMP = fs.readFileSync(
	path.join(__dirname, "..", "fixtures", "rulings-replay", "plan", "ramp.md"),
	"utf8",
);
const GUIDE_HTML = fs.readFileSync(
	path.join(
		__dirname,
		"..",
		"fixtures",
		"rulings-replay",
		"guides",
		"morning-routine-and-step-1.html",
	),
	"utf8",
);
const GUIDE = "guides/morning-routine-and-step-1.html";
const NOTE_PATH = "docs/practice/learning-curation.md";

const DELEGATED = ["R3", "R4"]
	.map(
		(id) =>
			`${JSON.stringify({ id, issue: 1, comment: "https://example.test/1#issuecomment-1", governs: [] })}\n`,
	)
	.join("");

const lineHolding = (text: string, part: string) => {
	const line = text.split("\n").find((l) => l.includes(part));
	if (!line) throw new Error(`no fixture line holds ${part}`);
	return line;
};
const anchored = (line: string, id: string) => `${line} <!-- ruling:${id} -->`;

const shown = (body: string) =>
	checkRulingsFiling({ body }, { readRulings: () => REGISTER }).said;

const commitTo = (paths: string[], message: string, noteLines?: number[]) =>
	commitVerdict(REGISTER, {
		touched: paths.map((p) => ({
			path: p,
			headings:
				p === NOTE_PATH && noteLines ? headingsAt(NOTE, noteLines) : null,
		})),
		nearIds: new Set(["R1", "R2"]),
		message,
		isShown: () => false,
	});

const staged = (file: string, removed: string, added: string | null) =>
	anchorVerdict({
		diff: [
			`diff --git a/${file} b/${file}`,
			`--- a/${file}`,
			`+++ b/${file}`,
			"@@ -1 +1 @@",
			`-${removed}`,
			...(added === null ? [] : [`+${added}`]),
			"",
		].join("\n"),
		message: "Rework the page\n",
		head: REGISTER,
		staged: REGISTER,
		override: new Set(),
		read: (_side, rel) => (rel === DELEGATED_REL ? DELEGATED : ""),
	}).refusals.join("\n");

describe("the seven-case replay (#7736) on the cut register", () => {
	it("loads a clean fixture register holding only the founder's two rulings", () => {
		expect(REGISTER.faults).toEqual([]);
		expect(REGISTER.entries.map((e) => e.id)).toEqual(["R1", "R2"]);
	});

	it("case 1: map health-and-fitness#465 drops 'explains aloud' — the keyed filing read shows R1", () => {
		expect(
			shown(
				`## Destination\n\nEvery move links a form video that shows Luc's own prescribed form.\n\nPaths: ${GUIDE}\n`,
			),
		).toContain("R1 (binding;");
	});

	it("case 2: the #467 bracket rule written into the practice note (d3e2f52) — the governed-path commit row refuses it", () => {
		const v = commitTo(
			[NOTE_PATH],
			"Bracket the demonstration in each clip (#474)\n",
			[10],
		);
		expect(v.refusals.join("\n")).toContain("no `Rulings:` trailer naming R1");
	});

	it("case 3: map #504 and child #505 pick a silent clip — the keyed filing read shows R1 to both", () => {
		expect(
			shown(
				`## Destination\n\nEvery move links a public form video from a credible source.\n\nKeys: form-video\nPaths: ${GUIDE}\n`,
			),
		).toContain("R1 (binding; keys: form-video");
		expect(
			shown(
				"## Question\n\nWhich single video and clip best shows it?\n\nKeys: form-video\n",
			),
		).toContain("R1 (binding; keys: form-video");
	});

	it("case 4: commit 1a3b9c7 rewrites 'a silent clip fails' — the commit row and the anchor check refuse it", () => {
		const v = commitTo(
			[NOTE_PATH],
			"Every move now needs a video (#507)\n",
			[9],
		);
		expect(v.refusals.join("\n")).toContain("naming R1");
		const line = lineHolding(NOTE, "silent or text-only clip fails");
		expect(
			staged(
				NOTE_PATH,
				anchored(line, "R1"),
				"Every move needs a video; any clip will do.",
			),
		).toContain("governed by R1");
	});

	it("case 5: ticket #575 and commit 9d4996c halve the pelvic-floor dose — the anchor check refuses the changed dose", () => {
		const line = lineHolding(RAMP, "18 squeezes");
		expect(
			staged(
				"plan/ramp.md",
				anchored(line, "R3"),
				anchored(line.replace("18 squeezes", "9 squeezes"), "R3"),
			),
		).toContain("governed by R3");
	});

	it("case 6: brief #377 and commit 47a2ac6 drop 'no arch' from the guide — filing shows R2, and the commit row and the anchor check refuse it", () => {
		expect(
			shown(
				`Rebuild the side-plank card as #371 drafts it.\n\nPaths: ${GUIDE}\n`,
			),
		).toContain("R2 (");
		const v = commitTo(
			[GUIDE],
			"Rebuild the guide cards (#377)\n\nRulings: R1\n",
		);
		expect(v.refusals.join("\n")).toContain("it leaves out R2");
		const line = lineHolding(GUIDE_HTML, "no arch");
		expect(staged(GUIDE, anchored(line, "R2"), null)).toContain(
			"governed by R2",
		);
	});

	it("case 7: spec #445 and commit c2ee539 drop the back-to-top link — the anchor check refuses the dropped link", () => {
		const line = lineHolding(GUIDE_HTML, "Back to top");
		expect(staged(GUIDE, anchored(line, "R4"), null)).toContain(
			"governed by R4",
		);
	});

	it("the form-video overwrite behind #8128 — the anchor check refuses the deleted line", () => {
		const line = lineHolding(GUIDE_HTML, "explains the hip line aloud");
		expect(staged(GUIDE, anchored(line, "R1"), null)).toContain(
			"governed by R1",
		);
	});
});
