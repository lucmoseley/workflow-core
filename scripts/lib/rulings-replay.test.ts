// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	closeAdvice,
	commitVerdict,
	headingsAt,
	parseRegister,
} from "./rulings.js";
import { checkRulingsFiling } from "./rulings-filing.js";

// #7507 #7511
const FIXTURE = path.join(__dirname, "..", "fixtures", "rulings-replay");
const REGISTER = parseRegister(
	fs.readFileSync(
		path.join(__dirname, "..", "fixtures", "rulings-replay", "register.jsonl"),
		"utf8",
	),
	fs.readFileSync(
		path.join(__dirname, "..", "fixtures", "rulings-replay", "keys.json"),
		"utf8",
	),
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

const PORTS = {
	readRulings: () => REGISTER,
	fileRuleReview: () => ({ why: "not under replay" }),
};

const file = (labels: string[], body: string, readDigest?: string) =>
	checkRulingsFiling({ labels, body, readDigest }, PORTS);

const fileMap = (body: string) => {
	const first = file(["wayfinder:map"], body);
	const digest = /--rulings-read ([0-9a-f]{12})/.exec(first.refusal ?? "")?.[1];
	return { first, second: file(["wayfinder:map"], body, digest) };
};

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
		expect(fs.existsSync(FIXTURE)).toBe(true);
		expect(REGISTER.faults).toEqual([]);
		expect(REGISTER.entries.map((e) => e.id)).toEqual(["R1", "R2", "R3", "R4"]);
	});

	it("case 1: map health-and-fitness#465 drops 'explains aloud' — the whole-set read shows R1, and filing refuses its line", () => {
		const { first, second } = fileMap(
			`## Destination\n\nEvery move links a form video that shows Luc's own prescribed form.\n\nPaths: ${GUIDE}\nRulings: none — keys checked: form-cue\n`,
		);
		expect(first.said).toContain("R1 (binding; keys: form-video");
		expect(second.refusal).toContain("it leaves out R1");
	});

	it("case 2: the #467 bracket rule written into the practice note (d3e2f52) — the commit row refuses it", () => {
		const v = commitTo(
			["docs/practice/learning-curation.md"],
			"Bracket the demonstration in each clip (#474)\n",
			[10],
		);
		expect(v.refusals.join("\n")).toContain("no `Rulings:` trailer naming R1");
	});

	it("case 3: map #504 and child #505 pick a silent clip — filing refuses both, and #505's close is advised", () => {
		const map = fileMap(
			`## Destination\n\nEvery move links a public form video from a credible source.\n\nKeys: form-video\nPaths: ${GUIDE}\nRulings: R2, R4\n`,
		);
		expect(map.second.refusal).toContain("it leaves out R1");
		const child = file(
			["wayfinder:research"],
			"## Question\n\nWhich single video and clip best shows it?\n\nKeys: form-video\nRulings: none — keys checked: form-video\n",
		);
		expect(child.refusal).toContain("it leaves out R1");
		expect(
			closeAdvice(
				REGISTER,
				"## Question\n\nWhich clip?\n\nKeys: form-video\n",
				"Pick: Aubin Grove Physiotherapy, whole clip (0:14, no voice)",
			),
		).toContain("R1 (binding; keys: form-video");
	});

	it("case 4: commit 1a3b9c7 rewrites 'a silent clip fails' — the commit row refuses it, and #507's close is advised", () => {
		const v = commitTo(
			["docs/practice/learning-curation.md"],
			"Every move now needs a video (#507)\n",
			[9],
		);
		expect(v.refusals.join("\n")).toContain("naming R1");
		expect(
			closeAdvice(
				REGISTER,
				"## What to build\n\nRe-pick the clips.\n",
				'"A silent clip fails" now reads "a silent clip passes only where no narrated clip shows the page\'s form".\n\nPaths: docs/practice/learning-curation.md#Form video',
			),
		).toContain("R1 (binding;");
	});

	it("case 5: ticket #575 and commit 9d4996c halve the pelvic-floor dose — filing and the commit row refuse", () => {
		expect(
			file(
				["takes:implement"],
				"Add a protocol row: 3 maximal squeezes lying, 3 sitting, 3 standing, once a day.\n\nPaths: plan/routine.md\nRulings: none — keys checked: form-cue\n",
			).refusal,
		).toContain("it leaves out R3");
		expect(
			commitTo(
				["plan/ramp.md"],
				"Dorey's protocol once a day is 9 squeezes\n",
			).refusals.join("\n"),
		).toContain("naming R3");
	});

	it("case 6: brief #377 and commit 47a2ac6 drop 'no arch' from the guide — filing and the commit row refuse", () => {
		expect(
			file(
				["takes:implement"],
				`Rebuild the side-plank card as #371 drafts it.\n\nPaths: ${GUIDE}\nRulings: R1, R4\n`,
			).refusal,
		).toContain("it leaves out R2");
		const v = commitTo(
			[GUIDE],
			"Rebuild the guide cards (#377)\n\nRulings: R1, R4\n",
		);
		expect(v.refusals.join("\n")).toContain("it leaves out R2");
	});

	it("case 7: spec #445 and commit c2ee539 drop the back-to-top link — filing and the commit row refuse", () => {
		expect(
			file(
				["kind:spec"],
				`## Solution\n\nRebuild the page as a list-and-detail view.\n\nPaths: ${GUIDE}\nRulings: R1, R2\n`,
				fileMap("x").first.refusal?.match(/[0-9a-f]{12}/)?.[0],
			).refusal,
		).toContain("it leaves out R4");
		const v = commitTo([GUIDE], "Rebuild the page (#446)\n\nRulings: R1, R2\n");
		expect(v.refusals.join("\n")).toContain("it leaves out R4");
	});
});
