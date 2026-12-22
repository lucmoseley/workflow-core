// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	BASELINE,
	buildBaseline,
	dir,
	run,
	startFrom,
	surfaceDirFixture,
	treeWith,
	write,
	writeBaseline,
	writeBaselineIn,
} from "./lib/check-instruction-surface-testkit.ts";

const baselinedTree = treeWith((at) => writeBaselineIn(at));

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
