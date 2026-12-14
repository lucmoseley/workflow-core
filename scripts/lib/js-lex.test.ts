// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	bracketCloses,
	closeOf,
	inertSpans,
	statementEnd,
	topLevelArgs,
	topLevelArgsIn,
} from "./js-lex.js";

describe("closeOf", () => {
	it("finds the bracket closing the one at the index, past nested ones", () => {
		const text = "f(a(b), [c])+1";
		expect(closeOf(text, 1)).toBe(12);
	});

	it("skips brackets inside strings, comments and regex literals", () => {
		const text = 'f(")", /* ) */ /\\)[)]/, // )\n x)';
		expect(closeOf(text, 1)).toBe(text.length);
	});

	it("reads a / after a value as division, not a regex", () => {
		expect(closeOf("f(a / b, c)", 1)).toBe(11);
	});

	it("closes a quoted string at its line, so an apostrophe in JSX text hides no bracket below (#3659)", () => {
		const text = "f(<p>don't</p>,\n x)";
		expect(closeOf(text, 1)).toBe(text.length);
	});

	it("reads from a bracket inside a template's text as code, skipping the strings there (#3667)", () => {
		const text = 'const fx = `const d = path.join(root, "a)b");`;';
		expect(closeOf(text, text.indexOf("("))).toBe(text.indexOf(";"));
	});

	it("returns -1 for a bracket never closed", () => {
		expect(closeOf("f(a, b", 1)).toBe(-1);
	});
});

describe("bracketCloses", () => {
	it("gives each bracket outside a string the close closeOf gives it (#7239)", () => {
		const text = 'f(a(b), [c], ")", /\\)/, {d: (e) => e})(g';
		const closes = bracketCloses(text);
		const opens = [...text.matchAll(/[([{]/g)]
			.map((m) => m.index ?? 0)
			.filter(
				(i) =>
					closeOf(text, i) !== -1 &&
					inertSpans(text).every(([a, b]) => i <= a || i > b),
			);
		expect([...closes.keys()].sort((x, y) => x - y)).toEqual(opens);
		for (const i of opens) expect(closes.get(i)).toBe(closeOf(text, i));
	});

	it("names no close for a bracket never closed", () => {
		expect(bracketCloses("f(a, (b)").has(1)).toBe(false);
	});

	it("skips the brackets of an unterminated template, the span the lexer pushes last (#7928)", () => {
		const text = 'g("(", 1); h(`a ${[(';
		expect(bracketCloses(text)).toEqual(new Map([[1, 9]]));
	});
});

describe("topLevelArgsIn", () => {
	it("splits a range of the text as topLevelArgs splits that range cut out (#7928)", () => {
		const text = 'call( a, g(b, c), "d,e", /,/, [f, g], { h: 1 } ) + x, y';
		const from = text.indexOf("(") + 1;
		const to = text.indexOf(") +");
		expect(topLevelArgsIn(text, from, to, bracketCloses(text))).toEqual(
			topLevelArgs(text.slice(from, to)),
		);
	});

	it("keeps a bracket closing past the range's end, and what follows it, in the last argument, as topLevelArgs keeps an unclosed one", () => {
		const text = "a, (b, c)";
		expect(topLevelArgsIn(text, 0, 5, bracketCloses(text))).toEqual(
			topLevelArgs(text.slice(0, 5)),
		);
	});
});

describe("topLevelArgs", () => {
	it("splits at top-level commas only, trimming each argument", () => {
		expect(topLevelArgs(' a, g(b, c), "d,e", [f, g], { h: 1, i: 2 } ')).toEqual(
			["a", "g(b, c)", '"d,e"', "[f, g]", "{ h: 1, i: 2 }"],
		);
	});

	it("keeps a comma inside a regex literal within its argument", () => {
		expect(topLevelArgs("x, /a,b/.test(y)")).toEqual(["x", "/a,b/.test(y)"]);
	});

	it("returns nothing for an empty list", () => {
		expect(topLevelArgs("  ")).toEqual([]);
	});
});

describe("statementEnd", () => {
	it("ends just past the first top-level `;`, past brackets and literals", () => {
		const text = 'const a = f(";", { b: 1; }, /;/) + `;`;\nnext;';
		expect(statementEnd(text, 0)).toBe(text.indexOf("\n"));
	});

	it("reads from inside a template's placeholder as code (#3667)", () => {
		const text = `x = \`a \${f(";")} b\`; y(1)`;
		expect(statementEnd(text, text.indexOf("f"))).toBe(text.length);
	});

	it("runs to the end of a text with no `;`", () => {
		expect(statementEnd("a = b\n", 0)).toBe(6);
	});
});

describe("inertSpans", () => {
	it("gives each string, comment and regex its first and last index, a template whole (#3667)", () => {
		const text = `return /a/g; \`\${"b"}\`; // c`;
		expect(
			inertSpans(text).map(([first, last]) => text.slice(first, last + 1)),
		).toEqual(["/a/g", `\`\${"b"}\``, "// c"]);
	});

	it("keeps a text in use through more scans than the cache holds, evicting the oldest instead (#7928)", () => {
		// guess, #7928: past twice the 256 scans the cache keeps
		const Scans = 600;
		// guess, #7928: well inside the 256 scans the cache keeps
		const TouchEvery = 100;
		const text = 'kept("a", /b/);';
		const spans = inertSpans(text);
		for (let i = 0; i < Scans; i++) {
			inertSpans(`other${i}("x");`);
			// #7928
			if (i % TouchEvery === 0) expect(inertSpans(text)).toBe(spans);
		}
		expect(inertSpans(text)).toBe(spans);
	});
});
