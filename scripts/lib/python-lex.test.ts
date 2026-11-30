// @vitest-environment node
import { describe, expect, it } from "vitest";
import { logicalLines, tokenize } from "./python-lex.js";

const strings = (source: string) =>
	tokenize(source)
		.tokens.filter((t) => t.type === "str")
		.map((t) => [t.text, Boolean(t.f)]);

const lineTexts = (source: string) =>
	logicalLines(tokenize(source).tokens).map((l) =>
		l.map((t) => t.text).join(" "),
	);

describe("tokenize (#6060)", () => {
	it("reads triple-quoted, prefixed and escaped strings as one token each", () => {
		expect(
			strings('a = """x\n"y"\n"""\nb = rb\'\\\\\'\nc = f"{d}"\ne = "q\\"r"\n'),
		).toEqual([
			['x\n"y"\n', false],
			["\\\\", false],
			["{d}", true],
			['q\\"r', false],
		]);
	});

	it("keeps a comment out of the tokens, and a # inside a string in them", () => {
		const { tokens, comments } = tokenize('x = "#a"  # b\n');
		expect(tokens.map((t) => t.text)).toEqual(["x", "=", "#a", "\n"]);
		expect(comments.map((c) => c.text)).toEqual([" b"]);
	});

	it("ends a logical line at a newline outside brackets, a semicolon, and not at a continuation", () => {
		expect(lineTexts("a = (1,\n 2)\nb = 1; c = 2\nd = 1 + \\\n 2\n")).toEqual([
			"a = ( 1 , 2 )",
			"b = 1",
			"c = 2",
			"d = 1 + 2",
		]);
	});

	it("records a logical line's indent on its first token", () => {
		const [, body] = logicalLines(tokenize("def f():\n    return 1\n").tokens);
		expect(body?.[0]?.indent).toBe(4);
	});
});
