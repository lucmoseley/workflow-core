// @vitest-environment node

import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	readGoverns,
	readTypedGoverns,
	rejoinGoverns,
	splitPath,
	writeGoverns,
} from "./governs-list.mts";
import { loadRegister, requiredFor } from "./rulings.mts";
import { buildPathsLine } from "./rulings-lines.mts";

const REGISTER = loadRegister(path.join(__dirname, "..", ".."));
const GOVERNED = REGISTER.entries.flatMap((entry) =>
	entry.governs.map((element) => ({ entry, element })),
);

const buildTree = (files: Record<string, string[]>) => ({
	has: (file: string) => Object.hasOwn(files, file),
	headings: (file: string) => files[file] ?? [],
});

describe("a governs list written to text and read back (#8441)", () => {
	it("returns every register entry asked for through the Paths: line its own path writes", () => {
		expect(GOVERNED.some((g) => g.element.includes(","))).toBe(true);
		const lost = GOVERNED.filter(
			({ entry, element }) =>
				!requiredFor(REGISTER, buildPathsLine([element])).includes(entry),
		);
		expect(lost.map((g) => g.element)).toEqual([]);
	});

	it("reads the register's whole list back, with a work tree and with none", () => {
		const all = GOVERNED.map((g) => g.element);
		const text = writeGoverns(all);
		expect(readGoverns(text, null)).toEqual(all);
		expect(readGoverns(text, buildTree({}))).toEqual(all);
		const tree = buildTree(
			Object.fromEntries(all.map((g) => [splitPath(g).file, []])),
		);
		expect(readTypedGoverns(text, tree)).toEqual({ governs: all, faults: [] });
	});

	it.each([
		["a comma", "docs/x.md#Doses, 2.5kg", "``docs/x.md#Doses, 2.5kg``"],
		[
			"a comma and a closing code span",
			"docs/x.md#Lives in `tmp/`, not `out/`",
			"`` docs/x.md#Lives in `tmp/`, not `out/` ``",
		],
		[
			"a comma and a double-backtick span",
			"docs/x.md#Use ``a``, then b",
			"```docs/x.md#Use ``a``, then b```",
		],
		["no dot or slash", "LICENSE", "``LICENSE``"],
		["a plain path", "docs/x.md", "docs/x.md"],
		["a code span and no comma", "docs/x.md#Use `a`", "docs/x.md#Use `a`"],
	])(
		"reads an element with %s back whole beside others",
		(_name, element, text) => {
			expect(writeGoverns([element])).toBe(text);
			const list = ["docs/a.md#Rules", element, "docs/b.md"];
			expect(readGoverns(writeGoverns(list), null)).toEqual(list);
			expect(readGoverns(writeGoverns(list), buildTree({}))).toEqual(list);
		},
	);
});

describe("a Paths: line typed by hand, read with no work tree (#8441)", () => {
	it.each([
		["a.js, docs/x.md#Gate", ["a.js", "docs/x.md#Gate"]],
		["`a.js`, `docs/x.md#Gate`", ["a.js", "docs/x.md#Gate"]],
		["`a.js, b.js`", ["a.js", "b.js"]],
		["``docs/x.md#Gate, shut``, b c", ["docs/x.md#Gate, shut", "b c"]],
		["docs/x.md#Gate, LICENSE", ["docs/x.md#Gate", "LICENSE"]],
		["docs/x.md#Gate, b.js (new)", ["docs/x.md#Gate", "b.js (new)"]],
		[
			"docs/x.md#Three plans, one shared config, b.js",
			["docs/x.md#Three plans, one shared config", "b.js"],
		],
		[
			"`docs/x.md#Three plans, one shared config`",
			["docs/x.md#Three plans, one shared config"],
		],
	])("reads %s", (line, want) => {
		expect(readGoverns(line, null)).toEqual(want);
	});
});

describe("a recorded governs list whose heading was split at its commas (#8441)", () => {
	it("joins a path-shaped piece that completes a heading the file holds, and no other", () => {
		const tree = buildTree({ "docs/x.md": ["Doses, 2.5kg"] });
		expect(
			rejoinGoverns(["docs/x.md#Doses", "2.5kg", "gone.js"], tree),
		).toEqual(["docs/x.md#Doses, 2.5kg", "gone.js"]);
		expect(rejoinGoverns(["docs/x.md#Rules", "gone.js"], tree)).toEqual([
			"docs/x.md#Rules",
			"gone.js",
		]);
	});
});
