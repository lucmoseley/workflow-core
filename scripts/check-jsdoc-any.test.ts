// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { inProcess, spawned } from "./lib/check-in-process-testkit.ts";
import { defineTemplate, identityRepoTemplate } from "./lib/git-fixture.ts";
import { copyRequireClosure } from "./lib/require-closure-testkit.ts";

const SCRIPT = path.resolve(__dirname, "check-jsdoc-any.mts");

let root: string;
let hooks: string;

const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: root, stdio: "pipe" });

const put = (rel: string, body: string) => {
	const at = path.join(root, rel);
	fs.mkdirSync(path.dirname(at), { recursive: true });
	fs.writeFileSync(at, body);
};

const commitAll = () => {
	git("add", "-A");
	git("commit", "-qm", "seed");
};

const buildOutcome = (r: ReturnType<typeof spawned>) => ({
	status: r.exit ?? -1,
	out: `${r.stdout}${r.stderr}`,
});

const runIn = async (args: string[]) =>
	buildOutcome(await inProcess(SCRIPT, args, root));

const gate = () => runIn(["--against", "HEAD"]);

const fn = (doc: string, name = "f") =>
	`/** ${doc} */\nfunction ${name}(a) {\n\treturn a;\n}\nmodule.exports = { ${name} };\n`;

const TSCONFIG = `{
	// Comments and a trailing comma, as tsc accepts.
	"include": ["scripts/**/*.js", ".claude/skills/*/scripts/*.js",],
}
`;

const repoTemplate = defineTemplate(identityRepoTemplate);

beforeEach(() => {
	vi.stubEnv("GITHUB_ACTIONS", "");
	root = repoTemplate.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "jsdoc-any-")),
	);
	hooks = fs.mkdtempSync(path.join(os.tmpdir(), "jsdoc-any-hooks-"));
	git("config", "core.hooksPath", hooks);
	put("tsconfig.json", TSCONFIG);
	put("scripts/seed.js", fn("@param {string} a"));
	commitAll();
});
afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
	fs.rmSync(hooks, { recursive: true, force: true });
});

describe("check-jsdoc-any --against", () => {
	it("refuses every spelling of a JSDoc any added to a clean file, naming file, line, annotation and remedy", async () => {
		const forms: [string, string, string][] = [
			["bare", "@param {any} a", "@param {any}"],
			["array", "@param {any[]} a", "@param {any[]}"],
			[
				"record",
				"@param {Record<string, any>} a",
				"@param {Record<string, any>}",
			],
			["promise", "@returns {Promise<any>}", "@returns {Promise<any>}"],
			["star", "@param {*} a", "@param {*}"],
			["type", "@type {any}", "@type {any}"],
			["returns", "@returns {any}", "@returns {any}"],
		];
		for (const [name, doc] of forms) put(`scripts/lib/${name}.js`, fn(doc));
		git("add", "-A");

		const r = await gate();

		expect(r.status).toBe(1);
		for (const [name, , annotation] of forms)
			expect(r.out).toContain(`scripts/lib/${name}.js:1 \`${annotation}\``);
		expect(r.out).toContain("Write `unknown` and narrow it before use");
	});

	it("passes an edit that adds none to a file already holding one", async () => {
		put("scripts/held.js", fn("@param {any} a"));
		commitAll();
		put("scripts/held.js", `${fn("@param {any} a")}// a later line\n`);
		git("add", "-A");

		expect((await gate()).status).toBe(0);
	});

	it("passes a held annotation moved to another line", async () => {
		put("scripts/held.js", fn("@param {any} a"));
		commitAll();
		put("scripts/held.js", `\n\n${fn("@param {any} a")}`);
		git("add", "-A");

		expect((await gate()).status).toBe(0);
	});

	it("refuses a reword that raises the file's count", async () => {
		put("scripts/held.js", fn("@param {Record<string, any>} a"));
		commitAll();
		put("scripts/held.js", fn("@param {Map<any, any>} a"));
		git("add", "-A");

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"scripts/held.js goes from 1 to 2 JSDoc `any`, adding scripts/held.js:1 `@param {Map<any, any>}` ×2.",
		);
		expect(r.out).toContain("Write `unknown` and narrow it before use");
	});

	it("refuses a rise from N to N+1, naming only the added site, paired with the clean-file refusal above (#6178)", async () => {
		const held = `${fn("@param {any} a", "f")}${fn("@returns {*}", "g")}`;
		put("scripts/held.js", held);
		commitAll();
		put("scripts/held.js", `${held}${fn("@param {any[]} a", "h")}`);
		git("add", "-A");

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"scripts/held.js goes from 2 to 3 JSDoc `any`, adding scripts/held.js:11 `@param {any[]}`.",
		);
		expect(r.out).not.toContain("scripts/held.js:1 `@param {any}`");
		expect(r.out).not.toContain("scripts/held.js:6 `@returns {*}`");
		expect(r.out).toContain("Write `unknown` and narrow it before use");
	});

	it.each([
		["below", (held: string, added: string) => `${held}${added}`, 6],
		["above", (held: string, added: string) => `${added}${held}`, 1],
	] as const)(
		"names a repeat of a held annotation added %s it, not the held one (#6178)",
		async (_where, order, line) => {
			put("scripts/held.js", fn("@param {any} a", "f"));
			commitAll();
			put(
				"scripts/held.js",
				order(fn("@param {any} a", "f"), fn("@param {any} a", "g")),
			);
			git("add", "-A");

			const r = await gate();

			expect(r.status).toBe(1);
			expect(r.out).toContain(
				`goes from 1 to 2 JSDoc \`any\`, adding scripts/held.js:${line} \`@param {any}\`.`,
			);
			expect(r.out).toContain("Write `unknown` and narrow it before use");
		},
	);

	it("names an inline cast added above a held one, not the held one (#6178)", async () => {
		const cast = (name: string) =>
			`function ${name}(x) {\n\treturn /** @type {any} */ (x);\n}\n`;
		put("scripts/held.js", cast("f"));
		commitAll();
		put("scripts/held.js", `${cast("g")}${cast("f")}`);
		git("add", "-A");

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"goes from 1 to 2 JSDoc `any`, adding scripts/held.js:2 `@type {any}`.",
		);
		expect(r.out).not.toContain("scripts/held.js:5 `@type {any}`");
	});

	it("passes a merge whose every site one parent already holds (#6178)", async () => {
		const x = fn("@param {any} a", "x");
		const y = fn("@returns {*}", "y");
		const z = fn("@param {any[]} a", "z");
		put("scripts/held.js", y);
		commitAll();
		git("checkout", "-qb", "topic");
		put("scripts/held.js", `${x}${y}`);
		commitAll();
		git("checkout", "-q", "main");
		put("scripts/held.js", `${y}${z}`);
		commitAll();
		git("checkout", "-q", "topic");
		git("merge", "-q", "--no-commit", "main");
		put("scripts/held.js", `${x}${y}${z}`);
		git("add", "-A");

		expect((await gate()).status).toBe(0);
	});

	it("names only the site neither parent of a merge holds (#6178)", async () => {
		const f = fn("@param {any} a", "f");
		const g = fn("@returns {*}", "g");
		const h = fn("@param {any[]} a", "h");
		put("scripts/held.js", f);
		commitAll();
		git("checkout", "-qb", "topic");
		put("scripts/held.js", `${f}${h}`);
		commitAll();
		git("checkout", "-q", "main");
		put("scripts/held.js", `${g}${f}`);
		commitAll();
		git("checkout", "-q", "topic");
		git("merge", "-q", "--no-commit", "main");
		put("scripts/held.js", `${g}${f}${h}${fn("@type {any}", "k")}`);
		git("add", "-A");

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"goes from 2 to 4 JSDoc `any`, adding scripts/held.js:16 `@type {any}`.",
		);
		expect(r.out).not.toContain("scripts/held.js:1 `@returns {*}`");
		expect(r.out).not.toContain("scripts/held.js:11 `@param {any[]}`");
	});

	it("passes a .mts file and a test file, which it does not judge", async () => {
		put(
			"scripts/lib/typed.mts",
			"/** @param {any} a */\nexport const f = (a: unknown) => a;\n",
		);
		put("scripts/held.test.js", fn("@param {any} a"));
		git("add", "-A");

		expect((await gate()).status).toBe(0);
	});
});

describe("check-jsdoc-any --against <main's merge-base> --head HEAD, as CI runs it (#6265)", () => {
	const ci = () => {
		const base = String(git("merge-base", "HEAD", "main")).trim();
		return runIn(["--against", base, "--head", "HEAD"]);
	};
	const batch = (body: string) => {
		git("checkout", "-qb", "topic");
		put("scripts/held.js", body);
		commitAll();
		git("checkout", "-qb", "batch", "main");
		git("merge", "-q", "--no-ff", "-m", "batch", "topic");
	};

	beforeEach(() => {
		put("scripts/held.js", fn("@param {any} a"));
		commitAll();
	});

	it("refuses a batch merge whose member adds one, though the merged-in parent carries it", async () => {
		batch(`${fn("@param {any} a")}${fn("@returns {*}", "g")}`);

		const r = await ci();

		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"goes from 1 to 2 JSDoc `any`, adding scripts/held.js:6 `@returns {*}`.",
		);
		expect(r.out).toContain("Write `unknown` and narrow it before use");
	});

	it("passes a batch merge whose member adds none to a file already holding one", async () => {
		batch(`${fn("@param {any} a")}// a later line\n`);

		const r = await ci();

		expect(r.status).toBe(0);
		expect(r.out).toContain("so HEAD did not cause one");
	});

	it("skips on main itself, where the merge-base is HEAD", async () => {
		const r = await ci();

		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"no .js file the root tsconfig includes is touched",
		);
	});
});

describe("its scope, the root tsconfig's include (#6267)", () => {
	it("counts a .js the include covers wherever it lives, and none it leaves out", async () => {
		put("tsconfig.json", '{ "include": ["src"], "exclude": ["src/vendor"] }\n');
		put("src/a.js", fn("@param {any} a"));
		put("src/vendor/b.js", fn("@param {any} a"));
		put("scripts/c.js", fn("@param {any} a"));
		git("add", "-A");

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain("src/a.js:1");
		expect(r.out).toContain("Write `unknown` and narrow it before use");
		expect(r.out).not.toContain("src/vendor/b.js");
		expect(r.out).not.toContain("scripts/c.js");
	});

	it("reads the staged tsconfig, not the working copy", async () => {
		put("tsconfig.json", '{ "include": ["src"] }\n');
		put("src/a.js", fn("@param {any} a"));
		git("add", "-A");
		put("tsconfig.json", TSCONFIG);

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain("src/a.js:1");
	});

	it("counts a tsconfig absent from the index as absent, not the working copy's", async () => {
		git("rm", "-q", "--cached", "tsconfig.json");
		put("scripts/one.js", fn("@param {any} a"));
		git("add", "scripts/one.js");

		const r = await gate();

		expect(r.status).toBe(0);
		expect(r.out).toContain(
			`did not run: there is no tsconfig.json at ${root}`,
		);
	});

	it("is BROKEN where --head names no revision", async () => {
		const r = await runIn(["--against", "HEAD", "--head", "no-such-rev"]);

		expect(r.status).toBe(2);
		expect(r.out).toContain(
			"--head no-such-rev names no revision git can read: pass a commit, branch or tag that resolves",
		);
	});

	it("reads an extends package under node_modules from disk", async () => {
		put(
			"node_modules/@fixture/base/tsconfig.json",
			'{ "compilerOptions": { "checkJs": true } }\n',
		);
		put(
			"tsconfig.json",
			'{ "extends": "@fixture/base", "include": ["scripts/**/*.js"] }\n',
		);
		put("scripts/lib/added.js", fn("@param {any} a"));
		git("add", "tsconfig.json", "scripts/lib/added.js");

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain("scripts/lib/added.js:1");
	});

	it("reads an extends target outside the work tree from disk", async () => {
		const outside = fs.mkdtempSync(path.join(os.tmpdir(), "jsdoc-any-base-"));
		try {
			fs.writeFileSync(
				path.join(outside, "base.json"),
				'{ "compilerOptions": { "checkJs": true } }\n',
			);
			put(
				"tsconfig.json",
				`{ "extends": ${JSON.stringify(path.join(outside, "base.json"))}, "include": ["scripts/**/*.js"] }\n`,
			);
			put("scripts/lib/added.js", fn("@param {any} a"));
			git("add", "-A");

			const r = await gate();

			expect(r.status).toBe(1);
			expect(r.out).toContain("scripts/lib/added.js:1");
		} finally {
			fs.rmSync(outside, { recursive: true, force: true });
		}
	});

	it("lists tracked files only, under --root too", async () => {
		put("scripts/tracked.js", fn("@param {any} a"));
		commitAll();
		put("scripts/untracked.js", fn("@param {any} a"));

		for (const args of [["--list"], ["--list", "--root", root]]) {
			const r = await runIn(args);
			expect(r.out).toContain("scripts/tracked.js:1");
			expect(r.out).not.toContain("scripts/untracked.js");
			expect(r.out).toContain("1 JSDoc `any` in 2 in-scope .js file(s).");
		}
	});

	it("says it did not run and why, at WARN, where the root has no tsconfig.json", async () => {
		git("rm", "-q", "tsconfig.json");
		put("scripts/one.js", fn("@param {any} a"));
		git("add", "-A");

		for (const args of [["--against", "HEAD"], ["--list"]]) {
			const r = await runIn(args);
			expect(r.status).toBe(0);
			expect(r.out).toContain(
				`did not run: there is no tsconfig.json at ${root}`,
			);
			expect(r.out).toContain("WARN:");
		}
	});
});

describe("typescript's load (#6254)", () => {
	const typescriptLoaded = (probeDir: string) => {
		const probe = path.join(probeDir, "probe.cjs");
		const out = path.join(probeDir, "loaded");
		fs.writeFileSync(
			probe,
			`process.on("exit", () => require("node:fs").appendFileSync(${JSON.stringify(out)}, Object.keys(require("node:module")._cache).some((k) => /[\\\\/]typescript[\\\\/]lib[\\\\/]typescript\\.js$/.test(k)) ? "loaded\\n" : "unloaded\\n"));\n`,
		);
		vi.stubEnv("NODE_OPTIONS", `--require ${probe}`);
		const r = buildOutcome(spawned(SCRIPT, ["--against", "HEAD"], root));
		const lines = fs.readFileSync(out, "utf8");
		fs.rmSync(out);
		return { ...r, loaded: lines.split("\n").includes("loaded") };
	};

	it("is skipped when no touched JSDoc holds any or *, and made when one does", () => {
		put(
			"scripts/plain.js",
			`${fn("@param {string} a")}/**\n * Many lines.\n * @returns {number}\n */\nfunction g() {\n\treturn 1;\n}\n// {any}\n/* @type {any} */\nconst any = g();\n`,
		);
		git("add", "-A");
		const plain = typescriptLoaded(hooks);
		expect(plain.status, plain.out).toBe(0);
		expect(plain.loaded).toBe(false);

		put("scripts/plain.js", fn("@param {any} a"));
		git("add", "-A");
		const held = typescriptLoaded(hooks);
		expect(held.status).toBe(1);
		expect(held.loaded).toBe(true);
	});

	it("refuses a JSDoc any behind a `/**` that opens no comment, one spelt with an escape, and a * after a line-ending {", async () => {
		put(
			"scripts/glob.js",
			'const g = "src/**";\nconst y = a */** @type {any} */ (b);\nmodule.exports = { g, y };\n',
		);
		put("scripts/escaped.js", fn("@param {\\u0061ny} a"));
		put("scripts/margin.js", fn("@param {\n *   string\n * } a"));
		put("scripts/nbsp.js", fn("@param {\u00a0\n *   string\n * } a"));
		git("add", "-A");

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain("scripts/glob.js:2");
		expect(r.out).toContain("scripts/escaped.js:1");
		expect(r.out).toContain("scripts/margin.js:2");
		expect(r.out).toContain("scripts/nbsp.js:2");
	});
});

describe("check-jsdoc-any --against HEAD on a repo's first commit", () => {
	beforeEach(() => {
		git("update-ref", "-d", "HEAD");
	});

	it("passes a first commit whose .js holds no JSDoc any", async () => {
		const r = await gate();
		expect(r.out).not.toMatch(/^BROKEN:/m);
		expect(r.status).toBe(0);
	});

	it("refuses a first commit whose .js holds one", async () => {
		put("scripts/b.js", fn("@param {any} a"));
		git("add", "-A");
		const r = await gate();
		expect(r.out).toContain("scripts/b.js:1");
		expect(r.status).toBe(1);
	});
});

describe("check-jsdoc-any --list", () => {
	it("prints every finding and a total, and fails on them", async () => {
		put("scripts/one.js", fn("@param {any} a"));
		commitAll();

		const r = await runIn(["--list"]);

		expect(r.status).toBe(1);
		expect(r.out).toContain("scripts/one.js:1 `@param {any}`");
		expect(r.out).toContain("1 JSDoc `any` in 2 in-scope .js file(s).");
	});

	it("reports them at WARN and exits 0 under --warn", async () => {
		put("scripts/one.js", fn("@param {any} a"));
		put("scripts/two.js", fn("@param {any} a\n * @returns {*}"));
		commitAll();

		const r = await runIn(["--list", "--warn"]);

		expect(r.status).toBe(0);
		expect(r.out).toContain("scripts/one.js:1 `@param {any}`");
		expect(r.out).toContain("scripts/two.js:2 `@returns {*}`");
		expect(r.out).toContain("3 JSDoc `any` in 3 in-scope .js file(s).");
		expect(r.out).toContain("WARN:");
	});
});

describe("the shipped copy, in an adopter with no typescript", () => {
	let cache: string;
	beforeAll(() => {
		cache = fs.mkdtempSync(path.join(os.tmpdir(), "jsdoc-any-plugin-"));
		copyRequireClosure(cache, path.resolve(__dirname, ".."), [
			"scripts/check-jsdoc-any.mts",
		]);
	});
	afterAll(() => fs.rmSync(cache, { recursive: true, force: true }));

	it("says once that it did not run and why, at WARN, and exits 0", async () => {
		put("scripts/one.js", fn("@param {any} a"));
		git("add", "-A");

		const r = buildOutcome(
			spawned(
				path.join(cache, "scripts", "check-jsdoc-any.mts"),
				["--against", "HEAD"],
				root,
			),
		);

		expect(r.status).toBe(0);
		expect(
			r.out.split(`did not run: typescript is not installed in ${root}`),
		).toHaveLength(2);
		expect(r.out).toContain("WARN: 1 run(s) skipped");
	});
});
