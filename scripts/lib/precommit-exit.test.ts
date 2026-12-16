// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { judgeHook } from "./precommit-exit.js";

const lines = (...text: string[]) =>
	judgeHook(".husky/pre-commit", text.join("\n")).map((b) => b.line);

describe("the checker lines judgeHook names", () => {
	it("names a checker line exiting 1, by interpreter or a script run directly", () => {
		expect(
			lines(
				"node scripts/check-a.js || exit 1",
				"bash scripts/b.sh --x || exit 1",
				"./scripts/c.sh || exit 1",
			),
		).toEqual([1, 2, 3]);
	});

	it("reads the hook's dispatcher line as a checker line, passing it as the hook spells it (#5172)", () => {
		const hook = fs.readFileSync(
			path.resolve(__dirname, "..", "..", ".husky", "pre-commit"),
			"utf8",
		);
		const line = hook
			.split("\n")
			.find((l) => l.includes("scripts/precommit-dispatch.js"));
		expect(line).toMatch(/\|\| exit "\$\?"(?:\s+#.*)?$/);
		expect(lines(line ?? "")).toEqual([]);
		expect(lines((line ?? "").replace('exit "$?"', "exit 1"))).toEqual([1]);
	});

	it("passes a checker passing its code on, and an outside command or inline code exiting 1", () => {
		expect(
			lines(
				'node scripts/check-a.js || exit "$?"',
				'if armed x; then node scripts/check-a.js || exit "$?"; fi',
				"node scripts/check-a.js || exit 10; fi",
				"gitleaks protect --staged || exit 1",
				'node -e "process.exit(1)" || exit 1',
				'sh -c "$staged_cmd" || exit 1',
			),
		).toEqual([]);
	});

	it("names a block exiting 1 before its close, and passes one exiting its own code", () => {
		expect(
			lines(
				"node scripts/a.js || {",
				'\techo "failed"',
				"\texit 1",
				"}",
				"node scripts/b.js || {",
				'\trc=$?; exit "$rc"',
				"}",
			),
		).toEqual([1]);
	});

	it("names a fallback whose case exits 1 from its catch-all arm, and passes one reassigned first", () => {
		expect(
			lines(
				'out="$(node scripts/a.js)" || rc=$?',
				'case "$rc" in',
				"2) exit 2 ;;",
				"*) exit 1 ;;",
				"esac",
			),
		).toEqual([1]);
		expect(
			lines(
				'out="$(node scripts/a.js)" || rc=$?',
				"rc=0",
				'case "$rc" in',
				"*) exit 1 ;;",
				"esac",
			),
		).toEqual([]);
	});

	it("numbers a continued line by its first line, its text collapsed, and skips a comment", () => {
		expect(
			judgeHook(
				".husky/pre-commit",
				"# node scripts/a.js || exit 1\nnode scripts/a.js \\\n\t--x || exit 1\n",
			).map(({ line, match }) => ({ line, match })),
		).toEqual([{ line: 2, match: "node scripts/a.js --x || exit 1" }]);
	});

	it("reads a substitution holding a pipeline as no checker", () => {
		expect(lines('out="$(node scripts/a.js | head -1)" || exit 1')).toEqual([]);
	});

	it.each([
		["a bash script", 'bash "$WFC_PLUGIN_ROOT"/scripts/gate.sh || exit 1', 1],
		["an sh script", "sh scripts/gate.sh || exit 1", 1],
		["a script run directly", "./scripts/check-b.js || exit 1", 1],
		[
			"node past its flags",
			"node --no-warnings scripts/check-b.js || exit 1",
			1,
		],
		[
			"an indented line in an if",
			"if armed x; then\n  node scripts/c.js || exit 1\nfi",
			2,
		],
		["a trailing comment", "node scripts/c.js || exit 1 # why", 1],
		["a case arm's terminator", "node scripts/c.js || exit 1 ;; # why", 1],
		["a variable assignment", "X=1 node scripts/c.js || exit 1", 1],
		["a bash script run under errexit", "bash -e scripts/gate.sh || exit 1", 1],
		[
			"a one-line if (#5684)",
			"if armed x; then node scripts/c.js --staged || exit 1; fi",
			1,
		],
		[
			"a one-line loop (#5684)",
			"for f in a b; do node scripts/c.js || exit 1; done",
			1,
		],
		["a one-line group (#5684)", "{ node scripts/c.js || exit 1; }", 1],
		["a subshell (#5684)", "( node scripts/c.js || exit 1 )", 1],
		[
			"a one-line case arm (#5684)",
			"case $x in a) node scripts/c.js || exit 1 ;; esac",
			1,
		],
		["a bare trailing semicolon (#5684)", "node scripts/c.js || exit 1;", 1],
		[
			"nested one-line blocks (#5684)",
			"if a; then for f in b; do node scripts/c.js || exit 1; done; fi # why",
			1,
		],
		[
			"an if whose exit 1 has an else after it (#5686)",
			"if a; then node scripts/c.js || exit 1; else true; fi",
			1,
		],
		[
			"an if whose exit 1 has an elif after it (#5686)",
			"if a; then node scripts/c.js || exit 1; elif b; then true; fi",
			1,
		],
		[
			"a one-line group exiting 1 after another command (#5686)",
			"node scripts/c.js || { echo bad; exit 1; }",
			1,
		],
		[
			"a one-line group exiting 1 after an expansion (#5686)",
			`node scripts/c.js || { echo "\${x}"; exit 1; }`,
			1,
		],
		[
			"a loop redirected after its closer (#5686)",
			"for f in a; do node scripts/c.js || exit 1; done >log",
			1,
		],
		[
			"a loop backgrounded after its closer (#5686)",
			"for f in a; do node scripts/c.js || exit 1; done &",
			1,
		],
		[
			"a second checker on a line whose first runs an outside command (#5686)",
			"git diff --quiet || exit 1; node scripts/c.js || exit 1",
			1,
		],
		[
			"an exit 1 with a command after it (#5686)",
			"node scripts/c.js || exit 1; echo done",
			1,
		],
		[
			"an exit 1 redirecting a descriptor (#5686)",
			"node scripts/c.js || exit 1 2>/dev/null",
			1,
		],
		[
			"a group exiting 1 after a quoted brace (#5686)",
			'node scripts/c.js || { echo "}"; exit 1; }',
			1,
		],
		[
			"a group exiting 1 from its own if (#5686)",
			"node scripts/c.js || { if a; then exit 1; fi; }",
			1,
		],
	])("names %s exiting 1", (_, body, line) => {
		expect(lines(`${body}\n`)).toEqual([line]);
	});

	it("names a block whose exit 1 carries a semicolon and a comment", () => {
		expect(lines("node scripts/c.js || {\n  exit 1 ; # why\n}\n")).toEqual([1]);
	});

	it("names a block whose exit 1 closes it on the same line (#5684)", () => {
		expect(lines("node scripts/c.js || {\n  echo bad\n  exit 1; }\n")).toEqual([
			1,
		]);
	});

	it("passes a block exiting 1 only after its close", () => {
		expect(lines("node scripts/d.js || {\n  echo x\n}\nexit 1\n")).toEqual([]);
	});

	it.each([
		["an else", 'if a; then node scripts/c.js || exit "$?"; else true; fi'],
		["a one-line group", 'node scripts/c.js || { echo bad; exit "$?"; }'],
		[
			"a one-line group saving the code first",
			'node scripts/c.js || { rc=$?; echo bad; exit "$rc"; }',
		],
		["a redirect", 'for f in a; do node scripts/c.js || exit "$?"; done >log'],
		[
			"a background job",
			'for f in a; do node scripts/c.js || exit "$?"; done &',
		],
		["an exit 10", "node scripts/c.js || exit 10"],
		[
			"an exit 1 in a quoted word",
			'node scripts/c.js || { echo "a; exit 1"; }',
		],
		["a group exiting 1 in a subshell", "node scripts/c.js || { ( exit 1 ); }"],
		["an exit whose 1 is a redirect", "node scripts/c.js || exit 1>&2"],
		["an exit 1 in a pipeline", "node scripts/c.js || exit 1 | cat"],
		["an exit 1 in the background", "node scripts/c.js || exit 1 &"],
		[
			"an exit 1 quoted with its semicolon",
			'node scripts/c.js || { echo "a; exit 1;"; }',
		],
		[
			"an exit 1 that is an echo's word",
			"node scripts/c.js || { echo then exit 1; }",
		],
	])(
		"passes %s passing the checker's code on, or never exiting 1 (#5686)",
		(_, line) => {
			expect(lines(`${line}\n`)).toEqual([]);
		},
	);

	it.each([
		[
			"a binary",
			`"\${WFC_GITLEAKS:-gitleaks}" git --staged --redact || exit 1`,
		],
		["a declared command", 'sh -c "$staged_cmd" || exit 1'],
		["inline node", "node -e 'process.exit(0)' || exit 1"],
	])("passes %s, an outside command", (_, line) => {
		expect(lines(`${line}\n`)).toEqual([]);
	});

	it.each([
		[
			"a named arm exiting 1 and a catch-all exiting 2",
			'p="$(node scripts/probe.js)" || p=""\ncase "$p" in\n  bad) exit 1 ;;\n  *) exit 2 ;;\nesac\n',
		],
		[
			"a catch-all exiting 2 ahead of an exit 1 past its commented terminator",
			'p="$(node scripts/probe.js)" || p=""\ncase "$p" in\n  *)\n    exit 2\n    ;; # why\n  bad) exit 1 ;;\nesac\n',
		],
		[
			"a nested case's catch-all exiting 1 beside an outer one exiting 2",
			'p="$(node scripts/probe.js)" || p=""\ncase "$p" in\n  a)\n    case "$q" in\n      *) exit 1 ;;\n    esac\n    ;;\n  *) exit 2 ;;\nesac\n',
		],
		[
			"a nested esac ending its arm ahead of an exit 1 in the next",
			'p="$(node scripts/probe.js)" || p=""\ncase "$p" in\n  *)\n    case "$q" in\n      a) exit 2 ;;\n    esac ;;\n  bad) exit 1 ;;\nesac\n',
		],
		[
			"an outside command's substitution",
			'p="$(git rev-parse HEAD)" || p=""\ncase "$p" in\n  *) exit 1 ;;\nesac\n',
		],
		[
			"a pipeline's substitution, its last command's status deciding",
			'p="$(node scripts/probe.js | head -1)" || exit 1\n',
		],
		["a probe no case reads", 'p="$(node scripts/probe.js)" || p=""\nexit 1\n'],
		[
			"a catch-all exiting 1 on another variable's case",
			'p="$(node scripts/probe.js)" || p=""\ncase "$q" in\n  *) exit 1 ;;\nesac\n',
		],
		[
			"a fallback assigned again before its case",
			'a="$(node scripts/a.js)" || rc=$?\nrc=0\nb="$(git x)" || rc=$?\ncase "$rc" in\n  *) exit 1 ;;\nesac\n',
		],
	])("passes %s", (_, body) => {
		expect(lines(body)).toEqual([]);
	});
});

describe("judgeHook", () => {
	it("names the hook file, line and line text in the message it prints", () => {
		expect(
			judgeHook(".husky/pre-commit", "node scripts/a.js || exit 1\n"),
		).toEqual([
			{
				line: 1,
				match: "node scripts/a.js || exit 1",
				message: expect.stringMatching(
					/^\.husky\/pre-commit:1 exits 1 on a checker's failure, turning its BROKEN into a finding \(`node scripts\/a\.js \|\| exit 1`\)\. Fix: pass the checker's own exit code on/,
				),
			},
		]);
	});

	it("names a lister's block exiting 1 on its substitution at its opening line, its fix saying a crash exits 2 (#3808)", () => {
		const found = judgeHook(
			".husky/pre-commit",
			'x="$(node scripts/list.js --sources)" || {\n  echo "refused" >&2\n  exit 1\n}\n',
		);
		expect(found.map((f) => f.line)).toEqual([1]);
		expect(found[0]?.message).toContain("its crash exits 2");
	});

	it.each([
		[
			"its own variable, on the arm's second line",
			'p="$(node scripts/probe.js)" || p=""\ncase "$p" in\n  ok:*) ;;\n  *)\n    echo "crashed" >&2\n    exit 1\n    ;;\nesac\n',
			1,
		],
		[
			"another variable, on the arm's own line",
			'rc=0\np="$(node scripts/probe.js)" || rc=$?\n# why\ncase "$rc" in\n  0) ;;\n  *) exit 1 ;;\nesac\n',
			2,
		],
		[
			"an arm following a nested case's own catch-all",
			'p="$(node scripts/probe.js)" || p=""\ncase "$p" in\n  a)\n    case "$q" in\n      *) exit 2 ;;\n    esac\n    ;;\n  *) exit 1 ;;\nesac\n',
			1,
		],
	])(
		"names a probe whose catch-all arm exits 1, through %s, its fix saying a crash exits 2 (#3808)",
		(_, body, line) => {
			const found = judgeHook(".husky/pre-commit", body);
			expect(found.map((f) => f.line)).toEqual([line]);
			expect(found[0]?.message).toContain("its crash exits 2");
		},
	);
});
