// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	anchorLibCoreIn,
	anchorMtsLibCoreIn,
	BASELINE,
	buildBaseline,
	dir,
	MTS_LIB,
	run,
	runIn,
	startFrom,
	surfaceDirFixture,
	TAKES_LABEL,
	treeWith,
	write,
} from "./lib/check-instruction-surface-testkit.ts";
import { writeIn } from "./lib/repo-tree-testkit.ts";

const libCoreTree = treeWith(anchorLibCoreIn);
const mtsLibCoreTree = treeWith(anchorMtsLibCoreIn);

surfaceDirFixture();

describe("the behavioural verdicts", () => {
	describe("a guard wrapper's digest folds the core and host ports it composes (#3129)", () => {
		const wrapper = "scripts/guard-three.js";
		const anchorWrapper = () => {
			write(
				wrapper,
				'const { run } = require("./lib/guard-entry.js");\nconst { decide } = require("./lib/three.js");\nconst { buildHostPorts } = require("./lib/three-host.js");\nconst { aside } = require("./lib/aside.js");\nrun({ decide });\n',
			);
			write("scripts/lib/guard-entry.js", "module.exports = { run() {} };\n");
			write(
				"scripts/lib/three.js",
				'module.exports = { decide: () => ({ injectRules: ["two"] }) };\n',
			);
			write(
				"scripts/lib/three-host.js",
				'module.exports = { buildHostPorts: () => readRuleText("other") };\n',
			);
			write("scripts/lib/aside.js", "module.exports = { aside: 1 };\n");
			write("docs/agents/rules/two.txt", "Rule two.\n");
			write("docs/agents/rules/other.txt", "Another rule.\n");
			write(
				BASELINE,
				JSON.stringify(
					buildBaseline({
						guards: {
							...buildBaseline().guards,
							[wrapper]: {
								digest: "",
								verdict: "at need",
								selfSufficient: "yes",
							},
						},
					}),
					null,
					"\t",
				),
			);
			run("--rebaseline", "--no-claim");
		};
		const expectExpired = () => {
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/guard-three\.js/);
			expect(r.out).toContain("--rebaseline --only <key>");
		};

		it.each([
			["a reworded fragment its core injects", "docs/agents/rules/two.txt"],
			[
				"a reworded fragment its host ports read",
				"docs/agents/rules/other.txt",
			],
		])("expires the wrapper on %s", (_, file) => {
			anchorWrapper();
			write(file, "Reworded.\n");
			expectExpired();
		});

		it.each([
			[
				"its core",
				"scripts/lib/three.js",
				'module.exports = { decide: () => ({ injectRules: ["two"], deny: "x" }) };\n',
			],
			[
				"its host ports",
				"scripts/lib/three-host.js",
				"module.exports = { buildHostPorts: () => 1 };\n",
			],
		])("expires the wrapper on a code edit to %s", (_, file, body) => {
			anchorWrapper();
			write(file, body);
			expectExpired();
		});

		it("expires nothing on a comment-only edit to its core", () => {
			anchorWrapper();
			write(
				"scripts/lib/three.js",
				'// why\nmodule.exports = { decide: () => ({ injectRules: ["two"] }) };\n',
			);
			expect(run().out).not.toMatch(/GUARD-CHANGED/);
		});

		it.each([
			[
				"guard-entry.js, the kit every wrapper runs",
				"scripts/lib/guard-entry.js",
			],
			["a lib it requires for anything else", "scripts/lib/aside.js"],
		])("expires nothing on an edit to %s", (_, file) => {
			anchorWrapper();
			write(file, "module.exports = { changed: true };\n");
			expect(run().out).not.toMatch(/GUARD-CHANGED/);
		});

		it("is BROKEN where its core hands injectRules no literal id array, naming the core", () => {
			anchorWrapper();
			write(
				"scripts/lib/three.js",
				"const ids = ['two'];\nmodule.exports = { decide: () => ({ injectRules: ids }) };\n",
			);
			const r = run();
			expect(r.status).toBe(2);
			expect(r.out).toContain("scripts/lib/three.js: `");
			expect(r.out).toContain("list the ids as quoted literals");
		});

		it("expires the wrapper when its core is deleted", () => {
			anchorWrapper();
			fs.rmSync(path.join(dir, "scripts/lib/three.js"));
			expectExpired();
		});
	});

	describe("a dispatched core's digest folds its manifest host, and the rule files deeper libs name (#3167)", () => {
		const core = "scripts/lib/four.js";
		const dispatchedTree = treeWith((at) => {
			const writeTemplate = (p: string, body: string) => writeIn(at, p, body);
			writeTemplate(core, "module.exports = { decide: () => null };\n");
			writeTemplate(
				"scripts/lib/four-host.js",
				'const { refusal } = require("./deeper");\nconst ARBITER = path.join(__dirname, "..", "arbiter.js");\nconst DATA = path.join(__dirname, "four-data.json");\nmodule.exports = { buildHostPorts: () => ({ refusal, arbiter: () => spawnSync(process.execPath, [ARBITER]), data: () => readFileSync(DATA) }) };\n',
			);
			writeTemplate(
				"scripts/arbiter.js",
				'console.log("held by another session");\n',
			);
			writeTemplate("scripts/lib/four-data.json", '{ "n": 1 }\n');
			writeTemplate(
				"scripts/lib/deeper.js",
				'const { parse } = require("./shared.js");\nrequire("./noted-inject.js");\nrequire("./noted-fallback.js");\nrequire("./noted-text.js");\nmodule.exports = { refusal: () => readRuleTextOr("deep", parse("x")) };\n',
			);
			writeTemplate(
				"scripts/lib/noted-inject.js",
				'module.exports = {\n\tdecide: () => ({ injectRules: ["noted-a", // why\n\t\t"noted-b"] }),\n};\n',
			);
			writeTemplate(
				"scripts/lib/noted-fallback.js",
				'module.exports = {\n\tfallback: (ctx) => ruleOrFallback(ctx, /* why */ "noted-c"),\n};\n',
			);
			writeTemplate(
				"scripts/lib/noted-text.js",
				'module.exports = { text: () => readRuleText(/* why */ "noted-d") };\n',
			);
			writeTemplate(
				"scripts/lib/shared.js",
				"const ids = ['other'];\nmodule.exports = { parse: (s) => s, injectRules: ids };\n",
			);
			writeTemplate(
				"scripts/lib/guard-cores.json",
				JSON.stringify({
					PreToolUse: [
						{
							name: "four",
							core: "four.js",
							tools: "Bash",
							failure: "open",
							host: "four-host.js",
						},
					],
				}),
			);
			writeTemplate("docs/agents/rules/deep.txt", "Deep.\n");
			for (const id of ["noted-a", "noted-b", "noted-c", "noted-d"])
				writeTemplate(`docs/agents/rules/${id}.txt`, `Rule ${id}.\n`);
			writeTemplate("docs/agents/rules/other.txt", "Another rule.\n");
			writeTemplate(
				BASELINE,
				JSON.stringify(
					buildBaseline({
						guards: {
							...buildBaseline().guards,
							[core]: {
								digest: "",
								verdict: "at need",
								selfSufficient: "yes",
							},
						},
					}),
					null,
					"\t",
				),
			);
			runIn(at, "--rebaseline", "--no-claim");
		});
		const anchorCore = () => startFrom(dispatchedTree);
		const expectExpired = () => {
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/lib\/four\.js/);
		};
		const expectNone = () => {
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).not.toMatch(/GUARD-CHANGED|BROKEN/);
		};

		it("expires the core on a code edit to its host", () => {
			anchorCore();
			write(
				"scripts/lib/four-host.js",
				"module.exports = { buildHostPorts: () => ({}) };\n",
			);
			expectExpired();
		});

		it("expires the core on a code edit to a script its host spawns (#6488)", () => {
			anchorCore();
			write(
				"scripts/arbiter.js",
				'console.log("held by another session, now");\n',
			);
			expectExpired();
		});

		it("expires nothing on a comment-only edit to that script (#6488)", () => {
			anchorCore();
			write(
				"scripts/arbiter.js",
				'// why\nconsole.log("held by another session");\n',
			);
			expectNone();
		});

		it("expires nothing on an edit to a data file its host reads (#6488)", () => {
			anchorCore();
			write("scripts/lib/four-data.json", '{ "n": 2 }\n');
			expectNone();
		});

		it("expires the core on a reworded fragment a lib its host requires names", () => {
			anchorCore();
			write("docs/agents/rules/deep.txt", "Deep, reworded.\n");
			expectExpired();
		});

		it.each(["noted-a", "noted-b", "noted-c", "noted-d"])(
			"expires the core on a reworded %s, which a deeper lib names past a comment inside its emission (#3481)",
			(id) => {
				anchorCore();
				write(`docs/agents/rules/${id}.txt`, `Rule ${id}, reworded.\n`);
				expectExpired();
			},
		);

		it("expires nothing on a code edit to a deeper lib", () => {
			anchorCore();
			write(
				"scripts/lib/shared.js",
				"const ids = ['other'];\nmodule.exports = { parse: (s) => s.trim(), injectRules: ids };\n",
			);
			expectNone();
		});

		it("expires nothing on a rule a deeper lib hands injectRules by no literal", () => {
			anchorCore();
			write("docs/agents/rules/other.txt", "Another rule, reworded.\n");
			expectNone();
		});
	});

	describe("a core in lib/ folds the libs beside it it requires, kit libs aside (#4667)", () => {
		it("expires the core on a code edit to scripts/lib/takes-label.js", () => {
			startFrom(libCoreTree);
			write(
				TAKES_LABEL,
				'module.exports = { TRIED_WAY: "List the ways you tried." };\n',
			);
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toMatch(
				/GUARD-CHANGED\s+scripts\/lib\/issue-create-label\.js/,
			);
		});

		it("expires nothing on a comment-only edit to it", () => {
			startFrom(libCoreTree);
			write(
				TAKES_LABEL,
				'// why\nmodule.exports = { TRIED_WAY: "List what you tried." };\n',
			);
			expect(run().out).not.toMatch(/GUARD-CHANGED/);
		});

		it("expires nothing on a code edit to a kit lib it requires", () => {
			startFrom(libCoreTree);
			write(
				"scripts/lib/shell-parse.js",
				"module.exports = { parseCommand: (c) => c.trim() };\n",
			);
			expect(run().out).not.toMatch(/GUARD-CHANGED/);
		});
	});

	describe("a core folds a .mts lib beside it, and the rule files its imports reach (#6264)", () => {
		it("expires the core on a code edit to the .mts lib", () => {
			startFrom(mtsLibCoreTree);
			write(
				MTS_LIB,
				'import { noted } from "./mts-deep.js";\nexport const trim = (s: string): string => noted(s.trimEnd());\n',
			);
			expect(run().out).toMatch(
				/GUARD-CHANGED\s+scripts\/lib\/issue-create-label\.js/,
			);
		});

		it("expires nothing on a comment or type-only edit to it", () => {
			startFrom(mtsLibCoreTree);
			write(
				MTS_LIB,
				'// why\nimport { noted } from "./mts-deep.js";\nexport const trim = (s: String): unknown => noted(s.trim());\n',
			);
			expect(run().out).not.toMatch(/GUARD-CHANGED|BROKEN/);
		});

		it("expires the core on a reworded rule a lib the .mts lib imports names", () => {
			startFrom(mtsLibCoreTree);
			write("docs/agents/rules/mts-deep.txt", "Deep, reworded.\n");
			expect(run().out).toMatch(
				/GUARD-CHANGED\s+scripts\/lib\/issue-create-label\.js/,
			);
		});
	});
});
