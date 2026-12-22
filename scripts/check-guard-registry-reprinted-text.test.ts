// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	hooksWiring,
	perCaseRoots,
	region,
	run,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";

const { build } = perCaseRoots("guard-registry-");

describe("a rule whose text its guard reprints when it denies (mantahostels#1032)", () => {
	const reprintedSentence =
		"It commits every dirty tracked file, so it takes a parallel session's " +
		"uncommitted edits — they need not have staged anything, only have a file open.";

	const rule = `- **Never \`git commit -a\`.** ${reprintedSentence} **Enforced** (#1): \`scripts/guard-x.sh\`.`;

	function guard(body: string, header = ""): string {
		return [
			"#!/usr/bin/env bash",
			header,
			"deny_it() {",
			"  local reason",
			"  IFS= read -r -d '' reason <<'EOF' || :",
			body,
			"EOF",
			'  gp_deny "$reason" "$1"',
			"}",
			"deny_it x",
			"",
		].join("\n");
	}

	function reprints(root: string) {
		return run(root).json.warnings.filter((w) => w.kind === "REPRINTED");
	}

	it("warns, naming the guard and the span it reprints", () => {
		const root = build({
			claude: region(rule),
			files: {
				"scripts/guard-x.sh": guard(reprintedSentence),
				[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-x.sh"),
			},
		});
		const [warning, ...rest] = reprints(root);
		expect(rest).toEqual([]);
		expect(warning.guard).toBe("scripts/guard-x.sh");
		expect(warning.rules[0].file).toBe("CLAUDE.md");
		expect(warning.spans?.[0].span).toContain("every dirty");
		expect(warning.detail).toContain("first trigger");
	});

	it("reads a heredoc read into a second variable and appended to the denied one (#1865)", () => {
		const root = build({
			claude: region(rule),
			files: {
				"scripts/guard-x.sh": [
					"#!/usr/bin/env bash",
					'reason="Instead: commit by pathspec."',
					"IFS= read -r -d '' rest <<'EOF' || :",
					reprintedSentence,
					"EOF",
					'reason+="$rest"',
					'gp_deny "$reason"',
					"",
				].join("\n"),
				[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-x.sh"),
			},
		});
		expect(reprints(root).map((w) => w.guard)).toEqual(["scripts/guard-x.sh"]);
	});

	it("moves an appended body rather than copying it, so a variable reused for a warning never reaches the deny (#1865)", () => {
		const root = build({
			claude: region(rule),
			files: {
				"scripts/guard-x.sh": [
					"#!/usr/bin/env bash",
					'case "$1" in',
					"  a)",
					"    IFS= read -r -d '' rest <<'EOF' || :",
					reprintedSentence,
					"EOF",
					'    warning+="$rest"',
					'    gp_warn "$warning"',
					"    ;;",
					"  *)",
					"    IFS= read -r -d '' rest <<'EOF' || :",
					"Commit by pathspec instead, naming only the files you changed.",
					"EOF",
					'    reason+="$rest"',
					'    gp_deny "$reason"',
					"    ;;",
					"esac",
					"",
				].join("\n"),
				[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-x.sh"),
			},
		});
		expect(reprints(root)).toEqual([]);
	});

	it("never gates — the run still exits 0 with no FAIL", () => {
		const root = build({
			claude: region(rule),
			files: {
				"scripts/guard-x.sh": guard(reprintedSentence),
				[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-x.sh"),
			},
		});
		const result = run(root);
		expect(result.code).toBe(0);
		expect(result.kinds).toEqual([]);
	});

	it("is silent on a warn-only guard — the action completes, so the session had to know the rule first", () => {
		const root = build({
			claude: region(rule),
			files: {
				"scripts/guard-x.sh": [
					"#!/usr/bin/env bash",
					"warn_it() {",
					"  local reason",
					"  IFS= read -r -d '' reason <<'EOF' || :",
					reprintedSentence,
					"EOF",
					'  gp_warn "$reason"',
					"}",
					"warn_it",
					"",
				].join("\n"),
				[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-x.sh"),
			},
		});
		expect(reprints(root)).toEqual([]);
	});

	it("is silent where only a path is shared — the live pair mantahostels#964 ruled did not qualify", () => {
		const root = build({
			claude: region(
				"- **Every issue-body edit goes through `node scripts/issue-body.js`** — a raw " +
					"body write erases whatever a parallel session wrote in the window (#128). " +
					"**Enforced** (#1): `scripts/guard-x.sh`. " +
					"Spellings, warn cases and recovery: `docs/agents/issue-tracker.md` §Editing an issue body.",
			),
			files: {
				"scripts/guard-x.sh": guard(
					"Prefer a comment where the content allows it — `gh issue comment` creates a new " +
						"resource and cannot be clobbered at all. Commands and recovery: " +
						"docs/agents/issue-tracker.md §Editing an issue body.",
				),
				[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-x.sh"),
			},
		});
		expect(reprints(root)).toEqual([]);
	});

	it("is silent where the deny text shares the rule's topic but not its words", () => {
		const root = build({
			claude: region(rule),
			files: {
				"scripts/guard-x.sh": guard(
					"Commit by pathspec instead, naming only the files you changed: git commit -m … -- <paths>.",
				),
				[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-x.sh"),
			},
		});
		expect(reprints(root)).toEqual([]);
	});
});

describe("a Node guard's refusal, read from its core (#3001)", () => {
	const sentence =
		"It commits every dirty tracked file, so it takes a parallel session's " +
		"uncommitted edits — they need not have staged anything, only have a file open.";

	const entry = (lib: string) =>
		[
			'const { run } = require("./lib/guard-entry.js");',
			`const { decide } = require("./lib/${lib}");`,
			"run({ decide });",
			"",
		].join("\n");

	const denying = (text: string) =>
		`const REASON = ${JSON.stringify(text)};\nconst decide = () => ({ deny: REASON });\nmodule.exports = { decide };\n`;

	const manifest = (...names: string[]) =>
		JSON.stringify({
			PreToolUse: names.map((n) => ({
				name: `guard-${n}`,
				core: `${n}.js`,
				tools: "Bash",
				failure: "open",
			})),
		});

	function reprints(root: string) {
		return run(root).json.warnings.filter((w) => w.kind === "REPRINTED");
	}

	it("reads the core an entry takes decide from", () => {
		const guard = "scripts/guard-x.js";
		const root = build({
			claude: region(
				`- **Never \`git commit -a\`.** ${sentence} **Enforced** (#1): \`${guard}\`.`,
			),
			files: {
				[guard]: entry("x.js"),
				"scripts/lib/x.js": denying(sentence),
				[SELF_PLUGIN_HOOKS]: hooksWiring(guard),
			},
		});
		expect(reprints(root).map((w) => w.guard)).toEqual([guard]);
	});

	it("reads the core an .mts entry imports decide from (#6266)", () => {
		const guard = "scripts/guard-x.mts";
		const root = build({
			claude: region(
				`- **Never \`git commit -a\`.** ${sentence} **Enforced** (#1): \`${guard}\`.`,
			),
			files: {
				[guard]: 'import { decide } from "./lib/x.mts";\nrun({ decide });\n',
				"scripts/lib/x.mts": `const REASON = ${JSON.stringify(sentence)};\nexport const decide = () => ({ deny: REASON });\n`,
				[SELF_PLUGIN_HOOKS]: hooksWiring(guard),
			},
		});
		expect(reprints(root).map((w) => w.guard)).toEqual([guard]);
	});

	it("reads the dispatcher's manifest cores, only those the rule names where it names any", () => {
		const guard = "scripts/guard-dispatch.js";
		const fixture = (named: string) =>
			build({
				claude: region(
					`- **Never \`git commit -a\`.** ${sentence} **Enforced** (#1): \`${guard}\`${named}.`,
				),
				files: {
					[guard]: "#!/usr/bin/env node\n",
					"scripts/lib/guard-cores.json": manifest("x", "y"),
					"scripts/lib/x.js": denying(sentence),
					"scripts/lib/y.js": denying(
						"Commit by pathspec instead, naming only your files.",
					),
					[SELF_PLUGIN_HOOKS]: hooksWiring(guard),
				},
			});
		expect(reprints(fixture("")).map((w) => w.guard)).toEqual([guard]);
		expect(reprints(fixture(" (its `guard-x` core)"))).toHaveLength(1);
		expect(reprints(fixture(" (its `guard-y` core)"))).toEqual([]);
	});
});

describe("the live delayed-deny guard, mantahostels#964's counter-example", () => {
	// isolation-exempt: #5540
	const core = "scripts/lib/agent-poll.js";
	const dispatcher = "scripts/guard-dispatch.js";
	const named = " (its `guard-agent-poll` core)";
	const coreSource = fs.readFileSync(
		path.join(__dirname, "lib", "agent-poll.js"),
		"utf8",
	);

	const liveRow = (
		JSON.parse(
			fs.readFileSync(path.join(__dirname, "lib", "guard-cores.json"), "utf8"),
		) as Record<string, { name: string; denyTiming?: string }[]>
	).PreToolUse?.find((r) => r.name === "guard-agent-poll");

	const quoted =
		"A no-op command like `true` re-invokes this session — which is why " +
		"the loop it is meant to break keeps going.";

	function pollFixture(row: object) {
		return build({
			claude: region(
				`- **While something runs in the background, end the turn.** ${quoted} **Enforced** (#627): \`${dispatcher}\`${named}.`,
			),
			files: {
				[core]: coreSource,
				[dispatcher]: "#!/usr/bin/env node\n",
				"scripts/lib/guard-cores.json": JSON.stringify({
					PreToolUse: [
						{
							name: "guard-agent-poll",
							core: "agent-poll.js",
							tools: "Read",
							failure: "closed",
							...row,
						},
					],
				}),
				[SELF_PLUGIN_HOOKS]: hooksWiring(dispatcher),
			},
		});
	}

	const pollReprints = (row: object) =>
		run(pollFixture(row)).json.warnings.filter((w) => w.kind === "REPRINTED");

	it("declares its timing on the core's row, so the dispatcher draws no REPRINTED warning even where the rule quotes its refusal", () => {
		expect(coreSource).toContain(quoted.replace(/`/g, "\\`"));
		expect(liveRow?.denyTiming).toBe("delayed");
		expect(pollReprints({ denyTiming: liveRow?.denyTiming })).toEqual([]);
	});

	it("would warn on the dispatcher as REPRINTED without the declaration — so the silence above is the declaration's doing", () => {
		const [warning] = pollReprints({});
		expect(warning?.guard).toBe(dispatcher);
	});
});
