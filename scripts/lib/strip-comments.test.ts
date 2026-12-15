// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	blankComments,
	blankInert,
	bracketClose,
	lexedSoFar,
	scanJs,
	stripComments,
} from "./strip-comments.js";

const inertText = (source: string) =>
	scanJs(source).inert.map(([start, end]) => source.slice(start, end));

const commentText = (source: string) =>
	scanJs(source).comments.map(([start, end]) => source.slice(start, end));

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
		expect(inertText(source)).toEqual([
			"/x/g",
			`\`\${/* c */ "y"}\``,
			"// z",
			"`open",
		]);
	});

	it("lists a template's text apart from the code in its placeholders, and the strings and comments inside them, but no regex (#7585)", () => {
		const source = `a(\`t\${b + "s"}u\${\`v\`}\`, /r/) // z`;
		expect(
			scanJs(source).textSpans.map(([start, end]) => source.slice(start, end)),
		).toEqual(["`t${", '"s"', "}u${", "`v`", "}`", "// z"]);
	});

	it("reads a leading #! line as a comment, and #! anywhere else as code (#7887)", () => {
		const source = "#!node/x\nconst a = b /c/ 2;\n#!/e/";
		expect(commentText(source)).toEqual(["#!node/x"]);
		expect(inertText(source)).toEqual(["#!node/x", "/e/"]);
		expect(commentText(` ${source}`)).toEqual([]);
	});
});

describe("scanJs regex or division (#7665)", () => {
	it.each([
		["a++ / 2; f(); 3 / 4"],
		["a-- / 2; f(); 3 / 4"],
		["a! / 2; f(); 3 / 4"],
		["x = {\n  a: 1\n}\n/ 2; f(); 3 / 4"],
		["a.in / 2; f(); 3 / 4"],
		["a?.return / 2; f(); 3 / 4"],
		["f(x) / 2; g(); 3 / 4"],
		["x = c ? {} : {}\n/ 2; f(); 3 / 4"],
		["f(c ? {} : {\n}\n/ 2); g(); 3 / 4"],
		["x = { a: c ? {} : {} }\n/ 2; f(); 3 / 4"],
	])("reads a slash as division in %j", (source) => {
		expect(inertText(source)).toEqual([]);
	});

	it.each([
		['if (x) /"/.test(y); "z"', ['/"/', '"z"']],
		["while (x) /`/.test(y); `z`", ["/`/", "`z`"]],
		["if (a) { b }\n/'/.test(c); 'z'", ["/'/", "'z'"]],
		["x = !/'/.test(y); 'z'", ["/'/", "'z'"]],
		["f(() => /'/); 'z'", ["/'/", "'z'"]],
		["switch (a) { case 1: {}\n/'/.test(c); 'z' }", ["/'/", "'z'"]],
		["x = a ?? b\nlbl: {}\n/'/.test(c); 'z'", ["/'/", "'z'"]],
		["class A<T> {}\n/'/.test(c); 'z'", ["/'/", "'z'"]],
		["function f(): Promise<void> {\n}\n/'/.test(c); 'z'", ["/'/", "'z'"]],
		["lbl: { a() }\n/'/.test(c); 'z'", ["/'/", "'z'"]],
		["x = a\n!/'/.test(y); 'z'", ["/'/", "'z'"]],
		["for await (const a of b) /'/.test(a); 'z'", ["/'/", "'z'"]],
		["f(...typeof /'/); 'z'", ["/'/", "'z'"]],
	])("reads a slash as a regex in %j", (source, inert) => {
		expect(inertText(source)).toEqual(inert);
	});

	it("reads JSX text as text, its expressions and attribute strings as code", () => {
		const source = [
			'const A = () => <p title="t">don\'t {a ? "b" : <i>c\'s</i>}</p>;',
			"process.env.X = '1';",
		].join("\n");
		expect(
			scanJs(source).textSpans.map(([start, end]) => source.slice(start, end)),
		).toEqual(['"t"', "don't ", '"b"', "c's", "'1'"]);
	});

	it("reads a type assertion with no closing tag as code", () => {
		expect(inertText("x = <T>y / 2; 3 / 4")).toEqual([]);
	});

	it.each([["<T,>"], ["<T = unknown>"], ["<T extends U>"], ["<const T,>"]])(
		"reads the generic arrow %s as code where a closing tag of its name follows",
		(params) => {
			const source = `f = ${params}(x: T) => x / 2; g = <T>a's</T>;`;
			expect(inertText(source)).toEqual(["a's"]);
		},
	);

	it("reads a self-closing element inside JSX, and a fragment", () => {
		const source = "a = <p>a<br />b's</p>; b = <>it's</>; 'c'";
		expect(inertText(source)).toEqual(["a", "b's", "it's", "'c'"]);
	});

	it("reads a JSX attribute string with no escapes", () => {
		const source = `a = <p title="C:\\">it's</p>; 'c'`;
		expect(inertText(source)).toEqual(['"C:\\"', "it's", "'c'"]);
	});
});

describe("scanJs function expressions and JSX shapes (#7797)", () => {
	it.each([
		["x = function () {}\n/ 2; f(); 3 / 4"],
		["x = function* g({ a } = {}) { if (a) {} }\n/ 2; f(); 3 / 4"],
		["f(function () {}\n/ 2); g(); 3 / 4"],
		["x = class A extends B {}\n/ 2; f(); 3 / 4"],
		["x = { a: function () {} }\n/ 2; f(); 3 / 4"],
		["x = async function () {}\n/ 2; f(); 3 / 4"],
		["x = () => function () {}\n/ 2; f(); 3 / 4"],
		["x = function (): { a: 1 } {}\n/ 2; f(); 3 / 4"],
		["x = class extends B<{ a: 1 }> {}\n/ 2; f(); 3 / 4"],
		["x = class A<T extends { a: 1 }> {}\n/ 2; f(); 3 / 4"],
		["x = function (): [{ a: 1 }] {}\n/ 2; f(); 3 / 4"],
		["x = function (): () => { a: 1 } {}\n/ 2; f(); 3 / 4"],
		["x = function (): T extends U ? { a: 1 } : { b: 2 } {}\n/ 2; f(); 3 / 4"],
		["x = function (a): a is { b: 1 } {}\n/ 2; f(); 3 / 4"],
		["x = class implements I<[{ a: 1 }]> {}\n/ 2; f(); 3 / 4"],
		["x = class A<T = {}> {}\n/ 2; f(); 3 / 4"],
		["a = <Icon /> / 2; f(); 3 / 4"],
		["a = <Icon d={x}\n/> / 2; f(); 3 / 4"],
		["x = <Array<T>>y / 2; 3 / 4"],
	])("reads a slash as division in %j", (source) => {
		expect(inertText(source)).toEqual([]);
	});

	it.each([
		["function f() {}\n/'/.test(c); 'z'"],
		["class A {}\n/'/.test(c); 'z'"],
		["function f() {\n  return\n  {}\n/'/.test(c); 'z'\n}"],
		["async function f() {}\n/'/.test(c); 'z'"],
		["x = async\nfunction f() {}\n/'/.test(c); 'z'"],
		["x = { function: 1 }\nif (a) { {} }\n/'/.test(c); 'z'"],
	])("reads a slash as a regex in %j", (source) => {
		expect(inertText(source)).toEqual(["/'/", "'z'"]);
	});

	it("reads a comment holding a line break after return as one, so the brace opens a block", () => {
		const source = "return /* c\n */ {}\n/'/.test(c); 'z'";
		expect(inertText(source)).toEqual(["/* c\n */", "/'/", "'z'"]);
	});

	it.each([
		["a = <Sel<O> v={x}>it's</Sel>; 'c'"],
		["a = <div>it's</div\n>; 'c'"],
	])("reads JSX text as text in %j", (source) => {
		expect(inertText(source)).toEqual(["it's", "'c'"]);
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

describe("lexedSoFar (#7929)", () => {
	const lexedBy = (lex: () => unknown) => {
		const before = lexedSoFar();
		lex();
		return lexedSoFar() - before;
	};

	it("counts every character scanJs steps over", () => {
		expect(lexedBy(() => scanJs("a + b"))).toBe(5);
	});

	it("counts bracketClose up to its close, or the whole text when none closes", () => {
		expect(lexedBy(() => bracketClose("(a) tail"))).toBe(3);
		expect(lexedBy(() => bracketClose("(a, (b)"))).toBe(7);
	});

	it("leaves the blanking helpers uncounted, as #7924's threshold was measured", () => {
		expect(
			lexedBy(() => {
				blankComments("x // y");
				blankInert("'s'");
				stripComments("/* c */");
			}),
		).toBe(0);
	});
});
