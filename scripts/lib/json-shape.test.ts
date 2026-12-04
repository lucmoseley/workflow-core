// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	asObject,
	isObject,
	isOptionalNumber,
	isOptionalString,
	isStringRecord,
	isStrings,
	labelNames,
	namedLabels,
	objectOrThrow,
	objectsIn,
	objectsOrThrow,
	stringMembers,
	stringOrEmpty,
	stringOrNull,
	stringOrUndefined,
	stringRecord,
	stringsOrNull,
} from "./json-shape.mts";
import { isMalformedAnswer } from "./outcome-error.js";

describe("asObject", () => {
	it("keeps a plain object and refuses null, an array and a scalar", () => {
		expect(asObject({ a: 1 })).toEqual({ a: 1 });
		for (const v of [null, [1], "x", 3, undefined])
			expect(asObject(v)).toBeNull();
	});
});

describe("isObject", () => {
	it("holds for a plain object and fails null, an array and a scalar", () => {
		expect(isObject({})).toBe(true);
		for (const v of [null, [1], "x", 3, undefined])
			expect(isObject(v)).toBe(false);
	});
});

describe("objectsIn", () => {
	it("keeps an array's object members only", () => {
		expect(objectsIn([{ a: 1 }, null, [2], "x", { b: 2 }])).toEqual([
			{ a: 1 },
			{ b: 2 },
		]);
	});

	it("gives none for a value that is no array", () => {
		expect(objectsIn({ a: 1 })).toEqual([]);
	});
});

describe("objectOrThrow", () => {
	it("returns an object whose fields match the spec, and names the first that does not", () => {
		expect(objectOrThrow({ title: "t" }, "#5", { title: "string" })).toEqual({
			title: "t",
		});
		expect(() =>
			objectOrThrow({ title: 1 }, "#5", { title: "string" }),
		).toThrow("#5: field title is not a string");
		expect(() => objectOrThrow([], "#5")).toThrow("#5 is not an object");
	});
});

describe("objectsOrThrow", () => {
	it("returns a clean list unchanged", () => {
		expect(objectsOrThrow([{ a: 1 }, { b: 2 }], "rows")).toEqual([
			{ a: 1 },
			{ b: 2 },
		]);
	});

	it("throws on a non-array and on a non-object row, naming what was read", () => {
		expect(() => objectsOrThrow({ a: 1 }, "#7's blockers")).toThrow(
			"#7's blockers: not a list",
		);
		expect(() => objectsOrThrow([{ a: 1 }, null], "#7's blockers")).toThrow(
			"#7's blockers: row 1 is not an object",
		);
	});
});

describe("objectsOrThrow with a field spec", () => {
	it("returns rows whose named fields hold their kinds unchanged", () => {
		const rows = objectsOrThrow(
			[{ number: 1, state: "open", a: 1 }],
			"issues",
			{
				number: "number",
				state: "string",
			},
		);
		expect(rows).toEqual([{ number: 1, state: "open", a: 1 }]);
		const [row] = rows;
		const narrowed: { number: number; state: string } | undefined = row;
		expect(narrowed?.state.toUpperCase()).toBe("OPEN");
	});

	it("throws on a string field holding another kind, naming the row, kind and field", () => {
		expect(() =>
			objectsOrThrow([{ state: "open" }, { state: 3 }], "#7's blockers", {
				state: "string",
			}),
		).toThrow("#7's blockers: row 1: field state is not a string");
	});

	it("throws on a number field holding another kind, naming the row, kind and field", () => {
		expect(() =>
			objectsOrThrow([{ number: 1 }, { number: "2" }], "open issues", {
				number: "number",
			}),
		).toThrow("open issues: row 1: field number is not a number");
	});

	it("throws on a missing field, naming the row, kind and field", () => {
		expect(() =>
			objectsOrThrow(
				[{ number: 1, title: "t" }, { number: 2 }],
				"open issues",
				{
					number: "number",
					title: "string",
				},
			),
		).toThrow("open issues: row 1: field title is not a string");
	});

	it("takes a string-or-null field holding either, and names one holding another kind or missing", () => {
		expect(
			objectsOrThrow([{ c: null }, { c: "x" }], "runs", { c: "stringOrNull" }),
		).toEqual([{ c: null }, { c: "x" }]);
		expect(() =>
			objectsOrThrow([{ c: 1 }], "runs", { c: "stringOrNull" }),
		).toThrow("runs: row 0: field c is not a string or null");
		expect(() => objectsOrThrow([{}], "runs", { c: "stringOrNull" })).toThrow(
			"runs: row 0: field c is not a string or null",
		);
	});

	it("checks the row shape before the fields", () => {
		expect(() =>
			objectsOrThrow([null], "open issues", { number: "number" }),
		).toThrow("open issues: row 0 is not an object");
	});

	it.each([
		["a non-list", () => objectsOrThrow({}, "rows")],
		["a non-object row", () => objectsOrThrow([null], "rows")],
		[
			"a row missing a field",
			() => objectsOrThrow([{}], "rows", { number: "number" }),
		],
	])("throws a malformed-answer error on %s (#6145)", (_, read) => {
		let thrown: unknown;
		try {
			read();
		} catch (e) {
			thrown = e;
		}
		expect(isMalformedAnswer(thrown)).toBe(true);
	});
});

describe("isStrings", () => {
	it("holds a list of strings only, the empty list included", () => {
		expect(isStrings(["a", ""])).toBe(true);
		expect(isStrings([])).toBe(true);
		expect(isStrings(["a", 1])).toBe(false);
		expect(isStrings("a")).toBe(false);
	});
});

describe("isStringRecord", () => {
	it("holds only for an object whose every value is a string", () => {
		expect(isStringRecord({ a: "x", b: "" })).toBe(true);
		expect(isStringRecord({})).toBe(true);
		expect(isStringRecord({ a: "x", b: 1 })).toBe(false);
		expect(isStringRecord(["x"])).toBe(false);
		expect(isStringRecord(null)).toBe(false);
	});
});

describe("stringMembers", () => {
	it("keeps an array's string members, empty ones included", () => {
		expect(stringMembers(["a", 1, "", null])).toEqual(["a", ""]);
	});

	it("gives none for a string or an object, never their contents", () => {
		expect(stringMembers("a")).toEqual([]);
		expect(stringMembers({ k: "a" })).toEqual([]);
	});
});

describe("stringRecord", () => {
	it("keeps an object's string-valued entries only", () => {
		expect(stringRecord({ a: "x", b: 1, c: null, d: "" })).toEqual({
			a: "x",
			d: "",
		});
	});

	it("gives none for an array or a scalar", () => {
		expect(stringRecord(["a"])).toEqual({});
		expect(stringRecord("a")).toEqual({});
	});
});

describe("string narrowers", () => {
	it("keep a string and give each its own stand-in for anything else", () => {
		expect(stringOrNull("a")).toBe("a");
		expect(stringOrUndefined("a")).toBe("a");
		expect(stringOrEmpty("a")).toBe("a");
		for (const v of [null, undefined, 3, {}, ["a"]]) {
			expect(stringOrNull(v)).toBeNull();
			expect(stringOrUndefined(v)).toBeUndefined();
			expect(stringOrEmpty(v)).toBe("");
		}
	});
});

describe("stringsOrNull", () => {
	it("keeps a list of strings and gives null for anything else", () => {
		expect(stringsOrNull(["a", ""])).toEqual(["a", ""]);
		for (const v of [null, undefined, "a", ["a", 3], {}])
			expect(stringsOrNull(v)).toBeNull();
	});
});

describe("isOptionalString", () => {
	it("accepts a string or undefined and refuses anything else", () => {
		expect(isOptionalString("a")).toBe(true);
		expect(isOptionalString(undefined)).toBe(true);
		for (const v of [null, 3, {}, ["a"]])
			expect(isOptionalString(v)).toBe(false);
	});
});

describe("isOptionalNumber", () => {
	it("accepts a number or undefined and refuses anything else", () => {
		expect(isOptionalNumber(3)).toBe(true);
		expect(isOptionalNumber(undefined)).toBe(true);
		for (const v of [null, "3", {}, [3]])
			expect(isOptionalNumber(v)).toBe(false);
	});
});

describe("labelNames", () => {
	it("reads a name from a string label or a label object, dropping the rest", () => {
		expect(labelNames(["a", { name: "b" }, { name: 3 }, null, {}])).toEqual([
			"a",
			"b",
		]);
	});

	it("gives none for a value that is no array", () => {
		expect(labelNames({ name: "a" })).toEqual([]);
	});
});

describe("namedLabels", () => {
	it("reshapes label objects to their name alone, dropping the nameless", () => {
		expect(
			namedLabels([{ name: "a", color: "f00" }, "b", { name: 1 }, null]),
		).toEqual([{ name: "a" }]);
	});
});
