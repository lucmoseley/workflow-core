// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { heldAtSha, lookup } from "./pass-store.js";
import {
	A,
	B,
	cachedOf,
	git,
	removeScratchDirsAfterEach,
	repo,
	run,
	shardOf,
	VALUES,
	write,
} from "./pass-store-repo-testkit.ts";
import { EDGES_FILE } from "./test-pass-marker.js";

removeScratchDirsAfterEach();

describe("a change to any input voids the pass", () => {
	it.each([
		["the file itself", A],
		["an import", "lib.js"],
		["a document the manifest maps to it", "doc.md"],
		["the vitest config", "vitest.config.ts"],
		["a setup file", "vitest.setup.ts"],
		["package.json", "package.json"],
		["the lockfile", "package-lock.json"],
	])("%s", (_name, file) => {
		const dir = repo();
		run(dir, [A, B]);
		write(dir, file, "changed\n");
		const cached = cachedOf(dir, [A, B]);
		expect(cached).not.toContain(A);
		if (file === A || file === "doc.md") expect(cached).toContain(B);
	});

	it.each([
		["the Node version", { ...VALUES, node: "v24.1.0" }],
		["the architecture", { ...VALUES, arch: "x64" }],
	])("%s", (_name, values) => {
		const dir = repo();
		run(dir, [A]);
		expect(cachedOf(dir, [A], { values })).toEqual([]);
	});

	it("voids it when the manifest now maps a document to the file the row never read", () => {
		const dir = repo();
		run(dir, [A]);
		write(
			dir,
			EDGES_FILE,
			JSON.stringify({ edges: { "doc.md": [A], "other.md": [A] } }),
		);
		expect(cachedOf(dir, [A])).toEqual([]);
	});

	it.each([
		[
			"a `createRequire(…)(…)` load split over lines",
			'createRequire(import.meta.url)(\n\t"./x.js",\n);\n',
			"scripts/x.js",
		],
		[
			"a `.js` specifier naming a `.ts` source",
			'require("./y.js");\n',
			"scripts/y.ts",
		],
	])(
		"voids it when a module changes that %s reaches",
		(_name, text, module) => {
			const dir = repo();
			write(dir, A, text);
			write(dir, module, "v0\n");
			git(dir, "add", "-A");
			run(dir, [A]);
			expect(cachedOf(dir, [A])).toEqual([A]);
			write(dir, module, "v1\n");
			expect(cachedOf(dir, [A])).toEqual([]);
		},
	);

	it("voids it when a module changes that a graph import reaches lexically", () => {
		const dir = repo();
		write(dir, "lib.js", 'require("./far.js");\n');
		write(dir, "far.js", "v0\n");
		git(dir, "add", "-A");
		run(dir, [A]);
		expect(cachedOf(dir, [A])).toEqual([A]);
		write(dir, "far.js", "v1\n");
		expect(cachedOf(dir, [A])).toEqual([]);
	});

	it("voids it when a module changes that a require no graph records reaches, however deep", () => {
		const dir = repo();
		write(dir, A, 'const { x } = require("../lib.js");\n');
		write(dir, "lib.js", 'module.exports = require("./deep");\n');
		write(dir, "deep.js", "module.exports = { x: 1 };\n");
		git(dir, "add", "-A");
		run(dir, [A]);
		expect(cachedOf(dir, [A])).toEqual([A]);
		write(dir, "deep.js", "module.exports = { x: 2 };\n");
		expect(cachedOf(dir, [A])).toEqual([]);
	});

	it("voids it when a file the setup file reaches changes", () => {
		const dir = repo();
		write(dir, "vitest.setup.ts", "// code-edges loads: shim\n");
		write(dir, "shim", "#!/bin/bash\nexit 0\n");
		git(dir, "add", "-A");
		run(dir, [A]);
		expect(cachedOf(dir, [A])).toEqual([A]);
		write(dir, "shim", "#!/bin/bash\nexit 1\n");
		expect(cachedOf(dir, [A])).toEqual([]);
	});

	it("voids it when a module a declared manifest names changes", () => {
		const dir = repo();
		write(
			dir,
			"lib.js",
			"// code-edges loads: cores.json core\nmodule.exports = (row) => require(corePath(row.core));\n",
		);
		write(dir, "cores.json", '{"Pre": [{"core": "core.js"}]}\n');
		write(dir, "core.js", "v0\n");
		git(dir, "add", "-A");
		run(dir, [A]);
		expect(cachedOf(dir, [A])).toEqual([A]);
		write(dir, "core.js", "v1\n");
		expect(cachedOf(dir, [A])).toEqual([]);
	});

	it("voids it when a data file a module joins off __dirname changes", () => {
		const dir = repo();
		write(dir, "lib.js", 'const M = nodePath.join(__dirname, "m.json");\n');
		write(dir, "m.json", "{}\n");
		git(dir, "add", "-A");
		run(dir, [A]);
		expect(cachedOf(dir, [A])).toEqual([A]);
		write(dir, "m.json", '{"x": 1}\n');
		expect(cachedOf(dir, [A])).toEqual([]);
	});

	it("voids it when a script a module joins off a __dirname-joined const changes", () => {
		const dir = repo();
		write(
			dir,
			"lib.js",
			'const ROOT = path.resolve(__dirname, "scripts");\nconst D = path.join(ROOT, "d.js");\n',
		);
		write(dir, "scripts/d.js", "v0\n");
		git(dir, "add", "-A");
		run(dir, [A]);
		expect(cachedOf(dir, [A])).toEqual([A]);
		write(dir, "scripts/d.js", "v1\n");
		expect(cachedOf(dir, [A])).toEqual([]);
	});

	it.each(["tsconfig.json", ".claude/workflow-core.json"])(
		"voids it when %s changes",
		(input) => {
			const dir = repo();
			fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
			write(dir, input, "{}\n");
			git(dir, "add", "-f", input);
			git(dir, "commit", "-q", "-m", "config");
			run(dir, [A]);
			expect(cachedOf(dir, [A])).toEqual([A]);
			write(dir, input, '{"x": 1}\n');
			expect(cachedOf(dir, [A])).toEqual([]);
		},
	);

	it("voids it when an input is deleted since", () => {
		const dir = repo();
		run(dir, [A]);
		fs.rmSync(path.join(dir, "lib.js"));
		expect(cachedOf(dir, [A])).toEqual([]);
	});
});

describe("a new file that takes over an import's resolution voids the pass (#4814)", () => {
	it.each([
		[
			"a `foo.js` beside the `foo/index.js` that `./foo` loaded",
			'require("./foo");\n',
			"foo/index.js",
			"foo.js",
		],
		[
			"a `.js` source where a `.js` specifier loaded its `.ts`",
			'require("./mod.js");\n',
			"mod.ts",
			"mod.js",
		],
		[
			"a `.js` beside the `.json` an extensionless specifier loaded",
			'require("./data");\n',
			"data.json",
			"data.js",
		],
	])("voids it for %s", (_name, lib, target, shadow) => {
		const dir = repo();
		write(dir, "lib.js", lib);
		fs.mkdirSync(path.join(dir, path.dirname(target)), { recursive: true });
		write(dir, target, "v0\n");
		git(dir, "add", "-A");
		run(dir, [A]);
		expect(cachedOf(dir, [A])).toEqual([A]);
		write(dir, shadow, "v0\n");
		expect(cachedOf(dir, [A])).toEqual([]);
	});

	it("voids it through a specifier any number of modules deep", () => {
		const dir = repo();
		write(dir, "lib.js", 'require("./mid.js");\n');
		write(dir, "mid.js", 'require("./deep");\n');
		write(dir, "deep.ts", "v0\n");
		git(dir, "add", "-A");
		run(dir, [A]);
		expect(cachedOf(dir, [A])).toEqual([A]);
		write(dir, "deep.js", "v0\n");
		expect(cachedOf(dir, [A])).toEqual([]);
	});

	it("voids it through a specifier in the test file itself", () => {
		const dir = repo();
		write(dir, A, 'require("../data");\n');
		write(dir, "data.json", "{}\n");
		git(dir, "add", "-A");
		run(dir, [A]);
		expect(cachedOf(dir, [A])).toEqual([A]);
		write(dir, "data.js", "v0\n");
		expect(cachedOf(dir, [A])).toEqual([]);
	});

	it("holds at a commit's tree only while no file there takes the import over", () => {
		const dir = repo();
		write(dir, "lib.js", 'require("./data");\n');
		write(dir, "data.json", "{}\n");
		git(dir, "add", "-A");
		git(dir, "commit", "-q", "-m", "data");
		const before = git(dir, "rev-parse", "HEAD");
		run(dir, [A]);
		write(dir, "data.js", "v0\n");
		git(dir, "add", "-A");
		git(dir, "commit", "-q", "-m", "shadow");
		const heldAt = (sha: string) =>
			[
				...heldAtSha([A], {
					storeRoot: dir,
					sha,
					before: "9999",
					git: (args: string[]) =>
						execFileSync("git", args, { cwd: dir, encoding: "utf8" }),
					values: VALUES,
				}).keys(),
			] as string[];
		expect(heldAt(before)).toEqual([A]);
		expect(heldAt(git(dir, "rev-parse", "HEAD"))).toEqual([]);
	});

	it("lets no row recorded before the store kept absent inputs decide", () => {
		const dir = repo();
		run(dir, [A]);
		const { format: _format, ...line } = JSON.parse(
			fs.readFileSync(shardOf(dir, A), "utf8"),
		);
		fs.writeFileSync(shardOf(dir, A), `${JSON.stringify(line)}\n`);
		expect(cachedOf(dir, [A])).toEqual([]);
	});

	it.each([
		["the drift watch saw while the run ran", ""],
		["git ignores, which the drift watch never sees", "data.js\n"],
	])(
		"records no row over a shadowing path, gone once the run ended, that %s (#4790 pass 3)",
		(_which, ignore) => {
			const dir = repo();
			write(dir, "lib.js", 'require("./data");\n');
			write(dir, "data.json", "{}\n");
			fs.appendFileSync(path.join(dir, ".gitignore"), ignore);
			git(dir, "add", "-A");
			write(dir, "data.js", "v0\n");
			const during = () => fs.rmSync(path.join(dir, "data.js"));
			expect(run(dir, [A], { during })).toBe(0);
			expect(cachedOf(dir, [A])).toEqual([]);
		},
	);

	it("leaves the shadowing paths out of the reads a cached file attests", () => {
		const dir = repo();
		write(dir, "lib.js", 'require("./data");\n');
		write(dir, "data.json", "{}\n");
		git(dir, "add", "-A");
		run(dir, [A]);
		const [hit] = lookup([A], {
			root: dir,
			storeRoot: dir,
			values: VALUES,
			rowless: false,
		}).cached;
		expect(hit.reads).toContain("data.json");
		expect(hit.reads).not.toContain("data.js");
	});
});
