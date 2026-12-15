// @vitest-environment node

import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { loadedSources } from "./loaded-graph.mts";

let dir: string;

beforeEach(() => {
	dir = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "loaded-graph-")),
	);
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

it("reads the files an ES module imports, which Node lists as no module child", () => {
	fs.writeFileSync(
		path.join(dir, "entry.js"),
		'require("./esm.mts");\nmodule.exports = {};\n',
	);
	fs.writeFileSync(
		path.join(dir, "esm.mts"),
		'import { leaf } from "./leaf.js";\nexport { other } from "./other.mts";\nexport const v = leaf;\n',
	);
	fs.writeFileSync(path.join(dir, "other.mts"), "export const other = 1;\n");
	fs.writeFileSync(path.join(dir, "leaf.js"), "exports.leaf = 1;\n");
	const entry = path.join(dir, "entry.js");
	createRequire(entry)(entry);
	expect([...loadedSources([entry], dir).keys()].sort()).toEqual([
		"entry.js",
		"esm.mts",
		"leaf.js",
		"other.mts",
	]);
});

it("reads a module graph from its sources, a lazy require and an unloaded entry included", () => {
	fs.writeFileSync(
		path.join(dir, "entry.js"),
		'const { leaf } = require("./leaf");\nexports.later = () => require("./lazy.mts");\n',
	);
	fs.writeFileSync(path.join(dir, "leaf.js"), "exports.leaf = 1;\n");
	fs.writeFileSync(
		path.join(dir, "lazy.mts"),
		'import type { T } from "./typed.mts";\nexport const lazy: T = 1;\n',
	);
	fs.writeFileSync(path.join(dir, "typed.mts"), "export type T = number;\n");
	expect(
		[...loadedSources([path.join(dir, "entry.js")], dir).keys()].sort(),
	).toEqual(["entry.js", "lazy.mts", "leaf.js", "typed.mts"]);
});
