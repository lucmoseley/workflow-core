// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tsconfigScope } from "./tsconfig-scope.mts";

let root: string;

const put = (rel: string, body = "") => {
	const at = path.join(root, rel);
	fs.mkdirSync(path.dirname(at), { recursive: true });
	fs.writeFileSync(at, body);
};

const TREE = [
	"a.js",
	"z.ts",
	"a.min.js",
	".hidden.js",
	"src/b.js",
	"src/b.test.js",
	"src/deep/c.js",
	"src/deep/c.mts",
	"src/.dot/d.js",
	"src/node_modules/e.js",
	"src/vendor/f.js",
	"scripts/g.js",
	"scripts/lib/h.js",
	".claude/skills/x/scripts/i.js",
	".claude/skills/x/scripts/lib/j.js",
	"node_modules/k/index.js",
	"base/own.js",
	"pkg/one.js",
	"pkg/two.js",
];

const covered = (): string[] => {
	const scope = tsconfigScope(root);
	if (!scope.ok) throw new Error(scope.message);
	return TREE.filter(scope.covers);
};

const tscCovered = (): string[] => {
	const file = path.join(root, "tsconfig.json");
	const read = ts.readConfigFile(file, ts.sys.readFile);
	const parsed = ts.parseJsonConfigFileContent(
		read.config,
		ts.sys,
		root,
		{ allowJs: true },
		file,
	);
	const names = new Set(parsed.fileNames.map((f) => path.relative(root, f)));
	return TREE.filter((rel) => names.has(rel));
};

beforeEach(() => {
	root = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "tsconfig-scope-")),
	);
	for (const rel of TREE) put(rel);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("tsconfigScope, against tsc's own reading of the same config", () => {
	const configs: [string, Record<string, string>][] = [
		["no include, no files", { "tsconfig.json": "{}" }],
		[
			"globs, a bare directory and a literal file",
			{
				"tsconfig.json": `{
					// a comment, and trailing commas
					"include": ["scripts/**/*.js", "src", ".claude/skills/*/scripts/*.js", "z.ts",],
				}`,
			},
		],
		[
			"a star and a question mark, with exclude",
			{
				"tsconfig.json":
					'{ "include": ["*.js", "src/**/?.js", "s?c/*.js"], "exclude": ["src/vendor", "**/*.test.js"] }',
			},
		],
		[
			"files beside include",
			{
				"tsconfig.json":
					'{ "files": ["pkg/one.js"], "include": ["scripts/*.js"] }',
			},
		],
		["files alone", { "tsconfig.json": '{ "files": ["pkg/two.js"] }' }],
		[
			"an include inherited through extends, relative to the base",
			{
				"base/tsconfig.base.json": '{ "include": ["*.js"] }',
				"tsconfig.json": '{ "extends": "./base/tsconfig.base" }',
			},
		],
		[
			"a child's include over its base's",
			{
				"base/tsconfig.base.json": '{ "include": ["*.js"] }',
				"tsconfig.json":
					'{ "extends": "./base/tsconfig.base.json", "include": ["pkg/*.js"] }',
			},
		],
		[
			"a \u0024{configDir} spec in an extended base, the root config's own directory",
			{
				"base/tsconfig.base.json": '{ "include": ["\u0024{configDir}/src"] }',
				"tsconfig.json": '{ "extends": "./base/tsconfig.base.json" }',
			},
		],
		[
			"a diamond of extends",
			{
				"base/common.json": '{ "include": ["scripts"] }',
				"base/a.json": '{ "extends": "./common.json" }',
				"base/b.json": '{ "extends": "./common.json" }',
				"tsconfig.json": '{ "extends": ["./base/a.json", "./base/b.json"] }',
			},
		],
		[
			"an outDir under the default exclude",
			{ "tsconfig.json": '{ "compilerOptions": { "outDir": "src/deep" } }' },
		],
		[
			"an include spec ending in **, which tsc refuses",
			{ "tsconfig.json": '{ "include": ["src/**", "pkg/*.js"] }' },
		],
	];

	it.each(configs)("agrees on %s", (_name, files) => {
		for (const [rel, body] of Object.entries(files)) put(rel, body);
		expect(covered()).toEqual(tscCovered());
	});
});

describe("tsconfigScope where it departs from tsc", () => {
	it("covers a wildcard-matched .js beside a same-named .ts, which tsc drops", () => {
		put("a.ts");
		put("tsconfig.json", "{}");
		expect(covered()).toContain("a.js");
		expect(tscCovered()).not.toContain("a.js");
	});
});

describe("tsconfigScope's refusals", () => {
	it("names a root with no tsconfig.json", () => {
		expect(tsconfigScope(root)).toEqual({
			ok: false,
			message: `there is no tsconfig.json at ${root}, so no file is in its include. Add one whose include covers your programs.`,
		});
	});

	it("names a tsconfig that does not parse", () => {
		put("tsconfig.json", "{ include: [");
		const scope = tsconfigScope(root);
		expect(scope.ok).toBe(false);
		expect(!scope.ok && scope.message).toContain("would not read");
	});

	it("names an extends that does not resolve, and one that loops", () => {
		put("tsconfig.json", '{ "extends": "no-such-package" }');
		const missing = tsconfigScope(root);
		expect(!missing.ok && missing.message).toContain(
			"its extends names no-such-package, which does not resolve",
		);

		put("tsconfig.json", '{ "extends": "./base/missing.json" }');
		const absent = tsconfigScope(root);
		expect(!absent.ok && absent.message).toContain("which does not exist");

		put("tsconfig.json", '{ "extends": "./tsconfig.json" }');
		const loop = tsconfigScope(root);
		expect(!loop.ok && loop.message).toContain("extends itself");
	});
});
