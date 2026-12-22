// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	buildReport,
	parseHistory,
	parseThread,
} from "./confidence-outcomes.mts";

const ISSUE = { repo: "acme/widgets", number: 7 };
const ASKED = "2026-11-01T00:00:00Z";
const SHORT = "widgets#7 Q1 (A)";
const LATER = "2026-11-01T01:00:00Z";

const added = (rows: readonly object[]): string =>
	rows.map((row) => `+${JSON.stringify(row)}`).join("\n");

const buildRuling = (id: string, answer: string, over: object = {}) => ({
	id,
	wordsKind: "accepted-option",
	date: "2026-11-02",
	source: `widgets#7 ${answer}, https://github.com/acme/widgets/issues/7#issuecomment-1`,
	...over,
});

function buildRound(
	number: number,
	figures: readonly number[],
	{
		texts = [],
		at = ASKED,
		asks = "Which?",
		id = 0,
	}: {
		texts?: readonly string[];
		at?: string;
		asks?: string;
		id?: number;
	} = {},
) {
	const options = figures.map((figure, i) => {
		const letter = String.fromCharCode(65 + i);
		const text = texts[i] ?? `Option ${letter} of the question.`;
		return `(${letter}) ${text}\nConfidence: ${figure}% (1% - 99%). A reason.`;
	});
	return {
		url: `https://github.com/acme/widgets/issues/7#issuecomment-${id}`,
		createdAt: at,
		body: [`❓ **Q${number}** ${asks}`, "Relation: rivals", ...options].join(
			"\n",
		),
	};
}

function rowOf(report: readonly string[], heading: string, band: string) {
	const from = report.findIndex((line) => line.startsWith(heading));
	return report.slice(from).find((line) => line.startsWith(`| ${band} |`));
}

const reportOn = (
	rulings: readonly object[],
	comments: Parameters<typeof parseThread>[1],
) =>
	buildReport(
		[parseHistory({ owner: "acme", logPatch: added(rulings) })],
		[parseThread(ISSUE, comments)],
	);

describe("stated figure against outcome", () => {
	it("bands a question by its favourite's figure, and counts another option taken", () => {
		const report = reportOn(
			[buildRuling("R7-1", "Q1 (A)"), buildRuling("R7-2", "Q2 (B)")],
			[buildRound(1, [80, 20]), buildRound(2, [85, 15])],
		);
		expect(rowOf(report, "## Stated", "76-85")).toContain(
			"| 2 | 1 of 2 (50%, 9%-91%) | 0 | 0 of 1",
		);
	});

	it("counts a ruling a later question replaced, though the register has since cut it", () => {
		const cut = JSON.stringify(buildRuling("R7-1", "Q1 (A)"));
		const patch = `${added([
			buildRuling("R7-1", "Q1 (A)"),
			buildRuling("R9-1", "Q2 (A)", { supersedes: ["R7-1"] }),
		])}\n-${cut}`;
		const report = buildReport(
			[parseHistory({ owner: "acme", logPatch: patch })],
			[parseThread(ISSUE, [buildRound(1, [90, 10])])],
		);
		expect(rowOf(report, "## Stated", "86-100")).toContain("1 of 1 (100%");
	});

	it("does not count the same answer recorded again in new words as replaced", () => {
		const report = reportOn(
			[
				buildRuling("R7-1", "Q1 (A)"),
				buildRuling("R9-1", "Q1 (A)", {
					wordsKind: "founder-words",
					supersedes: ["R7-1"],
				}),
			],
			[buildRound(1, [90, 10])],
		);
		expect(rowOf(report, "## Stated", "86-100")).toContain("0 of 1 (0%");
	});

	it("reads the figure he answered, not one asked after the ruling", () => {
		const report = reportOn(
			[buildRuling("R7-1", "Q1 (A)")],
			[
				buildRound(1, [70, 30]),
				buildRound(1, [90, 10], { at: "2026-11-09T00:00:00Z" }),
			],
		);
		expect(rowOf(report, "## Stated", "66-75")).toContain("| 1 |");
		expect(rowOf(report, "## Stated", "86-100")).toContain("| 0 |");
	});

	it("leaves out a round asked later on the day of the answer", () => {
		const report = reportOn(
			[buildRuling("R7-1", "Q1 (A)", { date: "2026-11-01" })],
			[
				buildRound(1, [70, 30], { id: 1 }),
				buildRound(1, [90, 10], { id: 2, at: LATER }),
			],
		);
		expect(rowOf(report, "## Stated", "66-75")).toContain("| 1 |");
		expect(rowOf(report, "## Stated", "86-100")).toContain("| 0 |");
	});

	it("counts each answer to a question asked again, at its own figure", () => {
		const report = reportOn(
			[
				buildRuling("R7-1", "Q1 (A)", { date: "2026-11-01", source: SHORT }),
				buildRuling("R7-2", "Q1 (B)", {
					date: "2026-11-09",
					source: "widgets#7 Q1 (B)",
					supersedes: ["R7-1"],
				}),
			],
			[
				buildRound(1, [80, 20]),
				buildRound(1, [30, 70], { at: "2026-11-08T00:00:00Z" }),
			],
		);
		expect(rowOf(report, "## Stated", "76-85")).toContain("| 1 of 1 (100%");
		expect(rowOf(report, "## Stated", "66-75")).toContain("| 0 of 1 (0%");
	});

	it("counts a ruling whose own row names what replaced it", () => {
		const report = reportOn(
			[
				buildRuling("R7-1", "Q1 (A)", { supersededBy: "R9-1" }),
				buildRuling("R9-1", "Q2 (A)"),
			],
			[buildRound(1, [90, 10])],
		);
		expect(rowOf(report, "## Stated", "86-100")).toContain("1 of 1 (100%");
	});

	it("shows an answer in his own words apart from the options", () => {
		const report = reportOn(
			[buildRuling("R7-1", "Q1", { wordsKind: "founder-words" })],
			[buildRound(1, [90, 10])],
		);
		expect(rowOf(report, "## Stated", "86-100")).toBe(
			"| 86-100 | 1 | 0 of 1 (0%, 0%-79%) | 1 | 0 of 0 |",
		);
	});

	it("says how many accepted options name no single option", () => {
		const report = reportOn(
			[buildRuling("R7-1", "Q1 (A and B)")],
			[buildRound(1, [90, 10])],
		);
		expect(report).toContain(
			"Left out: 1 accepted options whose source names no question number or no single option.",
		);
	});
});

describe("re-priced questions", () => {
	const Keep = "Keep the nightly backup running as before.";
	const Drop = "Delete every archive older than one year.";

	it("follows the favourite by its text when the letters move, and names a high one that fell", () => {
		const report = reportOn(
			[buildRuling("R7-1", "Q1 (A)")],
			[
				buildRound(1, [80, 20], { texts: [Keep, Drop] }),
				buildRound(1, [75, 25], { texts: [Drop, Keep], at: LATER }),
			],
		);
		expect(rowOf(report, "## Re-priced", "76-85")).toContain(
			"| 1 | 1 of 1 (100%, 21%-100%) | 80 to 25 |",
		);
		expect(report).toContain("- acme/widgets#7 Q1: 80 to 25");
	});

	it("skips a reused question number that asks something else", () => {
		const report = reportOn(
			[buildRuling("R7-1", "Q1 (A)")],
			[
				buildRound(1, [80, 20], { texts: [Keep, Keep] }),
				buildRound(1, [75, 25], {
					texts: [Drop, Drop],
					at: LATER,
					asks: "Where does archive storage live?",
				}),
			],
		);
		expect(rowOf(report, "## Re-priced", "76-85")).toContain("| 0 |");
		expect(report.join("\n")).toContain("1 times a question number came back");
	});

	it("follows the letter where the same question rewords every option", () => {
		const report = reportOn(
			[buildRuling("R7-1", "Q1 (A)")],
			[
				buildRound(1, [80, 20], { texts: [Keep, Keep] }),
				buildRound(1, [25, 75], { texts: [Drop, Drop], at: LATER }),
			],
		);
		expect(report).toContain("- acme/widgets#7 Q1: 80 to 25");
	});

	it("follows a figure through to the last round on its question", () => {
		const texts = [Keep, Drop];
		const report = reportOn(
			[buildRuling("R7-1", "Q1 (A)")],
			[
				buildRound(1, [80, 20], { texts }),
				buildRound(1, [65, 35], { texts, at: LATER }),
				buildRound(1, [30, 70], { texts, at: "2026-11-01T02:00:00Z" }),
			],
		);
		expect(report).toContain("- acme/widgets#7 Q1: 80 to 30");
		expect(rowOf(report, "## Re-priced", "56-65")).toContain("| 65 to 30 |");
	});

	it("calls an option withdrawn where its letter went to another one", () => {
		const report = reportOn(
			[buildRuling("R7-1", "Q1 (A)")],
			[
				buildRound(1, [80, 20], { texts: [Keep, Drop] }),
				buildRound(1, [75, 25], {
					texts: [Drop, "Move everything abroad."],
					at: LATER,
				}),
			],
		);
		expect(report).toContain("- acme/widgets#7 Q1: 80 to withdrawn");
	});

	it("counts two options that swap figures, and skips a round posted again", () => {
		const texts = [Keep, Drop];
		const swapped = reportOn(
			[buildRuling("R7-1", "Q1 (A)")],
			[
				buildRound(1, [80, 20], { texts }),
				buildRound(1, [80, 20], { texts, at: LATER }),
				buildRound(1, [20, 80], { texts, at: "2026-11-01T02:00:00Z" }),
			],
		);
		expect(rowOf(swapped, "## Re-priced", "76-85")).toContain(
			"| 1 | 1 of 1 (100%, 21%-100%) | 80 to 20 |",
		);
	});
});

describe("bunching above the line", () => {
	it("gives 65 and 70 columns of their own, by month", () => {
		const report = reportOn(
			[buildRuling("R7-1", "Q1 (A)")],
			[
				buildRound(1, [65, 35]),
				buildRound(2, [70, 30]),
				buildRound(2, [70, 30], { at: LATER }),
				buildRound(3, [70, 30]),
				buildRound(4, [66, 34]),
			],
		);
		expect(rowOf(report, "## Bunching", "2026-11")).toBe(
			"| 2026-11 | 4 | 0% | 0% | 25% | 25% | 50% | 0% | 0% |",
		);
	});

	it("leaves out a question whose options are not rivals", () => {
		const round = buildRound(1, [90, 80]);
		const body = round.body.replace("rivals", "independent");
		expect(parseThread(ISSUE, [{ ...round, body }]).rounds).toEqual([]);
	});
});
