// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { BoxState, SwitchState } from "./refill-panel.js";
import { buildControlImage } from "./refill-panel-sixel.js";

const ESC = String.fromCharCode(27);
const SIXEL_SIZE = 6;

interface Picture {
	width: number;
	height: number;
	registers: number;
	painted: (string | undefined)[][];
}

const HEAD = new RegExp(`^${ESC}P0;1;0q"1;1;(\\d+);(\\d+)`);

function paintLine(
	painted: Picture["painted"],
	{ top, sixels, colour }: { top: number; sixels: string; colour?: string },
) {
	let x = 0;
	for (const [token, run, char] of sixels.matchAll(/!(\d+)(.)|./g)) {
		const bits = (char ?? token).charCodeAt(0) - 63;
		const end = x + (run ? Number(run) : 1);
		for (; x < end; x++)
			for (let d = 0; d < SIXEL_SIZE; d++)
				if (bits & (1 << d) && painted[top + d]) painted[top + d][x] = colour;
	}
}

function decode(sixel: string): Picture {
	const head = HEAD.exec(sixel);
	if (!head || !sixel.endsWith(`${ESC}\\`))
		throw new Error("not a Sixel image");
	const width = Number(head[1]);
	const height = Number(head[2]);
	const palette = new Map<string, string>();
	const body = sixel
		.slice(head[0].length, -2)
		.replace(/#(\d+);2;(\d+;\d+;\d+)/g, (_, i, rgb) => {
			palette.set(i, rgb.replaceAll(";", ","));
			return "";
		});
	const painted: Picture["painted"] = Array.from({ length: height }, () =>
		new Array(width).fill(undefined),
	);
	body.split("-").forEach((band, i) => {
		for (const line of band.split("$")) {
			const [, register = "", sixels = ""] = /^#(\d+)(.*)$/.exec(line) ?? [];
			paintLine(painted, {
				top: i * SIXEL_SIZE,
				sixels,
				colour: palette.get(register),
			});
		}
	});
	return { width, height, registers: palette.size, painted };
}

function runs(line: (string | undefined)[], colour: string | undefined) {
	const found: [number, number][] = [];
	let start = -1;
	line.forEach((value, x) => {
		const hit = value === colour;
		if (hit && start === -1) start = x;
		if (!hit && start !== -1) {
			found.push([start, x]);
			start = -1;
		}
	});
	if (start !== -1) found.push([start, line.length]);
	return found;
}

const MIDDLE = 10;
const WHITE = "95,95,95";
const OUTLINE = "63,63,63";
const KNOB_OFF = "78,78,78";
const DIM_FILL = "54,54,54";
const DIM_LINE = "43,43,43";

const SWITCH_STATES: SwitchState[] = [
	"on",
	"off",
	"pending",
	"unknown",
	"failed",
];
const BOX_STATES: BoxState[] = ["ticked", "unticked", "pending", "disabled"];

const switchImage = (state: SwitchState, hovered = false) =>
	buildControlImage({ id: "loop", state }, hovered);
const boxImage = (state: BoxState, hovered = false) =>
	buildControlImage({ id: "repo", state }, hovered);

describe("the switch's images", () => {
	it.each(SWITCH_STATES)(
		"draws %s as a 40×20 image over 4 cells, in few enough colours",
		(state) => {
			const { cells, sixel } = switchImage(state);
			const picture = decode(sixel);
			expect(cells).toBe(4);
			expect([picture.width, picture.height]).toEqual([40, 20]);
			expect(picture.registers).toBeLessThanOrEqual(256);
		},
	);

	it("draws off as a 1 px outline, a knob on the left, and an O, at four fifths of the row", () => {
		const { painted } = decode(switchImage("off").sixel);
		const middle = painted[MIDDLE];
		expect(middle[0]).toBe(OUTLINE);
		expect(middle[1]).toBeUndefined();
		expect(middle[31]).toBe(OUTLINE);
		expect(middle[30]).toBeUndefined();
		expect(runs(middle, KNOB_OFF)).toEqual([[4, 12]]);
		const ring = middle.slice(18, 27);
		expect(ring.filter(Boolean).length).toBeGreaterThan(0);
		expect(middle[22]).toBeUndefined();
	});

	it("grows off's knob about the same centre on hover", () => {
		const { painted } = decode(switchImage("off", true).sixel);
		expect(runs(painted[MIDDLE], KNOB_OFF)).toEqual([[3, 13]]);
	});

	it("draws on as a filled track, a knob on the right, and an I", () => {
		const { painted } = decode(switchImage("on").sixel);
		const middle = painted[MIDDLE];
		expect(middle.slice(20, 28).every((p) => p === undefined)).toBe(true);
		expect(middle[18]).toBe(WHITE);
		expect(middle[29]).toBe(WHITE);
		expect(middle[31]).toBe(WHITE);
		expect(runs(middle.slice(5, 16), WHITE).length).toBe(2);
	});

	it("grows on's knob on hover", () => {
		const { painted } = decode(switchImage("on", true).sixel);
		expect(painted[MIDDLE].slice(19, 29).every((p) => p === undefined)).toBe(
			true,
		);
		expect(painted[MIDDLE][17]).toBe(WHITE);
		expect(painted[MIDDLE][30]).toBe(WHITE);
	});

	it("draws pending as a dim track and a centred knob, hover or not", () => {
		const { painted } = decode(switchImage("pending").sixel);
		expect(painted[MIDDLE][0]).toBe(DIM_LINE);
		expect(runs(painted[MIDDLE], DIM_FILL)).toEqual([[12, 20]]);
		expect(switchImage("pending", true).sixel).toBe(
			switchImage("pending").sixel,
		);
	});

	it("draws unknown as a dim track with nothing in it", () => {
		const { painted } = decode(switchImage("unknown").sixel);
		expect(painted[MIDDLE][0]).toBe(DIM_LINE);
		expect(painted[MIDDLE].slice(1, 31).every((p) => p === undefined)).toBe(
			true,
		);
	});

	it("draws failed as a white track and a mark, with no knob to read as a side", () => {
		const { painted } = decode(switchImage("failed").sixel);
		expect(painted[MIDDLE][0]).toBe(WHITE);
		expect(runs(painted[MIDDLE], WHITE)).toEqual([
			[0, 1],
			[31, 32],
		]);
		expect(painted[MIDDLE][15]).toBeDefined();
		expect(painted[MIDDLE][16]).toBeDefined();
	});

	it("uses neither blue nor yellow: every colour is a grey", () => {
		const makers = [
			...SWITCH_STATES.map(
				(state) => (hovered: boolean) => switchImage(state, hovered),
			),
			...BOX_STATES.map(
				(state) => (hovered: boolean) => boxImage(state, hovered),
			),
		];
		for (const make of makers)
			for (const hovered of [false, true])
				for (const [, r, g, b] of make(hovered).sixel.matchAll(
					/;2;(\d+);(\d+);(\d+)/g,
				))
					expect(new Set([r, g, b]).size).toBe(1);
	});
});

describe("the tick box's images", () => {
	it.each(BOX_STATES)("draws %s as a 20×20 image over 2 cells", (state) => {
		const { cells, sixel } = boxImage(state);
		const picture = decode(sixel);
		expect(cells).toBe(2);
		expect([picture.width, picture.height]).toEqual([20, 20]);
	});

	it.each(BOX_STATES)("leaves %s clear of the row above and below", (state) => {
		const { painted } = decode(boxImage(state).sixel);
		for (const y of [0, 1, 18, 19])
			expect(painted[y].every((p) => p === undefined)).toBe(true);
	});

	it("draws unticked as a 1 px outline, brighter under the pointer", () => {
		const middle = decode(boxImage("unticked").sixel).painted[MIDDLE];
		expect(runs(middle, OUTLINE)).toEqual([
			[0, 1],
			[15, 16],
		]);
		const hovered = decode(boxImage("unticked", true).sixel).painted[MIDDLE];
		expect(runs(hovered, WHITE)).toEqual([
			[0, 1],
			[15, 16],
		]);
	});

	it("draws ticked as a filled box with a tick cut from it, the fill stepping on hover", () => {
		const { painted } = decode(boxImage("ticked").sixel);
		expect(painted[MIDDLE][0]).toBe(WHITE);
		expect(painted[MIDDLE][4]).toBeUndefined();
		expect(painted[MIDDLE][8]).toBeUndefined();
		const hovered = decode(boxImage("ticked", true).sixel).painted;
		expect(hovered[MIDDLE][0]).not.toBe(WHITE);
		expect(hovered[MIDDLE][0]).toBeDefined();
	});

	it("draws pending as a dim fill with no tick", () => {
		const { painted } = decode(boxImage("pending").sixel);
		expect(runs(painted[MIDDLE], DIM_FILL)).toEqual([[0, 16]]);
	});

	it("draws disabled as a dim outline and a dash, unchanged by hover", () => {
		const { painted } = decode(boxImage("disabled").sixel);
		expect(painted[MIDDLE][0]).toBe(DIM_LINE);
		expect(painted[MIDDLE].slice(5, 11).every(Boolean)).toBe(true);
		expect(boxImage("disabled", true).sixel).toBe(boxImage("disabled").sixel);
	});
});
