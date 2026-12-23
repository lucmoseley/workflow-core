// @vitest-environment node
import { describe, expect, it } from "vitest";
import { codeSpans, replaceCodeSpans } from "./secret-ask.js";

describe("codeSpans", () => {
	it("reads fenced blocks and the inline spans outside them, in text order", () => {
		expect(codeSpans("a `x`\n```\n`y`\n```\nb `z`")).toEqual([
			{ kind: "inline", index: 2, text: "`x`" },
			{ kind: "fence", index: 6, text: "```\n`y`\n```" },
			{ kind: "inline", index: 20, text: "`z`" },
		]);
	});

	it("keeps adjacent fenced blocks apart", () => {
		expect(codeSpans("```\na\n```\n~~~\nb\n~~~").map((s) => s.text)).toEqual([
			"```\na\n```",
			"~~~\nb\n~~~",
		]);
	});

	it("runs an unclosed fence to the end", () => {
		expect(codeSpans("a\n```\nb\n")).toEqual([
			{ kind: "open-fence", index: 2, text: "```\nb\n" },
		]);
	});

	it("reads a list item's fence as one block", () => {
		expect(codeSpans("- ```sh\n  `x`\n  ```").map((s) => s.text)).toEqual([
			"- ```sh\n  `x`\n  ```",
		]);
		expect(codeSpans("1. ```sh\n   `x`\n   ```").map((s) => s.text)).toEqual([
			"1. ```sh\n   `x`\n   ```",
		]);
	});

	it("replaces each span in place", () => {
		expect(replaceCodeSpans("a `x`\n```\ny\n```\nb", (s) => s.kind)).toBe(
			"a inline\nfence\nb",
		);
	});
});
