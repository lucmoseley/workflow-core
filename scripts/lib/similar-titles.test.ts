// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	buildDistinctFromHint,
	fileDistinctFromSimilar,
} from "./similar-titles.js";

interface Ran {
	status: number;
	stderr: string;
}

const buildRefusal = (numbers: number[]): Ran => ({
	status: 2,
	stderr: `file-issue: Open issues whose titles resemble this one — a duplicate, or its natural parent?\nNothing filed. Where every one is different, re-run with ${buildDistinctFromHint(numbers)}\n`,
});

function filer(answers: Ran[]) {
	const calls: string[][] = [];
	const file = (args: string[]) => {
		calls.push(args);
		return answers[calls.length - 1] ?? { status: 0, stderr: "" };
	};
	return { calls, file };
}

describe("fileDistinctFromSimilar", () => {
	it("files once, naming nothing distinct, where file-issue takes it", () => {
		const f = filer([]);

		expect(fileDistinctFromSimilar(["--title", "T"], f.file).status).toBe(0);
		expect(f.calls).toEqual([["--title", "T"]]);
	});

	it('re-runs naming file-issue\'s own list, and again where its next read lists more (#7168; pairs with "files once")', () => {
		const f = filer([buildRefusal([5]), buildRefusal([5, 6])]);

		expect(fileDistinctFromSimilar(["--title", "T"], f.file).status).toBe(0);
		expect(f.calls).toEqual([
			["--title", "T"],
			["--title", "T", "--distinct-from", "5"],
			["--title", "T", "--distinct-from", "5,6"],
		]);
	});

	it("stops on a refusal that names no list, or the list it was just given", () => {
		const rule = filer([{ status: 2, stderr: "file-issue: rule:x\n" }]);
		const same = filer([buildRefusal([5]), buildRefusal([5])]);

		expect(fileDistinctFromSimilar([], rule.file).status).toBe(2);
		expect(fileDistinctFromSimilar([], same.file).status).toBe(2);
		expect(rule.calls).toHaveLength(1);
		expect(same.calls).toHaveLength(2);
	});
});
