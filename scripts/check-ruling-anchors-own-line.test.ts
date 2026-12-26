// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	anchor,
	commit,
	dir,
	installAnchorRepo,
	write,
} from "./lib/ruling-anchor-commit-testkit.ts";
import { anchorVerdict } from "./lib/ruling-anchors.mts";
import { ANCHORS_REL } from "./lib/rulings-paths.mts";
import {
	buildEntry,
	buildRegister,
	writeRegister,
} from "./lib/rulings-testkit.ts";

const R1 = anchor("R1");
const R2 = anchor("R2");
const own = `// ${R1}`;
const REGISTER = buildRegister([buildEntry("R1"), buildEntry("R2")], {});

const linesOf = (text: string) => text.split("\n").slice(0, -1);

const buildDiff = (file: string, removed: string[], added: string[]) =>
	[
		`diff --git a/${file} b/${file}`,
		`--- a/${file}`,
		`+++ b/${file}`,
		`@@ -1,${removed.length} +1,${added.length} @@`,
		...removed.map((l) => `-${l}`),
		...added.map((l) => `+${l}`),
		"",
	].join("\n");

const refusals = (
	file: string,
	before: string,
	after: string,
	rows: { head?: string; index?: string } = {},
) =>
	anchorVerdict({
		diff: buildDiff(file, linesOf(before), linesOf(after)),
		message: "Move the anchor\n",
		head: REGISTER,
		staged: REGISTER,
		override: new Set(),
		read: (side, rel) => {
			if (rel === file) return { head: before, index: after }[side];
			return (rel === ANCHORS_REL && rows[side]) || "";
		},
	}).refusals;

describe("a ruling anchor on a line of its own (#8581)", () => {
	it.each([
		[
			"above a function",
			"a.js",
			`${own}\nfunction dose() {\n\treturn 20;\n}\n`,
			`function dose() {\n\treturn 20; // ${R1}\n}\n`,
		],
		[
			"in a doc block",
			"a.js",
			`/**\n * ${R1}\n * @returns {number}\n */\nconst dose = () => 20;\n`,
			`/**\n * @returns {number}\n */\nconst dose = () => 20; // ${R1}\n`,
		],
		[
			"above a line another ruling anchors",
			"a.py",
			`# ${R1}\nDOSE = 20  # ${R2}\n`,
			`DOSE = 20  # ${R2} ${R1}\n`,
		],
		[
			"above the lines that state each of its rulings",
			"a.js",
			`${own} ${R2}\nconst DOSE = 20;\nconst DAYS = 7;\n`,
			`const DOSE = 20; // ${R1}\nconst DAYS = 7; // ${R2}\n`,
		],
		[
			"above a line already carrying its ruling",
			"a.js",
			`${own}\nconst DOSE = 20; // ${R1}\n`,
			`const DOSE = 20; // ${R1}\n`,
		],
		["in SQL", "a.sql", `-- ${R1}\nSELECT 20;\n`, `SELECT 20; -- ${R1}\n`],
		[
			"in JSX",
			"a.tsx",
			`{/* ${R1} */}\n<b>20</b>\n`,
			`<b>20</b> {/* ${R1} */}\n`,
		],
	])(
		"moves onto the line it governs from %s, which is then held",
		(_, file, before, after) => {
			expect(refusals(file, before, after)).toEqual([]);
			expect(refusals(file, after, after.replace("20", "30"))).toEqual([
				expect.stringContaining("governed by R"),
			]);
		},
	);

	it.each([
		["with no line gaining it", 20, ""],
		["onto a line whose text changes", 30, ` ${own}`],
		["when another moved anchor took the line", 20, ` ${own}`],
	])("is refused its removal %s", (_, dose, tail) => {
		expect(
			refusals(
				"a.js",
				`${own}\nconst DOSE = 20;\n${tail && dose === 20 ? `${own}\n` : ""}const DAYS = 7;\n`,
				`const DOSE = ${dose};${tail}\nconst DAYS = 7;\n`,
			),
		).toEqual([
			expect.stringContaining(
				"governed by R1, the line below it changed, or no line of its file whose text is unchanged gains that anchor",
			),
		]);
	});

	it("is refused its move to another line while the line below it changes", () => {
		expect(
			refusals(
				"a.js",
				`${own}\nconst DOSE = 20;\nfoo();\n`,
				`const DOSE = 30;\nfoo(); // ${R1}\n`,
			),
		).toEqual([expect.stringContaining("the line below it changed")]);
	});

	it.each([
		["a new row ties the line", undefined, 0],
		["the row stood already", "head", 1],
	])("moves into the sidecar only where %s", (_, stood, refused) => {
		const row = `${JSON.stringify({ path: "a.js", text: "const DOSE = 20;", ids: ["R1"] })}\n`;
		const line = "const DOSE = 20;\n";
		expect(
			refusals("a.js", `${own}\n${line}`, line, {
				head: stood && row,
				index: row,
			}),
		).toHaveLength(refused);
	});

	it.each([
		[
			"below the line it trailed",
			`return n > 20; ${own}\n`,
			`return n > 20;\n${own}\n`,
		],
		[
			"inside the block it opened",
			`if (n > 20) { ${own}\n`,
			`if (n > 20) {\n\t${own}\n`,
		],
	])("is refused when split off %s", (_, before, after) => {
		expect(refusals("a.js", before, after)).toContainEqual(
			expect.stringContaining("is a new anchor on a line of its own"),
		);
	});

	it.each([
		["a.js", `${own}\n`],
		["a.ts", `/** ${R1} */\n`],
		["a.sh", `# ${R1} ${R2}\n`],
		["a.html", `<!-- ${R1} -->\n`],
		["a.md", `<!-- ${R1} --> <!-- ${R2} -->\n`],
		["a.tsx", `\t{/* ${R1} */}\n`],
	])("is refused when new in %s, saying where it goes", (file, line) => {
		expect(refusals(file, "dose\n", `${line}dose\n`)).toEqual([
			expect.stringContaining(
				"put it at the end of the line that states its rule",
			),
		]);
	});

	it("passes moved with its function, and a new anchor trailing a closing bracket", () => {
		const dose = `${own}\nconst dose = () => 20;\n`;
		const rest = "const A = 1;\n";
		expect(refusals("a.js", dose + rest, rest + dose)).toEqual([]);
		expect(refusals("a.py", "", `min(\n    20,\n)  # ${R2}\n`)).toEqual([]);
	});

	describe("at the commit", () => {
		installAnchorRepo();

		it("is refused new, then moves off its line, whose change is refused", () => {
			writeRegister(dir, [buildEntry("R1")], {});
			write(
				"a.js",
				`const A = 1;\n${own}\nfunction dose() {\n\treturn 20;\n}\n`,
			);
			const added = commit("Anchor the dose");
			expect(added.status).toBe(1);
			expect(added.out).toContain(
				`a.js: \`${own}\` is a new anchor on a line of its own`,
			);
			expect(added.out).toContain(
				"put it at the end of the line that states its rule",
			);
			expect(commit("Anchor the dose", { WFC_RULING_EDIT: "R1" }).status).toBe(
				0,
			);
			const moved = `const A = 1;\nfunction dose() {\n\treturn 20; // ${R1}\n}\n`;
			write("a.js", moved);
			expect(commit("Trail the anchor").status).toBe(0);
			write("a.js", moved.replace("20", "30"));
			const changed = commit("Raise the dose");
			expect(changed.status).toBe(1);
			expect(changed.out).toContain("governed by R1");
		});
	});
});
