// @vitest-environment node

import { describe, expect, it } from "vitest";
import { entryAt, lastEntry } from "./list-entry.mts";

describe("entryAt", () => {
	it("returns the entry at an index the list holds, falsy ones included", () => {
		expect(entryAt(["a", "b"], 1, "word")).toBe("b");
		expect(entryAt([0, false, ""], 1, "mark")).toBe(false);
	});

	it("throws naming what was missing and where", () => {
		expect(() => entryAt(["a"], 3, "word")).toThrow("no word at 3");
		expect(() => entryAt(["a"], -1, "word")).toThrow("no word at -1");
	});
});

describe("lastEntry", () => {
	it("returns the last entry", () => {
		expect(lastEntry([1, 2, 3], "count")).toBe(3);
	});

	it("throws on an empty list", () => {
		expect(() => lastEntry([], "frame")).toThrow("no frame at -1");
	});
});
