// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	buildBaseline,
	commitIn,
	dir,
	git,
	gitRepoFixture,
	LIB_CORE,
	MTS_LIB,
	run,
	startFrom,
	surfaceDirFixture,
	TAKES_LABEL,
	write,
	writeBaseline,
} from "./lib/check-instruction-surface-testkit.ts";

surfaceDirFixture();

describe("reading git rather than the working tree", () => {
	const {
		baselinedRepo,
		anchoredRepo,
		libCoreRepo,
		anchoredLibCoreRepo,
		anchoredMtsLibCoreRepo,
	} = gitRepoFixture();

	describe("--touched-by, the post-commit notice (#1810)", () => {
		const commit = (msg: string) => commitIn(dir, msg);

		it("names a measured guard the commit changed, and the row to re-anchor", () => {
			startFrom(anchoredRepo);
			write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
			commit("reword");
			const r = run("--touched-by", "HEAD");
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/guard-two\.sh/);
			expect(r.out).toMatch(/too late/);
			expect(r.out).toContain("--rebaseline --only scripts/guard-two.sh");
			expect(r.out).toContain("one aimed at what you changed");
			expect(r.out).not.toMatch(/guard-one\.sh/);
		});

		it("names a measured guard a merge brought in from its second parent (#6345)", () => {
			startFrom(anchoredRepo);
			git("checkout", "-qb", "side");
			write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
			commit("reword");
			git("checkout", "-q", "-");
			write("docs/note.md", "unrelated\n");
			commit("unrelated");
			git("merge", "--no-ff", "-q", "-m", "merge side", "side");
			const r = run("--touched-by", "HEAD");
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/guard-two\.sh/);
			expect(r.out).toContain("--rebaseline --only scripts/guard-two.sh");
		});

		it("owes every change since the anchor where the row was stale before the commit", () => {
			startFrom(anchoredRepo);
			write("scripts/guard-two.sh", "#!/bin/sh\necho a neighbour's reword\n");
			commit("neighbour");
			write("scripts/guard-two.sh", "#!/bin/sh\necho reworded again\n");
			commit("reword");
			const r = run("--touched-by", "HEAD");
			expect(r.status).toBe(0);
			expect(r.out).toContain(
				"every change since its row was anchored, which was already stale before this commit",
			);
		});

		it("says nothing of a guard another commit left stale", () => {
			startFrom(anchoredRepo);
			write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
			commit("reword");
			write("CLAUDE.md", "x".repeat(5000));
			commit("unrelated");
			const r = run("--touched-by", "HEAD");
			expect(r.out).toMatch(/^OK: /m);
			expect(r.out).not.toMatch(/GUARD-CHANGED/);
		});

		it("says nothing where the commit left a guard's bytes as anchored", () => {
			startFrom(baselinedRepo);
			write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
			commit("reword");
			run("--rebaseline", "--no-claim", "--only", "scripts/guard-two.sh");
			commit("re-anchor");
			expect(run("--touched-by", "HEAD~1").out).toMatch(/^OK: /m);
		});

		it("names a measured guard whose rule file the commit reworded, and through which file (#1914)", () => {
			write("scripts/guard-two.sh", '#!/bin/sh\necho "$(rule_text two)"\n');
			write("docs/agents/rules/two.txt", "Rule two.\n");
			writeBaseline();
			commit("anchor");
			write("docs/agents/rules/two.txt", "Rule two, reworded.\n");
			commit("reword the rule");
			const r = run("--touched-by", "HEAD");
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/guard-two\.sh/);
			expect(r.out).toContain(
				"scripts/guard-two.sh (through docs/agents/rules/two.txt)",
			);
			expect(r.out).toContain("--rebaseline --only scripts/guard-two.sh");
			expect(r.out).not.toMatch(/guard-one\.sh/);
		});

		it("names a measured wrapper whose core the commit changed, and through which file (#3129)", () => {
			write(
				"scripts/guard-three.js",
				'const { decide } = require("./lib/three.js");\nrun({ decide });\n',
			);
			write(
				"scripts/lib/three.js",
				"module.exports = { decide: () => null };\n",
			);
			writeBaseline({
				guards: {
					...buildBaseline().guards,
					"scripts/guard-three.js": {
						digest: "",
						verdict: "at need",
						selfSufficient: "yes",
					},
				},
			});
			run("--rebaseline", "--no-claim");
			commit("anchor");
			write(
				"scripts/lib/three.js",
				'module.exports = { decide: () => ({ deny: "no" }) };\n',
			);
			commit("change the core");
			const r = run("--touched-by", "HEAD");
			expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/guard-three\.js/);
			expect(r.out).toContain(
				"scripts/guard-three.js (through scripts/lib/three.js)",
			);
			expect(r.out).toContain("--rebaseline --only scripts/guard-three.js");
		});

		it("says nothing where the commit reached a guard's closure but moved no digest (#5955)", () => {
			write(
				"scripts/guard-three.js",
				'const { decide } = require("./lib/three.js");\nrun({ decide });\n',
			);
			write(
				"scripts/lib/three.js",
				"module.exports = { decide: () => null };\n",
			);
			writeBaseline({
				guards: {
					...buildBaseline().guards,
					"scripts/guard-three.js": {
						digest: "",
						verdict: "at need",
						selfSufficient: "yes",
					},
				},
			});
			run("--rebaseline", "--no-claim");
			commit("anchor");
			write("scripts/guard-two.sh", "#!/bin/sh\necho a neighbour reword\n");
			commit("neighbour");
			write(
				"scripts/lib/three.js",
				"// Decides nothing yet.\nmodule.exports = { decide: () => null };\n",
			);
			commit("comment the core");
			const commented = run("--touched-by", "HEAD").out;
			expect(commented).toMatch(/^OK: /m);
			expect(commented).not.toContain("went unchecked");
			write(
				"scripts/guard-two.sh",
				"#!/bin/sh\n# A comment.\necho a neighbour reword\n",
			);
			commit("comment the stale guard");
			expect(run("--touched-by", "HEAD").out).toMatch(/^OK: /m);
			write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
			write(
				"scripts/lib/three.js",
				"// Still decides nothing.\nmodule.exports = { decide: () => null };\n",
			);
			commit("reword one, comment the other");
			const r = run("--touched-by", "HEAD");
			expect(r.out).toContain("WARN: 1 census row this commit expired");
			expect(r.out).not.toContain("guard-three.js");
		});

		it("names a guard a root commit changed, reading no parent from disk (#5955)", () => {
			startFrom(anchoredRepo);
			git("checkout", "-q", "--orphan", "fresh");
			write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
			commit("a root commit");
			const r = run("--touched-by", "HEAD");
			expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/guard-two\.sh/);
		});

		it("names a measured wrapper whose closure the commit changed only deep inside (#5943)", () => {
			write(
				"scripts/guard-three.js",
				'const { decide } = require("./lib/three.js");\nrun({ decide });\n',
			);
			write(
				"scripts/lib/three.js",
				'const { refusal } = require("./deep.js");\nmodule.exports = { decide: () => refusal() };\n',
			);
			write(
				"scripts/lib/deep.js",
				'module.exports = { refusal: () => readRuleTextOr("deep", "x") };\n',
			);
			write("docs/agents/rules/deep.txt", "Deep.\n");
			write("docs/agents/rules/deeper.txt", "Deeper.\n");
			writeBaseline({
				guards: {
					...buildBaseline().guards,
					"scripts/guard-three.js": {
						digest: "",
						verdict: "at need",
						selfSufficient: "yes",
					},
				},
			});
			run("--rebaseline", "--no-claim");
			commit("anchor");
			write(
				"scripts/lib/deep.js",
				'module.exports = { refusal: () => readRuleTextOr("deeper", "x") };\n',
			);
			commit("print the deeper rule");
			const r = run("--touched-by", "HEAD");
			expect(r.out).toContain(
				"scripts/guard-three.js (through scripts/lib/deep.js)",
			);
			expect(r.out).toContain("--rebaseline --only scripts/guard-three.js");
		});

		it("names a measured lib/ core whose sibling lib the commit changed (#4667)", () => {
			startFrom(anchoredLibCoreRepo);
			write(
				TAKES_LABEL,
				'module.exports = { TRIED_WAY: "List the ways you tried." };\n',
			);
			commit("change the sibling");
			const r = run("--touched-by", "HEAD");
			expect(r.out).toContain(
				`${LIB_CORE} (through scripts/lib/takes-label.js)`,
			);
			expect(r.out).toContain(`--rebaseline --only ${LIB_CORE}`);
		});

		it("names a measured lib/ core through a script its sibling spawns (#6488)", () => {
			startFrom(libCoreRepo);
			write(
				TAKES_LABEL,
				'const JUDGE = path.join(__dirname, "..", "judge.js");\nmodule.exports = { TRIED_WAY: "List what you tried.", judge: () => spawnSync(process.execPath, [JUDGE]) };\n',
			);
			write("scripts/judge.js", 'console.log("judged");\n');
			run("--rebaseline", "--no-claim");
			commit("anchor");
			write("scripts/judge.js", 'console.log("judged again");\n');
			commit("change the spawned script");
			expect(run("--touched-by", "HEAD").out).toContain(
				`${LIB_CORE} (through scripts/judge.js)`,
			);
		});

		it("names a measured lib/ core through a .mts lib its sibling imports from (#6264)", () => {
			startFrom(anchoredMtsLibCoreRepo);
			write(
				"scripts/lib/mts-deep.js",
				"module.exports = { noted: (s) => s };\n",
			);
			commit("change the lib the .mts lib imports");
			expect(run("--touched-by", "HEAD").out).toContain(
				`${LIB_CORE} (through scripts/lib/mts-deep.js)`,
			);
		});

		it("names a measured lib/ core whose .mts sibling the commit changed (#6264)", () => {
			startFrom(anchoredMtsLibCoreRepo);
			write(
				MTS_LIB,
				'import { noted } from "./mts-deep.js";\nexport const trim = (s: string): string => noted(s.trimEnd());\n',
			);
			commit("change the .mts sibling");
			expect(run("--touched-by", "HEAD").out).toContain(
				`${LIB_CORE} (through ${MTS_LIB})`,
			);
		});

		it("says nothing where the commit reworded a rule file no measured guard prints (#1914)", () => {
			write("docs/agents/rules/other.txt", "Another rule.\n");
			writeBaseline();
			commit("anchor");
			write("docs/agents/rules/other.txt", "Another rule, reworded.\n");
			commit("reword the rule");
			expect(run("--touched-by", "HEAD").out).toMatch(/^OK: /m);
		});

		it("names a measured guard the commit deleted", () => {
			startFrom(anchoredRepo);
			git("rm", "-q", "scripts/guard-one.sh");
			git("commit", "-q", "-m", "retire");
			const r = run("--touched-by", "HEAD");
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/GUARD-GONE\s+scripts\/guard-one\.sh/);
			expect(r.out).toContain(
				"scripts/guard-one.sh is gone: drop its row with  node scripts/check-instruction-surface.js --rebaseline --only scripts/guard-one.sh",
			);
			expect(r.out).not.toContain("feed it its payload");
		});
	});
});
