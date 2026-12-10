// @vitest-environment node

import { describe, expect, it } from "vitest";
import { buildLineRe, hasLine } from "./marker-line.js";

describe("buildLineRe", () => {
	it.each(["", " ", "  ", "   ", "\t"])(
		"reads a marker indented %j",
		(indent) => {
			expect(hasLine(`x\n${indent}**Door:** two-way`, "Door", "two-way")).toBe(
				true,
			);
		},
	);

	it("reads no marker indented four spaces, a code block under CommonMark", () => {
		expect(hasLine("x\n\n    **Door:** two-way", "Door", "two-way")).toBe(
			false,
		);
	});

	it("reads no label quoted mid-sentence", () => {
		expect(hasLine("Write a **Door:** two-way line.", "Door", "two-way")).toBe(
			false,
		);
	});

	it("reads a bullet through lead", () => {
		const re = buildLineRe("Window", "(.+)", "", String.raw`[-*]\s+`);
		expect(re.exec("- **Window:** `a` -> `b`")?.[1]).toBe("`a` -> `b`");
		expect(re.test("**Window:** `a`")).toBe(false);
	});
});
