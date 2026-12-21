// @vitest-environment node
// full-sweep-only: #1886

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildTree, isShipped } from "./plugin-tree.js";
import { PLUGIN_ROOT, tmp } from "./plugin-tree-testkit.ts";
import { CITATION_CEILING } from "./qualify-citations.js";
import { runInProcess } from "./run-in-process.js";

const CORE = path.resolve(__dirname, "../..");
const SKILL_DIR = ["$", "{CLAUDE_SKILL_DIR}"].join("");

describe("citation qualification (#396)", () => {
	const qualifiedPrefix = "workflow-core#";
	const render = (tree: Record<string, string>) => {
		const root = path.join(tmp, "src");
		for (const [rel, body] of Object.entries(tree)) {
			fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
			fs.writeFileSync(path.join(root, rel), body);
		}
		fs.mkdirSync(path.join(root, "self-plugin/hooks"), { recursive: true });
		fs.writeFileSync(
			path.join(root, "self-plugin/hooks/hooks.json"),
			JSON.stringify({ hooks: {} }),
		);
		const out = path.join(tmp, "out");
		buildTree(root, out);
		return (rel: string) => fs.readFileSync(path.join(out, rel), "utf8");
	};

	it("qualifies every citation in a shipped .md, skill bodies included", () => {
		const shipped = render({
			"docs/agents/x.md": "Ruled at #396 (see #12), pre-#129 too.\n",
			".claude/skills/s/SKILL.md": "Run `x` first (#21).\n",
		});
		expect(shipped("docs/agents/x.md")).toBe(
			`Ruled at ${qualifiedPrefix}396 (see ${qualifiedPrefix}12), pre-${qualifiedPrefix}129 too.\n`,
		);
		expect(shipped(".claude/skills/s/SKILL.md")).toBe(
			`Run \`x\` first (${qualifiedPrefix}21).\n`,
		);
	});

	it("qualifies a comment line of a .js, .sh and .py, and a code line's #N only inside a same-line bracket (#435)", () => {
		const shipped = render({
			"scripts/a.js":
				"// set at #12\nconst x = 'refused (#13)';\n/* see #14\n * and #15\n */\n",
			"scripts/b.sh":
				"#!/bin/sh\n# see #16\necho 'no (#17, mantahostels#9)' # trailing (#18)\n",
			"scripts/c.py": "# ruled #19\nx = '(#20)'\n",
		});
		expect(shipped("scripts/a.js")).toBe(
			`// set at ${qualifiedPrefix}12\nconst x = 'refused (${qualifiedPrefix}13)';\n/* see ${qualifiedPrefix}14\n * and ${qualifiedPrefix}15\n */\n`,
		);
		expect(shipped("scripts/b.sh")).toBe(
			`#!/bin/sh\n# see ${qualifiedPrefix}16\necho 'no (${qualifiedPrefix}17, mantahostels#9)' # trailing (${qualifiedPrefix}18)\n`,
		);
		expect(shipped("scripts/c.py")).toBe(
			`# ruled ${qualifiedPrefix}19\nx = '(#20)'\n`,
		);
	});

	it("qualifies a .py triple-quoted string's lines, and no code line after it closes (#427)", () => {
		const shipped = render({
			"scripts/d.py": [
				'"""Mirror of the seam (#1).',
				"",
				'per `#2`, see #3."""',
				"x = '(#4)'",
				"# a ''' in a comment opens nothing, #5",
				"y = '#6'",
				"def f():",
				"    '''One line (#7).'''",
				'    """One line (#8)."""',
				"",
			].join("\n"),
		});
		expect(shipped("scripts/d.py")).toBe(
			[
				`"""Mirror of the seam (${qualifiedPrefix}1).`,
				"",
				`per \`#2\`, see ${qualifiedPrefix}3."""`,
				"x = '(#4)'",
				`# a ''' in a comment opens nothing, ${qualifiedPrefix}5`,
				"y = '#6'",
				"def f():",
				`    '''One line (${qualifiedPrefix}7).'''`,
				`    """One line (${qualifiedPrefix}8)."""`,
				"",
			].join("\n"),
		);
	});

	it("reads an extensionless .husky hook as a shell script (#435)", () => {
		const shipped = render({
			".husky/pre-commit":
				"#!/usr/bin/env sh\n# gate #21\necho 'refused (#22)' >&2\n",
		});
		expect(shipped(".husky/pre-commit")).toBe(
			`#!/usr/bin/env sh\n# gate ${qualifiedPrefix}21\necho 'refused (${qualifiedPrefix}22)' >&2\n`,
		);
	});

	it("reads a call's, subshell's or array's own ( as syntax, never a bracket (#435)", () => {
		const tree = {
			"scripts/a.sh": [
				'say("the #26 hazard")',
				'x=$(echo "#27")',
				'A+=("on #28")',
				'say("the hazard (#29)")',
				"",
			].join("\n"),
		};
		expect(() => render(tree)).toThrow(
			/^scripts\/a\.sh:1 prints #26[^\n]*\nscripts\/a\.sh:2 prints #27[^\n]*\nscripts\/a\.sh:3 prints #28[^\n]*$/,
		);
		tree["scripts/a.sh"] = 'say("the hazard (#29)")\n';
		expect(render(tree)("scripts/a.sh")).toBe(
			`say("the hazard (${qualifiedPrefix}29)")\n`,
		);
	});

	it("never lets a fence-shaped code line switch a script's citations off (#435)", () => {
		const body = "const t = `\n```\n`;\nsay('refused (#30)');\n";
		expect(render({ "scripts/a.js": body })("scripts/a.js")).toBe(
			body.replace("#30", `${qualifiedPrefix}30`),
		);
	});

	it("refuses a code line's #N outside a same-line bracket, bar one a `bare-citation-exempt: #N` comment excuses and leaves bare, naming each file and line and leaving no tree (#435)", () => {
		const tree = {
			"scripts/a.js": [
				"const a = 'the #23 hazard';",
				"// bare-citation-exempt: #435",
				"const b = say('a form (cite as `#24 (gloss)`)');",
				"const c = 'opens (see",
				"#25) on a later line';",
				"",
			].join("\n"),
		};
		expect(() => render(tree)).toThrow(
			/^scripts\/a\.js:1 prints #23 outside[^\n]*\nscripts\/a\.js:5 prints #25 outside/,
		);
		expect(fs.existsSync(path.join(tmp, "out"))).toBe(false);
		tree["scripts/a.js"] = tree["scripts/a.js"]
			.replace("the #23 hazard", "the hazard (#23)")
			.replace("#25) on", ") on")
			.replace("opens (see", "opens (see #25)");
		expect(render(tree)("scripts/a.js")).toContain(
			"say('a form (cite as `#24 (gloss)`)')",
		);
		fs.rmSync(path.join(tmp, "out"), { recursive: true });
		const prose = tree["scripts/a.js"].replace(
			"bare-citation-exempt: #435",
			"bare-citation-exempt: the citation form's own example",
		);
		expect(render({ "scripts/a.js": prose })("scripts/a.js")).not.toContain(
			"`#24 (gloss)`",
		);
	});

	it("leaves a quoted bare-citation example, another tracker and a qualified one alone", () => {
		const body = [
			"Cite as `#22 (gloss)`, never a bare `#42`.",
			'A line like "Fixes #77" closes it; so does “Closes #78”.',
			"mantahostels#316 and workflow-core#7 already name their tracker.",
			"",
		].join("\n");
		expect(render({ "docs/agents/x.md": body })("docs/agents/x.md")).toBe(body);
	});

	it("carries a backtick span across a line break, but not past a blank line", () => {
		const shipped = render({
			"scripts/a.js":
				'/* a referring phrase: `#22 (the nav-layer\n * question)`, {"B1"} `x (#23).\n\n// #24\n',
			"docs/agents/x.md": "An open ` span\n\nthen #25.\n",
		});
		expect(shipped("scripts/a.js")).toBe(
			`/* a referring phrase: \`#22 (the nav-layer\n * question)\`, {"B1"} \`x (#23).\n\n// ${qualifiedPrefix}24\n`,
		);
		expect(shipped("docs/agents/x.md")).toBe(
			`An open \` span\n\nthen ${qualifiedPrefix}25.\n`,
		);
	});

	it("leaves a fenced block and a number above any core issue alone", () => {
		const body = [
			"```md",
			"- #42 — an adopter's own issue",
			"```",
			"then #26, not claude-code #82259.",
			"",
		].join("\n");
		expect(render({ "docs/agents/x.md": body })("docs/agents/x.md")).toBe(
			body.replace("#26", `${qualifiedPrefix}26`),
		);
	});

	it("leaves a shell comment whose #N is no citation alone", () => {
		const body = [
			"#!/bin/sh",
			[
				"# $",
				"{#1} is the argument's length, and $#1 is no issue either.",
			].join(""),
			"# &#39; is an entity, s#1#2# a sed, ##3 a heading and #4a a colour.",
			`# a prompt naming #${CITATION_CEILING + 1} names no core issue.`,
			"",
		].join("\n");
		expect(render({ "scripts/b.sh": body })("scripts/b.sh")).toBe(body);
	});

	it("writes nothing back to the core, whose citation check still passes", () => {
		const out = path.join(tmp, "out");
		const read = (f: string) => fs.readFileSync(path.join(CORE, f), "utf8");
		const shipped = spawnSync("git", ["ls-files"], {
			cwd: CORE,
			encoding: "utf8",
		})
			.stdout.split("\n")
			.filter(
				(f) =>
					f &&
					isShipped(CORE, f) &&
					fs.statSync(path.join(CORE, f), { throwIfNoEntry: false })?.isFile(),
			);
		expect(shipped.length).toBeGreaterThan(0);
		const before = new Map(shipped.map((f) => [f, read(f)]));
		buildTree(CORE, out);
		expect(shipped.filter((f) => before.get(f) !== read(f))).toEqual([]);
		const check = runInProcess(
			path.join(CORE, "scripts/check-citation-tracker.js"),
			["--all"],
			{ cwd: CORE },
		);
		expect(check.status, check.stdout + check.stderr).toBe(0);
	});
});

describe("a skill body's script paths", () => {
	const shipped = (body: string) => {
		const root = path.join(tmp, "src");
		const tree: Record<string, string> = {
			"self-plugin/hooks/hooks.json": JSON.stringify({ hooks: {} }),
			".claude/skills/s/SKILL.md": body,
			".claude/skills/s/scripts/local.sh": "",
		};
		for (const [rel, text] of Object.entries(tree)) {
			fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
			fs.writeFileSync(path.join(root, rel), text);
		}
		fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
		const out = path.join(tmp, "out");
		buildTree(root, out);
		return fs.readFileSync(path.join(out, ".claude/skills/s/SKILL.md"), "utf8");
	};

	it("spells a core script through the plugin root", () => {
		expect(
			shipped(
				"run `node scripts/a.js --x`\nrun ./scripts/c.sh\n(`scripts/guard-*.sh`)",
			),
		).toBe(
			[
				`run \`node ${PLUGIN_ROOT}/scripts/a.js --x\``,
				`run ${PLUGIN_ROOT}/scripts/c.sh`,
				`(\`${PLUGIN_ROOT}/scripts/guard-*.sh\`)`,
			].join("\n"),
		);
	});

	it("spells a script only the skill carries through the skill dir", () => {
		expect(shipped("`scripts/local.sh`")).toBe(
			`\`${SKILL_DIR}/scripts/local.sh\``,
		);
	});

	it("roots a .claude/skills path once, leaving its inner scripts/ alone", () => {
		expect(shipped("node .claude/skills/s/scripts/v.js")).toBe(
			`node ${PLUGIN_ROOT}/.claude/skills/s/scripts/v.js`,
		);
	});

	it("leaves a longer path, a bare directory name and a rewritten body alone", () => {
		const body = [
			"src/scripts/a.js",
			"a scratch or `scripts/` directory",
			`${PLUGIN_ROOT}/scripts/a.js`,
		].join("\n");
		expect(shipped(body)).toBe(body);
	});
});

describe("a pointer to a core doc (#1452)", () => {
	const source = (extra: Record<string, string>) => {
		const root = path.join(tmp, "src");
		const tree: Record<string, string> = {
			"self-plugin/hooks/hooks.json": JSON.stringify({ hooks: {} }),
			"docs/environment.md": "limits\n",
			"docs/agents/a.md": "rules\n",
			"docs/working-contract.md": "contract\n",
			"docs/doc-map.md": "map\n",
			...extra,
		};
		for (const [rel, text] of Object.entries(tree)) {
			fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
			fs.writeFileSync(path.join(root, rel), text);
		}
		return root;
	};
	const faultsOf = (root: string) => {
		try {
			buildTree(root, path.join(tmp, "out"));
			return [];
		} catch (err) {
			return (err as Error).message
				.split("\n")
				.map((l) => l.slice(0, l.indexOf(", which")));
		}
	};

	it("spells a shipped top-level doc in a skill body through the plugin root, and leaves docs/agents and a host's doc alone", () => {
		const root = source({
			".claude/skills/s/SKILL.md":
				"read `docs/environment.md` §6 and docs/agents/a.md.\nedit docs/doc-map.md, not x/docs/environment.md",
		});
		const out = path.join(tmp, "out");
		buildTree(root, out);
		expect(
			fs.readFileSync(path.join(out, ".claude/skills/s/SKILL.md"), "utf8"),
		).toBe(
			[
				`read \`${PLUGIN_ROOT}/docs/environment.md\` §6 and docs/agents/a.md.`,
				"edit docs/doc-map.md, not x/docs/environment.md",
			].join("\n"),
		);
	});

	it("refuses a core-only doc named in a skill, docs/agents file, rule or script code line, naming each and leaving no tree", () => {
		const root = source({
			".claude/skills/s/SKILL.md": "see `docs/working-contract.md`.\n",
			".claude/skills/t/SKILL.md": "x\nper docs/working-contract.md\n",
			"docs/agents/b.md": "docs/working-contract.md binds\n",
			"docs/agents/rules/r.txt": "read docs/working-contract.md\n",
			"scripts/a.js": 'console.log("docs/working-contract.md");\n',
			"scripts/b.sh": 'echo "see docs/working-contract.md"\n',
		});
		expect(faultsOf(root).sort()).toEqual(
			[
				".claude/skills/s/SKILL.md:1",
				".claude/skills/t/SKILL.md:2",
				"docs/agents/b.md:1",
				"docs/agents/rules/r.txt:1",
				"scripts/a.js:1",
				"scripts/b.sh:1",
			].map((at) => `${at} names docs/working-contract.md`),
		);
		expect(fs.existsSync(path.join(tmp, "out"))).toBe(false);
	});

	it("passes a comment, a docstring, a data file, a host's doc, a doc the core lacks and a deeper path it lacks", () => {
		const root = source({
			"scripts/a.js":
				"// docs/working-contract.md\n/* docs/working-contract.md */\n",
			"scripts/b.sh": "# docs/working-contract.md\n",
			"scripts/c.py":
				'"""Per docs/working-contract.md."""\n# docs/working-contract.md\n',
			"scripts/d.json": '{"p": "docs/working-contract.md"}\n',
			"scripts/lib/implement-carveout.js":
				'const p = "docs/working-contract.md";\n',
			"docs/agents/b.md":
				"docs/doc-map.md, docs/sources.md, docs/research/working-contract.md, https://x/docs/working-contract.md\n",
		});
		expect(faultsOf(root)).toEqual([]);
	});

	it("refuses an unshipped research artefact or ADR a shipped file names, unless that file's pointer to it is registered as never read (#1673)", () => {
		const root = source({
			"docs/research/r.md": "finding\n",
			"docs/research/always-loaded-shed-candidates.md": "register\n",
			"docs/adr/0001-a.md": "ruling\n",
			".claude/skills/s/SKILL.md": "read `docs/research/r.md` first.\n",
			"docs/agents/b.md": "per docs/adr/0001-a.md\n",
			"scripts/a.js": 'console.log("see docs/research/r.md");\n',
			"docs/agents/rules/README.md":
				"(`docs/research/always-loaded-shed-candidates.md`)\nand docs/research/r.md\n",
		});
		expect(faultsOf(root).sort()).toEqual([
			".claude/skills/s/SKILL.md:1 names docs/research/r.md",
			"docs/agents/b.md:1 names docs/adr/0001-a.md",
			"docs/agents/rules/README.md:2 names docs/research/r.md",
			"scripts/a.js:1 names docs/research/r.md",
		]);
	});
});
