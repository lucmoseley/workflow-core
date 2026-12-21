// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildTree } from "./plugin-tree.js";
import { HOST_CONTRACT, readFiles, tmp } from "./plugin-tree-testkit.ts";

describe("a render in a fixture", () => {
	const fixture = (script: string) => {
		const root = path.join(tmp, "src");
		fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
		fs.mkdirSync(path.join(root, "scripts"));
		fs.writeFileSync(path.join(root, "scripts/a.js"), script);
		fs.mkdirSync(path.join(root, "self-plugin/hooks"), { recursive: true });
		fs.writeFileSync(
			path.join(root, "self-plugin/hooks/hooks.json"),
			JSON.stringify({ hooks: {} }),
		);
		return root;
	};

	it("refuses a shipped script that requires a package, naming the script and the package and leaving no tree", () => {
		const out = path.join(tmp, "out");
		expect(() => buildTree(fixture('require("left-pad");'), out)).toThrow(
			"scripts/a.js requires the npm package left-pad",
		);
		expect(fs.existsSync(out)).toBe(false);
	});

	it("names each package a shipped script requires, never a builtin, a relative path or prose", () => {
		const source = [
			'const yaml = require("js-yaml");',
			'const fs = require("node:fs");',
			'const cp = require("child_process");',
			'const lib = require("./lib/x.js");',
			'import { a } from "@scope/pkg/sub";',
			'const late = await import("dyn");',
			'import "side-effect";',
			'const where = require.resolve("resolved");',
			'// cleared from "never fired" to live',
			'// the old guard did require("js-yaml")',
			' * see from "main" for the reason',
		].join("\n");
		let message = "";
		try {
			buildTree(fixture(source), path.join(tmp, "out"));
		} catch (err) {
			message = (err as Error).message;
		}
		expect(
			[...message.matchAll(/requires the npm package (\S+)/g)].map((m) => m[1]),
		).toEqual(["js-yaml", "@scope/pkg/sub", "dyn", "side-effect", "resolved"]);
	});

	const withBaseTable = (cells: string) => {
		const root = fixture("");
		fs.mkdirSync(path.join(root, "docs"));
		fs.writeFileSync(
			path.join(root, "docs/code-standards-base.md"),
			`## Primitives\n\n| Job | Primitive | Exemplar | Rule | Enforcing check |\n|---|---|---|---|---|\n${cells}`,
		);
		return root;
	};

	it("refuses a base primitives row naming a test or a left-behind script, naming each and leaving no tree (#4156)", () => {
		const root = withBaseTable(
			"| A job | `a` | `scripts/a.js`, `scripts/a.test.ts` | §N1 | `scripts/probe-x.sh` |\n" +
				"| Another | `b` | `scripts/a.js` | §N1 | Standards axis criterion |\n",
		);
		const out = path.join(tmp, "out");
		expect(() => buildTree(root, out)).toThrow(
			"docs/code-standards-base.md's primitives table names paths the release does not carry: `scripts/a.test.ts` (line 5); `scripts/probe-x.sh` (line 5) — name a file the release ships (#4156)",
		);
		expect(fs.existsSync(out)).toBe(false);
	});

	it("refuses a base primitives table that will not parse, naming the table and why, and leaving no tree (#4189)", () => {
		const root = fixture("");
		fs.mkdirSync(path.join(root, "docs"));
		fs.writeFileSync(
			path.join(root, "docs/code-standards-base.md"),
			"## Primitives\n\n| Job | Typo |\n|---|---|\n| A | `scripts/gone.js` |\n",
		);
		const out = path.join(tmp, "out");
		expect(() => buildTree(root, out)).toThrow(
			"docs/code-standards-base.md's primitives table cannot be read, so no row's paths were judged: its Primitives table's header is not | Job | Primitive | Exemplar | Rule | Enforcing check | (#4189)",
		);
		expect(fs.existsSync(out)).toBe(false);
	});

	it("renders a base primitives table naming only shipped files (#4156)", () => {
		const out = path.join(tmp, "out");
		buildTree(
			withBaseTable(
				"| A job | `a` | `scripts/a.js` | §N1 | Standards axis criterion |\n",
			),
			out,
		);
		expect(fs.existsSync(path.join(out, "docs/code-standards-base.md"))).toBe(
			true,
		);
	});

	it("follows a symlink, but not into a directory already on the walk (#3150)", () => {
		const root = fixture("");
		const out = path.join(tmp, "out");
		const link = (target: string, at: string) =>
			fs.symlinkSync(target, path.join(root, at));
		fs.mkdirSync(path.join(root, "scripts/lib"));
		link(".", "scripts/lib/self");
		link("..", "scripts/lib/up");
		fs.mkdirSync(path.join(root, "scripts/x"));
		fs.mkdirSync(path.join(root, "scripts/y"));
		link("../y", "scripts/x/to-y");
		link("../x", "scripts/y/to-x");
		fs.mkdirSync(path.join(root, "vendored"));
		fs.writeFileSync(path.join(root, "vendored/c.js"), "");
		link("../../vendored", "scripts/lib/v");
		buildTree(root, out);
		expect(readFiles(out).filter((f) => f.startsWith("scripts/"))).toEqual([
			"scripts/a.js",
			"scripts/lib/v/c.js",
		]);
	});

	it("refuses a symlink that resolves to no file, naming it (#3150)", () => {
		const root = fixture("");
		fs.symlinkSync("gone.js", path.join(root, "scripts/b.js"));
		fs.symlinkSync("q.js", path.join(root, "scripts/p.js"));
		fs.symlinkSync("p.js", path.join(root, "scripts/q.js"));
		const out = path.join(tmp, "out");
		expect(() => buildTree(root, out)).toThrow(
			[
				"scripts/b.js is a symlink that resolves to no file",
				"scripts/p.js is a symlink that resolves to no file",
				"scripts/q.js is a symlink that resolves to no file",
			].join("\n"),
		);
	});

	it("refuses an output directory that already exists", () => {
		expect(() => buildTree(fixture(""), tmp)).toThrow(/already exists/);
	});

	it("refuses a lock source the licence notices carry no section for, and an unparseable lock, leaving no tree (#1939)", () => {
		const root = fixture("");
		const lock = path.join(root, "skills-lock.json");
		fs.writeFileSync(
			lock,
			JSON.stringify({
				skills: { a: { source: "x/skills" }, b: { source: "y/skills" } },
			}),
		);
		fs.mkdirSync(path.join(root, ".claude/skills"));
		fs.writeFileSync(
			path.join(root, ".claude/skills/THIRD-PARTY-NOTICES.md"),
			"# Notices\n\n## x/skills\n\nSkills: a\n\nMIT License\n",
		);
		const out = path.join(tmp, "out");
		expect(() => buildTree(root, out)).toThrow(/vendors from y\/skills/);
		expect(fs.existsSync(out)).toBe(false);
		fs.writeFileSync(lock, "{ not json");
		expect(() => buildTree(root, out)).toThrow(/JSON/);
		expect(fs.existsSync(out)).toBe(false);
	});

	it("copies the entry module beside the manifest, and refuses a bare citation in it, naming its file and line", () => {
		const root = fixture("");
		const out = path.join(tmp, "out");
		fs.mkdirSync(path.join(root, "hooks"));
		fs.writeFileSync(
			path.join(root, "hooks/register.ts"),
			"// #1 (gloss)\nexport const register = () => {};\n",
		);
		buildTree(root, out);
		expect(readFiles(out).filter((f) => f.startsWith("hooks/"))).toEqual([
			"hooks/hooks.json",
			"hooks/register.ts",
		]);
		expect(
			JSON.parse(fs.readFileSync(path.join(out, "hooks/hooks.json"), "utf8"))
				.modules,
		).toEqual(["./register.ts"]);
		expect(fs.readFileSync(path.join(out, "hooks/register.ts"), "utf8")).toBe(
			"// workflow-core#1 (gloss)\nexport const register = () => {};\n",
		);

		fs.rmSync(out, { recursive: true });
		fs.writeFileSync(
			path.join(root, "hooks/register.ts"),
			"export const n = 1; // #1\n",
		);
		expect(() => buildTree(root, out)).toThrow(
			"hooks/register.ts:1 prints #1 outside a ( … )",
		);
	});
});

describe("a mod's TypeScript in a fixture (#933)", () => {
	const modDir = ".claude/skills/mod-x";
	const hostTypes = { types: `./${HOST_CONTRACT}` };
	const render = (tree: Record<string, string>, manifest = {}) => {
		const root = path.join(tmp, "src");
		const all: Record<string, string> = {
			"self-plugin/hooks/hooks.json": JSON.stringify({ hooks: {} }),
			".claude-plugin/plugin.json": JSON.stringify({
				name: "host",
				...manifest,
			}),
			[`${modDir}/.claude-plugin/plugin.json`]: JSON.stringify({
				name: "mod-x",
			}),
			...tree,
		};
		for (const [rel, body] of Object.entries(all)) {
			fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
			fs.writeFileSync(path.join(root, rel), body);
		}
		const out = path.join(tmp, "out");
		fs.rmSync(out, { recursive: true, force: true });
		buildTree(root, out);
		return readFiles(out);
	};

	it("ships a mod's hooks and types, and drops its tests, its engine types and every other TypeScript", () => {
		expect(
			render({
				[`${modDir}/hooks/register.tsx`]: "export const a = 1;\n",
				[`${modDir}/hooks/lib.ts`]: "export const b = 1;\n",
				[`${modDir}/types/index.d.ts`]: "export type T = 1;\n",
				[`${modDir}/hooks/register.test.ts`]: "",
				[`${modDir}/hooks/register.spec.ts`]: "",
				[`${modDir}/tests/mod.test.ts`]: "",
				[`${modDir}/.claude-plugin/types/claude-code/index.d.ts`]: "",
				[`${modDir}/other/x.ts`]: "",
				".claude/skills/plain/hooks/a.ts": "",
				"scripts/x.ts": "",
			}).filter((f) => /\.tsx?$/.test(f)),
		).toEqual([
			`${modDir}/hooks/lib.ts`,
			`${modDir}/hooks/register.tsx`,
			`${modDir}/types/index.d.ts`,
		]);
	});

	it("drops a mod's tsconfig.json and its own hooks/hooks.json, and no other skill's (#1050)", () => {
		const shipped = render({
			[`${modDir}/hooks/register.tsx`]: "export const a = 1;\n",
			[`${modDir}/hooks/hooks.json`]: "{}",
			[`${modDir}/tsconfig.json`]: "{}",
			".claude/skills/plain/hooks/hooks.json": "{}",
			".claude/skills/plain/tsconfig.json": "{}",
		});
		expect(shipped).toContain(`${modDir}/hooks/register.tsx`);
		expect(shipped).toContain(`${modDir}/.claude-plugin/plugin.json`);
		expect(shipped).not.toContain(`${modDir}/hooks/hooks.json`);
		expect(shipped).not.toContain(`${modDir}/tsconfig.json`);
		expect(shipped).toContain(".claude/skills/plain/hooks/hooks.json");
		expect(shipped).toContain(".claude/skills/plain/tsconfig.json");
	});

	it("allows claude-code only where every import of it is type-only", () => {
		expect(
			render({
				[`${modDir}/hooks/register.tsx`]:
					'import type { A } from "claude-code";\nimport type {\n\tB,\n} from "claude-code";\n',
			}),
		).toContain(`${modDir}/hooks/register.tsx`);
		expect(() =>
			render({
				[`${modDir}/hooks/register.tsx`]:
					'import type { A } from "claude-code";\nimport { b } from "claude-code";\n',
			}),
		).toThrow(
			`${modDir}/hooks/register.tsx requires the npm package claude-code`,
		);
	});

	it("refuses any other package a mod imports, type-only or not, naming the file and the package", () => {
		expect(() =>
			render({
				[`${modDir}/hooks/register.ts`]: 'import type { A } from "left-pad";\n',
			}),
		).toThrow(`${modDir}/hooks/register.ts requires the npm package left-pad`);
		expect(() =>
			render({
				[`${modDir}/hooks/register.tsx`]: 'import { a } from "left-pad";\n',
			}),
		).toThrow(`${modDir}/hooks/register.tsx requires the npm package left-pad`);
	});

	it("ships a .mts program whose only import of a package is type-only, and refuses one that loads it", () => {
		expect(
			render({
				"scripts/x.mts":
					'import type * as TS from "left-pad";\nexport const a = 1;\n',
			}),
		).toContain("scripts/x.mts");
		expect(() =>
			render({ "scripts/x.mts": 'import { a } from "left-pad";\n' }),
		).toThrow("scripts/x.mts requires the npm package left-pad");
	});

	it("qualifies a kept module's citations and refuses a bare one on a code line, naming its file and line", () => {
		render({
			[`${modDir}/hooks/register.tsx`]:
				'// Ruled at #12.\nconst S = "Shipped (#34).";\n',
		});
		expect(
			fs.readFileSync(
				path.join(tmp, "out", modDir, "hooks/register.tsx"),
				"utf8",
			),
		).toBe(
			'// Ruled at workflow-core#12.\nconst S = "Shipped (workflow-core#34).";\n',
		);
		expect(() =>
			render({
				[`${modDir}/hooks/register.tsx`]: 'const S = "Shipped #34.";\n',
			}),
		).toThrow(`${modDir}/hooks/register.tsx:1 prints #34 outside a ( … )`);
	});

	it("renames the mod's state owner to the host plugin in the shipped copy only", () => {
		const module =
			'const R = { plugin: "mod-x", key: "r" } as const;\n$.ui.log("mod-x: up");\n';
		const contract =
			'export type R = number;\n\ndeclare module "claude-code" {\n\tinterface PluginState {\n\t\t"mod-x": {\n\t\t\tr: R;\n\t\t};\n\t}\n}\n';
		render(
			{
				[`${modDir}/hooks/register.ts`]: module,
				[`${modDir}/types/index.d.ts`]: contract,
			},
			hostTypes,
		);
		const readShipped = (rel: string) =>
			fs.readFileSync(path.join(tmp, "out", modDir, rel), "utf8");
		expect(readShipped("hooks/register.ts")).toBe(
			'const R = { plugin: "host", key: "r" } as const;\n$.ui.log("mod-x: up");\n',
		);
		expect(readShipped("types/index.d.ts")).toBe("export type R = number;\n\n");
		expect(fs.readFileSync(path.join(tmp, "out", HOST_CONTRACT), "utf8")).toBe(
			contract.replace('"mod-x": {', '"host": {'),
		);
		expect(
			fs.readFileSync(
				path.join(tmp, "src", modDir, "hooks/register.ts"),
				"utf8",
			),
		).toBe(module);
	});

	it("composes a contract's key behind a comment or another key", () => {
		render(
			{
				[`${modDir}/types/index.d.ts`]:
					'declare module "claude-code" {\n\tinterface PluginState {\n\t\t/** Ours. */\n\t\t"mod-x": { r: number };\n\t}\n}\n',
			},
			hostTypes,
		);
		expect(
			fs.readFileSync(path.join(tmp, "out", HOST_CONTRACT), "utf8"),
		).toContain('\t\t"host": {\n r: number\n\t\t};');
	});

	it("composes every mod's state under the host, and refuses a key two mods declare (#3251)", () => {
		const modY = ".claude/skills/mod-y";
		const contractOf = (mod: string, key: string) =>
			`declare module "claude-code" {\n\tinterface PluginState {\n\t\t"${mod}": {\n\t\t\t${key}: number;\n\t\t};\n\t}\n}\n`;
		const buildModTree = (yKey: string) => ({
			[`${modDir}/types/index.d.ts`]: contractOf("mod-x", "r"),
			[`${modY}/.claude-plugin/plugin.json`]: JSON.stringify({ name: "mod-y" }),
			[`${modY}/types/index.d.ts`]: contractOf("mod-y", yKey),
		});
		render(buildModTree("s"), hostTypes);
		expect(
			fs.readFileSync(path.join(tmp, "out", HOST_CONTRACT), "utf8"),
		).toContain('"host": {\n\t\t\tr: number;\n\t\t\ts: number;\n\t\t};');
		expect(() => render(buildModTree("r"), hostTypes)).toThrow(
			`${modY}/types/index.d.ts and ${modDir}/types/index.d.ts both declare the state key r`,
		);
	});

	it("refuses a contract it cannot compose: PluginState elsewhere, or a brace never closed", () => {
		expect(() =>
			render(
				{
					[`${modDir}/hooks/state.d.ts`]:
						'declare module "claude-code" {\n\tinterface PluginState {\n\t\t"mod-x": { r: number };\n\t}\n}\n',
				},
				hostTypes,
			),
		).toThrow(
			`${modDir}/hooks/state.d.ts declares PluginState outside types/index.d.ts`,
		);
		expect(() =>
			render(
				{
					[`${modDir}/types/index.d.ts`]:
						'declare module "claude-code" {\n\tinterface PluginState {\n\t\t"mod-x": { r: number };\n',
				},
				hostTypes,
			),
		).toThrow(`${modDir}/types/index.d.ts opens a brace`);
	});

	it("refuses, rather than rescanning forever, a block ending in a comment with no newline (#3579)", () => {
		expect(() =>
			render(
				{
					[`${modDir}/types/index.d.ts`]:
						'declare module "claude-code" {\n\tinterface PluginState {\n\t\t"mod-x": { r: number }; // open',
				},
				hostTypes,
			),
		).toThrow(`${modDir}/types/index.d.ts opens a brace`);
	});

	it("reads a member key past a comment or string holding a brace or slashes", () => {
		const modY = ".claude/skills/mod-y";
		const contractOf = (mod: string, members: string) =>
			`declare module "claude-code" {\n\tinterface PluginState {\n\t\t"${mod}": {\n${members}\n\t\t};\n\t}\n}\n`;
		expect(() =>
			render(
				{
					[`${modDir}/types/index.d.ts`]: contractOf(
						"mod-x",
						'\t\t\t/** A { brace. */\n\t\t\tkind: "a//b" | "{";\n\t\t\tnested: { r: number };',
					),
					[`${modY}/.claude-plugin/plugin.json`]: JSON.stringify({
						name: "mod-y",
					}),
					[`${modY}/types/index.d.ts`]: contractOf("mod-y", "\t\t\tr: number;"),
				},
				hostTypes,
			),
		).not.toThrow();
		expect(() =>
			render(
				{
					[`${modDir}/types/index.d.ts`]: contractOf(
						"mod-x",
						'\t\t\tkind: "a//b";\n\t\t\tr: number;',
					),
					[`${modY}/.claude-plugin/plugin.json`]: JSON.stringify({
						name: "mod-y",
					}),
					[`${modY}/types/index.d.ts`]: contractOf("mod-y", "\t\t\tr: number;"),
				},
				hostTypes,
			),
		).toThrow("both declare the state key r");
	});

	it("refuses a manifest naming any other types file than the composed one", () => {
		expect(() =>
			render({
				[`${modDir}/types/index.d.ts`]:
					'declare module "claude-code" {\n\tinterface PluginState {\n\t\t"mod-x": { r: number };\n\t}\n}\n',
			}),
		).toThrow(
			`.claude-plugin/plugin.json names "types": undefined, not the composed ./${HOST_CONTRACT}`,
		);
	});

	it("refuses a mod whose state owner it cannot rename", () => {
		expect(() =>
			render({
				[`${modDir}/hooks/register.ts`]:
					'const OWNER = "mod-x";\nconst R = { plugin: OWNER, key: "r" };\n$.state.get(R);\n',
			}),
		).toThrow(`${modDir}/hooks/register.ts calls $.state with no`);
		expect(() =>
			render({
				[`${modDir}/hooks/register.ts`]: "",
				[`${modDir}/types/index.d.ts`]:
					'declare module "claude-code" {\n\tinterface PluginState {\n\t\t"other": { r: number };\n\t}\n}\n',
			}),
		).toThrow(`${modDir}/types/index.d.ts declares no PluginState key "mod-x"`);
	});
});
