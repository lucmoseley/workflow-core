// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	fenceBlocks,
	fenceOpen,
	fenceRun,
	isFenceClose,
	isFencedAt,
	withoutFences,
} from "./markdown-fence.mts";

describe("markdown-fence", () => {
	it("closes only on the opener's character, at least as long, with nothing after it", () => {
		expect(isFenceClose("````", "```")).toBe(false);
		expect(isFenceClose("```", "~~~")).toBe(false);
		expect(isFenceClose("```", "```` ")).toBe(true);
		expect(isFenceClose("```", "``` js")).toBe(false);
	});

	it("opens on a list item's fence but never closes on one", () => {
		expect(fenceRun("- ```js")).toBe("```");
		expect(isFenceClose("```", "- ```")).toBe(false);
	});

	it("opens on a numbered item's fence but never closes on one", () => {
		expect(fenceOpen("1. ```sh")).toEqual({ run: "```", info: "sh" });
		expect(fenceOpen("12) ~~~")).toEqual({ run: "~~~", info: "" });
		expect(fenceRun("1234567890. ```")).toBeNull();
		expect(isFenceClose("```", "1. ```")).toBe(false);
		expect(isFenceClose("~~~", "2) ~~~")).toBe(false);
	});

	it("reads no fence in a backtick run whose info string holds a backtick", () => {
		expect(fenceRun("```a`b")).toBeNull();
		expect(fenceRun("~~~a`b")).toBe("~~~");
	});

	it("drops fenced lines, opener and closer included", () => {
		expect(withoutFences("a\n````\n```\nb\n````\nc")).toBe("a\nc");
	});

	it("reads a fence on a CRLF line", () => {
		expect(withoutFences("a\r\n```js\r\nb\r\n```\r\nc")).toBe("a\r\nc");
	});

	it("tells whether an index sits inside a fence", () => {
		const text = "a\n```\nb\n```\nc";
		expect(isFencedAt(text, text.indexOf("b"))).toBe(true);
		expect(isFencedAt(text, text.indexOf("c"))).toBe(false);
	});

	it("bounds each fenced block, an unclosed one marked open", () => {
		expect(fenceBlocks(["a", "```", "b", "```", "~~~", "c"])).toEqual([
			{ start: 1, end: 3, closed: true },
			{ start: 4, end: 5, closed: false },
		]);
	});
});
