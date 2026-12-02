// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { kindSays, moduleLoadFindings, remedyFor } from "./ts-module-loads.mts";

const FILE = "scripts/a.test.ts";
const CLEAN = 'import { describe } from "vitest";\n';

const findings = (load: string) =>
	moduleLoadFindings(ts, FILE, `${CLEAN}${load}\n`);

describe("an untyped load", () => {
	it.each([
		[
			"a bare require",
			'const a = require("./a.js");',
			'const a = require("./a.js")',
			2,
		],
		[
			"a createRequire alias",
			'import { createRequire } from "node:module";\nconst req = createRequire(import.meta.url);\nconst a = req("./a.js");',
			'const a = req("./a.js")',
			4,
		],
		[
			"a renamed createRequire import",
			'import { createRequire as cr } from "node:module";\nconst req = cr(import.meta.url);\nconst a = req("./a.js");',
			'const a = req("./a.js")',
			4,
		],
		[
			"a createRequire result assigned after its declaration",
			'import { createRequire } from "node:module";\nlet req;\nreq = createRequire(import.meta.url);\nconst a = req("./a.js");',
			'const a = req("./a.js")',
			5,
		],
		[
			"a destructured load over several lines",
			'const {\n\tf,\n\tg,\n} = require("./a.js");',
			'const { f, g, } = require("./a.js")',
			2,
		],
	])(
		"is found in %s, with its line and one-line text",
		(_, load, text, line) => {
			expect(findings(load)).toMatchObject([
				{ kind: "untyped", line, text, module: "scripts/a.js", builtin: false },
			]);
		},
	);

	it("names both remedies and the three conditions for the typed require", () => {
		const [f] = findings('const a = require("./a.js");');
		if (!f) throw new Error("no finding");

		expect(kindSays(f)).toBe("loads it untyped, so tsc checks no call into it");
		expect(remedyFor(f)).toBe(
			'write a named `import { … } from "./a.js"`, or `const x: typeof import("./a.js") = require("./a.js")` only where the file needs Node\'s CommonJS instance: it patches an export another CommonJS file reads, shares module state with a CommonJS file that `require`s the same module, or clears or reads `require.cache`',
		);
	});

	it("is found in a builtin require, typed or not, whose remedy is the node: import", () => {
		const found = findings(
			'const cp = require("child_process");\nconst fs: typeof import("fs") = require("fs");',
		);

		expect(found).toMatchObject([
			{ kind: "untyped", module: "node:child_process", builtin: true },
			{ kind: "untyped", module: "node:fs", builtin: true },
		]);
		const [f] = found;
		if (!f) throw new Error("no finding");
		expect(remedyFor(f)).toBe(
			'write `import … from "node:child_process"`: a builtin has no CommonJS-instance case',
		);
		expect(found.map(kindSays)).toEqual([
			"loads a Node builtin by `require`, typed or not",
			"loads a Node builtin by `require`, typed or not",
		]);
	});
});

describe("a typed load", () => {
	it.each([
		["a named import", 'import { f } from "./a.js";'],
		[
			"a require annotated typeof import of the same path",
			'const a: typeof import("./a.js") = require("./a.js");',
		],
		[
			"a destructured require annotated typeof import of the same path",
			'const { f }: typeof import("../lib/a.js") = require("../lib/a.js");',
		],
		["a computed argument", "const a = require(name);"],
		[
			"a require inside a template-literal fixture",
			'const body = `const a = require("./a.js");`;',
		],
		["a package, not a relative path", 'const ts = require("typescript");'],
	])("finds nothing in %s", (_, load) => {
		expect(findings(load)).toEqual([]);
	});
});

describe("a hand-shaped or mismatched load", () => {
	it.each([
		[
			"a hand-written annotation",
			'const a: { f(): void } = require("./a.js");',
			"hand-shaped",
		],
		[
			"a hand-written as cast",
			'const a = require("./a.js") as { f(): void };',
			"hand-shaped",
		],
		[
			"an as typeof import cast",
			'const a = require("./a.js") as typeof import("./a.js");',
			"hand-shaped",
		],
		[
			"a typeof import narrowed to one export",
			'const f: typeof import("./a.js").f = require("./a.js");',
			"hand-shaped",
		],
		[
			"a typeof import naming another path",
			'const a: typeof import("./b.js") = require("./a.js");',
			"mismatched",
		],
	])("finds %s as its kind", (_, load, kind) => {
		expect(findings(load)).toMatchObject([{ kind, line: 2 }]);
	});

	it.each([
		[
			'const a = require("./a.js") as { f(): void };',
			"types the load with a hand-written shape or an `as` cast, which can drift from the module",
		],
		[
			'const a: typeof import("./b.js") = require("./a.js");',
			"annotates it with a `typeof import(...)` naming a different path from the `require`",
		],
	])("says what is wrong with %s", (load, says) => {
		const [f] = findings(load);
		if (!f) throw new Error("no finding");

		expect(kindSays(f)).toBe(says);
	});
});

describe("the remedy's conditions", () => {
	it("quote the rule fragment word for word", () => {
		const [f] = findings('const a = require("./a.js");');
		if (!f) throw new Error("no finding");
		const conditions = remedyFor(f).split("CommonJS instance: ")[1];

		expect(conditions).toBeTruthy();
		expect(
			fs.readFileSync(
				path.join(__dirname, "../../docs/agents/rules/ts-module-load.txt"),
				"utf8",
			),
		).toContain(`It needs that instance where ${conditions}:`);
	});
});

describe("the occurrence index", () => {
	it("counts identical loads apart, so a second copy is a new finding", () => {
		const found = findings(
			'const a = require("./a.js");\nconst b = 0;\nconst a = require("./a.js");',
		);

		expect(found.map((f) => f.nth)).toEqual([0, 1]);
	});
});

describe("an extensionless relative load", () => {
	it.each([
		["a named import", 'import { f } from "./a";', 'import { f } from "./a"'],
		[
			"a type-only import",
			'import type { T } from "../lib/a";',
			'import type { T } from "../lib/a"',
		],
		["an export from", 'export { f } from "./a";', 'export { f } from "./a"'],
		["a dynamic import", 'const a = await import("./a");', 'import("./a")'],
		[
			"a path whose last dot is no extension",
			'import { f } from "./a.test";',
			'import { f } from "./a.test"',
		],
		["a directory", 'import { f } from "..";', 'import { f } from ".."'],
	])("is found in %s", (_, load, text) => {
		expect(findings(load)).toMatchObject([
			{ kind: "extensionless", line: 2, text },
		]);
	});

	it("is found on both paths of a typed require", () => {
		expect(
			findings('const a: typeof import("./a") = require("./a");').map((f) => [
				f.kind,
				f.text,
			]),
		).toEqual([
			["extensionless", 'typeof import("./a")'],
			["extensionless", 'require("./a")'],
		]);
	});

	it("is found beside the untyped finding on a bare require", () => {
		expect(findings('const a = require("./a");').map((f) => f.kind)).toEqual([
			"untyped",
			"extensionless",
		]);
	});

	it.each([
		["a spelled .ts", 'import { f } from "./a.ts";'],
		["a spelled .mts", 'import { f } from "./a.mts";'],
		["a spelled .json", 'import data from "./a.json" with { type: "json" };'],
		["a package", 'import { f } from "lodash";'],
		["a package subpath", 'import { f } from "claude-code/testing";'],
	])("is not found in %s", (_, load) => {
		expect(findings(load)).toEqual([]);
	});

	it("says what is wrong and names the spelled path as the remedy", () => {
		const [f] = findings('import { f } from "./a";');
		if (!f) throw new Error("no finding");

		expect(kindSays(f)).toBe(
			"names a relative module without the file extension §X12 has it spell",
		);
		expect(remedyFor(f)).toBe(
			'write `"./a.<ext>"`, <ext> being the loaded file\'s own extension, or `"./a/index.<ext>"` where `./a` is a directory',
		);
	});

	it.each([
		["..", "../index.<ext>"],
		[".", "./index.<ext>"],
		["./lib/", "./lib/index.<ext>"],
	])(
		"names the index file as the remedy for the directory %s",
		(spec, spelled) => {
			const [f] = findings(`import { f } from "${spec}";`);
			if (!f) throw new Error("no finding");

			expect(remedyFor(f)).toBe(
				`spell the directory's index file, \`"${spelled}"\`, <ext> being its own extension`,
			);
		},
	);

	it("leaves the untyped remedy on a bare require naming the spelled path", () => {
		const [f] = findings('const a = require("./a");');
		if (!f) throw new Error("no finding");

		expect(remedyFor(f)).toMatch(
			/^write a named `import \{ … \} from "\.\/a\.<ext>"`, or `const x: typeof import\("\.\/a\.<ext>"\) = require\("\.\/a\.<ext>"\)`/,
		);
	});
});
