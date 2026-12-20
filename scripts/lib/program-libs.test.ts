// @vitest-environment node

import { describe, expect, it } from "vitest";
import { localRequires } from "./local-requires.js";
import { programLibs } from "./program-libs.js";

const buildDirOf = (files: Record<string, string>) => ({
	requires: (rel: string) => localRequires(files[rel] ?? ""),
	exists: (rel: string) => rel in files,
});

describe("programLibs", () => {
	it("follows lib-to-lib requires and skips a commented one or a non-lib path", () => {
		const dir = buildDirOf({
			"p.js": `require("./lib/a");\n// require("./lib/c");\nrequire("./other.js");`,
			"other.js": `require("./lib/c");`,
			"lib/a.js": `require("./b");\nrequire("../other.js");`,
			"lib/b.js": `require("./a.js");`,
			"lib/c.js": "",
		});
		expect(programLibs("p.js", dir)).toEqual(["a.js", "b.js"]);
	});

	it("follows a .mts program's ESM imports into .mts and .js libs the way it follows requires", () => {
		const dir = buildDirOf({
			"p.mts": `import { a } from "./lib/a.mts";\na();`,
			"lib/a.mts": `import "./b.js";\nexport { c } from "./c.mts";`,
			"lib/b.js": `require("./d.mts");`,
			"lib/c.mts": "",
			"lib/d.mts": "",
		});
		expect(programLibs("p.mts", dir)).toEqual([
			"a.mts",
			"b.js",
			"c.mts",
			"d.mts",
		]);
	});

	it("keeps a JSON data file a lib requires (#6280)", () => {
		const dir = buildDirOf({
			"p.js": `require("./lib/a.js");`,
			"lib/a.js": `module.exports = require("./list.json");`,
			"lib/list.json": "[]",
		});
		expect(programLibs("p.js", dir)).toEqual(["a.js", "list.json"]);
	});

	it("adds the data file a lib reads by path", () => {
		const dir = buildDirOf({
			"p.js": `require("./lib/model-table.js");`,
			"lib/model-table.js": "",
		});
		expect(programLibs("p.js", dir)).toEqual([
			"model-table.js",
			"model-routing.json",
		]);
	});
});
