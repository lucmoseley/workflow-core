// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildFrame } from "./refill-panel.js";
import { buildScreenLines } from "./screen-lines.js";

const ESC = "\u001b";

describe("buildScreenLines", () => {
	it("places text where the cursor moves, styling dropped", () => {
		const frame = `${ESC}[2;3H${ESC}[1m${ESC}[38;2;1;2;3mHi${ESC}[0m${ESC}[K${ESC}[4;1Hthere`;
		expect(buildScreenLines(frame, 5)).toEqual(["", "  Hi", "", "there"]);
	});

	it("erases to the line's end and below the cursor", () => {
		const frame = `${ESC}[1;1Habcdef${ESC}[2;1Hzzz${ESC}[1;3H${ESC}[K`;
		expect(buildScreenLines(frame, 3)).toEqual(["ab", "zzz"]);
		expect(buildScreenLines(`${frame}${ESC}[J`, 3)).toEqual(["ab"]);
	});

	it("skips an image to its terminator", () => {
		const frame = `${ESC}[1;1Hab${ESC}Pq#0;2;0;0;0~~${ESC}\\cd`;
		expect(buildScreenLines(frame, 1)).toEqual(["abcd"]);
	});

	it("shows a frame's rows as the pane would, cut at its margin-less width", () => {
		const rows: Parameters<typeof buildFrame>[0] = [
			{ text: "Refill loop  [on]", role: "name", pointed: true },
			{ text: "a row far longer than the pane is wide", role: "secondary" },
		];
		const lines = buildScreenLines(buildFrame(rows, 20, 10), 10);
		expect(lines).toEqual(["", "❯ Refill loop  [o…", "  a row far longe…"]);
	});
});
