// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { commitVerdict, headingsAt, loadRegister } from "./rulings.mts";
import { checkRulingsFiling } from "./rulings-filing.mts";

// #7507 #7511
const REGISTER = loadRegister(
	path.join(__dirname, "..", "fixtures", "rulings-replay"),
);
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
const GUIDE = "guides/morning-routine-and-step-1.html";

const shown = (body: string) =>
	checkRulingsFiling({ body }, { readRulings: () => REGISTER }).said;

const commitTo = (paths: string[], message: string, noteLines?: number[]) =>
	commitVerdict(
		REGISTER,
		paths.map((p) => ({
			path: p,
			headings:
				p === "docs/practice/learning-curation.md" && noteLines
					? headingsAt(NOTE, noteLines)
					: null,
		})),
		message,
	);

describe("the seven-case replay (#7736)", () => {
	it("loads a clean fixture register", () => {
		expect(REGISTER.faults).toEqual([]);
		expect(REGISTER.entries.map((e) => e.id)).toEqual(["R1", "R2", "R3", "R4"]);
	});

	it("case 1: map health-and-fitness#465 drops 'explains aloud' — the keyed filing read shows R1", () => {
		expect(
			shown(
				`## Destination\n\nEvery move links a form video that shows Luc's own prescribed form.\n\nPaths: ${GUIDE}\n`,
			),
		).toContain("R1 (binding;");
	});

	it("case 2: the #467 bracket rule written into the practice note (d3e2f52) — the commit row refuses it", () => {
		const v = commitTo(
			["docs/practice/learning-curation.md"],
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

	it("case 4: commit 1a3b9c7 rewrites 'a silent clip fails' — the commit row refuses it", () => {
		const v = commitTo(
			["docs/practice/learning-curation.md"],
			"Every move now needs a video (#507)\n",
			[9],
		);
		expect(v.refusals.join("\n")).toContain("naming R1");
	});

	it("case 5: ticket #575 and commit 9d4996c halve the pelvic-floor dose — filing shows R3 and the commit row refuses", () => {
		expect(
			shown(
				"Add a protocol row: 3 maximal squeezes lying, 3 sitting, 3 standing, once a day.\n\nPaths: plan/routine.md\n",
			),
		).toContain("R3 (");
		expect(
			commitTo(
				["plan/ramp.md"],
				"Dorey's protocol once a day is 9 squeezes\n",
			).refusals.join("\n"),
		).toContain("naming R3");
	});

	it("case 6: brief #377 and commit 47a2ac6 drop 'no arch' from the guide — filing shows R2 and the commit row refuses", () => {
		expect(
			shown(
				`Rebuild the side-plank card as #371 drafts it.\n\nPaths: ${GUIDE}\n`,
			),
		).toContain("R2 (");
		const v = commitTo(
			[GUIDE],
			"Rebuild the guide cards (#377)\n\nRulings: R1, R4\n",
		);
		expect(v.refusals.join("\n")).toContain("it leaves out R2");
	});

	it("case 7: spec #445 and commit c2ee539 drop the back-to-top link — filing shows R4 and the commit row refuses", () => {
		expect(
			shown(
				`## Solution\n\nRebuild the page as a list-and-detail view.\n\nPaths: ${GUIDE}\n`,
			),
		).toContain("R4 (");
		const v = commitTo([GUIDE], "Rebuild the page (#446)\n\nRulings: R1, R2\n");
		expect(v.refusals.join("\n")).toContain("it leaves out R4");
	});
});
