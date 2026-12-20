import { describe, expect, it } from "vitest";
import { localRequires, runtimeStatementLoads } from "./local-requires.js";

describe("localRequires", () => {
	it("reads a relative require and import in code", () => {
		const src = 'const a = require("./a.js");\nimport b from "../b.mts";\n';
		expect(localRequires(src)).toEqual(["./a.js", "../b.mts"]);
	});

	it("skips a require written in a template string's text, as a child's -e script is", () => {
		const src =
			'const { x } = require("./x.js");\nconst SCRIPT = `\n  require("./scripts/lib/resolve-core.js");`;\n';
		expect(localRequires(src)).toEqual(["./x.js"]);
	});

	it("skips a require written in a quoted string or a nested template's text (#8277)", () => {
		const src = [
			`spawnSync("node", ["-e", "require('./x.js')"]);`,
			"const s = `$" + '{`require("./n.js")`}`;',
			'require("./y.js");',
		].join("\n");
		expect(localRequires(src)).toEqual(["./y.js"]);
	});

	it("reads a load written straight after a block comment (#8277)", () => {
		const src = '/* x */import "./a.js";\n/**/export * from "./d.js";\n';
		expect(localRequires(src)).toEqual(["./a.js", "./d.js"]);
	});

	it("reads a require inside a template substitution, which runs as code", () => {
		const src = ["const s = `$", '{require("./y.js").name}`;'].join("");
		expect(localRequires(src)).toEqual(["./y.js"]);
	});
});

describe("runtimeStatementLoads", () => {
	it("reads an import beside a type-only one, and skips an import written in a template string's text: #8171 (the text was read as a load)", () => {
		const src = [
			'import type { T } from "./t.ts";',
			'import { a } from "./a.js";',
			"const SCRIPT = `",
			'import "./child.js";',
			"`;",
			'export * from "./b.mts";',
		].join("\n");
		expect(runtimeStatementLoads(src)).toEqual(["./a.js", "./b.mts"]);
	});
});
