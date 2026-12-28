// @vitest-environment node

import { describe, expect, it } from "vitest";
import { dir, seed, writeFile } from "./record-ruling-testkit.ts";
import { readRegovern, resolveRegovern } from "./regovern-mode.mts";
import {
	ANCHOR,
	buildRegister,
	HELD,
	seedHeld,
	seedHeldWithout,
} from "./regovern-testkit.ts";
import { buildEntry } from "./rulings-testkit.ts";
import type { Lists } from "./rulings-write.mts";
import { readTexts } from "./rulings-write.mts";

const resolve = (ids: string, lists: Lists) => {
	const asked = readRegovern(dir, { "--regovern": ids }, lists);
	return "faults" in asked
		? asked
		: resolveRegovern(dir, readTexts(dir), asked);
};

const refuse = (ids: string, lists: Lists) => {
	const got = resolve(ids, lists);
	return "faults" in got ? got.faults.join("\n") : "";
};

const readRegoverned = (lists: Lists) => {
	const got = resolve("R9-1", lists);
	return "faults" in got ? got.faults.join("\n") : got.texts.register;
};

describe("what --regovern makes an entry govern (#8589)", () => {
	it("moves a path to a renamed heading of a file that carries the anchor", () => {
		seedHeld();
		writeFile("docs/a.md", `# New name\n\nA rule. <!-- ${ANCHOR} -->\n`);
		expect(
			readRegoverned({
				"--move-path": ["docs/a.md#Old name -> docs/a.md#New name"],
			}),
		).toBe(buildRegister("src/old.ts", "docs/a.md#New name", "src/kept.ts"));
	});

	it("drops a path whose file is gone", () => {
		seedHeldWithout("src/old.ts");
		expect(readRegoverned({ "--drop-path": ["src/old.ts"] })).toBe(
			buildRegister("docs/a.md#Old name", "src/kept.ts"),
		);
	});

	it.each([
		[
			"a heading into one it governs, in a file that carries the anchor",
			["docs/a.md#One -> docs/a.md#Two"],
			["src/a.ts", "src/b.ts", "docs/a.md#Two"],
		],
		[
			"two files into one",
			["src/a.ts -> src/c.ts", "src/b.ts -> src/c.ts"],
			["src/c.ts", "docs/a.md#One", "docs/a.md#Two"],
		],
	])("merges %s", (_, moves, governs) => {
		writeFile("docs/a.md", `# Two\n\nA rule. <!-- ${ANCHOR} -->\n`);
		writeFile("src/c.ts");
		const held = ["src/a.ts", "src/b.ts", "docs/a.md#One", "docs/a.md#Two"];
		seed([buildEntry("R9-1", { governs: held })]);
		const register = readRegoverned({ "--move-path": moves });
		expect(JSON.parse(register).governs).toEqual(governs);
	});
});

describe("what --regovern refuses (#8589)", () => {
	it.each([
		["inline", () => writeFile("src/old.ts", `a(); // ${ANCHOR}\n`)],
		[
			"in anchors.jsonl",
			() =>
				writeFile(
					".claude/rulings/anchors.jsonl",
					`${JSON.stringify({ path: "src/old.ts", text: "a();", ids: ["R9-1"] })}\n`,
				),
		],
	])(
		"a drop, or a move away, where the file carries the anchor %s",
		(_, anchor) => {
			seedHeld();
			anchor();
			const why = `src/old.ts still carries ${ANCHOR}`;
			expect(refuse("R9-1", { "--drop-path": ["src/old.ts"] })).toContain(why);
			expect(
				refuse("R9-1", { "--move-path": ["src/old.ts -> src/new.ts"] }),
			).toContain(why);
		},
	);

	it("a change that leaves no governed path", () => {
		seedHeld();
		expect(
			refuse("R9-1", { "--drop-path": HELD.governs as string[] }),
		).toContain("R9-1 would govern nothing");
	});

	it("a path or heading the work tree does not hold", () => {
		seedHeld();
		const faults = refuse("R9-1", {
			"--add-path": ["src/none.ts"],
			"--move-path": ["docs/a.md#Old name -> docs/a.md#No such"],
		});
		expect(faults).toContain("src/none.ts is not a file in the work tree");
		expect(faults).toContain('docs/a.md holds no heading "No such"');
	});

	it.each<[string, string, Lists, string]>([
		[
			"an entry not in force",
			"R7-7",
			{ "--add-path": ["src/new.ts"] },
			"R7-7 is not an entry in force",
		],
		[
			"a drop of a path not governed",
			"R9-1",
			{ "--drop-path": ["src/new.ts"] },
			"R9-1 does not govern src/new.ts; it governs src/old.ts",
		],
		[
			"a path added and dropped at once",
			"R9-1",
			{ "--add-path": ["src/new.ts"], "--drop-path": ["src/new.ts"] },
			"src/new.ts is named twice in one change",
		],
		[
			"a move with no arrow",
			"R9-1",
			{ "--move-path": ["src/old.ts"] },
			'--move-path "src/old.ts" must be',
		],
		["no change", "R9-1", {}, "--regovern takes at least one of --add-path"],
		[
			"another mode's flag",
			"R9-1",
			{ "--add-path": ["src/new.ts"], "--new-key": ["a=b"] },
			"--regovern does not take --new-key",
		],
	])("%s", (_, ids, lists, why) => {
		seedHeld();
		expect(refuse(ids, lists)).toContain(why);
	});
});
