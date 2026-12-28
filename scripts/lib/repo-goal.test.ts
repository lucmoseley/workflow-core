import { describe, expect, it } from "vitest";
import {
	buildGoalText,
	drawTickets,
	findPurpose,
	joinMarks,
	parseSample,
	SAMPLE_SIZE,
} from "./repo-goal.mts";

const buildClosed = (length: number) =>
	Array.from({ length }, (_, i) => ({
		number: i + 1,
		title: `t${i + 1}`,
		body: "b".repeat(5000),
	}));
const SAMPLE = parseSample(
	{
		window: { start: "2026-11-30", end: "2026-12-28" },
		repos: [
			{
				repo: "a",
				purpose: "p",
				tickets: [1, 2, 3].map((number) => ({
					number,
					title: "t",
					opening: "",
				})),
			},
		],
	},
	"sample",
);

describe("goal work read from a sample of closed tickets (#8645)", () => {
	it("draws distinct tickets up to the sample size, and all of them where fewer closed", () => {
		const drawn = drawTickets(buildClosed(200)).map((t) => t.number);
		expect(new Set(drawn).size).toBe(SAMPLE_SIZE);
		expect(drawn.some((n) => n > SAMPLE_SIZE)).toBe(true);
		const all = drawTickets(buildClosed(3)).map((t) => t.number);
		expect(all.sort()).toEqual([1, 2, 3]);
	});

	it("reads the purpose as the first line under ## Project", () => {
		expect(findPurpose("# C\n\n## Project\n\nIt does x.\nState: live\n")).toBe(
			"It does x.",
		);
		expect(findPurpose("# C\n\n## Project\n\n## Ground truth\n")).toBeNull();
		expect(findPurpose("# C\n\nIt does x.\n")).toBeNull();
	});

	it("sorts each drawn ticket under its mark, and refuses a missing or unknown one", () => {
		expect(
			joinMarks(SAMPLE, { a: { 1: "step", 2: "support", 3: "neither" } }, "m"),
		).toEqual(new Map([["a", { step: [1], support: [2], neither: [3] }]]));
		expect(() =>
			joinMarks(SAMPLE, { a: { 1: "step", 2: "support" } }, "m"),
		).toThrow("m: a#3 is not one of step, support, neither");
		expect(() =>
			joinMarks(SAMPLE, { a: { 1: "step", 2: "yes", 3: "step" } }, "m"),
		).toThrow("m: a#2 is not one of");
	});

	it("prints the share of steps with its 95% interval and the count read", () => {
		expect(
			buildGoalText({
				step: buildClosed(18).map((t) => t.number),
				support: [19, 20, 21, 22, 23, 24],
				neither: [25],
			}),
		).toBe("72% (52%–86%), 18 of 25");
		expect(
			buildGoalText({
				step: [],
				support: buildClosed(25).map((t) => t.number),
				neither: [],
			}),
		).toBe("0% (0%–13%), 0 of 25");
	});
});
