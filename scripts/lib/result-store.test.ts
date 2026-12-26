// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { codeVersion } from "./code-version.mts";
import { identityRepoTemplate, mkScratchDir } from "./git-fixture.ts";
import { writeIn } from "./repo-tree-testkit.ts";
import { openResultStore } from "./result-store.mts";

let dir: string;

beforeEach(() => {
	dir = mkScratchDir("result-store-test-");
	identityRepoTemplate(dir);
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

it("drops the oldest entries past its limit, and a tenth more", () => {
	const store = openResultStore(dir, "kept", 10);
	const at = path.join(dir, ".git", "workflow-core", "kept");
	const ages = new Map<string, number>();
	for (let i = 0; i < 11; i += 1) {
		store.write(i, i);
		for (const name of fs.readdirSync(at)) {
			if (ages.has(name)) continue;
			ages.set(name, i);
			fs.utimesSync(path.join(at, name), i + 1, i + 1);
		}
	}
	const held = Array.from({ length: 11 }, (_, i) => store.read(i));
	expect(held.slice(0, 2)).toEqual([undefined, undefined]);
	expect(held.slice(2)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

it("keeps an entry that is still read over one written later", () => {
	const store = openResultStore(dir, "kept", 10);
	const at = path.join(dir, ".git", "workflow-core", "kept");
	for (let i = 0; i < 10; i += 1) store.write(i, i);
	for (const name of fs.readdirSync(at))
		fs.utimesSync(path.join(at, name), 1, 1);
	store.read(0);
	store.write(10, 10);
	expect(store.read(0)).toBe(0);
	expect(store.read(10)).toBe(10);
});

it("reads and writes nothing outside a repository", () => {
	const store = openResultStore(path.parse(dir).root, "kept", 10);
	store.write("a", 1);
	expect(store.read("a")).toBeUndefined();
});

it("gives code a new version when a module it loads changes, and not for another file", () => {
	writeIn(dir, "scripts/a.js", 'require("./b.js");\n');
	writeIn(dir, "scripts/b.js", "module.exports = 1;\n");
	const first = codeVersion("scripts/a.js", dir);
	writeIn(dir, "scripts/c.js", "module.exports = 1;\n");
	expect(codeVersion("scripts/a.js", dir)).toBe(first);
	writeIn(dir, "scripts/b.js", "module.exports = 2;\n");
	expect(codeVersion("scripts/a.js", dir)).not.toBe(first);
});
