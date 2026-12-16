// @vitest-environment node
import { describe, expect, it } from "vitest";
import { MIRRORED_FILE, MIRRORED_SECTIONS } from "./machine-mirrored-rules.js";
import { pooledSize } from "./pooled-size.mts";

const STYLE = ".claude/output-styles/voice.md";
const size = (text: string, rel = "CLAUDE.md") =>
	pooledSize(rel, text, STYLE).pooled;

describe("pooledSize counts delivered bytes (#8223)", () => {
	it("drops an own-line comment with its newline", () => {
		expect(size("a\n  <!-- gone -->  \nb\n")).toBe(Buffer.byteLength("a\nb\n"));
	});

	it("keeps a trailing comment on a text line", () => {
		const text = "rule <!-- citation-exempt: #1 -->\n";
		expect(size(text)).toBe(Buffer.byteLength(text));
	});

	it("keeps a comment inside a fenced block", () => {
		const text = "```\n<!-- kept -->\n```\n";
		expect(size(text)).toBe(Buffer.byteLength(text));
	});

	it("keeps every comment in the active output style", () => {
		const text = "a\n<!-- kept -->\n";
		expect(size(text, STYLE)).toBe(Buffer.byteLength(text));
	});

	it("keeps a comment spanning several lines", () => {
		const text = "<!-- one\ntwo -->\n";
		expect(size(text)).toBe(Buffer.byteLength(text));
	});

	it("keeps a comment indented as a code block", () => {
		const text = "    <!-- kept -->\n";
		expect(size(text)).toBe(Buffer.byteLength(text));
	});

	it("measures the mirrored sections on delivered text", () => {
		const section = `## ${MIRRORED_SECTIONS[0]}\n\n<!-- gone -->\nrule\n`;
		expect(
			pooledSize(MIRRORED_FILE, `## Other\n\nx\n${section}`, STYLE),
		).toEqual({
			pooled: Buffer.byteLength("## Other\n\nx\n"),
			mirrored: Buffer.byteLength(`## ${MIRRORED_SECTIONS[0]}\n\nrule\n`),
		});
	});
});
