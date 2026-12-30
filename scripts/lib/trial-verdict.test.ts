import { describe, expect, it } from "vitest";
import {
	buildCoverToken,
	type Check,
	compareReds,
	type Red,
	readReds,
} from "./trial-verdict.mts";

const suite: Check = {
	id: "commands.test",
	command: "npm run test",
	testFiles: ["a.test.js", "lib/b.test.js"],
	names: "verdict lines",
};
const buildRed = (
	id: string,
	tests: string[] = [],
	namesNoTestFile = false,
): Red => ({
	id,
	tests,
	namesNoTestFile,
	out: `${id} said so`,
});
const ids = (reds: readonly Red[]) => reds.map((r) => r.id);

describe("reading one check's run", () => {
	it("reads a green run as no red", () => {
		expect(readReds(suite, { status: 0, out: "FAIL a.test.js" })).toEqual([]);
	});

	it("names each file and test the verdict lines name", () => {
		const reds = readReds(suite, {
			status: 1,
			out: " FAIL  a.test.js > group > case one\n FAIL  lib/b.test.js > case two\n",
		});
		expect(ids(reds)).toEqual(["a.test.js", "lib/b.test.js"]);
		expect(reds.map((r) => r.tests.length)).toEqual([1, 1]);
	});

	it("falls back to the test files a red run's output names in its own words", () => {
		expect(
			ids(readReds(suite, { status: 1, out: "lib/b.test.js: red-suite" })),
		).toEqual(["lib/b.test.js"]);
	});

	it("reads the files a runner of its own format names, taking no word after FAIL for one", () => {
		const out = "a.test.js: red-suite\n    FAIL  the-count drifted\n";
		expect(
			ids(readReds({ ...suite, names: "own words" }, { status: 1, out })),
		).toEqual(["a.test.js"]);
	});

	it.each([
		[
			"a red's quoted reason",
			"a.test.js: red-suite\n    FAIL lib/b.test.js: no row",
		],
		["a pass", "✓ lib/b.test.js\nFAIL a.test.js"],
	])("does not red a file named only in %s", (_where, out) => {
		expect(
			ids(readReds({ ...suite, names: "own words" }, { status: 1, out })),
		).toEqual(["a.test.js"]);
	});

	it("passes over a verdict line that names no test file", () => {
		const out = "FAIL the-count drifted\nFAIL a.test.js\n";
		expect(ids(readReds(suite, { status: 1, out }))).toEqual(["a.test.js"]);
	});

	it("reds the check itself where the output names no test file", () => {
		expect(readReds(suite, { status: 2, out: "bad flag" })).toMatchObject([
			{ id: "commands.test", namesNoTestFile: true },
		]);
		expect(
			readReds(
				{
					id: "commit",
					command: "git commit",
					names: "nothing",
				},
				{ status: 1, out: "refused" },
			),
		).toMatchObject([{ id: "commit", namesNoTestFile: false }]);
	});

	it.each([
		[null, "killed or timed out"],
		[124, "ran past its time limit"],
		[75, "refused before the suite ran"],
		[137, "signal"],
	])("throws on status %s, which judged nothing", (status, why) => {
		expect(() => readReds(suite, { status, out: "so far" })).toThrow(why);
	});
});

describe("comparing the candidate's reds with the current pin's", () => {
	it("breaks on a file the pin passes", () => {
		const verdict = compareReds([buildRed("a")], [buildRed("a")], []);
		expect(ids(verdict.broken)).toEqual(["a"]);
		expect(verdict.standing).toEqual([]);
	});

	it("stands where the same tests are red on the pin", () => {
		const verdict = compareReds(
			[buildRed("a", ["t1"])],
			[buildRed("a", ["t1"])],
			[buildRed("a", ["t1", "t2"])],
		);
		expect(verdict).toMatchObject({
			broken: [],
			standing: [{ id: "a", isComparedByTest: true }],
		});
	});

	it("marks a standing file whose runner named no test in it", () => {
		const both = [buildRed("a")];
		expect(compareReds(both, both, both).standing).toEqual([
			{ id: "a", isComparedByTest: false },
		]);
	});

	it("breaks on a new failing test in a file already red on the pin", () => {
		const both = [buildRed("a", ["t1", "t3"])];
		expect(
			ids(compareReds(both, both, [buildRed("a", ["t1"])]).broken),
		).toEqual(["a"]);
	});

	it("clears a red that the second run did not repeat", () => {
		expect(
			compareReds([buildRed("a"), buildRed("b")], [buildRed("b")], []),
		).toMatchObject({
			cleared: ["a"],
			broken: [{ id: "b" }],
		});
	});

	it("throws where the pin's own run named no test file", () => {
		expect(() =>
			compareReds(
				[buildRed("a")],
				[buildRed("a")],
				[buildRed("commands.test", [], true)],
			),
		).toThrow("fails on the current pin too");
	});
});

describe("the token an [act] step carries", () => {
	it("is the repo and the check in one code span", () => {
		expect(buildCoverToken("shop", "lib/b.test.js")).toBe(
			"`shop:lib/b.test.js`",
		);
	});
});
