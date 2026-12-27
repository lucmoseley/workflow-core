// @vitest-environment node

import { describe, expect, it } from "vitest";
import { buildManifest } from "./read-edges-manifest.mts";
import { testsReading } from "./test-read-edges.js";

const DOC = ["docs", "doc-map.md"].join("/");
const CLAUDE = ["CLAUDE", "md"].join(".");
const tracked = new Set([
	DOC,
	CLAUDE,
	"scripts/a.test.ts",
	"scripts/b.test.ts",
]);

const withHelper = new Set([
	...tracked,
	"scripts/lib/helper.ts",
	"scripts/c.test.ts",
]);

function readsOf(source: string, files: Set<string>, self: string): string[] {
	const { edges } = buildManifest(files, (p) => (p === self ? source : ""));
	return Object.keys(edges)
		.filter((p) => edges[p].includes(self))
		.sort();
}

describe("a test's direct reads", () => {
	it("records an edge when a repo-root anchor and a tracked literal are both present", () => {
		const src = `const p = path.join(ROOT, "${DOC}"); readFileSync(p);`;
		expect(readsOf(src, tracked, "scripts/a.test.ts")).toEqual([DOC]);
	});

	it("records the path a code-edges loads line names, against the test's own directory, with no anchor", () => {
		const src = `// code-edges loads: ../${DOC}\nrun();\n`;
		expect(readsOf(src, tracked, "scripts/a.test.ts")).toEqual([DOC]);
	});

	it("records nothing when the literal is a tempdir fixture with no anchor", () => {
		const src = `fs.writeFileSync(path.join(os.tmpdir(), "${DOC}"), body);`;
		expect(readsOf(src, tracked, "scripts/a.test.ts")).toEqual([]);
	});

	it("accepts each anchor spelling the repo uses", () => {
		for (const anchor of [
			'path.join(ROOT, "X")',
			'path.join(REPO, "X")',
			'path.join(repoRoot, "X")',
			'path.join(projectRoot, "X")',
			"process.cwd()",
			'path.resolve(__dirname, "..")',
		]) {
			const src = `${anchor}; read("${CLAUDE}");`;
			expect(readsOf(src, tracked, "scripts/a.test.ts")).toEqual([CLAUDE]);
		}
	});

	it("sorts its own return, so a reader list never depends on literal order", () => {
		const src = `process.cwd(); read("${DOC}"); read("${CLAUDE}");`;
		expect(readsOf(src, tracked, "scripts/a.test.ts")).toEqual([CLAUDE, DOC]);
	});

	it("never records a test as its own reader", () => {
		const src = `process.cwd(); read("scripts/a.test.ts"); read("${DOC}");`;
		expect(readsOf(src, tracked, "scripts/a.test.ts")).toEqual([DOC]);
	});

	it("ignores a literal that names no tracked file", () => {
		const src = `process.cwd(); read("docs/does-not-exist.md");`;
		expect(readsOf(src, tracked, "scripts/a.test.ts")).toEqual([]);
	});

	it("strips a leading ./ so both spellings reach the same key", () => {
		const src = `process.cwd(); read("./${DOC}");`;
		expect(readsOf(src, tracked, "scripts/a.test.ts")).toEqual([DOC]);
	});

	it("reads a literal in any of the three quote styles", () => {
		for (const q of ['"', "'", "`"]) {
			const src = `process.cwd(); read(${q}${DOC}${q});`;
			expect(readsOf(src, tracked, "scripts/a.test.ts")).toEqual([DOC]);
		}
	});
});

describe("a test's direct reads under __dirname", () => {
	const guard = ["scripts", "guard-x.sh"].join("/");
	const parse = ["scripts", "lib", "guard-log.sh"].join("/");
	const helper = ["scripts", "lib", "helper.ts"].join("/");
	const siblings = new Set([...tracked, guard, parse, helper]);

	it("resolves a bare sibling name against the test's own directory", () => {
		const src = `const G = path.resolve(__dirname, "guard-x.sh");`;
		expect(readsOf(src, siblings, "scripts/a.test.ts")).toEqual([guard]);
	});

	it("resolves a name that descends from the test's directory", () => {
		const src = `path.resolve(__dirname, "lib/guard-log.sh");`;
		expect(readsOf(src, siblings, "scripts/a.test.ts")).toEqual([parse]);
	});

	it("anchors on a bare __dirname, with no .. climb to the repo root", () => {
		const src = `const G = path.join(__dirname, "guard-x.sh");`;
		expect(readsOf(src, siblings, "scripts/a.test.ts")).toEqual([guard]);
	});

	it("keeps the two anchors apart, so __dirname alone licenses no root edge", () => {
		const src = `path.join(__dirname, "x"); writeFileSync(join(os.tmpdir(), "${DOC}"), body);`;
		expect(readsOf(src, siblings, "scripts/a.test.ts")).toEqual([]);
	});

	it("runs both passes when the source carries both anchors", () => {
		const src = `process.cwd(); read("${DOC}"); path.join(__dirname, "guard-x.sh");`;
		expect(readsOf(src, siblings, "scripts/a.test.ts")).toEqual([DOC, guard]);
	});

	it("does not exclude a sibling the test reaches by runtime require", () => {
		const src = `const h = require("./lib/helper.ts");\npath.resolve(__dirname, "lib/helper.ts");`;
		expect(readsOf(src, siblings, "scripts/a.test.ts")).toEqual([helper]);
	});

	it("resolves nothing against the directory when no __dirname is present", () => {
		const src = `process.cwd(); read("guard-x.sh");`;
		expect(readsOf(src, siblings, "scripts/a.test.ts")).toEqual([]);
	});

	it("never records the test as its own reader through the sibling path", () => {
		const src = `path.resolve(__dirname, "a.test.ts");`;
		expect(readsOf(src, siblings, "scripts/a.test.ts")).toEqual([]);
	});

	it("joins a run of literals composed across several arguments (mantahostels#2441)", () => {
		const src = `path.resolve(__dirname, "lib", "guard-log.sh");`;
		expect(readsOf(src, siblings, "scripts/a.test.ts")).toEqual([parse]);
	});

	it("resolves a composed run that climbs with .. before descending", () => {
		const src = `path.resolve(__dirname, "..", "${DOC}");`;
		expect(readsOf(src, siblings, "scripts/a.test.ts")).toEqual([DOC]);
	});

	it("resolves a composed run under the root anchor, not just __dirname", () => {
		const nowhere = ["docs", "not-a-real-file.md"].join("/");
		const src = `process.cwd(); path.join(ROOT, "docs", "not-a-real-file.md");`;
		const many = new Set([...tracked, nowhere]);
		expect(readsOf(src, many, "scripts/a.test.ts")).toEqual([nowhere]);
	});

	it("ignores a composed run naming no tracked file", () => {
		const src = `path.resolve(__dirname, "no", "such-file.sh");`;
		expect(readsOf(src, siblings, "scripts/a.test.ts")).toEqual([]);
	});

	it("never reads an Array#join's comma run as a composed path", () => {
		const src = `process.cwd(); const p = ["docs", "doc-map.md"].join("/");`;
		expect(readsOf(src, tracked, "scripts/a.test.ts")).toEqual([]);
	});

	it("mints no sibling edge for a file the test already imports", () => {
		const src = `import { f } from "./lib/helper.ts";\npath.join(__dirname, "x");`;
		expect(readsOf(src, siblings, "scripts/a.test.ts")).toEqual([]);
	});

	it("still mints the edge for a script it spawns rather than imports", () => {
		const src = `execFileSync("node", [path.resolve(__dirname, "lib/helper.ts")]);`;
		expect(readsOf(src, siblings, "scripts/a.test.ts")).toEqual([helper]);
	});

	it("keeps the edge when the only static import is type-only (#1223)", () => {
		const src = `import type { H } from "./lib/helper.ts";\nconst h = require("./lib/helper.ts");\npath.join(__dirname, "x");`;
		expect(readsOf(src, siblings, "scripts/a.test.ts")).toEqual([helper]);
	});

	it("keeps the edge when the only import( is a typeof type query (#5533)", () => {
		const src = `const h = require_("./lib/helper.ts") as typeof import("./lib/helper.ts");\npath.join(__dirname, "x");`;
		expect(readsOf(src, siblings, "scripts/a.test.ts")).toEqual([helper]);
	});
});

describe("a test's direct reads under a directory-class call (#157)", () => {
	const fdir = ["docs", "zzz-fixture-dir"].join("/");
	const ruleA = [fdir, "a.txt"].join("/");
	const ruleB = [fdir, "b.txt"].join("/");
	const other = ["docs", "zzz-fixture-other", "x.txt"].join("/");
	const dirTracked = new Set([ruleA, ruleB, other, "scripts/a.test.ts"]);

	it("attributes every tracked file under the directory a template literal's variable segment names", () => {
		const src = `process.cwd(); path.join(ROOT, "docs", "zzz-fixture-dir", \`\${id}.txt\`);`;
		expect(readsOf(src, dirTracked, "scripts/a.test.ts")).toEqual([
			ruleA,
			ruleB,
		]);
	});

	it("does not fire on a bare-variable final segment, only a template literal", () => {
		const src =
			'process.cwd(); path.join(ROOT, "docs", "zzz-fixture-dir", file);';
		expect(readsOf(src, dirTracked, "scripts/a.test.ts")).toEqual([]);
	});

	it("resolves the directory against __dirname, not just the root anchor", () => {
		const siblingDir = new Set([
			...dirTracked,
			"scripts/zzz-sibling-dir/x.txt",
		]);
		const src = `path.join(__dirname, "zzz-sibling-dir", \`\${id}.txt\`);`;
		expect(readsOf(src, siblingDir, "scripts/a.test.ts")).toEqual([
			"scripts/zzz-sibling-dir/x.txt",
		]);
	});

	it("mints nothing for a directory that names no tracked file", () => {
		const src = `process.cwd(); path.join(ROOT, "docs", "zzz-no-such-dir", \`\${id}.txt\`);`;
		expect(readsOf(src, dirTracked, "scripts/a.test.ts")).toEqual([]);
	});

	it("mints nothing when the composed directory resolves outside the tree", () => {
		const src = `path.join(__dirname, "..", "..", "..", "zzz-outside", \`\${id}.txt\`);`;
		expect(readsOf(src, dirTracked, "scripts/a.test.ts")).toEqual([]);
	});

	it("excludes a swept file the test already imports, same as the sibling COMPOSED_CALL pass", () => {
		const siblingDir = new Set([
			...dirTracked,
			"scripts/zzz-sibling-dir/helper.ts",
			"scripts/zzz-sibling-dir/other.txt",
		]);
		const src = `import { f } from "./zzz-sibling-dir/helper.ts";\npath.join(__dirname, "zzz-sibling-dir", \`\${id}.txt\`);`;
		expect(readsOf(src, siblingDir, "scripts/a.test.ts")).toEqual([
			"scripts/zzz-sibling-dir/other.txt",
		]);
	});

	it("never records the reading test itself, even when it sits under the named directory", () => {
		const src = `process.cwd(); path.join(ROOT, "docs", "zzz-fixture-dir", \`\${id}.txt\`);`;
		const inside = [fdir, "x.test.ts"].join("/");
		expect(readsOf(src, new Set([...dirTracked, inside]), inside)).toEqual([
			ruleA,
			ruleB,
		]);
	});

	it("does not fire when every argument after the anchor is a plain literal", () => {
		const src =
			'process.cwd(); path.join(ROOT, "docs", "zzz-fixture-dir", "a.txt");';
		expect(readsOf(src, dirTracked, "scripts/a.test.ts")).toEqual([ruleA]);
	});
});

const READDIR = ["readdir", "Sync"].join("");
const LS_FILES = ["ls", "files"].join("-");

describe("a test's direct reads through a directory listing (#1770)", () => {
	const self = "scripts/zzz-list/a.test.ts";
	const listed = new Set([
		self,
		"scripts/zzz-list/guard-x.sh",
		"scripts/zzz-list/guard-y.js",
		"scripts/zzz-list/guard-y.test.ts",
		"scripts/zzz-list/notes.md",
		"scripts/zzz-list/sub/guard-z.sh",
		"scripts/zzz-other/guard-w.sh",
	]);
	const reads = (src: string) => readsOf(src, listed, self);

	it("lists a bare __dirname one level deep, never the test itself", () => {
		expect(reads(`fs.${READDIR}(__dirname);`)).toEqual([
			"scripts/zzz-list/guard-x.sh",
			"scripts/zzz-list/guard-y.js",
			"scripts/zzz-list/guard-y.test.ts",
			"scripts/zzz-list/notes.md",
		]);
	});

	it("traces a const through path.join to the directory it names, and keeps only what a chained .filter regex passes", () => {
		const src = [
			'const UP = path.join(__dirname, "..");',
			'const DIR = path.join(UP, "zzz-list");',
			`fs.${READDIR}(DIR).filter((f) => /^guard-.*\\.(js|sh)$/.test(f) && !f.includes(".test."));`,
		].join("\n");
		expect(reads(src)).toEqual([
			"scripts/zzz-list/guard-x.sh",
			"scripts/zzz-list/guard-y.js",
		]);
	});

	it("narrows on endsWith, and on a for-of loop's opening `if (!…) continue`", () => {
		expect(
			reads(`fs.${READDIR}(__dirname).filter((n) => n.endsWith(".sh"));`),
		).toEqual(["scripts/zzz-list/guard-x.sh"]);
		const loop = `process.cwd();\nfor (const f of fs.${READDIR}(path.join(ROOT, "scripts", "zzz-list"))) {\n\tif (!f.endsWith(".js")) continue;\n}`;
		expect(reads(loop)).toEqual(["scripts/zzz-list/guard-y.js"]);
	});

	it("narrows nothing on a filter holding ||, since its regex alone would under-include", () => {
		const src = `fs.${READDIR}(__dirname).filter((f) => /\\.sh$/.test(f) || f === "x");`;
		expect(reads(src)).toHaveLength(4);
	});

	it("narrows nothing on a filter it cannot read as a conjunction of tests, which would otherwise keep the inverse (#1770)", () => {
		for (const body of [
			'(f) => !(f.endsWith(".md"))',
			"(f) => !(/\\.md$/.test(f))",
			'(f) => f.endsWith(".md") === false',
			'(f) => { if (f.startsWith(".")) return false; return true; }',
		])
			expect(reads(`fs.${READDIR}(__dirname).filter(${body});`)).toHaveLength(
				4,
			);
	});

	it("reads only the tests made on the listed name, never one on another value", () => {
		expect(
			reads(
				`fs.${READDIR}(__dirname).filter((f) => process.env.X.includes("y"));`,
			),
		).toHaveLength(4);
		const loop = `for (const f of fs.${READDIR}(__dirname)) {\n\tif (!process.env.X.includes("y")) continue;\n}`;
		expect(reads(loop)).toHaveLength(4);
		const dirent = `fs.${READDIR}(__dirname, { withFileTypes: true }).filter((e) => e.name.endsWith(".sh"));`;
		expect(reads(dirent)).toEqual(["scripts/zzz-list/guard-x.sh"]);
	});

	it("descends into subdirectories only for a recursive listing", () => {
		const src = `fs.${READDIR}(__dirname, { recursive: true }).filter((f) => f.endsWith(".sh"));`;
		expect(reads(src)).toEqual([
			"scripts/zzz-list/guard-x.sh",
			"scripts/zzz-list/sub/guard-z.sh",
		]);
	});

	it("lists nothing for a directory that traces to no anchor, a tempdir fixture's shape", () => {
		const src = `const tmp = fs.mkdtempSync("x");\nfs.${READDIR}(path.join(tmp, "zzz-list"));\n__dirname;`;
		expect(reads(src)).toEqual([]);
	});
});

describe("a test's direct reads through git ls-files (#1770)", () => {
	const self = "scripts/a.test.ts";
	const files = new Set([
		self,
		"docs/zzz-specs/a.txt",
		"docs/zzz-specs/deep/b.txt",
		"docs/zzz-specs/c.md",
		"docs/zzz-specs/c.test.ts",
		"docs/zzz-elsewhere/d.txt",
	]);
	const reads = (src: string) => readsOf(src, files, self);

	it("lists a literal glob pathspec as git does, its * crossing /", () => {
		const src = `execFileSync("git", ["${LS_FILES}", "-z", "docs/zzz-specs/*.txt"], { cwd: ROOT });`;
		expect(reads(src)).toEqual([
			"docs/zzz-specs/a.txt",
			"docs/zzz-specs/deep/b.txt",
		]);
	});

	it("lists the literal each call passes for a pathspec parameter, a directory included", () => {
		const src = [
			"const ROOT = process.cwd();",
			"function shipped(spec: string, keep: (r: string) => boolean) {",
			`\treturn execFileSync("git", ["${LS_FILES}", spec], { cwd: ROOT });`,
			"}",
			'shipped("docs/zzz-elsewhere", () => true);',
			'shipped("docs/zzz-specs/*.md", (r) => r.length > 0);',
		].join("\n");
		expect(reads(src)).toEqual([
			"docs/zzz-elsewhere/d.txt",
			"docs/zzz-specs/c.md",
		]);
	});

	it("drops what an exclude pathspec names", () => {
		const src = `execFileSync("git", ["${LS_FILES}", "--", "docs/zzz-specs", ":!docs/zzz-specs/*.test.ts"], { cwd: ROOT });`;
		expect(reads(src)).toEqual([
			"docs/zzz-specs/a.txt",
			"docs/zzz-specs/c.md",
			"docs/zzz-specs/deep/b.txt",
		]);
	});

	it("lists nothing without a root anchor, or with no pathspec at all", () => {
		expect(
			reads(`execFileSync("git", ["${LS_FILES}", "docs/zzz-specs"]);`),
		).toEqual([]);
		expect(
			reads(`execFileSync("git", ["${LS_FILES}", "-z"], { cwd: ROOT });`),
		).toEqual([]);
	});

	it("lists what a git grep's pathspecs after its `--` name, never its pattern (#4790)", () => {
		expect(
			reads(
				`execFileSync("git", ["grep", "-l", "x", "--", "docs/zzz-specs/*.txt"], { cwd: ROOT });`,
			),
		).toEqual(["docs/zzz-specs/a.txt", "docs/zzz-specs/deep/b.txt"]);
		expect(
			reads(
				`execFileSync("git", ["grep", "-l", "docs/zzz-specs"], { cwd: ROOT });`,
			),
		).toEqual([]);
	});

	it("lists a git listing behind global options from the directory its -C names, a literal or an anchor (#4922)", () => {
		const txt = ["docs/zzz-specs/a.txt", "docs/zzz-specs/deep/b.txt"];
		expect(
			reads(
				`execFileSync("git", ["-C", ROOT, "grep", "-l", "x", "--", "docs/zzz-specs/*.txt"]);`,
			),
		).toEqual(txt);
		expect(
			reads(
				`execFileSync("git", ["-C", "docs", "grep", "-l", "x", "--", "zzz-specs/*.txt"], { cwd: ROOT });`,
			),
		).toEqual(txt);
		expect(
			reads(
				`execFileSync("git", ["-C", path.join(ROOT, "docs"), "-C", "zzz-specs", "${LS_FILES}", "c.md"]);`,
			),
		).toEqual(["docs/zzz-specs/c.md"]);
		expect(
			reads(
				`execFileSync("git", ["-c", "core.quotepath=off", "${LS_FILES}", "docs/zzz-elsewhere"], { cwd: ROOT });`,
			),
		).toEqual(["docs/zzz-elsewhere/d.txt"]);
		expect(
			reads(
				`execFileSync("git", ["-C", "docs/zzz-specs", "${LS_FILES}", "."], { cwd: ROOT });`,
			),
		).toEqual([
			"docs/zzz-specs/a.txt",
			"docs/zzz-specs/c.md",
			"docs/zzz-specs/c.test.ts",
			"docs/zzz-specs/deep/b.txt",
		]);
	});

	it("lists nothing from a -C directory it cannot trace, or one outside the tree (#4922)", () => {
		for (const at of ["where", '"/docs"', '".."'])
			expect(
				reads(
					`execFileSync("git", ["-C", ${at}, "grep", "-l", "x", "--", "docs/zzz-specs"], { cwd: ROOT });`,
				),
			).toEqual([]);
	});
});

describe("resolving a test's import to the helper it hops through", () => {
	function resolvedHelper(
		test: string,
		spec: string,
		helpers: string[],
		importOf = (s: string) => `require("${s}");`,
	): string | null {
		const marker = (h: string) => `${h}.read-marker`;
		const files: Record<string, string> = { [test]: importOf(spec) };
		for (const h of helpers) {
			files[h] = `process.cwd(); read("${marker(h)}");`;
			files[marker(h)] = "";
		}
		const { edges } = buildManifest(
			new Set(Object.keys(files)),
			(p) => files[p],
		);
		const hit = helpers.filter((h) => edges[marker(h)]?.includes(test));
		expect(hit.length).toBeLessThanOrEqual(1);
		return hit[0] ?? null;
	}

	const helperTs = "scripts/lib/helper.ts";

	it("resolves a same-directory specifier with no extension, trying .ts first", () => {
		expect(
			resolvedHelper("scripts/lib/a.test.ts", "./helper", [
				helperTs,
				"scripts/lib/helper.js",
			]),
		).toBe(helperTs);
	});

	it("follows a helper named in an ESM from-import", () => {
		expect(
			resolvedHelper(
				"scripts/c.test.ts",
				"./lib/helper",
				[helperTs],
				(s) => `import { f } from "${s}";\nf();`,
			),
		).toBe(helperTs);
	});

	it("resolves a specifier that descends into a subdirectory", () => {
		expect(
			resolvedHelper("scripts/c.test.ts", "./lib/helper", [helperTs]),
		).toBe(helperTs);
	});

	it("resolves a specifier that climbs a directory with ..", () => {
		expect(
			resolvedHelper("scripts/lib/deep/d.test.ts", "../helper", [helperTs]),
		).toBe(helperTs);
	});

	it("strips a TS-ESM .js specifier's extension to find the .ts source", () => {
		expect(
			resolvedHelper("scripts/c.test.ts", "./lib/helper.js", [helperTs]),
		).toBe(helperTs);
	});

	it("follows a .mts test's import of a .js specifier to the .mts helper behind it, as it does for .ts", () => {
		expect(
			resolvedHelper(
				"scripts/c.test.mts",
				"./lib/helper.js",
				["scripts/lib/helper.mts"],
				(s) => `import { f } from "${s}";\nf();`,
			),
		).toBe("scripts/lib/helper.mts");
	});

	it("resolves nothing when nothing tracked matches any extension", () => {
		expect(
			resolvedHelper("scripts/c.test.ts", "./no-such-helper", [helperTs]),
		).toBeNull();
	});
});

describe("buildManifest", () => {
	const sources: Record<string, string> = {
		"scripts/a.test.ts": `process.cwd(); read("${DOC}"); read("${CLAUDE}");`,
		"scripts/b.test.ts": `read("${DOC}");`,
	};

	it("keys by document and lists only the anchored readers", () => {
		const { edges } = buildManifest(tracked, (p) => sources[p]);
		expect(edges[DOC]).toEqual(["scripts/a.test.ts"]);
		expect(edges[CLAUDE]).toEqual(["scripts/a.test.ts"]);
	});

	it("counts anchored test files against the total, for the render line", () => {
		const { anchored, tests } = buildManifest(tracked, (p) => sources[p]);
		expect({ anchored, tests }).toEqual({ anchored: 1, tests: 2 });
	});

	it("emits keys and readers sorted, so the file is byte-stable across runs", () => {
		const many = new Set([...tracked, "scripts/c.test.ts"]);
		const src = (p: string) =>
			p === "scripts/b.test.ts" ? sources[p] : `process.cwd(); read("${DOC}");`;
		const { edges } = buildManifest(many, src);
		expect(edges[DOC]).toEqual(["scripts/a.test.ts", "scripts/c.test.ts"]);
		expect(Object.keys(edges)).toEqual([...Object.keys(edges)].sort());
	});

	it("attributes a helper's read literal to a test that names no literal itself", () => {
		const withHop: Record<string, string> = {
			...sources,
			"scripts/lib/helper.ts": `process.cwd(); read("${CLAUDE}");`,
			"scripts/c.test.ts": `import { f } from "./lib/helper";\nf();`,
		};
		const { edges } = buildManifest(withHelper, (p) => withHop[p]);
		expect(edges[CLAUDE]).toEqual(["scripts/a.test.ts", "scripts/c.test.ts"]);
	});

	it("never lists the importing test as its own reader through a hop", () => {
		const selfNaming: Record<string, string> = {
			"scripts/lib/helper.ts": `process.cwd(); read("scripts/c.test.ts");`,
			"scripts/c.test.ts": `import { f } from "./lib/helper";\nf();`,
		};
		const many = new Set(["scripts/lib/helper.ts", "scripts/c.test.ts"]);
		const { edges } = buildManifest(many, (p) => selfNaming[p]);
		expect(edges["scripts/c.test.ts"]).toBeUndefined();
	});

	it("walks on through a test-support file's own imports, and stops at a plain module's (#5575)", () => {
		const claudeReadersVia = (middle: string) => {
			const files: Record<string, string> = {
				[CLAUDE]: "",
				"scripts/c.test.ts": `import { f } from "./lib/${middle}";\nf();`,
				[`scripts/lib/${middle}.ts`]: `import { g } from "./helper";\nexport const f = g;`,
				"scripts/lib/helper.ts": `process.cwd(); read("${CLAUDE}");`,
			};
			const { edges } = buildManifest(
				new Set(Object.keys(files)),
				(p) => files[p],
			);
			return edges[CLAUDE] ?? [];
		};
		expect(claudeReadersVia("stamp-testkit")).toEqual(["scripts/c.test.ts"]);
		expect(claudeReadersVia("stamp-harness")).toEqual(["scripts/c.test.ts"]);
		expect(claudeReadersVia("stamp-shim")).toEqual([]);
		expect(claudeReadersVia("stamp.test")).toEqual([
			"scripts/lib/stamp.test.ts",
		]);
	});

	it("takes no edge from a path a helper's comment cites (#2093)", () => {
		const citing: Record<string, string> = {
			"scripts/lib/helper.ts": `process.cwd();\n// "${CLAUDE}" §N8\n/* "${DOC}" */`,
			"scripts/c.test.ts": `import { f } from "./lib/helper";\nf();`,
		};
		const { edges } = buildManifest(withHelper, (p) => citing[p] ?? "");
		expect(edges[CLAUDE]).toBeUndefined();
		expect(edges[DOC]).toBeUndefined();
	});

	it("does not walk a second hop, so a helper's own helper reads nothing", () => {
		const twoHop: Record<string, string> = {
			"scripts/lib/helper.ts": `import { g } from "./inner";\ng();`,
			"scripts/lib/inner.ts": `process.cwd(); read("${CLAUDE}");`,
			"scripts/c.test.ts": `import { f } from "./lib/helper";\nf();`,
		};
		const many = new Set([
			CLAUDE,
			"scripts/lib/helper.ts",
			"scripts/lib/inner.ts",
			"scripts/c.test.ts",
		]);
		const { edges } = buildManifest(many, (p) => twoHop[p]);
		expect(edges[CLAUDE]).toBeUndefined();
	});
});

const T = "scripts/zz/t.test.ts";
const drives = (target: string) => `process.cwd(); load("${target}");`;
const build = (files: Record<string, string>) =>
	buildManifest(new Set(Object.keys(files)), (p) => files[p]);

describe("buildManifest's own-module edge (#1126)", () => {
	it("selects a test's same-named module loaded by a bare require", () => {
		const { edges } = build({
			"scripts/zz/x.test.ts": `const { f } = require("./x.js");`,
			"scripts/zz/x.js": "",
		});
		expect(edges["scripts/zz/x.js"]).toEqual(["scripts/zz/x.test.ts"]);
	});

	it("selects one loaded through createRequire", () => {
		const { edges } = build({
			"scripts/zz/x.test.ts": [
				"const req = createRequire(import.meta.url);",
				`const m = req("./x.cjs");`,
			].join("\n"),
			"scripts/zz/x.cjs": "",
		});
		expect(edges["scripts/zz/x.cjs"]).toEqual(["scripts/zz/x.test.ts"]);
	});

	it("selects a shell module the test only spawns", () => {
		const { edges } = build({
			"scripts/zz/x.test.ts": `spawnSync("bash", [script]);`,
			"scripts/zz/x.sh": "",
		});
		expect(edges["scripts/zz/x.sh"]).toEqual(["scripts/zz/x.test.ts"]);
	});

	it("selects a .spec.ts test's same-named module (#2545)", () => {
		const { edges } = build({
			"scripts/zz/x.spec.ts": `const { f } = require("./x.js");`,
			"scripts/zz/x.js": "",
		});
		expect(edges["scripts/zz/x.js"]).toEqual(["scripts/zz/x.spec.ts"]);
	});

	it("pairs only the same directory and the same stem", () => {
		const { edges } = build({
			"scripts/zz/x.test.ts": "",
			"scripts/x.js": "",
			"scripts/zz/xy.js": "",
		});
		expect(edges).toEqual({});
	});
});

describe("buildManifest over declared loads", () => {
	const kit = "scripts/zz/x-testkit.ts";
	const test = "scripts/zz/x.test.ts";
	const importing = 'import { run } from "./x-testkit.ts";\nrun();\n';

	it("warns on a test's code-edges loads line naming no tracked file", () => {
		const { warnings } = build({
			[test]: "// code-edges loads: gone.json\nrun();\n",
		});
		expect(warnings).toEqual([
			`${test}: code-edges loads: scripts/zz/gone.json names no tracked file`,
		]);
	});

	it("credits a testkit's code-edges loads line to the test importing it (#8411)", () => {
		const { edges, warnings } = build({
			[test]: importing,
			[kit]:
				"// code-edges loads: ../needles.json\nexport const run = () => {};\n",
			"scripts/needles.json": "{}",
		});
		expect(edges["scripts/needles.json"]).toEqual([test]);
		expect(warnings).toEqual([]);
	});

	it("warns on a testkit's code-edges loads line naming no tracked file (#8411)", () => {
		const { warnings } = build({
			[test]: importing,
			[kit]:
				"// code-edges loads: ../gone.json\nexport const run = () => {};\n",
		});
		expect(warnings).toEqual([
			`${kit}: code-edges loads: scripts/gone.json names no tracked file`,
		]);
	});
});

describe("buildManifest over a spawned script's dependencies (#657, #1126)", () => {
	it("attributes none of a read script's dependencies that another test selects", () => {
		const { edges } = build({
			[T]: drives("scripts/zz/run.js"),
			"scripts/zz/run.js": `require("./lib/a");`,
			"scripts/zz/lib/a.js": `require("./b.js");`,
			"scripts/zz/lib/a.test.ts": `require("./a.js");`,
			"scripts/zz/lib/b.js": "",
			"scripts/zz/lib/c.test.ts": `import { f } from "./b.js";`,
		});
		expect(edges["scripts/zz/run.js"]).toEqual([T]);
		expect(edges["scripts/zz/lib/a.js"]).toEqual(["scripts/zz/lib/a.test.ts"]);
		expect(edges["scripts/zz/lib/b.js"]).toBeUndefined();
	});

	it("counts a bare side-effect import as selecting, but not a type-only one", () => {
		const { edges } = build({
			[T]: drives("scripts/zz/run.js"),
			"scripts/zz/run.js": `require("./lib/a");\nrequire("./lib/b");`,
			"scripts/zz/lib/a.js": "",
			"scripts/zz/lib/b.js": "",
			"scripts/zz/lib/c.test.ts": [
				`import "./a.js";`,
				`import type { B } from "./b.js";`,
			].join("\n"),
		});
		expect(edges["scripts/zz/lib/a.js"]).toBeUndefined();
		expect(edges["scripts/zz/lib/b.js"]).toEqual([T]);
	});

	it("keeps only the nearest readers of a file nothing else selects", () => {
		const U = "scripts/zz/u.test.ts";
		const { edges } = build({
			[T]: drives("scripts/zz/run.js"),
			[U]: drives("scripts/zz/other.js"),
			"scripts/zz/run.js": `require("./lib/a");`,
			"scripts/zz/other.js": `require("./lib/b");`,
			"scripts/zz/lib/a.js": `require("./b.js");`,
			"scripts/zz/lib/b.js": `require("./a");`,
		});
		expect(edges["scripts/zz/lib/a.js"]).toEqual([T]);
		expect(edges["scripts/zz/lib/b.js"]).toEqual([U]);
	});

	it("resolves source lines written through a directory variable", () => {
		const { edges, warnings } = build({
			[T]: drives("scripts/zz/guard.sh"),
			"scripts/zz/guard.sh": [
				`here="$(cd "$(dirname "$0")" && pwd)"`,
				`source "$here/lib/one.sh" 2>/dev/null`,
				`source "$(dirname "\${BASH_SOURCE[0]}")/lib/two.sh"`,
			].join("\n"),
			"scripts/zz/lib/one.sh": `source "\${BASH_SOURCE[0]%/*}/three.sh"`,
			"scripts/zz/lib/two.sh": "",
			"scripts/zz/lib/three.sh": "",
		});
		for (const lib of ["one", "two", "three"])
			expect(edges[`scripts/zz/lib/${lib}.sh`]).toEqual([T]);
		expect(warnings).toEqual([]);
	});

	it("resolves a hook's root-relative source", () => {
		const { edges } = build({
			[T]: drives(".husky/zz-hook"),
			".husky/zz-hook": ". ./scripts/zz/gate.sh",
			"scripts/zz/gate.sh": "",
		});
		expect(edges["scripts/zz/gate.sh"]).toEqual([T]);
	});

	it("warns on a source it cannot resolve rather than dropping it, naming the sourcing file and the source line", () => {
		const { warnings } = build({
			[T]: drives("scripts/zz/guard.sh"),
			"scripts/zz/guard.sh": `source "$here/lib/gone.sh"\nsource "$DYNAMIC"`,
		});
		expect(warnings).toEqual([
			'scripts/zz/guard.sh: source "$here/lib/gone.sh" resolves to no tracked file',
			'scripts/zz/guard.sh: source "$DYNAMIC" resolves to no tracked file',
		]);
	});

	const hookSourcing = (line: string, lib = "scripts/zz/lib.sh") =>
		build({
			[T]: drives(".husky/zz-hook"),
			".husky/zz-hook": line,
			[lib]: "",
		});

	it.each([
		[
			"a defaulted root with the quote closing before the tail",
			`. "\${R:-.}"/scripts/zz/lib.sh`,
		],
		["a no-colon default", `. "\${R-.}/scripts/zz/lib.sh"`],
		[
			"a default of the hook's parent directory",
			`. "\${R:-$(dirname "$0")/..}/scripts/zz/lib.sh"`,
		],
		[
			"a source after ||",
			`[ ! -r "\${R:-.}/scripts/zz/lib.sh" ] || . "\${R:-.}/scripts/zz/lib.sh"`,
		],
		["a source after &&", `[ -n "$x" ] && source ./scripts/zz/lib.sh`],
		["a source after ;", "true; . ./scripts/zz/lib.sh"],
		[
			"a variable assigned once, through another",
			`here="$(dirname "$0")"\nlib="\${R:-$here/..}/scripts/zz/lib.sh"\n. "$lib"`,
		],
		[
			"a toplevel-rooted variable",
			`top=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0\n. "\${R:-$top}/scripts/zz/lib.sh"`,
		],
	])("resolves %s (#5817)", (_, line) => {
		const { edges, warnings } = hookSourcing(line);
		expect(edges["scripts/zz/lib.sh"]).toEqual([T]);
		expect(warnings).toEqual([]);
	});

	it("reads no source inside a quoted string or a comment after a separator (#5817)", () => {
		const { edges, warnings } = hookSourcing(
			[
				`out="$(jq 'any(.[]; . == $m)')"`,
				`echo "run; . ./nope.sh"`,
				"# see; . scripts/zz/lib.sh",
			].join("\n"),
		);
		expect(edges["scripts/zz/lib.sh"]).toBeUndefined();
		expect(warnings).toEqual([]);
	});

	it("still warns on a source through a variable it cannot trace, or one assigned twice (#5817)", () => {
		const { warnings } = build({
			[T]: drives("scripts/zz/guard.sh"),
			"scripts/zz/guard.sh": [
				`lib="$(mktemp)"`,
				`. "$lib"`,
				`two="scripts/zz/a.sh"`,
				`export two="$(mktemp)"`,
				`. "$two"`,
				`three="scripts/zz/a.sh"`,
				"read -r three",
				`. "$three"`,
				". ~/.profile",
			].join("\n"),
			"scripts/zz/a.sh": "",
		});
		expect(warnings).toEqual([
			'scripts/zz/guard.sh: source "$lib" resolves to no tracked file',
			'scripts/zz/guard.sh: source "$two" resolves to no tracked file',
			'scripts/zz/guard.sh: source "$three" resolves to no tracked file',
			"scripts/zz/guard.sh: source ~/.profile resolves to no tracked file",
		]);
	});

	it("resolves a real source opening a subshell's body", () => {
		const { edges } = build({
			[T]: drives("scripts/zz/guard.sh"),
			"scripts/zz/guard.sh": `(\n\t. "$here/lib/one.sh"\n)`,
			"scripts/zz/lib/one.sh": "",
		});
		expect(edges["scripts/zz/lib/one.sh"]).toEqual([T]);
	});

	it("still warns where the only -f naming the path is not a test", () => {
		const { warnings } = build({
			[T]: drives("scripts/zz/guard.sh"),
			"scripts/zz/guard.sh": `rm -f lib/gone.sh\nsource "$here/lib/gone.sh"`,
		});
		expect(warnings).toHaveLength(1);
	});

	it("stays silent on a -f-guarded optional source and a '.' array element", () => {
		const { warnings } = build({
			[T]: drives("scripts/zz/guard.sh"),
			"scripts/zz/guard.sh": [
				"if [ -f .husky/zz.local ]; then",
				"\t. ./.husky/zz.local",
				"fi",
				"PROSE=(",
				"\t. ':(exclude)*.js'",
				")",
			].join("\n"),
		});
		expect(warnings).toEqual([]);
	});

	it("gives a test driving a script what the script reads in code (#2093)", () => {
		const { edges } = build({
			[T]: drives("scripts/zz/run.js"),
			"scripts/zz/run.js": [
				`const ROOT = path.resolve(__dirname, "../..");`,
				`fs.readFileSync(path.join(ROOT, "docs/zz/a.md"));`,
				`fs.readFileSync("docs/zz/b.md");`,
				`// fs.readFileSync("docs/zz/c.md");`,
				`const NAMED = "docs/zz/d.md";`,
			].join("\n"),
			"docs/zz/a.md": "",
			"docs/zz/b.md": "",
			"docs/zz/c.md": "",
			"docs/zz/d.md": "",
		});
		expect(edges["docs/zz/a.md"]).toEqual([T]);
		expect(edges["docs/zz/b.md"]).toEqual([T]);
		expect(edges["docs/zz/c.md"]).toBeUndefined();
		expect(edges["docs/zz/d.md"]).toBeUndefined();
	});

	it("counts a script's readJsonl call as a read (#3553)", () => {
		const { edges } = build({
			[T]: drives("scripts/zz/run.js"),
			"scripts/zz/run.js": [
				`const RECORD = "docs/zz/runs.jsonl";`,
				"readJsonl(path.join(hostRoot(), RECORD));",
			].join("\n"),
			"docs/zz/runs.jsonl": "",
		});
		expect(edges["docs/zz/runs.jsonl"]).toEqual([T]);
	});

	it("gives a test driving a script the file it reads through an imported constant (#6443)", () => {
		const { edges } = build({
			[T]: drives("scripts/zz/run.js"),
			"scripts/zz/run.js": [
				`const { RECORD } = require("./paths.js");`,
				"fs.readFileSync(path.join(hostRoot(), RECORD));",
			].join("\n"),
			"scripts/zz/paths.js": `const RECORD = "docs/zz/a.md";\nmodule.exports = { RECORD };\n`,
			"docs/zz/a.md": "",
		});
		expect(edges["docs/zz/a.md"]).toEqual([T]);
	});

	it("anchors a script's read on worktreeRoot() as on hostRoot() (#4438)", () => {
		const { edges } = build({
			[T]: drives("scripts/zz/run.js"),
			"scripts/zz/run.js": [
				"const ROOT = worktreeRoot();",
				`fs.readFileSync(path.join(ROOT, "docs/zz/a.md"), "utf8");`,
				`fs.readFileSync(path.join(worktreeRoot(), "docs/zz/b.md"), "utf8");`,
			].join("\n"),
			"docs/zz/a.md": "",
			"docs/zz/b.md": "",
		});
		expect(edges["docs/zz/a.md"]).toEqual([T]);
		expect(edges["docs/zz/b.md"]).toEqual([T]);
	});

	it("credits a helper's core-root paths, anchored on coreRoot(), to the test importing it (#4597)", () => {
		const { edges } = build({
			"scripts/zz/a.test.ts": `import { ROWS } from "./table.js";`,
			"scripts/zz/table.js": [
				`const ROWS = [{ script: "scripts/zz/check-a.js" }];`,
				"const at = (row) => path.join(coreRoot(), row.script);",
			].join("\n"),
			"scripts/zz/check-a.js": "",
		});
		expect(edges["scripts/zz/check-a.js"]).toEqual(["scripts/zz/a.test.ts"]);
	});

	it("reads a shell script's path operands, never its comments, heredocs or prose", () => {
		const Dollar = "$";
		const { edges } = build({
			[T]: drives("scripts/zz/run.sh"),
			"scripts/zz/run.sh": [
				`base="$root/docs/zz/a.md" # docs/zz/c.md`,
				"# cat docs/zz/c.md",
				"grep -q x docs/zz/b.md",
				`echo "see docs/zz/c.md for why"`,
				"cat <<'EOF'",
				"docs/zz/c.md",
				"EOF",
				`n=$# x=${Dollar}{#y} cat docs/zz/e.md`,
			].join("\n"),
			"docs/zz/a.md": "",
			"docs/zz/b.md": "",
			"docs/zz/c.md": "",
			"docs/zz/e.md": "",
		});
		expect(edges["docs/zz/a.md"]).toEqual([T]);
		expect(edges["docs/zz/b.md"]).toEqual([T]);
		expect(edges["docs/zz/e.md"]).toEqual([T]);
		expect(edges["docs/zz/c.md"]).toBeUndefined();
	});

	it("gives a script's read to no driving test where another test selects the file", () => {
		const U = "scripts/zz/u.test.ts";
		const { edges } = build({
			[T]: drives("scripts/zz/run.js"),
			[U]: `process.cwd(); read("docs/zz/a.md");`,
			"scripts/zz/run.js": `fs.readFileSync("docs/zz/a.md");`,
			"docs/zz/a.md": "",
		});
		expect(edges["docs/zz/a.md"]).toEqual([U]);
	});

	it("gives a script's own test nothing the script reads", () => {
		const { edges } = build({
			"scripts/zz/x.test.ts": `spawnSync("node", [script]);`,
			"scripts/zz/x.js": `fs.readFileSync("docs/zz/a.md");`,
			"docs/zz/a.md": "",
		});
		expect(edges["docs/zz/a.md"]).toBeUndefined();
	});

	it("follows nothing from a file the test reads that is not a script", () => {
		const { edges } = build({
			[T]: drives("scripts/zz/notes.md"),
			"scripts/zz/notes.md": `require("./lib/a");`,
			"scripts/zz/lib/a.js": "",
		});
		expect(edges["scripts/zz/lib/a.js"]).toBeUndefined();
	});
});

describe("buildManifest over a shell script's launches (#4505)", () => {
	it("gives a test the scripts its shell script launches by its own directory, and their imports one hop, though another test selects them", () => {
		const { edges } = build({
			[T]: drives("scripts/zz/start.sh"),
			"scripts/zz/start.sh": [
				`here="\${BASH_SOURCE[0]%/*}"`,
				`dir="$(node "$here/checkout.js" cut "$name")" || exit 1`,
				`out="$(printf '%s' "$x" | node "$here/piped.js" --json)"`,
			].join("\n"),
			"scripts/zz/checkout.js": `require("./lib/checkout.js");`,
			"scripts/zz/checkout.test.ts": `require("./checkout.js");`,
			"scripts/zz/lib/checkout.js": `require("./deeper.js");`,
			"scripts/zz/lib/checkout.test.ts": `require("./checkout.js");`,
			"scripts/zz/lib/deeper.js": "",
			"scripts/zz/lib/deeper.test.ts": `require("./deeper.js");`,
			"scripts/zz/piped.js": "",
			"scripts/zz/piped.test.ts": `require("./piped.js");`,
		});
		expect(edges["scripts/zz/checkout.js"]).toContain(T);
		expect(edges["scripts/zz/lib/checkout.js"]).toContain(T);
		expect(edges["scripts/zz/piped.js"]).toContain(T);
		expect(edges["scripts/zz/lib/deeper.js"]).not.toContain(T);
	});
});

const RULE_TEXT = ["scripts/lib", "rule-text.js"].join("/");
const FRAGMENT = ["docs/agents/rules", "x.txt"].join("/");
const R = "scripts/r.test.ts";
const LOADS = `const { readRuleText } = require("./lib/rule-text");\n`;
const CARRIES =
	"const carries = (id, clause) => expect(readRuleText(id)).toContain(clause);\n";
const fragmentReaders = (src: string) =>
	buildManifest(new Set([R, RULE_TEXT, FRAGMENT]), (p) => (p === R ? src : ""))
		.edges[FRAGMENT];

describe("buildManifest over a rule id read through readRuleText (#1296)", () => {
	it("selects the fragment a wrapper forwarding to readRuleText names", () => {
		expect(
			fragmentReaders(`${LOADS}${CARRIES}carries("x", "a clause");`),
		).toEqual([R]);
	});

	it("selects it under the rule: prefix and a createRequire load", () => {
		const load = `createRequire(__filename)("./lib/rule-text.js");\n`;
		expect(fragmentReaders(`${load}readRuleText("rule:x");`)).toEqual([R]);
	});

	it("selects nothing for an id naming no tracked fragment", () => {
		expect(
			fragmentReaders(`${LOADS}${CARRIES}carries("y", "a clause");`),
		).toBeUndefined();
	});

	it("selects nothing in a test that never loads rule-text", () => {
		expect(
			fragmentReaders(`${CARRIES}carries("x", "a clause");`),
		).toBeUndefined();
	});

	it("selects the fragment a test names where a testkit it imports loads rule-text (#8184)", () => {
		const kit = "scripts/lib/r-testkit.ts";
		const text: Record<string, string> = {
			[R]: `import { carries } from "./lib/r-testkit.ts";\ncarries("x", "a clause");\n`,
			[kit]: `import { readRuleText } from "${["./rule-text", "js"].join(".")}";\nexport ${CARRIES}`,
		};
		expect(
			buildManifest(
				new Set([R, kit, RULE_TEXT, FRAGMENT]),
				(p) => text[p] ?? "",
			).edges[FRAGMENT],
		).toEqual([R]);
	});

	it.each([
		[
			"the testkit loads rule-text",
			{ kit: true, other: false, test: false },
			[R],
		],
		["the test loads rule-text", { kit: false, other: false, test: true }, [R]],
		[
			"only another testkit loads rule-text",
			{ kit: false, other: true, test: false },
			undefined,
		],
	])(
		"reads a fragment only a testkit names where %s: %j (#8184)",
		(_who, loads, readers) => {
			const kit = "scripts/lib/r-testkit.ts";
			const other = "scripts/lib/other-testkit.ts";
			const load = (on: boolean, from: string) =>
				on ? `import { readRuleText } from "${from}";\n` : "";
			const ruleText = ["rule-text", "js"].join(".");
			const text: Record<string, string> = {
				[R]: `${load(loads.test, `./lib/${ruleText}`)}import { ids } from "./lib/r-testkit.ts";\nimport { noop } from "./lib/other-testkit.ts";\n`,
				[kit]: `${load(loads.kit, `./${ruleText}`)}export const ids = ["x"];\n`,
				[other]: `${load(loads.other, `./${ruleText}`)}export const noop = 0;\n`,
			};
			expect(
				buildManifest(
					new Set([R, kit, other, RULE_TEXT, FRAGMENT]),
					(q) => text[q] ?? "",
				).edges[FRAGMENT],
			).toEqual(readers);
		},
	);
});

const GUARD_MANIFEST = ["scripts/lib", "guard-cores.json"].join("/");
const CORE_FILE = ["scripts/lib", "x-core.js"].join("/");
const DRIVER_TEST = "scripts/g.test.ts";
const coreReaders = (src: string, extra: Record<string, string> = {}) => {
	const text: Record<string, string> = {
		...extra,
		[DRIVER_TEST]: src,
		[GUARD_MANIFEST]: JSON.stringify({
			PreToolUse: [{ name: "x", core: "x-core.js" }],
		}),
	};
	return buildManifest(
		new Set([DRIVER_TEST, GUARD_MANIFEST, CORE_FILE, ...Object.keys(extra)]),
		(p) => text[p] ?? "",
	).edges[CORE_FILE];
};

describe("buildManifest over a core dispatched by name (#5638)", () => {
	const Pretool = ["scripts/lib", "pretool-guard-testkit.ts"].join("/");
	const CoreKit = ["scripts/lib", "guard-core-testkit.ts"].join("/");
	const DispatchJs = ["guard-dispatch", "js"].join(".");
	const Dispatcher = `scripts/${DispatchJs}`;

	it("selects the core a pretool testkit dispatch names through a const", () => {
		const src = `import { dispatchCoreOutput } from "./lib/pretool-guard-testkit";\nconst CORE = "x";\ndispatchCoreOutput(CORE, {}, run);`;
		expect(coreReaders(src, { [Pretool]: "" })).toEqual([DRIVER_TEST]);
	});

	it("selects it through the core testkit's runCore", () => {
		const src = `import { runCore } from "./lib/guard-core-testkit";\nrunCore("x", {}, where);`;
		expect(coreReaders(src, { [CoreKit]: "" })).toEqual([DRIVER_TEST]);
	});

	it("selects it where the test spawns the dispatcher itself", () => {
		const src = `const D = path.join(__dirname, "${DispatchJs}");\nspawnSync(D, ["--only", "x"]);`;
		expect(coreReaders(src, { [Dispatcher]: "" })).toEqual([DRIVER_TEST]);
	});

	it("selects it through a helper testkit that dispatches the name", () => {
		const kit = ["scripts/lib", "x-testkit.ts"].join("/");
		const port = `const D = path.join(__dirname, "..", "${DispatchJs}");\nexport const port = () => run(D, ["--only", "x"]);`;
		expect(
			coreReaders(`import { port } from "./lib/x-testkit";\nport();`, {
				[kit]: port,
				[Dispatcher]: "",
			}),
		).toEqual([DRIVER_TEST]);
	});

	it("throws on a manifest that is not JSON", () => {
		expect(() =>
			buildManifest(new Set([DRIVER_TEST, GUARD_MANIFEST]), (p) =>
				p === GUARD_MANIFEST ? "{" : "",
			),
		).toThrow(SyntaxError);
	});

	it("selects nothing for a name no manifest row carries", () => {
		const src = `import { runCore } from "./lib/guard-core-testkit";\nrunCore("y", {}, where);`;
		expect(coreReaders(src, { [CoreKit]: "" })).toBeUndefined();
	});

	it("selects nothing in a test that reaches no dispatcher", () => {
		expect(coreReaders(`const CORE = "x";`)).toBeUndefined();
	});
});

describe("buildManifest over a program's lib closure a test copies (#5855)", () => {
	const program = {
		"scripts/p.js": `require("./lib/a");`,
		"scripts/lib/a.js": `require("./b.js");`,
		"scripts/lib/b.js": "",
		"scripts/lib/c.js": "",
		"scripts/lib/b.test.ts": `import { f } from "./b.js";`,
	};
	const readers = (files: Record<string, string>, reader = T) => {
		const { edges, warnings } = build({ ...program, ...files });
		return {
			reads: Object.keys(edges)
				.filter(
					(p) => p.startsWith("scripts/lib/") && edges[p].includes(reader),
				)
				.sort(),
			warnings,
		};
	};

	it("reads every lib in the program's closure, a lib another test imports included", () => {
		expect(readers({ [T]: `copyLibs(dir, readProgramLibs("p.js"));` })).toEqual(
			{
				reads: ["scripts/lib/a.js", "scripts/lib/b.js"],
				warnings: [],
			},
		);
	});

	it("follows a call in a test-support helper the test imports", () => {
		expect(
			readers({
				[T]: `import { libs } from "./kit";`,
				"scripts/zz/kit.ts": `export const libs = () => readProgramLibs("p.js");`,
			}).reads,
		).toEqual(["scripts/lib/a.js", "scripts/lib/b.js"]);
	});

	it("traces a program named through a const or a parameter", () => {
		const viaConst = `const name = "p.js";\nreadProgramLibs(name);`;
		const viaParam = `const kit = (name) => readProgramLibs(name);\nkit("p.js");`;
		expect(readers({ [T]: viaConst }).reads).toEqual([
			"scripts/lib/a.js",
			"scripts/lib/b.js",
		]);
		expect(readers({ [T]: viaParam }).reads).toEqual([
			"scripts/lib/a.js",
			"scripts/lib/b.js",
		]);
	});

	it("reads nothing for a call spelt inside a string", () => {
		expect(
			readers({ [T]: `const fixture = 'readProgramLibs("p.js")';` }),
		).toEqual({
			reads: [],
			warnings: [],
		});
	});

	it("warns where the program cannot be traced or is no tracked file", () => {
		const { reads, warnings } = readers({
			[T]: `readProgramLibs(row.name);\nreadProgramLibs("gone.js");`,
		});
		expect(reads).toEqual([]);
		expect(warnings).toEqual([
			`${T}:1: readProgramLibs names no program the selector can trace, so its libs never select this test`,
			`${T}:2: readProgramLibs names scripts/gone.js, no tracked file`,
		]);
	});
});

describe("buildManifest over a patch a test reads (#3206)", () => {
	const fix = "scripts/fixes/x.patch";
	const reader = "scripts/a.test.ts";
	const files = new Set([...tracked, fix, "scripts/x.js", "scripts/x.test.ts"]);
	const readsWith = (patch: string) => {
		const text: Record<string, string> = {
			[reader]: `const ROOT = "."; read(ROOT, "${fix}");`,
			[fix]: patch,
		};
		const { edges } = buildManifest(files, (p) => text[p] ?? "");
		return Object.keys(edges)
			.filter((p) => edges[p].includes(reader))
			.sort();
	};

	it("selects the reader on an edit to a file the patch's headers name", () => {
		expect(
			readsWith(
				"--- a/scripts/x.js\n+++ b/scripts/x.js\n@@ -1 +1 @@\n-a\n+b\n" +
					"--- b/scripts/x.test.ts\t2026-01-01\n+++ a/scripts/x.test.ts\n",
			),
		).toEqual([fix, "scripts/x.js", "scripts/x.test.ts"]);
	});

	it("mints nothing for /dev/null or a header naming no tracked file", () => {
		expect(readsWith("--- /dev/null\n+++ b/scripts/gone.js\n")).toEqual([fix]);
	});
});

describe("testsReading", () => {
	const edges = {
		[DOC]: ["scripts/a.test.ts"],
		[CLAUDE]: ["scripts/a.test.ts", "scripts/b.test.ts"],
	};

	it("unions the readers of every changed path, without duplicates", () => {
		expect(testsReading([DOC, CLAUDE], edges)).toEqual([
			"scripts/a.test.ts",
			"scripts/b.test.ts",
		]);
	});

	it("returns nothing for a changed path no test reads", () => {
		expect(testsReading(["lib/unread.ts"], edges)).toEqual([]);
	});
});

describe("buildManifest's unseen read sites (#1881)", () => {
	const self = "scripts/a.test.ts";
	const [dir, file] = DOC.split("/");
	const anchored = 'const ROOT = path.resolve(__dirname, "..");\n';
	const fullSweep =
		"/*\n * full-sweep-only: reads a set built at runtime.\n */\n";

	function sitesOf(body: string): { line: number; shape: string }[] {
		const { unseen } = buildManifest(tracked, (p) => (p === self ? body : ""), {
			sites: true,
		});
		return unseen[self] ?? [];
	}

	const shapes: { shape: string; unseen: string; literal: string }[] = [
		{
			shape: "a path segment held in `f`",
			unseen: `const f = pick();\nfs.readFileSync(path.join(ROOT, "${dir}", f));`,
			literal: `fs.readFileSync(path.join(ROOT, "${dir}", "${file}"));`,
		},
		{
			shape: "a template literal with an interpolation it cannot resolve",
			unseen: `fs.readFileSync(\`\${ROOT}/${dir}/\${name}.md\`);`,
			literal: `fs.readFileSync(path.join(ROOT, "${DOC}"));`,
		},
		{
			shape: "a spread argument",
			unseen:
				"const parts = pick();\nfs.readFileSync(path.join(ROOT, ...parts));",
			literal: `fs.readFileSync(path.join(ROOT, "${dir}", "${file}"));`,
		},
		{
			shape: "a computed path argument",
			unseen: "fs.readFileSync(path.join(ROOT, cfg.file));",
			literal: `fs.readFileSync(path.join(ROOT, "${dir}", "${file}"));`,
		},
		{
			shape: "a path composed through a declared name",
			unseen: `const DOCS = path.join(ROOT, "${dir}");\nfs.readFileSync(path.join(DOCS, "${file}"));`,
			literal: `fs.readFileSync(path.join(ROOT, "${dir}", "${file}"));`,
		},
		{
			shape: "a listing whose directory it cannot trace",
			unseen: `const SUB = "${dir}";\nconst D = path.join(ROOT, SUB);\nfs.readdirSync(D);`,
			literal: `fs.readdirSync(path.join(ROOT, "${dir}"));`,
		},
		{
			shape: "a path run spread across an array `join` or `+`",
			unseen: `fs.readFileSync([ROOT, "${dir}", name].join("/"));`,
			literal: `fs.readFileSync(path.join(ROOT, "${dir}", "${file}"));`,
		},
		{
			shape: "a `git ls-files` or `git grep` pathspec that is not a literal",
			unseen: 'execFileSync("git", ["ls-files", spec()]);',
			literal: `execFileSync("git", ["ls-files", "${dir}"]);`,
		},
		{
			shape:
				"a `git ls-files` naming no pathspec, or a `git grep` none after `--` or reading untracked files, the whole tree",
			unseen: 'execFileSync("git", ["ls-files", "-z"]);',
			literal: `execFileSync("git", ["ls-files", "-z", "${dir}"]);`,
		},
	];

	for (const { shape, unseen, literal } of shapes) {
		describe(shape, () => {
			it("is reported, on the read's own line", () => {
				const body = `${anchored}${unseen}`;
				expect(sitesOf(body)).toEqual([
					{ line: body.split("\n").length, shape },
				]);
			});

			it("is not reported for a literal read of the same kind", () => {
				expect(sitesOf(`${anchored}${literal}`)).toEqual([]);
			});

			it("is not reported under a full-sweep-only header", () => {
				expect(sitesOf(`${fullSweep}${anchored}${unseen}`)).toEqual([]);
			});
		});
	}

	it("reports a git grep with no pathspec after its `--` as the whole tree (#4790)", () => {
		const body = `${anchored}execFileSync("git", ["grep", "-l", "x"], { cwd: ROOT });`;
		expect(sitesOf(body)).toEqual([
			{
				line: body.split("\n").length,
				shape:
					"a `git ls-files` naming no pathspec, or a `git grep` none after `--` or reading untracked files, the whole tree",
			},
		]);
		expect(
			sitesOf(
				`${anchored}execFileSync("git", ["grep", "-l", "x", "--", "${dir}"], { cwd: ROOT });`,
			),
		).toEqual([]);
	});

	it("reports a git grep reading its patterns from a file, whatever its pathspecs (#4790)", () => {
		for (const flags of [
			`"-f", "${dir}/p.txt"`,
			`"-f${dir}/p.txt"`,
			`"-lf", "${dir}/p.txt"`,
		]) {
			const body = `${anchored}execFileSync("git", ["grep", ${flags}, "--", "${dir}"], { cwd: ROOT });`;
			expect(sitesOf(body).map((s) => s.shape)).toEqual([
				"a `git grep` flag reading a pattern file, or one that is not a literal",
			]);
		}
		expect(
			sitesOf(
				`${anchored}execFileSync("git", ["grep", "-lE", "x", "--", "${dir}"], { cwd: ROOT });`,
			),
		).toEqual([]);
	});

	it("reports a git grep flag held other than as a literal (#4790)", () => {
		const body = `${anchored}execFileSync("git", ["grep", flag, "x", "--", "${dir}"], { cwd: ROOT });`;
		expect(sitesOf(body).map((s) => s.shape)).toEqual([
			"a `git grep` flag reading a pattern file, or one that is not a literal",
		]);
	});

	it("reports a git -C listing as a plain one where its directory is a literal or an anchor (#4922)", () => {
		for (const at of ["ROOT", '"."'])
			expect(
				sitesOf(
					`${anchored}execFileSync("git", ["-C", ${at}, "grep", "-l", "x", "--", "${dir}"]);`,
				),
			).toEqual([]);
		expect(
			sitesOf(
				`${anchored}execFileSync("git", ["-C", ROOT, "grep", "-l", "x"]);`,
			).map((s) => s.shape),
		).toEqual([
			"a `git ls-files` naming no pathspec, or a `git grep` none after `--` or reading untracked files, the whole tree",
		]);
	});

	it("reports a git -C directory it cannot trace, or one whose listing mints no edge (#4922)", () => {
		const shape =
			"a `git -C` directory it cannot trace, or whose listing mints no edge";
		for (const body of [
			`${anchored}execFileSync("git", ["-C", where, "grep", "-l", "x", "--", "${dir}"]);`,
			`${anchored}execFileSync("git", ["-C", where, "grep", "-l", "x", "--", "${dir}"], { cwd: sandbox });`,
			`${anchored}const SUB = "${dir}";\nconst D = path.join(ROOT, SUB);\nexecFileSync("git", ["-C", D, "grep", "-l", "x", "--", "${file}"]);`,
		])
			expect(sitesOf(body)).toEqual([{ line: body.split("\n").length, shape }]);
	});

	it("reports a git listing whose pathspec is the root as the whole tree (#4922)", () => {
		for (const spec of ['"."', '"./"'])
			expect(
				sitesOf(
					`${anchored}execFileSync("git", ["ls-files", ${spec}], { cwd: ROOT });`,
				).map((s) => s.shape),
			).toEqual([
				"a `git ls-files` naming no pathspec, or a `git grep` none after `--` or reading untracked files, the whole tree",
			]);
	});

	it("reports a git global option it does not read, whatever its pathspecs (#4922)", () => {
		for (const opts of [
			'"--git-dir", where',
			'"--work-tree", ROOT',
			'"--work-tree=."',
			'"--no-pager"',
		])
			expect(
				sitesOf(
					`${anchored}execFileSync("git", [${opts}, "grep", "-l", "x", "--", "${dir}"], { cwd: ROOT });`,
				).map((s) => s.shape),
			).toEqual([
				"a git global option it does not read: `--git-dir`, `--work-tree`, or one but `-C` and `-c`",
			]);
		expect(
			sitesOf(
				`${anchored}execFileSync("git", ["-c", "core.quotepath=off", "grep", "-l", "x", "--", "${dir}"], { cwd: ROOT });`,
			),
		).toEqual([]);
	});

	it("reports a git grep reading untracked files as the whole tree, whatever its pathspecs (#4922)", () => {
		for (const flag of ["--untracked", "--no-index"])
			expect(
				sitesOf(
					`${anchored}execFileSync("git", ["grep", "${flag}", "-l", "x", "--", "${dir}"], { cwd: ROOT });`,
				).map((s) => s.shape),
			).toEqual([
				"a `git ls-files` naming no pathspec, or a `git grep` none after `--` or reading untracked files, the whole tree",
			]);
	});

	it("reports a path run spread across a + chain from an anchor", () => {
		const body = `${anchored}fs.readFileSync(ROOT + "/${dir}/" + name);`;
		expect(sitesOf(body).map((s) => s.shape)).toEqual([
			"a path run spread across an array `join` or `+`",
		]);
	});

	it("reports a readJsonl call's untraced segment as it does a readFileSync's (#3553)", () => {
		const body = `${anchored}const f = pick();\nreadJsonl(path.join(ROOT, "${dir}", f));`;
		expect(sitesOf(body).map((s) => s.shape)).toEqual([
			"a path segment held in `f`",
		]);
	});

	it("reports nothing for a read rooted in a tempdir rather than an anchor", () => {
		const body = `${anchored}const dir = fs.mkdtempSync(os.tmpdir());\nfs.readFileSync(path.join(dir, name));`;
		expect(sitesOf(body)).toEqual([]);
	});

	it("reports nothing for a read call written inside a string", () => {
		const body = `${anchored}const src = "fs.readFileSync(path.join(ROOT, name))";`;
		expect(sitesOf(body)).toEqual([]);
	});

	it("reports nothing for a helper's parameter every caller passes a literal for", () => {
		const body = `${anchored}const read = (p: string) => fs.readFileSync(path.join(ROOT, p));\nread("${DOC}");`;
		expect(sitesOf(body)).toEqual([]);
	});

	it("reports a helper's parameter a caller passes a variable for", () => {
		const body = `${anchored}const read = (p: string) => fs.readFileSync(path.join(ROOT, p));\nread(name);`;
		expect(sitesOf(body).map((s) => s.shape)).toEqual([
			"a path segment held in `p`",
		]);
	});

	it("reports nothing for a loop over a literal array the literal pass reads", () => {
		const body = `${anchored}for (const f of ["${DOC}"]) fs.readFileSync(path.join(ROOT, f));`;
		expect(sitesOf(body)).toEqual([]);
	});

	it("reports nothing for a callback walking a literal array the literal pass reads", () => {
		const body = `${anchored}["${DOC}"].map((f) => fs.readFileSync(path.join(ROOT, f)));`;
		expect(sitesOf(body)).toEqual([]);
	});

	it.each([
		["a spread Set of", `[...new Set(["${DOC}"])]`],
		["Array.from over", `Array.from(["${DOC}"])`],
		["an object literal's flattened values in", "Object.values(O).flat()"],
		["an object literal's values in", `Object.values({ a: "${DOC}" })`],
	])(
		"reports nothing for a callback walking %s literals the literal pass reads (#2595)",
		(_, collection) => {
			const body = `${anchored}const O = { a: ["${DOC}"], "b-c": "${DOC}" };\n${collection}.map((f) => fs.readFileSync(path.join(ROOT, f)));`;
			expect(sitesOf(body)).toEqual([]);
		},
	);

	it.each([
		["unflattened array values", "Object.values(O)"],
		["a value that is no literal", "Object.values({ a: name })"],
		["a spread of a variable", "[...new Set(name)]"],
	])(
		"reports a walk of %s as a path segment held in its name (#2595)",
		(_, collection) => {
			const body = `${anchored}const O = { a: ["${DOC}"] };\n${collection}.map((f) => fs.readFileSync(path.join(ROOT, f)));`;
			expect(sitesOf(body).map((s) => s.shape)).toEqual([
				"a path segment held in `f`",
			]);
		},
	);

	it.each([
		[
			"a callback's destructured keys",
			"Object.entries(O).map(([f, names]) => fs.readFileSync(path.join(ROOT, f)));",
		],
		[
			"a loop's destructured keys",
			"for (const [f] of Object.entries(O)) fs.readFileSync(path.join(ROOT, f));",
		],
	])(
		"reports nothing for %s of a literal-keyed object the literal pass reads (#7583)",
		(_, walk) => {
			const body = `${anchored}const O: Record<string, string[]> = { "${DOC}": ["a"], '${DOC}': [] };\n${walk}`;
			expect(sitesOf(body)).toEqual([]);
		},
	);

	it("reports nothing for a callback's destructured Object.entries values the literal pass reads (#7583)", () => {
		const body = `${anchored}Object.entries({ k: "${DOC}" }).map(([k, f]) => fs.readFileSync(path.join(ROOT, f)));`;
		expect(sitesOf(body)).toEqual([]);
	});

	it("reports nothing for an it.each over Object.entries of a literal-keyed object the literal pass reads (#7583)", () => {
		const body = `${anchored}const O = { "${DOC}": 1 };\nit.each(Object.entries(O))("%s", (f, n) => {\n\tfs.readFileSync(path.join(ROOT, f));\n});`;
		expect(sitesOf(body)).toEqual([]);
	});

	it("reports nothing for a loop's destructured cell of literal rows the literal pass reads (#7583)", () => {
		const body = `${anchored}for (const [n, f] of [[1, "${DOC}"]]) fs.readFileSync(path.join(ROOT, f));`;
		expect(sitesOf(body)).toEqual([]);
	});

	it.each([
		["a computed key", "const O = { [name]: 1 };"],
		["a spread entry", "const O = { ...name };"],
		["a quoted key no literal read takes", 'const O = { "a\\\\b": 1 };'],
		["a reassigned object", `let O = { "${DOC}": 1 };\nO = pick();`],
	])(
		"reports destructured Object.entries keys of an object holding %s (#7583)",
		(_, decl) => {
			const body = `${anchored}${decl}\nObject.entries(O).map(([f]) => fs.readFileSync(path.join(ROOT, f)));`;
			expect(sitesOf(body).map((s) => s.shape)).toEqual([
				"a path segment held in `f`",
			]);
		},
	);

	it("reports destructured Object.entries values that are arrays (#7583)", () => {
		const body = `${anchored}const O = { a: ["${DOC}"] };\nObject.entries(O).map(([k, f]) => fs.readFileSync(path.join(ROOT, f)));`;
		expect(sitesOf(body).map((s) => s.shape)).toEqual([
			"a path segment held in `f`",
		]);
	});

	it.each([
		[
			"a loop binding reassigned in its body",
			`const L = ["${DOC}"];\nfor (let f of L) { f = pick(); fs.readFileSync(path.join(ROOT, f)); }`,
		],
		[
			"a loop's destructured key reassigned in its body",
			`const O = { "${DOC}": 1 };\nfor (let [f] of Object.entries(O)) { f = pick(); fs.readFileSync(path.join(ROOT, f)); }`,
		],
		[
			"a callback's destructured key reassigned in its body",
			`const O = { "${DOC}": 1 };\nObject.entries(O).forEach(([f]) => { f = pick(); fs.readFileSync(path.join(ROOT, f)); });`,
		],
		[
			"a loop binding reassigned by destructuring in its body",
			`for (let f of ["${DOC}"]) { [f] = pick(); fs.readFileSync(path.join(ROOT, f)); }`,
		],
		[
			"a loop binding reassigned by object destructuring in its body",
			`for (let f of ["${DOC}"]) { ({ f } = pick()); fs.readFileSync(path.join(ROOT, f)); }`,
		],
		[
			"a callback binding updated in its body",
			`["${DOC}"].forEach((f) => { f += pick(); fs.readFileSync(path.join(ROOT, f)); });`,
		],
		[
			"a callback binding an inner function parameter shadows",
			`["${DOC}"].forEach((f) => { const h = (f) => fs.readFileSync(path.join(ROOT, f)); h(pick()); });`,
		],
		[
			"a loop binding a catch parameter shadows",
			`for (const f of ["${DOC}"]) { try { go(); } catch (f) { fs.readFileSync(path.join(ROOT, f)); } }`,
		],
		[
			"a loop over a function parameter a top-level array shares a name with",
			`const L = ["${DOC}"];\nfunction g(L) { for (const f of L) fs.readFileSync(path.join(ROOT, f)); }`,
		],
	])("reports %s as a path segment held in its name (#7666)", (_, walk) => {
		const body = `${anchored}${walk}`;
		expect(sitesOf(body).map((s) => s.shape)).toEqual([
			"a path segment held in `f`",
		]);
	});

	it("reports a read of a function parameter a top-level constant shares a name with (#7666)", () => {
		const body = `${anchored}const f = "${DOC}";\nfunction g(f) { fs.readFileSync(path.join(ROOT, f)); }\ng(pick());`;
		expect(sitesOf(body).map((s) => s.shape)).toEqual([
			"a path segment held in `f`",
		]);
	});

	it("composes no path through a declaration a function parameter shadows (#7666)", () => {
		const body = `${anchored}const D = path.join(ROOT, "${dir}");\nfunction g(D) { fs.readFileSync(path.join(D, "${file}")); }\ng(pick());`;
		expect(sitesOf(body).map((s) => s.shape)).not.toContain(
			"a path composed through a declared name",
		);
	});

	it("reports nothing for a loop binding used as a computed key it writes (#7666)", () => {
		const body = `${anchored}const S: Record<string, string> = {};\nfor (const f of ["${DOC}"]) {\n\tS[f] = fs.readFileSync(path.join(ROOT, f), "utf8");\n}`;
		expect(sitesOf(body)).toEqual([]);
	});

	it("reports nothing for a loop binding whose body reassigns only an inner name (#7666)", () => {
		const body = `${anchored}for (const f of ["${DOC}"]) { let g = f; g = pick(); fs.readFileSync(path.join(ROOT, f)); }`;
		expect(sitesOf(body)).toEqual([]);
	});

	it("reports nothing for a loop over an array naming a constant that holds a literal (#6064)", () => {
		const body = `${anchored}const ONE = "${DOC}";\nconst L = [ONE, "${DOC}"];\nfor (const f of L) fs.readFileSync(path.join(ROOT, f));`;
		expect(sitesOf(body)).toEqual([]);
	});

	it.each([
		["holds no literal", "let ONE = pick();"],
		["is reassigned", `let ONE = "${DOC}";\nONE = pick();`],
	])(
		"reports a loop over an array naming a constant that %s (#6064)",
		(_, decl) => {
			const body = `${anchored}${decl}\nconst L = [ONE];\nfor (const f of L) fs.readFileSync(path.join(ROOT, f));`;
			expect(sitesOf(body).map((s) => s.shape)).toEqual([
				"a path segment held in `f`",
			]);
		},
	);

	it("reports nothing for an it.each table of literals the literal pass reads", () => {
		const body = `${anchored}it.each(["${DOC}"])("%s", (f) => {\n\tfs.readFileSync(path.join(ROOT, f));\n});`;
		expect(sitesOf(body)).toEqual([]);
	});

	it.each([
		["an inline table", `[[/a, b/, "${DOC}"]]`],
		["a declared table", "T"],
	])(
		"reports nothing for an it.each read of a later column of %s of literal rows (#6064)",
		(_, table) => {
			const body = `${anchored}const ONE = "${DOC}";\nconst T = [[1, ONE]] as const;\nit.each(${table})("%s", (n, f: string) => {\n\tfs.readFileSync(path.join(ROOT, f));\n});`;
			expect(sitesOf(body)).toEqual([]);
		},
	);

	it.each([
		["a row that is no array", `["${DOC}"]`],
		["a cell that is no literal", "[[1, name]]"],
		["a row too short", "[[1]]"],
		["a row holding a spread", `[[...name, "${DOC}"]]`],
	])(
		"reports an it.each read of a later column over %s (#6064)",
		(_, table) => {
			const body = `${anchored}it.each(${table})("%s", (n, f) => {\n\tfs.readFileSync(path.join(ROOT, f));\n});`;
			expect(sitesOf(body).map((s) => s.shape)).toEqual([
				"a path segment held in `f`",
			]);
		},
	);

	it("reports nothing for a read of a file the listing it walks returns (#1886)", () => {
		const body = `${anchored}for (const f of fs.readdirSync(path.join(ROOT, "${dir}")))\n\tfs.readFileSync(path.join(ROOT, "${dir}", f));`;
		expect(sitesOf(body)).toEqual([]);
	});

	it("reports nothing for a callback walking a declared, filtered listing (#1886)", () => {
		const body = `${anchored}const L = fs\n\t.readdirSync(path.join(ROOT, "${dir}"))\n\t.filter((n) => n.endsWith(".md"));\nL.map((f) => fs.readFileSync(path.join(ROOT, "${dir}", f)));`;
		expect(sitesOf(body)).toEqual([]);
	});

	it.each([
		["reassigned", "L = pick();"],
		["grown", "L.push(pick());"],
	])(
		"reports a walk of a declared array %s after its declaration",
		(_, change) => {
			const body = `${anchored}let L = ["${DOC}"];\n${change}\nfor (const f of L) fs.readFileSync(path.join(ROOT, f));`;
			expect(sitesOf(body).map((s) => s.shape)).toEqual([
				"a path segment held in `f`",
			]);
		},
	);

	it("reports a walk of a declared array with an element assigned after its declaration", () => {
		const body = `${anchored}const L = ["${DOC}"];\nL[1] = pick();\nfor (const f of L) fs.readFileSync(path.join(ROOT, f));`;
		expect(sitesOf(body).map((s) => s.shape)).toEqual([
			"a path segment held in `f`",
		]);
	});

	it.each([
		["a key assigned", "O.b = pick();"],
		["a computed key assigned", 'O["b"] = pick();'],
		["Object.assign onto it", "Object.assign(O, extra);"],
		["a value grown", "O.a.push(pick());"],
	])(
		"reports a walk of a declared object's values with %s after its declaration",
		(_, change) => {
			const body = `${anchored}const O = { a: ["${DOC}"], c: "${DOC}" };\n${change}\nObject.values(O).flat().map((f) => fs.readFileSync(path.join(ROOT, f)));`;
			expect(sitesOf(body).map((s) => s.shape)).toEqual([
				"a path segment held in `f`",
			]);
		},
	);

	it("reports a walk of a declared Set added to after its declaration", () => {
		const body = `${anchored}const S = new Set(["${DOC}"]);\nS.add(pick());\n[...S].map((f) => fs.readFileSync(path.join(ROOT, f)));`;
		expect(sitesOf(body).map((s) => s.shape)).toEqual([
			"a path segment held in `f`",
		]);
	});

	it("reports nothing for a walk of a declared Set no line changes", () => {
		const body = `${anchored}const S = new Set(["${DOC}"]);\n[...S].map((f) => fs.readFileSync(path.join(ROOT, f)));`;
		expect(sitesOf(body)).toEqual([]);
	});

	it("reports a listing's name read one level further down, which the listing never returns", () => {
		const body = `${anchored}for (const f of fs.readdirSync(path.join(ROOT, "${dir}")))\n\tfs.readFileSync(path.join(ROOT, "${dir}", f, "${file}"));`;
		expect(sitesOf(body).map((s) => s.shape)).toEqual([
			"a path segment held in `f`",
		]);
	});

	it("reports a listing's name read in a directory other than the one listed", () => {
		const body = `${anchored}for (const f of fs.readdirSync(path.join(ROOT, "${dir}")))\n\tfs.readFileSync(path.join(ROOT, f));`;
		expect(sitesOf(body).map((s) => s.shape)).toEqual([
			"a path segment held in `f`",
		]);
	});

	it("reports a helper's parameter that a loop elsewhere happens to share a name with", () => {
		const body = `${anchored}for (const f of ["${DOC}"]) use(f);\nconst read = (f: string) => fs.readFileSync(path.join(ROOT, f));\nread(name);`;
		expect(sitesOf(body).map((s) => s.shape)).toEqual([
			"a path segment held in `f`",
		]);
	});

	it("reports nothing for an untracked path through a scoped package's directory", () => {
		const body = `${anchored}fs.readFileSync(path.join(ROOT, "node_modules", "@scope", "pkg", "x.json"));`;
		expect(sitesOf(body)).toEqual([]);
	});

	it("reports nothing for a path that resolves to no tracked file", () => {
		const body = `${anchored}const T = path.join(ROOT, ".claude", "tmp");\nfs.readFileSync(path.join(T, "x.json"));`;
		expect(sitesOf(body)).toEqual([]);
	});

	it("reports nothing for a git ls-files run in a directory no anchor names", () => {
		const body = `${anchored}execFileSync("git", ["ls-files"], { cwd: sandbox });`;
		expect(sitesOf(body)).toEqual([]);
	});

	for (const other of ["scripts/a.spec.ts", "scripts/a.test.js"])
		it(`reports an unseen read in ${other}, a test vitest collects`, () => {
			const body = `${anchored}fs.readFileSync(path.join(ROOT, cfg.file));`;
			const { unseen } = buildManifest(
				new Set([...tracked, other]),
				(p) => (p === other ? body : ""),
				{ sites: true },
			);
			expect(unseen[other]).toEqual([
				{ line: 2, shape: "a computed path argument" },
			]);
		});

	it("finds no sites unless asked, so a suite launch's render never pays for them", () => {
		const body = `${anchored}fs.readFileSync(path.join(ROOT, cfg.file));`;
		const { unseen } = buildManifest(tracked, (p) => (p === self ? body : ""));
		expect(unseen).toEqual({});
	});
});

describe("a read through an imported path constant (#6443)", () => {
	const self = "scripts/lib/a.test.ts";
	const consts = "scripts/lib/consts.js";
	const files = new Set([...tracked, self, consts]);
	const root = 'const root = path.resolve(import.meta.dirname, "../..");\n';

	function scanOf(test: string, module: string) {
		const text: Record<string, string> = { [self]: test, [consts]: module };
		const read = (p: string) => text[p] ?? "";
		const { edges, unseen } = buildManifest(files, read, { sites: true });
		return {
			reads: Object.keys(edges).filter((p) => edges[p].includes(self)),
			sites: unseen[self] ?? [],
		};
	}

	for (const [form, load] of [
		["a named import", 'import { ANCHORS } from "./consts.js";\n'],
		["an aliased import", 'import { DOC as ANCHORS } from "./consts.js";\n'],
		["a destructured require", 'const { ANCHORS } = require("./consts.js");\n'],
		[
			"an aliased destructured require",
			'const { DOC: ANCHORS } = require("./consts.js");\n',
		],
	])
		it(`records the constant's file as an edge through ${form}, leaving no unseen site`, () => {
			const module = `const ANCHORS = "${DOC}";\nconst DOC = "${DOC}";\nmodule.exports = { ANCHORS, DOC };\n`;
			const test = `${load}${root}fs.readFileSync(path.join(root, ANCHORS), "utf8");\n`;
			const { reads, sites } = scanOf(test, module);
			expect(reads).toContain(DOC);
			expect(sites).toEqual([]);
		});

	for (const [use, line] of [
		["a ternary branch", "const p = ok ? ANCHORS : other;"],
		["an object key", "expect(x).toEqual({ ANCHORS: 1 });"],
		["a case label", "switch (k) { case ANCHORS: break; }"],
		["a destructure default", "const { a = ANCHORS } = opts;"],
		[
			"a call in a ternary before an object",
			"const v = ok ? f(ANCHORS) : { a: 1 };",
		],
	])
		it(`keeps the edge when the test uses the imported name in ${use}`, () => {
			const test = `import { ANCHORS } from "./consts.js";\n${root}${line}\nfs.readFileSync(path.join(root, ANCHORS));\n`;
			expect(scanOf(test, `export const ANCHORS = "${DOC}";\n`)).toEqual({
				reads: [DOC],
				sites: [],
			});
		});

	it("reports the read through a let require, which the test may reassign", () => {
		const test = `let { ANCHORS } = require("./consts.js");\n${root}fs.readFileSync(path.join(root, ANCHORS));\n`;
		const { reads, sites } = scanOf(
			test,
			`const ANCHORS = "${DOC}";\nmodule.exports = { ANCHORS };\n`,
		);
		expect(reads).not.toContain(DOC);
		expect(sites).toEqual([
			{ line: 3, shape: "a path segment held in `ANCHORS`" },
		]);
	});

	it("keeps the edge when the test only loops over the imported name", () => {
		const test = `import { ANCHORS } from "./consts.js";\n${root}for (let i = 0; i < ANCHORS.length; i++) {}\nfs.readFileSync(path.join(root, ANCHORS));\n`;
		expect(scanOf(test, `export const ANCHORS = "${DOC}";\n`)).toEqual({
			reads: [DOC],
			sites: [],
		});
	});

	it("reads an exported declaration in an ES module", () => {
		const test = `import { ANCHORS } from "./consts.js";\n${root}fs.readFileSync(path.join(root, ANCHORS));\n`;
		expect(scanOf(test, `export const ANCHORS = "${DOC}";\n`)).toEqual({
			reads: [DOC],
			sites: [],
		});
	});

	it("reports the read when the imported constant is no string literal", () => {
		const test = `import { ANCHORS } from "./consts.js";\n${root}fs.readFileSync(path.join(root, ANCHORS));\n`;
		expect(
			scanOf(test, "const ANCHORS = pick();\nmodule.exports = { ANCHORS };\n"),
		).toEqual({
			reads: [],
			sites: [{ line: 3, shape: "a path segment held in `ANCHORS`" }],
		});
	});

	for (const [why, module, body] of [
		[
			"a re-export, which declares no literal",
			'module.exports = require("./other.js");\n',
			"fs.readFileSync(path.join(root, ANCHORS));",
		],
		[
			"a constant the module exports under another name",
			`const ANCHORS = "${DOC}";\nmodule.exports = { ANCHORS: "other/x.md" };\n`,
			"fs.readFileSync(path.join(root, ANCHORS));",
		],
		[
			"a parameter that shadows the import",
			`const ANCHORS = "${DOC}";\nmodule.exports = { ANCHORS };\n`,
			"const f = (ANCHORS: string) => fs.readFileSync(path.join(root, ANCHORS));",
		],
		[
			"a parameter with a return type that shadows the import",
			`const ANCHORS = "${DOC}";\nmodule.exports = { ANCHORS };\n`,
			"function f(ANCHORS: string): Buffer { return fs.readFileSync(path.join(root, ANCHORS)); }",
		],
		[
			"a parameter list holding nested parentheses that shadows the import",
			`const ANCHORS = "${DOC}";\nmodule.exports = { ANCHORS };\n`,
			"const f = (cb: () => void, ANCHORS) => fs.readFileSync(path.join(root, ANCHORS));",
		],
		[
			"a destructure with a default that shadows the import",
			`const ANCHORS = "${DOC}";\nmodule.exports = { ANCHORS };\n`,
			"const { a = 1, ANCHORS } = pick(); fs.readFileSync(path.join(root, ANCHORS));",
		],
		[
			"a second declarator that shadows the import",
			`const ANCHORS = "${DOC}";\nmodule.exports = { ANCHORS };\n`,
			"const a = 1, ANCHORS = pick(); fs.readFileSync(path.join(root, ANCHORS));",
		],
		[
			"a module that re-exports the name from elsewhere",
			`const ANCHORS = "${DOC}";\nexport { ANCHORS } from "./other.js";\n`,
			"fs.readFileSync(path.join(root, ANCHORS));",
		],
		[
			"a function whose return type follows an untyped parameter that shadows the import",
			`const ANCHORS = "${DOC}";\nmodule.exports = { ANCHORS };\n`,
			"function f(ANCHORS): Buffer { return fs.readFileSync(path.join(root, ANCHORS)); }",
		],
		[
			"a method parameter with a return type that shadows the import",
			`const ANCHORS = "${DOC}";\nmodule.exports = { ANCHORS };\n`,
			"const o = { read(ANCHORS: string): Buffer { return fs.readFileSync(path.join(root, ANCHORS)); } };",
		],
		[
			"a rest parameter that shadows the import",
			`const ANCHORS = "${DOC}";\nmodule.exports = { ANCHORS };\n`,
			"const f = (a, ...ANCHORS) => fs.readFileSync(path.join(root, ANCHORS));",
		],
		[
			"a bare declarator that shadows the import",
			`const ANCHORS = "${DOC}";\nmodule.exports = { ANCHORS };\n`,
			"let a, ANCHORS; fs.readFileSync(path.join(root, ANCHORS));",
		],
		[
			"a declarator after an initialiser that shadows the import",
			`const ANCHORS = "${DOC}";\nmodule.exports = { ANCHORS };\n`,
			"let a = 1, ANCHORS; fs.readFileSync(path.join(root, ANCHORS));",
		],
		[
			"a typed declarator that shadows the import",
			`const ANCHORS = "${DOC}";\nmodule.exports = { ANCHORS };\n`,
			"let a: number, ANCHORS: string; fs.readFileSync(path.join(root, ANCHORS));",
		],
		[
			"a destructured method parameter before a return type that shadows the import",
			`const ANCHORS = "${DOC}";\nmodule.exports = { ANCHORS };\n`,
			"const o = { m({ ANCHORS }: O): Buffer { return fs.readFileSync(path.join(root, ANCHORS)); } };",
		],
		[
			"a parameter property that shadows the import",
			`const ANCHORS = "${DOC}";\nmodule.exports = { ANCHORS };\n`,
			"class C { constructor(readonly ANCHORS: string) { fs.readFileSync(path.join(root, ANCHORS)); } }",
		],
		[
			"an anonymous function's destructured parameter that shadows the import",
			`const ANCHORS = "${DOC}";\nmodule.exports = { ANCHORS };\n`,
			"const f = function ({ ANCHORS }: O): Buffer { return fs.readFileSync(path.join(root, ANCHORS)); };",
		],
		[
			"a function declaration that shadows the import",
			`const ANCHORS = "${DOC}";\nmodule.exports = { ANCHORS };\n`,
			"function ANCHORS() {} fs.readFileSync(path.join(root, ANCHORS));",
		],
		[
			"a class declaration that shadows the import",
			`const ANCHORS = "${DOC}";\nmodule.exports = { ANCHORS };\n`,
			"class ANCHORS {} fs.readFileSync(path.join(root, ANCHORS));",
		],
		[
			"a loop binding that shadows the import",
			`const ANCHORS = "${DOC}";\nmodule.exports = { ANCHORS };\n`,
			"for (const ANCHORS of list()) fs.readFileSync(path.join(root, ANCHORS));",
		],
	])
		it(`reports the read, with no edge, through ${why}`, () => {
			const test = `import { ANCHORS } from "./consts.js";\n${root}${body}\n`;
			expect(scanOf(test, module)).toEqual({
				reads: [],
				sites: [{ line: 3, shape: "a path segment held in `ANCHORS`" }],
			});
		});

	it("records the edge for a helper the test imports that reads through an imported constant", () => {
		const helper = "scripts/lib/support.ts";
		const text: Record<string, string> = {
			[self]: 'import { readAnchors } from "./support.ts";\nreadAnchors();\n',
			[helper]: `import { ANCHORS } from "./consts.js";\n${root}export const readAnchors = () => fs.readFileSync(path.join(root, ANCHORS));\n`,
			[consts]: `export const ANCHORS = "${DOC}";\n`,
		};
		const { edges } = buildManifest(
			new Set([...files, helper]),
			(p) => text[p] ?? "",
		);
		expect(edges[DOC]).toContain(self);
	});

	it("walks a read anchored on import.meta.dirname, as it does __dirname", () => {
		const test = `${root}const f = pick();\nfs.readFileSync(path.join(root, "docs", f));\n`;
		expect(scanOf(test, "").sites).toEqual([
			{ line: 3, shape: "a path segment held in `f`" },
		]);
	});
});

describe("the imported-constant rebinding check, read on each file's own lex (#7928)", () => {
	const self = "scripts/lib/a.test.ts";
	const other = "scripts/lib/b.test.ts";
	const consts = "scripts/lib/consts.js";
	const root = 'const root = path.resolve(import.meta.dirname, "../..");\n';
	const load = 'import { ANCHORS } from "./consts.js";\n';
	const read = "fs.readFileSync(path.join(root, ANCHORS));\n";
	const module = `export const ANCHORS = "${DOC}";\n`;

	const edgesOf = (text: Record<string, string>, test = self) => {
		const { edges } = buildManifest(
			new Set([...tracked, ...Object.keys(text)]),
			(p) => text[p] ?? "",
		);
		return Object.keys(edges).filter((p) => edges[p].includes(test));
	};

	it("keeps the edge past declarations and parameter lists that never name the import", () => {
		const body =
			"const a = 1, { b, c } = pick();\nlet d;\nfunction f(e, [g]) { return e; }\nconst h = (i) => i;\n";
		expect(
			edgesOf({ [self]: `${load}${root}${body}${read}`, [consts]: module }),
		).toEqual([DOC]);
	});

	it("drops the edge for a destructure that names the import among other declarations", () => {
		const body = "const a = 1;\nconst { b, ANCHORS } = pick();\nconst c = 2;\n";
		expect(
			edgesOf({ [self]: `${load}${root}${body}${read}`, [consts]: module }),
		).toEqual([]);
	});

	it("gives every test importing the constant its edge, and a second render the module it reads then", () => {
		const text = {
			[self]: `${load}${root}${read}`,
			[other]: `${load}${root}${read}`,
			[consts]: module,
		};
		expect(edgesOf(text)).toEqual([DOC]);
		expect(edgesOf(text, other)).toEqual([DOC]);
		const moved = ["docs", "moved.md"].join("/");
		expect(
			edgesOf({
				...text,
				[consts]: `export const ANCHORS = "${moved}";\n`,
				[moved]: "",
			}),
		).toEqual([moved]);
	});

	it("keeps the edge where a string holds what reads as a parameter list naming the import", () => {
		const body = 'const s = "f(ANCHORS) { }";\n';
		expect(
			edgesOf({ [self]: `${load}${root}${body}${read}`, [consts]: module }),
		).toEqual([DOC]);
	});

	for (const [why, body] of [
		["a `;` inside a string", 'const s = "a;b", { ANCHORS } = pick();\n'],
		[
			"a line break inside a template",
			"const s = `a\nb`, { ANCHORS } = pick();\n",
		],
		["a `)` inside a string", 'const s = ")", { ANCHORS } = pick();\n'],
		["a bracket inside a string", 'const s = "(", { ANCHORS } = pick();\n'],
	])
		it(`drops the edge for a destructure that names the import after ${why} in the same declaration`, () => {
			expect(
				edgesOf({ [self]: `${load}${root}${body}${read}`, [consts]: module }),
			).toEqual([]);
		});

	it("records a helper's edge through an imported constant where a comment there assigns the name", () => {
		const helper = "scripts/lib/support.ts";
		expect(
			edgesOf({
				[self]: 'import { readAnchors } from "./support.ts";\nreadAnchors();\n',
				[helper]: `${load}${root}// ANCHORS = "other.md"; function f(ANCHORS) {}\nexport const readAnchors = () => ${read}`,
				[consts]: module,
			}),
		).toEqual([DOC]);
	});
});

describe("buildManifest's unseen read sites in a helper the test imports (#6829)", () => {
	const kit = "scripts/zz/read-testkit.ts";
	const docIn = ["docs", "kit.md"].join("/");
	const anchored = 'const ROOT = path.resolve(__dirname, "..", "..");\n';
	const sitesOf = (files: Record<string, string>) =>
		buildManifest(new Set(Object.keys(files)), (p) => files[p] ?? "", {
			sites: true,
		}).unseen[T];

	it("reports a testkit's unresolvable read against the test, naming the testkit and its line", () => {
		expect(
			sitesOf({
				[T]: `import { load } from "./read-testkit";`,
				[kit]: `${anchored}export const load = () => fs.readFileSync(path.join(ROOT, pick()));`,
				[docIn]: "",
			}),
		).toEqual([{ line: 2, shape: "a computed path argument", in: kit }]);
	});

	it("reports nothing, and yields the edge, where the testkit spells the path", () => {
		const files = {
			[T]: `import { load } from "./read-testkit";`,
			[kit]: `${anchored}const readJson = (rel) => fs.readFileSync(path.join(ROOT, rel));\nexport const load = () => readJson("${docIn}");`,
			[docIn]: "",
		};
		expect(sitesOf(files)).toBeUndefined();
		expect(build(files).edges[docIn]).toEqual([T]);
	});

	describe("a production module the test imports (#7426)", () => {
		const mod = "scripts/lib/reader.js";
		const imports = `import { load } from "../lib/reader.js";\n`;
		const at = (line: number) => [
			{ line, shape: "a computed path argument", in: mod },
		];

		it("reports an untraceable read on a root the module builds from __dirname", () => {
			expect(
				sitesOf({
					[T]: imports,
					[mod]: `${anchored}exports.load = () => fs.readFileSync(path.join(ROOT, pick()));`,
				}),
			).toEqual(at(2));
		});

		for (const call of ["hostRoot()", "worktreeRoot()", "coreRoot()"])
			it(`reports an untraceable read on ${call}`, () => {
				expect(
					sitesOf({
						[T]: imports,
						[mod]: `exports.load = () => fs.readFileSync(path.join(${call}, pick()));`,
					}),
				).toEqual(at(1));
			});

		for (const [call, redirect, where] of [
			["hostRoot()", "env.CLAUDE_PROJECT_DIR = fx;", "the test"],
			["worktreeRoot()", "run({ CLAUDE_PROJECT_DIR: fx });", "the test"],
			["coreRoot()", "env.WFC_SCRIPT_ROOT = fx;", "the test"],
			["process.cwd()", "process.chdir(fx);", "the test"],
			["hostRoot()", 'vi.stubEnv("CLAUDE_PROJECT_DIR", fx);', "the test"],
			["hostRoot()", 'run({ "CLAUDE_PROJECT_DIR": fx });', "the test"],
			["hostRoot()", "env.CLAUDE_PROJECT_DIR = fx;", "a testkit"],
		])
			it(`reports nothing on ${call} where ${where} points it at a fixture`, () => {
				const files: Record<string, string> =
					where === "the test"
						? { [T]: `${imports}${redirect}` }
						: {
								[T]: `${imports}import { fixture } from "./read-testkit";`,
								[kit]: `export const fixture = (fx) => { ${redirect} };`,
							};
				expect(
					sitesOf({
						...files,
						[mod]: `exports.load = () => fs.readFileSync(path.join(${call}, pick()));`,
					}),
				).toBeUndefined();
			});

		for (const mention of [
			"delete env.CLAUDE_PROJECT_DIR;",
			'it("ignores CLAUDE_PROJECT_DIR", () => {});',
			'it("CLAUDE_PROJECT_DIR: ignored", () => {});',
			"run({ ...env, CLAUDE_PROJECT_DIR: undefined });",
			'run({ ...env, CLAUDE_PROJECT_DIR: "" });',
			'vi.stubEnv("CLAUDE_PROJECT_DIR", undefined);',
			"if (env.CLAUDE_PROJECT_DIR === fx) skip();",
			"const dir = ok ? env.CLAUDE_PROJECT_DIR : fx;",
			"const CLAUDE_PROJECT_DIR = fx;",
			"type E = { CLAUDE_PROJECT_DIR: string };",
			"const { CLAUDE_PROJECT_DIR: _drop, ...rest } = env;",
			"run({ CLAUDE_PROJECT_DIR: void 0 });",
		])
			it(`still reports hostRoot() where the test only mentions the variable: ${mention}`, () => {
				expect(
					sitesOf({
						[T]: `${imports}${mention}`,
						[mod]:
							"exports.load = () => fs.readFileSync(path.join(hostRoot(), pick()));",
					}),
				).toEqual(at(1));
			});

		it("reports a root the module imports, though another function names it as a parameter", () => {
			expect(
				sitesOf({
					[T]: imports,
					[mod]:
						'import { REPO_ROOT } from "./paths.js";\nconst g = (REPO_ROOT) => 1;\nexport const load = () => fs.readFileSync(path.join(REPO_ROOT, pick()));',
				}),
			).toEqual(at(3));
		});

		it("reports an untraceable read on a root the module imports", () => {
			expect(
				sitesOf({
					[T]: imports,
					[mod]:
						'const { REPO_ROOT } = require("./paths.js");\nexports.load = () => fs.readFileSync(path.join(REPO_ROOT, pick()));',
				}),
			).toEqual(at(2));
		});

		for (const [how, body] of [
			[
				"a bare let it assigns later",
				'let name;\nname = pick();\nexports.load = () => fs.readFileSync(path.join(coreRoot(), "docs", name));',
			],
			[
				"a destructure",
				'exports.load = () => { const { name } = pick();\nreturn fs.readFileSync(path.join(coreRoot(), "docs", name)); };',
			],
			[
				"a parameter it reassigns",
				'exports.load = (name) => { name = pick();\nreturn fs.readFileSync(path.join(coreRoot(), "docs", name)); };',
			],
			[
				"no binding at all",
				'exports.load = () => fs.readFileSync(path.join(coreRoot(), "docs", name));',
			],
			[
				"a callback's parameter",
				'exports.load = () => list().forEach((name) => fs.readFileSync(path.join(coreRoot(), "docs", name)));',
			],
			[
				"a catch binding",
				'exports.load = () => { try { go(); } catch (name) { fs.readFileSync(path.join(coreRoot(), "docs", name)); } };',
			],
			[
				"a compound assignment to its parameter",
				'exports.load = (name) => { name += pick();\nreturn fs.readFileSync(path.join(coreRoot(), "docs", name)); };',
			],
			[
				"a local helper it calls in a loop",
				'const read = (name) => fs.readFileSync(path.join(coreRoot(), "docs", name));\nexports.load = () => { for (const n of list()) read(n); };',
			],
			[
				"a local helper it passes as a callback",
				'const read = (name) => fs.readFileSync(path.join(coreRoot(), "docs", name));\nexports.load = () => list().forEach(read);',
			],
			[
				"a named function expression as a callback",
				'exports.load = () => list().forEach(function each(name) { fs.readFileSync(path.join(coreRoot(), "docs", name)); });',
			],
			[
				"a callback in a ternary argument",
				'exports.load = (ok) => list().forEach(ok ? (name) => fs.readFileSync(path.join(coreRoot(), "docs", name)) : noop);',
			],
			[
				"an increment of its parameter",
				'exports.load = (name) => { name++;\nreturn fs.readFileSync(path.join(coreRoot(), "docs", name)); };',
			],
			[
				"a for-of over its parameter",
				'exports.load = (name) => { for (name of list()) fs.readFileSync(path.join(coreRoot(), "docs", name)); };',
			],
			[
				"a ternary call that reads like a function head",
				'exports.load = (ok) => ok ? f(name) : { x: fs.readFileSync(path.join(coreRoot(), "docs", name)) };',
			],
			[
				"a same-named parameter of another function",
				'const g = (name) => 1;\nconst name = pick();\nexports.load = () => fs.readFileSync(path.join(coreRoot(), "docs", name));',
			],
		])
			it(`reports a segment the module binds through ${how}`, () => {
				expect(
					sitesOf({ [T]: imports, [mod]: body })?.map((x) => x.shape),
				).toEqual(["a path segment held in `name`"]);
			});

		it("reports nothing where the caller passes the root", () => {
			expect(
				sitesOf({
					[T]: imports,
					[mod]:
						"exports.load = ({ root }) => fs.readFileSync(path.join(root, pick()));",
				}),
			).toBeUndefined();
		});

		it("reports nothing for a segment the caller passes", () => {
			expect(
				sitesOf({
					[T]: imports,
					[mod]: `exports.load = { skillFile: (name) => fs.readFileSync(path.join(coreRoot(), ".claude", "skills", name, "SKILL.md")) };`,
				}),
			).toBeUndefined();
		});

		it("reports nothing for an exported helper's parameter the module never feeds", () => {
			expect(
				sitesOf({
					[T]: imports,
					[mod]:
						'const read = (name) => fs.readFileSync(path.join(coreRoot(), "docs", name));\nmodule.exports = { read };',
				}),
			).toBeUndefined();
		});

		it("reports a segment no parameter list binds, where a comment reads like one around the read (#7928)", () => {
			expect(
				sitesOf({
					[T]: imports,
					[mod]: `// function f(name) {\nexports.load = () => fs.readFileSync(path.join(coreRoot(), "docs", name));\n// }`,
				}),
			).toEqual([{ line: 2, shape: "a path segment held in `name`", in: mod }]);
		});

		it("reports a caller's parameter a later declarator rebinds past a comment in the declaration (#7928)", () => {
			expect(
				sitesOf({
					[T]: imports,
					[mod]: `exports.load = { skillFile: (name) => {\nconst a = // note\n 1, { name } = pick();\nreturn fs.readFileSync(path.join(coreRoot(), "docs", name));\n} };`,
				}),
			).toEqual([{ line: 4, shape: "a path segment held in `name`", in: mod }]);
		});

		it("reports a caller's parameter a later declarator rebinds behind a comment that opens it (#7946)", () => {
			expect(
				sitesOf({
					[T]: imports,
					[mod]: `exports.load = { skillFile: (name) => {\nconst a = 1, // note\n{ name } = pick();\nreturn fs.readFileSync(path.join(coreRoot(), "docs", name));\n} };`,
				}),
			).toEqual([{ line: 4, shape: "a path segment held in `name`", in: mod }]);
		});

		it("reports a segment the module declares and cannot trace", () => {
			expect(
				sitesOf({
					[T]: imports,
					[mod]: `const name = pick();\nexports.load = () => fs.readFileSync(path.join(coreRoot(), "docs", name));`,
				}),
			).toEqual([{ line: 2, shape: "a path segment held in `name`", in: mod }]);
		});

		it("reports a segment a loop binds and cannot trace", () => {
			expect(
				sitesOf({
					[T]: imports,
					[mod]: `exports.load = () => { for (const name of pick()) fs.readFileSync(path.join(coreRoot(), "docs", name)); };`,
				}),
			).toEqual([{ line: 1, shape: "a path segment held in `name`", in: mod }]);
		});

		it("scans no module the test names only in a type query", () => {
			expect(
				sitesOf({
					[T]: `type M = typeof import("../lib/reader.js");\n`,
					[mod]:
						"exports.load = () => fs.readFileSync(path.join(hostRoot(), pick()));",
				}),
			).toBeUndefined();
		});
	});

	it("traces a testkit's loop over a program's libs to the libs readProgramLibs names", () => {
		expect(
			sitesOf({
				"scripts/p.js": `require("./lib/a");`,
				"scripts/lib/a.js": "",
				[T]: `import { names } from "./read-testkit";`,
				[kit]: `const LIBS = new Set([...readProgramLibs("p.js")]);\nexport const names = () => [...LIBS].map((lib) => fs.readFileSync(path.join(__dirname, "..", "lib", lib)));`,
			}),
		).toBeUndefined();
	});

	it("still reports a loop over the libs of a program it cannot find", () => {
		expect(
			sitesOf({
				[T]: `import { names } from "./read-testkit";`,
				[kit]: `const LIBS = new Set([...readProgramLibs("gone.js")]);\nexport const names = () => [...LIBS].map((lib) => fs.readFileSync(path.join(__dirname, "..", "lib", lib)));`,
			})?.map((s) => ("in" in s ? s.in : null)),
		).toEqual([kit]);
	});

	it("leaves the module defining readProgramLibs to the call-site model (#5855)", () => {
		expect(
			sitesOf({
				[T]: `import { readProgramLibs } from "../lib-closure-fixture";`,
				"scripts/lib-closure-fixture.ts":
					"export const readProgramLibs = (p) => programLibs(p, { requires: (rel) => fs.readFileSync(path.resolve(__dirname, rel)) });",
			}),
		).toBeUndefined();
	});

	it("counts a module the testkit itself imports as seen", () => {
		expect(
			sitesOf({
				[T]: `import { load } from "./read-testkit";`,
				[kit]: `import { f } from "../lib/own.js";\nconst ROOT = path.resolve(__dirname, "..", "..");\nconst LIB = path.join(ROOT, "scripts", "lib");\nexport const load = () => fs.readFileSync(path.join(LIB, "own.js"));`,
				"scripts/lib/own.js": "",
			}),
		).toBeUndefined();
	});

	it("counts a module another testkit on the test's import path imports as seen", () => {
		expect(
			sitesOf({
				[T]: `import { load } from "./read-testkit";`,
				[kit]: `import { g } from "./own-testkit";\nconst ROOT = path.resolve(__dirname, "..", "..");\nconst LIB = path.join(ROOT, "scripts", "lib");\nexport const load = () => fs.readFileSync(path.join(LIB, "own.js"));`,
				"scripts/zz/own-testkit.ts": `import { f } from "../lib/own.js";`,
				"scripts/lib/own.js": "",
			}),
		).toBeUndefined();
	});

	it("still reports a read whose file only a require() hop reaches, which vitest's import graph never follows", () => {
		expect(
			sitesOf({
				[T]: `import { load } from "./read-testkit";`,
				[kit]: `const k = require("./own-testkit");\nconst ROOT = path.resolve(__dirname, "..", "..");\nconst LIB = path.join(ROOT, "scripts", "lib");\nexport const load = () => fs.readFileSync(path.join(LIB, "own.js"));`,
				"scripts/zz/own-testkit.ts": `import { f } from "../lib/own.js";`,
				"scripts/lib/own.js": "",
			})?.map((s) => s.shape),
		).toEqual(["a path composed through a declared name"]);
	});

	it("reports nothing for a test whose header leaves its reads to the full sweep", () => {
		expect(
			sitesOf({
				[T]: `// full-sweep-only: #6829\nimport { load } from "./read-testkit";`,
				[kit]: `${anchored}export const load = () => fs.readFileSync(path.join(ROOT, pick()));`,
			}),
		).toBeUndefined();
	});
});
