// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	blankComments,
	blankInert,
	bracketClose,
	scanJs,
	stripComments,
} from "./strip-comments.js";

describe("stripComments", () => {
	it("drops line and block comments and keeps a comment opener inside a string", () => {
		expect(stripComments('a /* c */ "/* k */" // x\nb')).toBe(
			'a  "/* k */" \nb',
		);
	});

	it("reads a quote inside a regex literal as no string (#3001)", () => {
		expect(stripComments("const r = /[$`'\"]/; /* gone */ x")).toBe(
			"const r = /[$`'\"]/;  x",
		);
	});

	it("reads a slash after a name as division", () => {
		expect(stripComments("const h = w / 2; // gone\nk")).toBe(
			"const h = w / 2; \nk",
		);
	});
});

describe("blankComments", () => {
	it("blanks comments to spaces and keeps every offset and line break (#3634)", () => {
		const source = 'a /* c\n d */ "//k" // x\nb';
		const out = blankComments(source);
		expect(out).toBe('a     \n      "//k"     \nb');
		expect(out).toHaveLength(source.length);
	});

	it("leaves a comment opener inside a string or regex literal alone", () => {
		const source = 'f("a // b", /\\/*/, /\\//);';
		expect(blankComments(source)).toBe(source);
	});

	it("reads code below an apostrophe in JSX text, keeping a glob and blanking a comment (#3659)", () => {
		const source = [
			"const A = () => <p>don't</p>;",
			"const G = 'scripts/*.js'; // x",
			'const ROOT = path.join(__dirname, "..", "..");',
		].join("\n");
		expect(blankComments(source)).toBe(source.replace("// x", "    "));
	});
});

describe("blankInert", () => {
	it("blanks comments, strings, templates and regex literals, keeping offsets and line breaks", () => {
		const source = `f("x", \`a\n\${b}\`, /c/); // d\ng()`;
		const out = blankInert(source);
		expect(out).toBe("f(   ,   \n     ,    );     \ng()");
		expect(out).toHaveLength(source.length);
	});
});

describe("scanJs", () => {
	it("returns a template whole, the literals in its placeholders inside it", () => {
		const source = `f(\`a \${b ? \`x\${"y"}\` : "z"} c\`, "d")`;
		expect(scanJs(source).literals.map((l) => l.raw)).toEqual([
			`\`a \${b ? \`x\${"y"}\` : "z"} c\``,
			'"d"',
		]);
	});

	it("places each literal at its offset in the source", () => {
		const source = 'x = "a"; /* "no" */ y = `b`';
		for (const { at, raw } of scanJs(source).literals)
			expect(source.slice(at, at + raw.length)).toBe(raw);
		expect(scanJs(source).literals).toHaveLength(2);
	});

	it("lists the stretches that are not code once each, a template whole and an unclosed one to the end (#3667)", () => {
		const source = `a(/x/g, \`\${/* c */ "y"}\`) // z\n\`open`;
		expect(
			scanJs(source).inert.map(([start, end]) => source.slice(start, end)),
		).toEqual(["/x/g", `\`\${/* c */ "y"}\``, "// z", "`open"]);
	});

	it("lists a template's text apart from the code in its placeholders, and the strings and comments inside them, but no regex (#7585)", () => {
		const source = `a(\`t\${b + "s"}u\${\`v\`}\`, /r/) // z`;
		expect(
			scanJs(source).textSpans.map(([start, end]) => source.slice(start, end)),
		).toEqual(["`t${", '"s"', "}u${", "`v`", "}`", "// z"]);
	});
});

describe("bracketClose", () => {
	it("closes the opening bracket past strings, comments, regexes and templates (#7239)", () => {
		const text = `(a, ")", /* ) */ /\\)/, \`)\${(b)}\`, [c])`;
		expect(bracketClose(text)).toBe(text.length);
	});

	it("stops at the close whatever follows it", () => {
		expect(bracketClose("(a) + `never closed")).toBe(3);
	});

	it("returns -1 for a bracket never closed", () => {
		expect(bracketClose("(a, (b)")).toBe(-1);
	});
});
