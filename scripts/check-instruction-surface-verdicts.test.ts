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
	writeBaseline,
	writeBaselineIn,
} from "./lib/check-instruction-surface-testkit.ts";
import { writeIn } from "./lib/repo-tree-testkit.ts";

const baselinedTree = treeWith((at) => writeBaselineIn(at));
const libCoreTree = treeWith(anchorLibCoreIn);
const mtsLibCoreTree = treeWith(anchorMtsLibCoreIn);

surfaceDirFixture();

describe("the behavioural verdicts", () => {
	it("warns when a guard's content has moved, naming its verdict", () => {
		startFrom(baselinedTree);
		write("scripts/guard-two.sh", "#!/bin/sh\necho rule two, reworded\n");
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/GUARD-CHANGED/);
		expect(r.out).toMatch(/guard-two\.sh/);
		expect(r.out).toMatch(/too late/);
	});

	it("prints the sufficiency half too, not the timing half alone", () => {
		startFrom(baselinedTree);
		write("scripts/guard-one.sh", "#!/bin/sh\necho reworded\n");
		expect(run().out).toMatch(/self-sufficient "yes"/);
	});

	const withGuardOne = (anchor: Record<string, string>) =>
		write(
			BASELINE,
			JSON.stringify(
				buildBaseline({
					guards: { "scripts/guard-one.sh": { digest: "0", ...anchor } },
				}),
				null,
				"\t",
			),
		);

	it("says so where an anchor records no sufficiency verdict", () => {
		withGuardOne({ verdict: "at need" });
		expect(run().out).toMatch(/self-sufficient "unrecorded"/);
	});

	describe("a verdict's size (#6878)", () => {
		const withVerdict = (verdict: string, selfSufficient = "yes") =>
			withGuardOne({ verdict, selfSufficient });

		it("prints a bounded excerpt of a long verdict, not the whole", () => {
			withVerdict(`at need — ${"word ".repeat(1000)}TAIL`);
			const r = run();
			expect(r.status).toBe(0);
			const line = r.out
				.split("\n")
				.find((l) => l.includes("GUARD-CHANGED  scripts/guard-one.sh"));
			expect(line).toMatch(/timing "at need — word/);
			expect(line).toMatch(/more characters in the anchors file/);
			expect(line).not.toMatch(/TAIL/);
			expect(line?.length).toBeLessThan(600);
		});

		it("reports a verdict over the cap as VERDICT-LONG", () => {
			withVerdict("x".repeat(8001));
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toMatch(
				/VERDICT-LONG\s+scripts\/guard-one\.sh's verdict is 8001 characters, over the 8000 cap\. Rewrite it as the anchors file's \$comment "7" says\./,
			);
		});

		it("reports a sufficiency half over the cap too", () => {
			withVerdict("at need", "y".repeat(8001));
			expect(run().out).toMatch(
				/VERDICT-LONG\s+scripts\/guard-one\.sh's selfSufficient is 8001 characters/,
			);
		});

		it("lets a verdict at the cap pass", () => {
			withVerdict("x".repeat(8000));
			expect(run().out).not.toMatch(/VERDICT-LONG/);
		});

		it.each([
			["verdict", "x".repeat(8001), "yes"],
			["selfSufficient", "at need", "y".repeat(8001)],
		])(
			"refuses to re-anchor a named row whose %s is over the cap, writing nothing (#8297)",
			(half, verdict, selfSufficient) => {
				withVerdict(verdict, selfSufficient);
				const before = fs.readFileSync(path.join(dir, BASELINE), "utf8");
				const r = run(
					"--rebaseline",
					"--no-claim",
					"--only",
					"scripts/guard-one.sh",
				);
				expect(r.status).toBe(2);
				expect(r.out).toContain(
					`scripts/guard-one.sh's ${half} is 8001 characters, over the 8000 cap. Rewrite it as the anchors file's $comment "7" says. Then re-anchor.`,
				);
				expect(fs.readFileSync(path.join(dir, BASELINE), "utf8")).toBe(before);
			},
		);

		it("re-anchors a named row beside an unnamed one over the cap (#8297) (pair: refuses to re-anchor a named row)", () => {
			withVerdict("x".repeat(8001));
			const r = run("--rebaseline", "--no-claim", "--only", "CLAUDE.md");
			expect(r.status).toBe(0);
		});

		it("drops a named row over the cap whose guard is gone (#8297) (pair: refuses to re-anchor a named row)", () => {
			withVerdict("x".repeat(8001));
			fs.rmSync(path.join(dir, "scripts/guard-one.sh"));
			const r = run(
				"--rebaseline",
				"--no-claim",
				"--only",
				"scripts/guard-one.sh",
			);
			expect(r.status).toBe(0);
			expect(r.out).toContain("1 named row(s) dropped");
		});
	});

	it("stays quiet when no guard has moved", () => {
		startFrom(baselinedTree);
		expect(run().out).not.toMatch(/GUARD-CHANGED/);
	});

	describe("a guard's digest hashes its code, not its comments (#1876)", () => {
		const jsGuard = "scripts/guard-three.js";
		const anchorJs = (body: string) => {
			write(jsGuard, body);
			write(
				BASELINE,
				JSON.stringify(
					buildBaseline({
						guards: {
							[jsGuard]: {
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

		it("stays quiet on a comments-and-blank-lines edit to a shell guard", () => {
			startFrom(baselinedTree);
			write(
				"scripts/guard-two.sh",
				"#!/bin/sh\n# why it says so\n\necho rule two   # trailing note\n",
			);
			expect(run().out).not.toMatch(/GUARD-CHANGED/);
		});

		it("still expires a shell guard whose heredoc text changed, though its lines start with #", () => {
			write("scripts/guard-two.sh", "#!/bin/sh\ncat <<EOF\n# rule two\nEOF\n");
			writeBaseline();
			write("scripts/guard-two.sh", "#!/bin/sh\ncat <<EOF\n# rule 2\nEOF\n");
			expect(run().out).toMatch(/GUARD-CHANGED\s+scripts\/guard-two\.sh/);
		});

		it("stays quiet on a comments-only edit to a JavaScript guard", () => {
			anchorJs('/* header */\nconsole.log("rule three");\n');
			write(
				jsGuard,
				'/* header, cut */\n\n// a new note\nconsole.log("rule three"); // why\n',
			);
			expect(run().out).not.toMatch(/GUARD-CHANGED/);
		});

		it("still expires a JavaScript guard whose printed string changed, even inside a comment-like literal", () => {
			anchorJs('console.log("see // rule three");\n');
			write(jsGuard, 'console.log("see // rule 3");\n');
			expect(run().out).toMatch(/GUARD-CHANGED\s+scripts\/guard-three\.js/);
		});
	});

	describe("a shell guard's digest hashes the rule files it prints from (#1914)", () => {
		const anchorGuardPrintingRuleTwo = () => {
			write("scripts/guard-two.sh", '#!/bin/sh\necho "$(rule_text two)"\n');
			write("docs/agents/rules/two.txt", "Rule two.\n");
			write("docs/agents/rules/other.txt", "Another rule.\n");
			writeBaseline();
		};

		it("expires the guard whose rule file was reworded, its code untouched", () => {
			anchorGuardPrintingRuleTwo();
			write("docs/agents/rules/two.txt", "Rule two, reworded.\n");
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/guard-two\.sh/);
			expect(r.out).toContain("--rebaseline --only <key>");
			expect(r.out).not.toMatch(/guard-one\.sh/);
		});

		it("expires nothing on an edit to a rule file no measured guard prints", () => {
			anchorGuardPrintingRuleTwo();
			write("docs/agents/rules/other.txt", "Another rule, reworded.\n");
			expect(run().out).not.toMatch(/GUARD-CHANGED/);
		});

		it("expires nothing on a rule id named only in a comment", () => {
			write(
				"scripts/guard-two.sh",
				"#!/bin/sh\n# see rule_text other\necho rule two\n",
			);
			writeBaseline();
			write("docs/agents/rules/other.txt", "Another rule, reworded.\n");
			expect(run().out).not.toMatch(/GUARD-CHANGED/);
		});
	});

	describe("a Node core's digest hashes the rule files it injects (#3011)", () => {
		const core = "scripts/lib/core-two.js";
		const withCore = (digest: string) =>
			write(
				BASELINE,
				JSON.stringify(
					buildBaseline({
						guards: {
							...buildBaseline().guards,
							[core]: { digest, verdict: "at need", selfSufficient: "yes" },
						},
					}),
					null,
					"\t",
				),
			);
		const anchorCore = (body: string) => {
			write(core, body);
			write("docs/agents/rules/two.txt", "Rule two.\n");
			write("docs/agents/rules/other.txt", "Another rule.\n");
			withCore("");
			run("--rebaseline", "--no-claim");
		};

		it("expires the core whose injected rule file was reworded, its code untouched", () => {
			anchorCore(
				'module.exports = { decide: () => ({\n\tinjectRules: [\n\t\t"one",\n\t\t"two",\n\t],\n}) };\n',
			);
			write("docs/agents/rules/two.txt", "Rule two, reworded.\n");
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/lib\/core-two\.js/);
			expect(r.out).toContain("--rebaseline --only <key>");
		});

		it("reads a direct readRuleText call's id too", () => {
			anchorCore('console.log(readRuleText("two"));\n');
			write("docs/agents/rules/two.txt", "Rule two, reworded.\n");
			expect(run().out).toMatch(/GUARD-CHANGED\s+scripts\/lib\/core-two\.js/);
		});

		it("expires both real readRuleParagraph guards on a reworded founder-handover.txt (#4033)", () => {
			const guards = [
				"scripts/guard-automode-refusal.js",
				"scripts/guard-paste-self-match.js",
			];
			for (const rel of guards)
				write(rel, fs.readFileSync(path.join(__dirname, "..", rel), "utf8"));
			write("docs/agents/rules/founder-handover.txt", "Hand over.\n");
			write(
				BASELINE,
				JSON.stringify(
					buildBaseline({
						guards: Object.fromEntries(
							guards.map((rel) => [
								rel,
								{ digest: "", verdict: "at need", selfSufficient: "yes" },
							]),
						),
					}),
					null,
					"\t",
				),
			);
			run("--rebaseline", "--no-claim");
			write("docs/agents/rules/founder-handover.txt", "Hand over, reworded.\n");
			const out = run().out;
			for (const rel of guards)
				expect(out).toMatch(new RegExp(`GUARD-CHANGED\\s+${rel}`));
		});

		it("expires nothing on an edit to a rule file the core does not inject", () => {
			anchorCore(
				'// injectRules: ["other"]\nmodule.exports = () => ({ injectRules: ["two"] });\n',
			);
			write("docs/agents/rules/other.txt", "Another rule, reworded.\n");
			expect(run().out).not.toMatch(/GUARD-CHANGED/);
		});

		it("passes an empty literal and a `.injectRules` read", () => {
			anchorCore(
				"const d = { injectRules: [], prelude: 'x' };\nconsole.log(d.injectRules.length);\n",
			);
			expect(run().out).not.toMatch(/BROKEN|GUARD-CHANGED/);
		});

		it.each([
			[
				"a variable",
				"const ids = ['two'];\nmodule.exports = () => ({ injectRules: ids });\n",
			],
			["a spread", "module.exports = (x) => ({ injectRules: [...x] });\n"],
			[
				"a shorthand key",
				"module.exports = (injectRules) => ({ injectRules });\n",
			],
		])(
			"is BROKEN on injectRules handed %s, naming the core, never hashing without its ids",
			(_, body) => {
				write(core, body);
				withCore("x");
				const r = run();
				expect(r.status).toBe(2);
				expect(r.out).toMatch(/BROKEN/);
				expect(r.out).toContain(`${core}: \``);
				expect(r.out).toContain("list the ids as quoted literals");
			},
		);
	});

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

	it("warns GUARD-GONE when a guard the census measured has gone, naming it", () => {
		startFrom(baselinedTree);
		fs.rmSync(path.join(dir, "scripts/guard-one.sh"));
		const r = run();
		expect(r.out).toMatch(/GUARD-GONE/);
		expect(r.out).toMatch(/guard-one\.sh/);
	});

	it("warns GUARD-GONE for a gone JavaScript guard without reading a malformed guard-cores manifest", () => {
		writeBaseline({
			guards: {
				...buildBaseline().guards,
				"scripts/guard-gone.js": {
					digest: "",
					verdict: "at need",
					selfSufficient: "yes",
				},
			},
		});
		write("scripts/lib/guard-cores.json", "{ not json");
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/GUARD-GONE\s+scripts\/guard-gone\.js/);
	});
});
