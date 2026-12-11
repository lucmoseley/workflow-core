// @vitest-environment node

import { describe, expect, it } from "vitest";
import { frontmatterValue, splitFrontmatter } from "./frontmatter.mts";

const BOM = String.fromCharCode(0xfe_ff);

const buildClosed = (text: string, body: string) => ({
	state: "closed",
	text,
	body,
});
const buildNotClosed = (state: string, body: string) => ({ state, body });

describe("splitFrontmatter", () => {
	it.each([
		["LF", "---\na: 1\n---\nbody", buildClosed("a: 1", "body")],
		["CRLF", "---\r\na: 1\r\n---\r\nbody", buildClosed("a: 1", "body")],
		["a BOM", `${BOM}---\na: 1\n---\nbody`, buildClosed("a: 1", "body")],
		[
			"fences with trailing spaces",
			"---  \na: 1\n--- \t\nbody",
			buildClosed("a: 1", "body"),
		],
		[
			"an unclosed block",
			"---\na: 1\nbody",
			buildNotClosed("unclosed", "---\na: 1\nbody"),
		],
		[
			"no frontmatter",
			"# Title\n\nbody",
			buildNotClosed("none", "# Title\n\nbody"),
		],
		[
			"a body --- after a closed block",
			"---\na: 1\n---\nx\n---\ny",
			buildClosed("a: 1", "x\n---\ny"),
		],
		[
			"a --- only below line 1",
			"intro\n---\na: 1\n---\n",
			buildNotClosed("none", "intro\n---\na: 1\n---\n"),
		],
	])("reads %s", (_name, source, expected) => {
		expect(splitFrontmatter(source)).toEqual(expected);
	});
});

describe("frontmatterValue", () => {
	it.each([
		["a plain value", "model: opus", "opus"],
		["a double-quoted value", 'model: "opus"', "opus"],
		["a single-quoted value", "model: 'opus'", "opus"],
		["a mismatched quote as written", "model: \"opus'", "\"opus'"],
		["a lone leading quote as written", 'model: "opus', '"opus'],
		["a trailing comment off a plain value", "model: opus # pinned", "opus"],
		["a quoted value keeping its #", 'model: "a # b"', "a # b"],
		["an empty value", "model:", ""],
		[
			"a quoted value with a trailing comment",
			'model: "opus" # pinned',
			"opus",
		],
		["a comment-only value as empty", "model: # none", ""],
		[
			"a quoted value followed by more text as written",
			'model: "a" b',
			'"a" b',
		],
		["the > block form", "model: >\n  one\n  two\nnext: x", "one two"],
		["the | block form", "model: |\n  one\n  two", "one two"],
		["the >- block form", "model: >-\n  one\n  two", "one two"],
		["the |- block form", "model: |-\n  one\n  two", "one two"],
	])("reads %s", (_name, front, value) => {
		expect(frontmatterValue(`---\n${front}\n---\nbody\n`, "model")).toBe(value);
	});

	it("reads a value from a CRLF file", () => {
		expect(frontmatterValue("---\r\nmodel: opus\r\n---\r\n", "model")).toBe(
			"opus",
		);
	});

	it.each([
		["the key is absent", "---\nname: x\n---\n"],
		["only a longer key shares its prefix", "---\nmodelish: x\n---\n"],
		["the key sits indented under another", "---\nmeta:\n  model: x\n---\n"],
		["the block never closes", "---\nmodel: x\n"],
		["there is no frontmatter", "model: x\n"],
		["the key sits in the body", "---\nname: x\n---\nmodel: x\n"],
	])("returns null where %s", (_name, source) => {
		expect(frontmatterValue(source, "model")).toBeNull();
	});
});
