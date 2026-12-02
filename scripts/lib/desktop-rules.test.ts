// @vitest-environment node
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	createStateStore,
	dHash,
	hamming,
	isSparse,
	parseKey,
	refusal,
	treeKey,
} from "./desktop-rules.js";
import { readRecording } from "./windows-tool-recording-testkit";

const recorded = (
	readRecording(
		path.join(__dirname, "..", "fixtures", "desktop-helper.json"),
	) as { responses: Record<string, Record<string, unknown>> }
).responses;

describe("refused windows, on recorded facts", () => {
	it.each([
		["terminal", "keys"],
		["terminal", "click"],
		["runDialog", "act"],
		["runDialog", "keys"],
		["explorerAddressBar", "act"],
		["explorerAddressBar", "click"],
	] as const)("refuses %s for %s", (window, kind) => {
		expect(refusal(recorded[window] ?? {}, kind)).toMatch(/takes? no input/);
	});

	it("allows Explorer's search box, in the same window as the address bar", () => {
		expect(refusal(recorded.explorerSearchBox ?? {}, "act")).toBeNull();
		expect(refusal(recorded.explorerSearchBox ?? {}, "click")).toBeNull();
	});

	it("refuses keystrokes while focus sits inside the address bar", () => {
		const bar = recorded.explorerAddressBar as {
			targetChain: { automationId?: string; className?: string }[];
		};
		const typing = {
			...recorded.explorerSearchBox,
			focusChain: [
				{ type: "Edit", automationId: "TextBox", className: "TextBox" },
				...bar.targetChain,
			],
		};
		expect(refusal(typing, "keys")).toMatch(/address bar/);
	});

	it.each([
		"powershell.exe",
		"cmd.exe",
		"wsl.exe",
		"WindowsTerminal.exe",
		"consent.exe",
	])("refuses every input to a %s window", (process) => {
		for (const kind of ["act", "click", "keys"] as const)
			expect(refusal({ process, className: "Any" }, kind)).not.toBeNull();
	});

	it("allows an ordinary explorer dialog that is not the Run dialog", () => {
		expect(
			refusal(
				{ process: "explorer.exe", className: "#32770", childIds: ["1", "2"] },
				"act",
			),
		).toBeNull();
	});
});

describe("keys", () => {
	it("parses modifiers and a key", () => {
		expect(parseKey("ctrl+shift+s")).toEqual({ vk: 0x53, mods: [0x11, 0x10] });
		expect(parseKey("Enter")).toEqual({ vk: 0x0d, mods: [] });
	});

	it("never offers the Windows key", () => {
		expect(parseKey("win+r")).toHaveProperty("why");
		expect(parseKey("ctrl+fn")).toHaveProperty("why");
	});
});

const buildElement = (over: Record<string, unknown> = {}) => ({
	depth: 1,
	type: "Button",
	name: "Save",
	automationId: "save",
	enabled: true,
	rect: [10, 10, 80, 20],
	focused: false,
	...over,
});

describe("screen state", () => {
	const tree = [
		buildElement({ depth: 0, type: "Window", name: "App" }),
		buildElement(),
		buildElement({ name: "Open", automationId: "open" }),
	];

	it("ignores rectangles, focus and the caret", () => {
		const moved = tree.map((e, i) => ({
			...e,
			rect: [i * 7, 3, 99, 40],
			focused: i === 1,
			caret: 12,
		}));
		expect(treeKey(moved)).toBe(treeKey(tree));
	});

	it("changes with a toggle, selection, expand or enabled state, or a name", () => {
		const base = treeKey(tree);
		for (const over of [
			{ toggle: "On" },
			{ selected: true },
			{ expand: "Expanded" },
			{ enabled: false },
			{ name: "Saved" },
		])
			expect(treeKey([tree[0], { ...tree[1], ...over }, tree[2]])).not.toBe(
				base,
			);
	});

	it("calls a tree sparse under 5 named elements", () => {
		expect(
			isSparse([
				buildElement(),
				buildElement(),
				buildElement(),
				buildElement(),
			]),
		).toBe(true);
		expect(
			isSparse([
				buildElement(),
				buildElement(),
				buildElement(),
				buildElement(),
				buildElement(),
				buildElement({ name: "" }),
			]),
		).toBe(false);
	});

	it("takes a 64-bit dHash and counts Hamming distance", () => {
		const gray = Array.from({ length: 72 }, (_, i) => (i * 37) % 255);
		const h = dHash(gray);
		expect(h < BigInt(2) ** BigInt(64)).toBe(true);
		expect(hamming(h, h)).toBe(0);
		expect(hamming(BigInt(0b1011), BigInt(0))).toBe(3);
	});
});

describe("the state store", () => {
	const A = { kind: "tree", key: "a" } as const;
	const B = { kind: "tree", key: "b" } as const;

	it("stops on a state's third sighting, and stays stopped", () => {
		const store = createStateStore();
		expect(store.record(A).stopped).toBe(false);
		expect(store.record(B).stopped).toBe(false);
		expect(store.record(A).stopped).toBe(false);
		expect(store.record(B).stopped).toBe(false);
		expect(store.record(A).stopped).toBe(true);
		expect(store.record({ kind: "tree", key: "c" }).stopped).toBe(true);
	});

	it("counts acts on one unchanged screen as one sighting", () => {
		const store = createStateStore();
		for (let i = 0; i < 6; i++) expect(store.record(A).stopped).toBe(false);
	});

	it("treats dHashes within distance 4 as one state, and 5 apart as two", () => {
		const near = createStateStore();
		const x = { kind: "dhash", hash: BigInt(0) } as const;
		const four = { kind: "dhash", hash: BigInt(0b1111) } as const;
		near.record(x);
		near.record(B);
		near.record(four);
		near.record(B);
		expect(near.record(x).stopped).toBe(true);

		const far = createStateStore();
		const five = { kind: "dhash", hash: BigInt(0b1_1111) } as const;
		far.record(x);
		far.record(B);
		far.record(five);
		far.record(B);
		expect(far.record(x).stopped).toBe(false);
	});
});
