// @vitest-environment node
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { asTypescript, hostTypescript } from "./host-typescript.mts";

describe("asTypescript", () => {
	it("passes a module exposing createSourceFile", () => {
		expect(asTypescript(ts)).toBe(ts);
	});

	it.each([
		["null", null],
		["a string", "typescript"],
		["an object without createSourceFile", { version: "5" }],
		["a non-function createSourceFile", { createSourceFile: 1 }],
	])("refuses %s", (_, mod) => {
		expect(asTypescript(mod)).toBeNull();
	});
});

describe("hostTypescript", () => {
	it("loads this checkout's typescript, narrowed", () => {
		const loaded = hostTypescript(import.meta.dirname);
		expect(loaded.ok && typeof loaded.ts.createSourceFile).toBe("function");
	});
});
