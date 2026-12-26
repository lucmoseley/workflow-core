// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { installRulingsTrailerHook } from "./commit-msg-testkit.ts";
import { loadRegister } from "./rulings.mts";
import { buildEntry } from "./rulings-testkit.ts";
import { readStaged } from "./rulings-touches.mts";
import {
	anchor,
	buildTrailerKit,
	withLine,
} from "./rulings-trailer-testkit.ts";

describe("the rulings a staged change sits beside (#8553)", () => {
	const { dir, git, start, write } = buildTrailerKit(installRulingsTrailerHook);
	const tie = (row: object) =>
		write(".claude/rulings/anchors.jsonl", [JSON.stringify(row)]);
	const readNear = () => {
		git(["add", "-A"]);
		return [...readStaged(loadRegister(dir()), dir()).nearIds];
	};

	const JsonLines = (n: string, far: string) => [
		"{",
		'  "a": [1, {"b": "x"}],',
		'  "k": {',
		'    "rule": "keep"',
		"  },",
		'  "p": 1,',
		'  "q": 2,',
		`  "near": "${n}",`,
		`  "far": "${far}"`,
		"}",
	];
	it.each([
		{
			name: "a Markdown line",
			file: "g.md",
			row: null,
			at: (n: string, far: string) =>
				withLine(5, `rule ${anchor("R1")}`, withLine(8, n, withLine(9, far))),
		},
		{
			name: "a code line",
			file: "g.js",
			row: null,
			at: (n: string, far: string) => [
				`// ${["ruling", "R1"].join(":")}`,
				"const a = 1;",
				"const b = 2;",
				`const c = "${n}";`,
				`const d = "${far}";`,
			],
		},
		{
			name: "a line tied by its text",
			file: "g.md",
			row: { path: "g.md", text: "line 5", ids: ["R1"] },
			at: (n: string, far: string) => withLine(8, n, withLine(9, far)),
		},
		{
			name: "a value tied by its pointer",
			file: "g.json",
			row: { path: "g.json", pointer: "/k", ids: ["R1"] },
			at: JsonLines,
		},
	])(
		"counts a change 3 lines from $name as beside it, and not one 4 lines away",
		({ file, row, at }) => {
			write(file, at("n", "f"));
			if (row) tie(row);
			start([buildEntry("R1", { governs: [file] })]);
			write(file, at("n", "changed"));
			expect(readNear()).toEqual([]);
			write(file, at("changed", "changed"));
			expect(readNear()).toEqual(["R1"]);
		},
	);

	it("counts a line deleted beside an anchored one", () => {
		write("g.md", withLine(5, `rule ${anchor("R1")}`));
		start([buildEntry("R1", { governs: ["g.md"] })]);
		write(
			"g.md",
			withLine(5, `rule ${anchor("R1")}`).filter((l) => l !== "line 6"),
		);
		expect(readNear()).toEqual(["R1"]);
	});

	it("counts a contradicting rule added beside an anchored line (#7507 case 2)", () => {
		const note = fs
			.readFileSync(
				path.join(__dirname, "../fixtures/rulings-replay/learning-curation.md"),
				"utf8",
			)
			.trimEnd()
			.split("\n");
		const at = note.findIndex((l) => l.includes("silent or text-only"));
		const file = "docs/practice/learning-curation.md";
		const anchored = note.with(at, `${note[at]} ${anchor("R1")}`);
		write(file, anchored);
		start([buildEntry("R1", { governs: [file] })]);
		write(
			file,
			anchored.toSpliced(at + 1, 0, "Bracket the demonstration in each clip."),
		);
		expect(readNear()).toEqual(["R1"]);
	});

	it("names each heading a staged change falls under, where a ruling governs one", () => {
		const doc = ["# Intro", "hello", "# Gate", "Every video talks."];
		write("doc.md", doc);
		start([buildEntry("R1", { governs: ["doc.md#Gate"] })]);
		const readHeadings = () => {
			git(["add", "doc.md"]);
			return readStaged(loadRegister(dir()), dir()).touched;
		};
		write("doc.md", doc.with(1, "hi"));
		expect(readHeadings()).toEqual([{ path: "doc.md", headings: ["Intro"] }]);
		write("doc.md", doc.with(3, "Every video is silent."));
		expect(readHeadings()).toEqual([{ path: "doc.md", headings: ["Gate"] }]);
	});
});
