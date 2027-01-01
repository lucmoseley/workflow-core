// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseLinePins } from "./standards-pins.js";

describe("lib/standards-pins.js parseLinePins", () => {
	it("gives a bare `:N` pin the path named earlier on its line, never one from a line above", () => {
		const pins = parseLinePins(
			"See `scripts/a.js:3` and `:5`.\nThen `:7`.",
		).map((p) => [p.line, p.rawPath, p.from]);
		expect(pins).toEqual([
			[1, "scripts/a.js", 3],
			[1, "scripts/a.js", 5],
			[2, "", 7],
		]);
	});

	it('finds no line number cited anywhere in the shipped standards base, paired with "gives a bare `:N` pin the path named earlier on its line, never one from a line above" (#8748)', () => {
		const base = fs.readFileSync(
			path.join(import.meta.dirname, "../../docs/code-standards-base.md"),
			"utf8",
		);
		const numbered = parseLinePins(base)
			.filter((p) => Number.isFinite(p.to))
			.map((p) => `${p.line} ${p.raw}`);
		expect(numbered, "quote the file instead of numbering its line").toEqual(
			[],
		);
	});
});
