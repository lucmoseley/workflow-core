// @vitest-environment node
// #5660

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { armedRows } from "./lib/after-commit-rows.mts";
import { copyBiomeConfig } from "./lib/biome-config-testkit";
import {
	defineTemplate,
	emptyRepoTemplate,
	identityRepoTemplate,
} from "./lib/git-fixture";
import {
	GATES,
	PROFILE_GATES as PRECOMMIT_GATES,
} from "./lib/precommit-gates.js";
import { runInProcess } from "./lib/run-in-process.js";

const ROOT = path.join(__dirname, "..");
const read = (...p: string[]) => fs.readFileSync(path.join(ROOT, ...p), "utf8");
const BIOME = path.join(ROOT, "node_modules", ".bin", "biome");

interface Diagnostic {
	category?: string;
	severity?: string;
	message?: string;
	location?: { path?: string };
}

const biomeProject = defineTemplate((dir) => {
	copyBiomeConfig(dir);
	fs.copyFileSync(
		path.join(ROOT, "package.json"),
		path.join(dir, "package.json"),
	);
	fs.writeFileSync(path.join(dir, ".gitignore"), "");
	emptyRepoTemplate(dir);
});

const tsCommit = defineTemplate((dir) => {
	identityRepoTemplate(dir);
	fs.writeFileSync(path.join(dir, "a.ts"), "");
	execFileSync("git", ["add", "a.ts"], { cwd: dir });
	execFileSync("git", ["commit", "-q", "-m", "a"], { cwd: dir });
});

function biomeDiagnostics(
	files: Record<string, string>,
	paths: string[] = Object.keys(files),
	command: "lint" | "format" = "lint",
): Diagnostic[] {
	const dir = biomeProject.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "wfc-biome-")),
	);
	try {
		for (const [relPath, source] of Object.entries(files)) {
			const target = path.join(dir, relPath);
			fs.mkdirSync(path.dirname(target), { recursive: true });
			fs.writeFileSync(target, source);
		}
		let stdout = "";
		try {
			stdout = execFileSync(
				BIOME,
				[command, "--reporter=json", "--max-diagnostics=none", ...paths],
				{ cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
			);
		} catch (error) {
			stdout = (error as { stdout?: string }).stdout ?? "";
		}
		return (
			(JSON.parse(stdout) as { diagnostics?: Diagnostic[] }).diagnostics ?? []
		);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

function biomeCategories(relPath: string, source: string): string[] {
	return biomeDiagnostics({ [relPath]: source }).map((d) => d.category ?? "");
}

function expectRefusedAtError(
	diagnostics: Diagnostic[],
	rule: string,
	label: string,
): void {
	const here = diagnostics.filter((d) => d.category === rule);
	expect(here, label).not.toEqual([]);
	for (const d of here) expect(d.severity, `${label} at error`).toBe("error");
}

interface Probe {
	label: string;
	probe: string;
	source: string;
}

function expectVerdicts(
	rule: string,
	fires: Probe[],
	silent: Probe[],
	perFire?: number,
): void {
	const found = biomeDiagnostics(
		Object.fromEntries([...fires, ...silent].map((c) => [c.probe, c.source])),
	).filter((d) => d.category === rule);
	const at = (p: string) => found.filter((d) => d.location?.path === p);
	for (const { label, probe } of fires) {
		expectRefusedAtError(at(probe), rule, `${label} is refused`);
		if (perFire !== undefined)
			expect(at(probe), `${label} is refused once`).toHaveLength(perFire);
	}
	for (const { label, probe } of silent)
		expect(at(probe), `${label} passes`).toEqual([]);
}

const NESTED = (() => {
	let body = "export function deep(n: number): number {\n";
	for (let i = 0; i < 12; i++) body += `\tif (n > ${i}) {\n`;
	body += "\t\treturn n;\n";
	for (let i = 0; i < 12; i++) body += "\t}\n";
	return `${body}\treturn 0;\n}\n`;
})();

const HOOK_MISUSE = `import { useEffect, useState } from "react";
export function C({ a }: { a: number }) {
	if (a > 0) {
		const [s] = useState(0);
		return <b>{s}</b>;
	}
	useEffect(() => {
		console.log(a);
	}, []);
	return <i />;
}
`;

describe("§W — Biome's effective rule set is wider than biome.json", () => {
	it("fires the react-domain hook rules on app/ TSX that biome.json never names", () => {
		const config = read("biome.json");
		expect(config).not.toMatch(/useHookAtTopLevel/);
		expect(config).not.toMatch(/useExhaustiveDependencies/);

		const fired = biomeCategories("app/probe.tsx", HOOK_MISUSE);
		expect(fired).toContain("lint/correctness/useHookAtTopLevel");
		expect(fired).toContain("lint/correctness/useExhaustiveDependencies");
	});

	it("scopes noExcessiveCognitiveComplexity to app/, lib/, scripts/ and .claude/, and nowhere else", () => {
		const rule = "lint/complexity/noExcessiveCognitiveComplexity";
		for (const where of [
			"app/deep.ts",
			"lib/deep.ts",
			"scripts/deep.ts",
			".claude/skills/any/deep.ts",
		]) {
			expectRefusedAtError(biomeDiagnostics({ [where]: NESTED }), rule, where);
		}
		expect(biomeCategories("deep.config.ts", NESTED)).not.toContain(rule);
	});

	it("caps parameters at Biome's default in programs and skill scripts as in app/ and lib/", () => {
		const five =
			"export function f(a, b, c, d, e) {\n\treturn [a, b, c, d, e];\n}\n";
		for (const where of [
			"app/p.ts",
			"lib/p.ts",
			"scripts/p.js",
			"scripts/lib/p.js",
			".claude/skills/any/scripts/p.js",
		]) {
			expect(biomeCategories(where, five), where).toContain(
				"lint/complexity/useMaxParams",
			);
		}
		const four = "export function f(a, b, c, d) {\n\treturn [a, b, c, d];\n}\n";
		expect(biomeCategories("scripts/p.js", four)).not.toContain(
			"lint/complexity/useMaxParams",
		);
	});

	it("refuses a missing return type in library .ts only, never in a component, a test or a program", () => {
		const helper = "export function f(n: number) {\n\treturn n + 1;\n}\n";
		const component = `${helper}export function Nav() {\n\treturn <nav />;\n}\n`;
		const rule = "lint/nursery/useExplicitReturnType";
		for (const where of ["lib/p.ts", "lib/deep/p.ts", "app/api/route.ts"]) {
			expect(biomeCategories(where, helper), where).toContain(rule);
		}
		for (const where of [
			"lib/p.test.ts",
			"lib/p.spec.ts",
			"lib/test/fixture.ts",
			"lib/tests/fixture.ts",
			"scripts/p.ts",
		]) {
			expect(biomeCategories(where, helper), where).not.toContain(rule);
		}
		for (const where of ["lib/p.tsx", "app/page.tsx"]) {
			expect(biomeCategories(where, component), where).not.toContain(rule);
		}
	});

	it("keeps noFloatingPromises on across both surfaces, and noExplicitAny at error, .mts included", () => {
		const source =
			"export async function go(): Promise<void> {}\n" +
			"export function caller(): void {\n\tgo();\n}\n" +
			"export function anyf(x: any): any {\n\treturn x;\n}\n";
		for (const where of ["app/p.ts", "scripts/p.ts", "scripts/p.mts"]) {
			const fired = biomeCategories(where, source);
			expect(fired, where).toContain("lint/nursery/noFloatingPromises");
			expect(fired, where).toContain("lint/suspicious/noExplicitAny");
		}
		const rules = JSON.parse(read("biome.json")).linter.rules;
		expect(rules.suspicious.noExplicitAny).toBe("error");
		expect(rules.style.noNonNullAssertion).toBe("error");

		const explicit = Object.entries(rules)
			.filter(([group]) => group !== "preset")
			.reduce((n, [, group]) => n + Object.keys(group as object).length, 0);
		expect(explicit).toBe(227);
		expect(Object.keys(rules.nursery)).toHaveLength(14);

		const config = JSON.parse(read("biome.json"));
		const scoped = config.overrides.find(
			(o: { includes: string[] }) =>
				o.includes.join() === ["app/**", "lib/**"].join(),
		);
		const scopedCount = Object.values(
			scoped.linter.rules as Record<string, object>,
		).reduce((n, group) => n + Object.keys(group).length, 0);
		expect(scopedCount).toBe(15);
	});

	it("refuses #1318's repo-wide rules in scripts/, not only in app/ and lib/", () => {
		const rows: [rule: string, source: string][] = [
			[
				"style/useReduceTypeParameter",
				"export const r = [1].reduce((a, n) => a.concat(n), [] as number[]);\n",
			],
			[
				"performance/useDomNodeTextContent",
				"export const t = (el: HTMLElement) => el.innerText;\n",
			],
			[
				"nursery/useIncludes",
				'export const has = (a: string[]) => a.indexOf("x") !== -1;\n',
			],
			[
				"nursery/useStringStartsEndsWith",
				'export const starts = (s: string) => s.indexOf("x") === 0;\n',
			],
			[
				"complexity/useArraySome",
				"export const any = (a: number[]) => a.find((n) => n > 1) !== undefined;\n",
			],
			[
				"complexity/useRegexpTest",
				"export const hit = (s: string) => (s.match(/x/) ? 1 : 0);\n",
			],
			[
				"correctness/useUniqueElementIds",
				'export function Fixed() {\n\treturn <div id="fixed" />;\n}\n',
			],
			[
				"complexity/useFlatMap",
				"export const flat = (a: number[][]) => a.map((x) => x).flat();\n",
			],
			[
				"complexity/useIndexOf",
				"export const at = (a: number[]) => a.findIndex((n) => n === 1);\n",
			],
			["style/useExponentiationOperator", "export const p = Math.pow(2, 3);\n"],
			[
				"style/useShorthandFunctionType",
				"export interface Callable {\n\t(): void;\n}\n",
			],
			[
				"correctness/noUnusedInstantiation",
				"export function f() {\n\tnew Date();\n}\n",
			],
			[
				"complexity/useArrayFind",
				"export const first = (a: number[]) => a.filter((n) => n > 1)[0];\n",
			],
			[
				"style/noInferrableTypes",
				'export const f = (r: string = "{}") => r;\n',
			],
			[
				"style/noExcessiveClassesPerFile",
				"export class One {}\nexport class Two {}\n",
			],
			[
				"style/useForOf",
				"export function sum(a: number[]) {\n\tlet t = 0;\n\tfor (let i = 0; i < a.length; i++) t += a[i];\n\treturn t;\n}\n",
			],
			["style/useNumberNamespace", "export const big = Infinity;\n"],
			[
				"style/useConsistentArrayType",
				"export const xs: Array<string> = [];\n",
			],
			[
				"complexity/noUselessUndefined",
				"export function f() {\n\treturn undefined;\n}\n",
			],
			[
				"style/useAtIndex",
				"export const last = (a: number[]) => a[a.length - 1];\n",
			],
			["style/noUnusedTemplateLiteral", "export const s = `plain`;\n"],
			["style/useNumericSeparators", "export const big = 1000000;\n"],
			[
				"style/useExplicitLengthCheck",
				"export const e = (a: string[]) => !a.length;\n",
			],
			[
				"style/noNestedTernary",
				'export const n = (x: number) => (x > 1 ? "a" : x > 0 ? "b" : "c");\n',
			],
			[
				"style/useConsistentMethodSignatures",
				"export interface Run {\n\tgo(): void;\n}\n",
			],
			[
				"style/noNegationElse",
				"export const n = (x?: number) => (x !== undefined ? x : 0);\n",
			],
			[
				"complexity/noForEach",
				"export const log = (a: string[]) => a.forEach((s) => console.log(s));\n",
			],
			[
				"style/useConsistentTypeDefinitions",
				"export type Shape = { side: number };\n",
			],
			[
				"style/useErrorCause",
				'export function f() {\n\ttry {\n\t\tJSON.parse("");\n\t} catch (e) {\n\t\tthrow new Error(String(e));\n\t}\n}\n',
			],
			[
				"suspicious/noEmptyBlockStatements",
				'export function f() {\n\ttry {\n\t\tJSON.parse("");\n\t} catch {}\n}\n',
			],
			[
				"suspicious/noShadow",
				"export function f(x: number) {\n\treturn [1].map((x) => x + 1);\n}\n",
			],
			[
				"correctness/noUndeclaredDependencies",
				'export { default } from "left-pad";\n',
			],
		];
		const probe = (i: number) => `scripts/probe-${i}.tsx`;
		const fired = biomeDiagnostics(
			Object.fromEntries(rows.map(([, source], i) => [probe(i), source])),
		);
		for (const [i, [rule]] of rows.entries()) {
			expectRefusedAtError(
				fired.filter((d) => d.location?.path === probe(i)),
				`lint/${rule}`,
				rule,
			);
		}
	});

	it("refuses #6093's settings as §W lists them, noUnsafeReturn in non-test TypeScript only", () => {
		const rows: [rule: string, source: string][] = [
			[
				"nursery/useExhaustiveSwitchCases",
				'export function f(k: "a" | "b"): number {\n\tswitch (k) {\n\t\tcase "a":\n\t\t\treturn 1;\n\t\tdefault:\n\t\t\treturn 0;\n\t}\n}\n',
			],
			[
				"nursery/usePromiseRejectErrors",
				'export const p = () => new Promise((_, reject) => reject("no"));\n',
			],
			[
				"nursery/noArrayDelete",
				"export function f(xs: number[]): void {\n\tdelete xs[0];\n}\n",
			],
			["nursery/noUnsafeUnaryMinus", "export const neg = (s: string) => -s;\n"],
			["style/useArrayLiterals", "export const xs = new Array(1, 2);\n"],
		];
		const probe = (i: number) => `scripts/probe-${i}.ts`;
		const leak =
			"export function leak(s: string) {\n\treturn JSON.parse(s);\n}\n";
		const leakJs =
			"/** @param {string} s */\nfunction leak(s) {\n\treturn JSON.parse(s);\n}\nmodule.exports = { leak };\n";
		const unsafeFires = ["scripts/p.ts", "lib/p.ts"];
		const unsafeSilent = [
			"scripts/p.test.ts",
			"scripts/lib/p-testkit.ts",
			"lib/tests/p.ts",
			"scripts/p.js",
		];
		const fired = biomeDiagnostics({
			...Object.fromEntries(rows.map(([, source], i) => [probe(i), source])),
			...Object.fromEntries(
				[...unsafeFires, ...unsafeSilent].map((p) => [
					p,
					p.endsWith(".js") ? leakJs : leak,
				]),
			),
		});
		for (const [i, [rule]] of rows.entries()) {
			expectRefusedAtError(
				fired.filter((d) => d.location?.path === probe(i)),
				`lint/${rule}`,
				rule,
			);
		}
		const unsafeAt = (p: string) =>
			fired.filter(
				(d) =>
					d.location?.path === p &&
					d.category === "lint/nursery/noUnsafeReturn",
			);
		for (const p of unsafeFires)
			expectRefusedAtError(unsafeAt(p), "lint/nursery/noUnsafeReturn", p);
		for (const p of unsafeSilent) expect(unsafeAt(p), p).toEqual([]);

		const paragraph =
			read("docs", "code-standards.md")
				.split("\n")
				.find((l) => l.startsWith("**#6093's settings refuse repo-wide**")) ??
			"";
		const named = [...paragraph.matchAll(/`(\w+\/\w+)`/g)].map((m) => m[1]);
		expect(named.sort()).toEqual(
			[
				...rows.map(([rule]) => rule),
				"nursery/noUnsafeReturn",
				"nursery/noMisusedSpread",
			].sort(),
		);
		const config = JSON.parse(read("biome.json"));
		const levelOf = (setting: unknown) =>
			typeof setting === "object" && setting !== null && "level" in setting
				? setting.level
				: setting;
		for (const [rule] of rows) {
			const [group = "", name = ""] = rule.split("/");
			expect(levelOf(config.linter.rules[group]?.[name]), rule).toBe("error");
		}
		expect(config.linter.rules.nursery.noMisusedSpread).toBeUndefined();
		expect(config.linter.rules.nursery.noUnsafeReturn).toBeUndefined();
		expect(paragraph).toMatch(/`nursery\/noMisusedSpread` was declined/);
	});

	it("refuses unformatted YAML, but not under the vendored .agents/, as §W says (#6126)", () => {
		const source = "a:    1\n\n\nb: 2\n";
		const paths = [".github/x.yml", ".agents/skills/x/agents/openai.yaml"];
		const flagged = biomeDiagnostics(
			Object.fromEntries(paths.map((p) => [p, source])),
			paths,
			"format",
		)
			.filter((d) => d.category === "format")
			.map((d) => d.location?.path);
		expect(flagged).toEqual([".github/x.yml"]);
	});

	it("leaves claude-code, which the engine supplies, undeclared under hooks/ and the mods", () => {
		const source = 'export type { Register } from "claude-code";\n';
		const paths = [
			"scripts/engine.ts",
			"hooks/engine.ts",
			".claude/skills/wfc-probe/hooks/engine.ts",
		];
		const fired = biomeDiagnostics(
			Object.fromEntries(paths.map((p) => [p, source])),
		).filter((d) => d.category === "lint/correctness/noUndeclaredDependencies");
		const at = (p: string) => fired.filter((d) => d.location?.path === p);
		expect(at("scripts/engine.ts")).toHaveLength(1);
		expect(at("hooks/engine.ts")).toEqual([]);
		expect(at(".claude/skills/wfc-probe/hooks/engine.ts")).toEqual([]);
	});

	it("refuses a GNU-family or non-OSI direct dependency, naming its licence, and passes MIT and MPL", () => {
		const licences: Record<string, string> = {
			"p-agpl": "AGPL-3.0-only",
			"p-lgpl": "LGPL-3.0-only",
			"p-cc0": "CC0-1.0",
			"p-mit": "MIT",
			"p-mpl": "MPL-2.0",
		};
		const files: Record<string, string> = {
			"package.json": JSON.stringify({
				name: "probe",
				private: true,
				dependencies: Object.fromEntries(
					Object.keys(licences).map((name) => [name, "1.0.0"]),
				),
			}),
		};
		for (const [name, license] of Object.entries(licences)) {
			files[`node_modules/${name}/package.json`] = JSON.stringify({
				name,
				version: "1.0.0",
				license,
			});
		}
		const messages = biomeDiagnostics(files, ["package.json"])
			.filter((d) => d.category === "lint/suspicious/noUntrustedLicenses")
			.map((d) => d.message ?? "");
		const about = (name: string) => messages.filter((m) => m.includes(name));
		expect(about("p-agpl")).toEqual([
			expect.stringContaining("denied license: AGPL-3.0-only"),
		]);
		expect(about("p-lgpl")).toEqual([
			expect.stringContaining("denied license: LGPL-3.0-only"),
		]);
		expect(about("p-cc0")).toEqual([
			expect.stringContaining("not OSI-approved: CC0-1.0"),
		]);
		expect(about("p-mit")).toEqual([]);
		expect(about("p-mpl")).toEqual([]);
	});

	it("refuses base §G5's tool-checkable names at error in scripts/ and lib/, and passes the shapes §W leaves alone", () => {
		const fires: [claim: string, file: string, source: string][] = [
			[
				"an all-capitals const inside a function",
				"p.ts",
				"export function f() {\n\tconst MAX_TRIES = 3;\n\treturn MAX_TRIES;\n}\n",
			],
			[
				"an all-capitals const inside a describe callback",
				"p.test.ts",
				'import { describe, expect, it } from "vitest";\ndescribe("d", () => {\n\tconst LIMIT = 3;\n\tit("t", () => {\n\t\texpect(LIMIT).toBe(3);\n\t});\n});\n',
			],
			[
				"an all-capitals let at module scope",
				"p.ts",
				'let ROOT = "a";\nROOT += "b";\nexport { ROOT };\n',
			],
			[
				"a snake_case parameter",
				"p.ts",
				"export function f(tool_input: string) {\n\treturn tool_input;\n}\n",
			],
			[
				"an all-capitals parameter",
				"p.ts",
				"export function f(PATH: string) {\n\treturn PATH;\n}\n",
			],
			[
				"a snake_case local",
				"p.ts",
				"export function f() {\n\tconst file_path = 1;\n\treturn file_path;\n}\n",
			],
			[
				"a snake_case method",
				"p.ts",
				"export class Probe {\n\tread_file() {\n\t\treturn 1;\n\t}\n}\n",
			],
			["a lower-case class", "p.ts", "export class probe {}\n"],
			["a lower-case interface", "p.ts", "export interface probe {}\n"],
			["a lower-case type alias", "p.ts", "export type probe = number;\n"],
		];
		const silent: [claim: string, source: string][] = [
			[
				"an all-capitals const at module scope",
				"export const MAX_TRIES = 3;\n",
			],
			["a camelCase const at module scope", "export const maxTries = 3;\n"],
			[
				"external object keys",
				'export const o = { created_at: 1, CLAUDE_PROJECT_DIR: "x", _schema: 1, $note: "n" };\n',
			],
			[
				"snake_case object-literal and interface methods",
				"export const o = { read_file() {} };\nexport interface I {\n\tget_x(): number;\n}\n",
			],
			[
				"an external type member",
				"export type T = { pull_request: number };\n",
			],
			[
				"acronym casing",
				"export function readJSON(s: string) {\n\tconst toolUseID = s;\n\treturn JSON.parse(toolUseID);\n}\n",
			],
			[
				"shorthand destructuring of an external key",
				"export function f(payload: { tool_input: string }) {\n\tconst { tool_input } = payload;\n\treturn tool_input;\n}\n",
			],
		];
		const roots = ["scripts", "lib"];
		const fireCases = roots.flatMap((root) =>
			fires.map(([claim, file, source], i) => ({
				label: `${root}: ${claim}`,
				probe: `${root}/fires-${i}-${file}`,
				source,
			})),
		);
		const silentCases = roots.flatMap((root) =>
			silent.map(([claim, source], i) => ({
				label: `${root}: ${claim}`,
				probe: `${root}/silent-${i}.ts`,
				source,
			})),
		);
		expectVerdicts("lint/style/useNamingConvention", fireCases, silentCases);
	});

	it("refuses a test-file function whose whole body is an object literal unless it is named buildX, readX, parseX or fakeX (#5941)", () => {
		const fires: [claim: string, source: string][] = [
			["a concise arrow", "const row = (n: number) => ({ n });\n"],
			[
				"an arrow with a return type",
				"const row = (n: number): { n: number } => ({ n });\n",
			],
			[
				"an arrow cast as const",
				"const row = (n: number) => ({ n }) as const;\n",
			],
			[
				"an arrow checked by satisfies",
				"const row = (n: number) => ({ n }) satisfies { n: number };\n",
			],
			[
				"a block arrow that only returns",
				"const row = (n: number) => {\n\treturn { n };\n};\n",
			],
			[
				"a function expression that only returns",
				"const row = function (n: number) {\n\treturn { n };\n};\n",
			],
			[
				"a function declaration that only returns",
				"function row(n: number) {\n\treturn { n };\n}\n",
			],
			[
				"a builder inside a describe callback",
				'describe("d", () => {\n\tconst row = (n: number) => ({ n });\n});\n',
			],
		];
		const silent: [claim: string, source: string][] = [
			["a builder named buildX", "const buildRow = (n: number) => ({ n });\n"],
			["a reader named readX", "const readRow = (n: number) => ({ n });\n"],
			["a parser named parseX", "const parseRow = (n: number) => ({ n });\n"],
			["a fake named fakeX", "const fakeRow = (n: number) => ({ n });\n"],
			["an async arrow", "const row = async (n: number) => ({ n });\n"],
			["a generator", "function* rows() {\n\treturn { n: 1 };\n}\n"],
			[
				"a body that does work before its return",
				"const row = (n: number) => {\n\tconst m = n + 1;\n\treturn { m };\n};\n",
			],
			["an arrow returning an array", "const rows = (n: number) => [n];\n"],
		];
		const fireCases = [
			...fires.map(([label, source], i) => ({
				label,
				probe: `scripts/fires-${i}.test.ts`,
				source,
			})),
			{
				label: "a builder in a spec file",
				probe: "scripts/fires-spec.spec.mts",
				source: "export const row = (n: number) => ({ n });\n",
			},
		];
		const silentCases = [
			...silent.map(([label, source], i) => ({
				label,
				probe: `scripts/silent-${i}.test.ts`,
				source,
			})),
			{
				label: "a builder outside a test file",
				probe: "scripts/silent-module.ts",
				source: "export const row = (n: number) => ({ n });\n",
			},
		];
		expectVerdicts("plugin", fireCases, silentCases, 1);
	});
});

describe("§W — which checker sees which surface", () => {
	it("matches ESLint's presets to app/ and lib/ TypeScript and only the regex rules to scripts/", async () => {
		const { ESLint } = require("eslint") as typeof import("eslint");
		const eslint = new ESLint({ cwd: ROOT });
		for (const file of [
			"app/page.tsx",
			"app/layout.tsx",
			"lib/review-strip/audit-sample.ts",
		]) {
			const config = (await eslint.calculateConfigForFile(file)) as {
				rules?: Record<string, unknown>;
			};
			expect(Object.keys(config.rules ?? {}), file).toHaveLength(38);
		}
		const scriptConfig = (await eslint.calculateConfigForFile(
			"scripts/pick-next.js",
		)) as { rules?: Record<string, unknown> };
		expect(Object.keys(scriptConfig.rules ?? {}).sort()).toEqual([
			"regexp/no-super-linear-backtracking",
			"regexp/no-super-linear-move",
		]);
	});

	it("keeps the 15 React Compiler rules that are ESLint's whole remaining reason to exist", () => {
		const preset = require("eslint-plugin-react-hooks").configs.flat[
			"recommended-latest"
		];
		const names = Object.keys(preset.rules);
		expect(names).toHaveLength(17);
		for (const rule of [
			"react-hooks/set-state-in-effect",
			"react-hooks/purity",
			"react-hooks/immutability",
			"react-hooks/refs",
			"react-hooks/preserve-manual-memoization",
		]) {
			expect(names).toContain(rule);
		}
	});

	it("carries scripts/ and the skill scripts in the tsc program", () => {
		const tsconfig = read("tsconfig.json");
		expect(tsconfig).toMatch(/"scripts\/\*\*\/\*\.js"/);
		expect(tsconfig).toMatch(/"\.claude\/skills\/\*\/scripts\/\*\.ts"/);
		expect(tsconfig).toMatch(/"checkJs"\s*:\s*true/);
	});

	it("excludes only .claude/'s worktrees and settings from Biome, not .claude/", () => {
		const includes = JSON.parse(read("biome.json")).files.includes as string[];
		expect(includes).toContain("!.claude/worktrees");
		expect(includes).not.toContain("!.claude");
		expect(includes.filter((entry) => entry.startsWith("!"))).toEqual([
			"!public",
			"!docs",
			"!.claude/worktrees",
			"!.claude/tmp",
			"!.claude/settings*.json",
			"!.claude/skills/*/.claude-plugin/types",
			"!.local",
			"!skills-lock.json",
			"!hooks/hooks.json",
			"!scripts/fixtures",
			"!scripts/templates",
		]);
	});

	it("keeps ruff at the select §W quotes", () => {
		const select = (text: string) =>
			JSON.parse(text.match(/select\s*=\s*(\[[^\]]*\])/)?.[1] ?? "null");
		const ruff = select(read("ruff.toml"));
		expect(ruff).toContain("BLE001");
		expect(ruff).toContain("N");
		expect(ruff).toEqual(select(read("docs/code-standards.md")));
	});

	it("caps Python's positional parameters at 4 with preview off (#1314, #1577)", () => {
		const toml = read("ruff.toml");
		const table = (name: string) =>
			toml.split(`\n[${name}]\n`)[1]?.split("\n[")[0] ?? "";
		expect(table("lint.pylint")).toMatch(/^max-positional-args\s*=\s*4$/m);
		expect(toml.split("\n[")[0]).not.toMatch(/^(lint\.)?preview\s*=/m);
		expect(table("lint")).not.toMatch(/^preview\s*=/m);
	});

	it("hands shellcheck every tracked shell file: all seven husky hooks, and no vendored skill (#1828)", () => {
		const checkSh = JSON.parse(read("package.json")).scripts["check:sh"];
		expect(checkSh).toContain(
			"$(node scripts/lib/formatters.js shell-files --tracked)",
		);
		const set = runInProcess(
			path.join(ROOT, "scripts/lib/formatters.js"),
			["shell-files", "--tracked"],
			{ cwd: ROOT },
		).stdout.split("\n");
		for (const hook of [
			"pre-commit",
			"prepare-commit-msg",
			"pre-merge-commit",
			"pre-applypatch",
			"post-commit",
			"pre-push",
			"commit-msg",
		]) {
			expect(set, hook).toContain(`.husky/${hook}`);
		}
		expect(set.filter((p) => p.startsWith(".agents/"))).toEqual([]);
	});
});

describe("§W — a warning is a refusal here", () => {
	it("fails every Biome and ESLint entry point on a warning", () => {
		const scripts = JSON.parse(read("package.json")).scripts;
		for (const name of ["lint", "check", "check:staged"]) {
			expect(scripts[name], name).toContain("--error-on-warnings");
		}
		expect(scripts["check:eslint"]).toContain("--max-warnings 0");
	});
});

describe("§W — which gate runs it in CI", () => {
	it("runs Biome over the staged paths at commit, and no suite there", () => {
		const core = JSON.parse(read(".claude/workflow-core.json"));
		const scripts = JSON.parse(read("package.json")).scripts;
		const npmScript = (command: string) =>
			scripts[/^npm run (\S+)$/.exec(command)?.[1] ?? ""] ?? "";
		expect(
			npmScript(core.commands.check_staged),
			"§W: commands.check_staged is Biome over the staged paths",
		).toMatch(/^node scripts\/biome-staged\.js /);
		expect(
			core.commands.testCanary,
			"§W: commands.test is gated at push through its verdict probe, so a canary is declared",
		).toBe("scripts/verdict-canary.test.ts");
		expect(fs.existsSync(path.join(ROOT, core.commands.testCanary))).toBe(true);
	});

	it("runs Biome, ESLint, shellcheck, shfmt, actionlint, tsc and the suite in CI", () => {
		const ci = read(".github/workflows/ci.yml");
		for (const step of [
			"name: Biome ci",
			"name: ESLint",
			"name: Shellcheck",
			"name: shfmt",
			"name: actionlint",
			"name: Typecheck",
			"name: Vitest",
		]) {
			expect(ci, step).toContain(step);
		}
		expect(ci).not.toMatch(/^on:\s*\n\s*push:/m);
	});

	it("puts gitleaks on the runner's PATH before Vitest, whatever failed first", () => {
		// #55
		const ci = read(".github/workflows/ci.yml");
		const tools = ci.indexOf("name: Install test tools");
		expect(tools).toBeGreaterThan(-1);
		expect(tools).toBeLessThan(ci.indexOf("- name: Vitest\n"));
		expect(ci.slice(tools).split("\n")[1]).toContain("!cancelled()");
		const action = read(".github/actions/test-tools/action.yml");
		const install = action.indexOf("name: Install gitleaks");
		expect(install).toBeGreaterThan(-1);
		expect(action.slice(install).split("\n")[1]).toContain("!cancelled()");
		expect(action).toMatch(
			/image: ghcr\.io\/gitleaks\/gitleaks:v[\d.]+@sha256:[0-9a-f]{64}\n/,
		);
	});
});

describe("§W's CI table — the #6115 rows", () => {
	const table = (() => {
		const local = read("docs/code-standards.md");
		const start = local.indexOf("| Checker | CI `Lint and tests` |");
		return local.slice(start, local.indexOf("\n\n", start));
	})();

	it("names the JSDoc-any check, which CI counts with --list --warn and refuses against main's merge-base, as the commit gate does", () => {
		expect(table).toContain("`scripts/check-jsdoc-any.mts`");
		expect(table).toContain("`JSDoc any gate`");
		const ci = read(".github/workflows/ci.yml");
		expect(ci).toContain("run: npm run check:jsdoc-any");
		expect(ci).toContain("- name: JSDoc any gate");
		expect(ci).toContain(
			'node scripts/check-jsdoc-any.mts --against "$base" --head HEAD',
		);
		expect(JSON.parse(read("package.json")).scripts["check:jsdoc-any"]).toBe(
			"node scripts/check-jsdoc-any.mts --list --warn",
		);
		expect(GATES.find((g) => g.id === "jsdoc-any")?.policy).toBe("gate");
	});

	it("names the lib async-graph check, which is a Vitest file", () => {
		expect(table).toContain("`scripts/lib-async-graph.test.ts`");
		expect(read("scripts/lib-async-graph.test.ts")).toContain(
			"ERR_REQUIRE_ASYNC_MODULE",
		);
	});
});

describe("base §0's floor — the shipped pre-commit's code gates and the after-commit run's checks, in every repo", () => {
	const floor = (() => {
		const base = read("docs/code-standards-base.md");
		const start = base.indexOf("| Gate | Refuses | Where it runs |");
		return base.slice(start, base.indexOf("\n\n", start));
	})();
	const hook = read(".husky/pre-commit");

	it.each([
		["gitleaks", /gitleaks\}" git --staged --redact \|\| exit 1/],
		["`commands.check_staged`", /command check_staged/],
		["ESLint, `--max-warnings 0`", /eslint --max-warnings 0/],
		[
			"shellcheck, `-x --severity=style --exclude=SC2016`",
			/shellcheck -x --severity=style --exclude=SC2016/,
		],
		["actionlint", /with_lines "\$tool_paths" hook_bound actionlint/],
		["ruff", /check-ruff-introduced\.js/],
		["`scripts/check-swallowed-errors.js`", /check-swallowed-errors\.js \|\|/],
		["`commands.test`", /test-gate\.js commit/],
		["`scripts/mutation-hold-gate.js`", /mutation-hold-gate\.js \|\|/],
	])("names %s, which the hook still runs", (gate, call) => {
		expect(floor).toContain(`| ${gate} |`);
		expect(hook).toMatch(call);
	});

	it.each(
		PRECOMMIT_GATES.filter((g) => g.floor).map((g) => [g.script, g] as const),
	)("names %s, which the dispatcher still runs", (script, g) => {
		expect(floor).toContain(`\`${script}\``);
		expect(g.policy).toBe("gate");
		expect(hook).toContain('scripts/precommit-dispatch.js "$@" || exit "$?"');
	});

	it("names the code-standards and typecheck steps, which the after-commit run warns with", () => {
		const dir = tsCommit.instantiate(
			fs.mkdtempSync(path.join(os.tmpdir(), "wfc-after-rows-")),
		);
		const rows = armedRows({ cwd: dir, env: process.env }, "HEAD");
		fs.rmSync(dir, { recursive: true, force: true });
		const row = rows.find((r) => r.id === "code-standards");
		expect(floor).toContain(`| \`${row?.script}\` |`);
		expect(row?.policy).toBe("warn");
		expect(floor).toContain("| `commands.typecheck` |");
		expect(rows.find((r) => r.id === "typecheck")?.policy).toBe("warn");
		expect(read(".husky/post-commit")).toContain("post-commit-dispatch.js");
		expect(read("docs/code-standards-base.md")).toContain(
			"and every check its after-commit run (`scripts/lib/after-commit-rows.mts`) makes of the committed tree",
		);
	});

	it.each([["workflow-permissions", "gate"]])(
		"names the %s row's script, which the dispatcher runs as a %s",
		(id, policy) => {
			const row = GATES.find((g) => g.id === id);
			expect(floor).toContain(`| \`${row?.script}\` |`);
			expect(row?.policy).toBe(policy);
			expect(hook).toContain('scripts/precommit-dispatch.js "$@" || exit "$?"');
		},
	);

	it("gives shfmt the flags the format gate passes it", () => {
		expect(floor).toContain("shfmt at `-i 2 -ci`");
		expect(hook).toMatch(
			/node "\$\{WFC_PLUGIN_ROOT:-\.\}"\/scripts\/check-format-staged\.js/,
		);
		expect(read("scripts/lib/formatters.js")).toContain(
			"const SHFMT_OPTIONS = { indent: 2, switchCaseIndent: true };",
		);
	});

	it("names every script the hook runs, or holds it here as no code gate", () => {
		const notCode = new Set([
			"check-ruff-introduced",
			"check-format-staged",
			"biome-staged",
			"lib/infer-commands",
			"lib/test-gate",
			"lib/precommit-gate",
			"lib/precommit-gates",
			"lib/hook-root",
			"lib/hook-bound",
			"lib/local-hook",
			"lib/serialised",
			"lib/workflow-core-config",
			"lib/formatters",
			"lib/commit-key",
			"lib/check",
			"lib/doc-map",
			"lib/always-loaded-pool",
			"lib/isolated-worktree",
			"queue-run",
			"in-flight-runs",
			"checker-new-faults",
			"commit-paths",
			"guard-hook-escape",
			"inject-tracker-docs",
			"guard-dispatch",
			"lib/commit-form",
			"check-user-settings-drift",
			"review-hold-gate",
			"check-roadmap-pair",
			"check-roadmap-valid",
			"check-citation-tracker",
			"check-gate-switches",
			"check-lockfile-sync",
			"check-research-added",
			"check-main-checkout-commit",
			"check-digest-version",
			"check-digest-render",
			"gen-roadmap-digest",
			"check-vendored-skills",
			"check-hook-liveness",
			"generate-plugin-hooks",
			"generate-rule-fragments",
			"generate-effort-guide-routing",
			"check-doc-map",
			"check-context-budget",
			"check-injector-margin",
			"check-superseded-values",
			"precommit-dispatch",
			...PRECOMMIT_GATES.filter((g) => !g.floor).map((g) =>
				g.script.slice("scripts/".length).replace(/\.js$/, ""),
			),
		]);
		const run = new Set([
			...(hook.match(/scripts\/[\w/-]+\.(?:js|sh)/g) ?? []),
			...PRECOMMIT_GATES.map((g) => g.script),
		]);
		expect(run.size).toBeGreaterThan(0);
		const unplaced = [...run].filter(
			(script) =>
				!(
					notCode.has(
						script.slice("scripts/".length).replace(/\.(?:js|sh)$/, ""),
					) || floor.includes(script)
				),
		);
		expect(unplaced).toEqual([]);
	});
});

describe("§W — which tsc flags are still off", () => {
	it("leaves exactOptionalPropertyTypes and noPropertyAccessFromIndexSignature as the only two", () => {
		const tsconfig = read("tsconfig.json");
		for (const flag of [
			"noImplicitReturns",
			"noFallthroughCasesInSwitch",
			"noImplicitOverride",
			"verbatimModuleSyntax",
			"noUnusedLocals",
			"noUnusedParameters",
		]) {
			expect(tsconfig, flag).toMatch(new RegExp(`"${flag}"\\s*:\\s*true`));
		}
		expect(tsconfig).not.toMatch(/"exactOptionalPropertyTypes"/);
		expect(tsconfig).not.toMatch(/"noPropertyAccessFromIndexSignature"/);
	});

	it("scopes noUncheckedIndexedAccess to app/, lib/ and the programs, minus their tests, through tsconfig.strict.json", () => {
		const readConfig = (file: string) =>
			ts.readConfigFile(path.join(ROOT, file), ts.sys.readFile).config as {
				compilerOptions?: Record<string, unknown>;
				include: string[];
				exclude: string[];
			};
		const strict = readConfig("tsconfig.strict.json");
		expect(strict.compilerOptions?.noUncheckedIndexedAccess).toBe(true);
		expect(strict.include).toEqual(
			expect.arrayContaining([
				"app/**/*.tsx",
				"lib/**/*.ts",
				"scripts/**/*.js",
				"scripts/**/*.ts",
				".claude/skills/*/scripts/*.js",
				".claude/skills/*/scripts/*.ts",
			]),
		);
		expect(strict.exclude).toEqual(
			expect.arrayContaining([
				...readConfig("tsconfig.json").exclude,
				"scripts/**/*.test.*",
				"scripts/**/*.spec.*",
				"scripts/**/test/**",
				"scripts/**/tests/**",
				".claude/skills/*/scripts/*.test.*",
				".claude/skills/*/scripts/*.spec.*",
			]),
		);
		expect(strict.exclude.filter((g) => /^(app|lib)\//.test(g))).toEqual([]);
		expect(JSON.parse(read("package.json")).scripts.typecheck).toContain(
			"tsconfig.strict.json",
		);
	});
});
