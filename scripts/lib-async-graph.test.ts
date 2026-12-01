// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { keptSpawn } from "./lib/kept-spawn.js";
import { isTestKind } from "./lib/test-kind.mts";

const REPO = path.resolve(__dirname, "..");
const CORE_LIB = path.join(REPO, "scripts/lib");
const SKILLS = path.join(REPO, ".claude/skills");

const LOADER = `
const names = [];
for (const file of JSON.parse(process.argv[1])) {
	try {
		require(file);
	} catch (e) {
		if (e && e.code === "ERR_REQUIRE_ASYNC_MODULE") names.push(file);
	}
}
process.stdout.write(JSON.stringify(names));
`;

const mtsUnder = (dir: string): string[] =>
	fs.existsSync(dir)
		? fs
				.readdirSync(dir, { recursive: true, encoding: "utf8" })
				.filter((rel) => rel.endsWith(".mts") && !isTestKind(rel))
				.map((rel) => path.join(dir, rel))
		: [];

const libDirs = (): string[] => [
	CORE_LIB,
	...(fs.existsSync(SKILLS)
		? fs
				.readdirSync(SKILLS)
				.map((skill) => path.join(SKILLS, skill, "scripts/lib"))
		: []),
];

const asyncLibs = (dirs: string[]): string[] => {
	const r = keptSpawn("boundary").spawnSync(
		process.execPath,
		["-e", LOADER, JSON.stringify(dirs.flatMap(mtsUnder))],
		{ encoding: "utf8" },
	);
	expect(r.status, String(r.stderr)).toBe(0);
	return JSON.parse(String(r.stdout));
};

let tmp: string | undefined;
afterEach(() => {
	if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
	tmp = undefined;
});

const libDir = (files: Record<string, string>): string => {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lib-async-graph-"));
	for (const [name, body] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(tmp, name)), { recursive: true });
		fs.writeFileSync(path.join(tmp, name), body);
	}
	return tmp;
};

describe("every lib .mts loads through require", () => {
	it("holds no top-level await anywhere in a lib's import graph, in scripts/lib or any skill's scripts/lib", () => {
		expect(asyncLibs(libDirs())).toEqual([]);
	});

	it("loads a clean .mts lib", () => {
		expect(
			asyncLibs([libDir({ "clean.mts": "export const a: number = 1;\n" })]),
		).toEqual([]);
	});

	it("names a lib whose sibling import holds a top-level await", () => {
		const dir = libDir({
			"outer.mts": 'import { b } from "./inner.mts";\nexport const a = b;\n',
			"inner.mts": "export const b: number = await Promise.resolve(1);\n",
		});

		expect(asyncLibs([dir])).toEqual(
			expect.arrayContaining([path.join(dir, "outer.mts")]),
		);
	});
	it("names an awaiting lib in a nested lib folder", () => {
		const dir = libDir({
			"belt/inner.mts": "export const b: number = await Promise.resolve(1);\n",
		});

		expect(asyncLibs([dir])).toEqual([path.join(dir, "belt", "inner.mts")]);
	});
});
