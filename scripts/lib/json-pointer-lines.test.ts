// @vitest-environment node
import { describe, expect, it } from "vitest";
import { pointerLines } from "./json-pointer-lines.mts";

const TEXT = `{
	"a/b": [1, "x, ] }", {
		"~k": "say \\"hi\\""
	}],
	"empty": {},
	"last":
		true
}
`;

describe("the lines a JSON pointer's value holds", () => {
	it.each([
		["", { from: 1, to: 8 }],
		["/a~1b", { from: 2, to: 4 }],
		["/a~1b/1", { from: 2, to: 2 }],
		["/a~1b/2/~0k", { from: 3, to: 3 }],
		["/empty", { from: 5, to: 5 }],
		["/last", { from: 6, to: 7 }],
		["/absent", null],
		["/a~1b/9", null],
	])("finds %j at %j", (pointer, want) => {
		expect(pointerLines(TEXT, pointer)).toEqual(want);
	});

	it("finds nothing in text that is not JSON", () => {
		expect(pointerLines("{oops", "/a")).toBeNull();
	});
});
