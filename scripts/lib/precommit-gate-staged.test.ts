// @vitest-environment node

import { describe, expect, it } from "vitest";
import { run } from "./precommit-gate-lib-testkit.ts";
import { shellQuote } from "./sh-quote.mts";

const checker = (code: number) =>
	`const fs = require("node:fs");
console.log("CHECK-RAN");
for (const a of process.argv.slice(2)) {
	if (a.startsWith("-")) continue;
	console.log("ARG " + (fs.existsSync(a) ? fs.readFileSync(a, "utf8").trim() : "ABSENT"));
}
process.exit(${code});
`;

describe("gate_stage_out", () => {
	it("copies the INDEX bytes, never the working tree's", () => {
		const { output } = run(
			`gate_tmpdir
gate_stage_out "$GATE_DIR" docs/a.md
cat "$GATE_DIR/a.md"`,
			{
				committed: { "docs/a.md": "old\n" },
				staged: { "docs/a.md": "INDEX\n" },
				dirty: { "docs/a.md": "NEIGHBOURS-HALF-SAVED\n" },
			},
		);

		expect(output).toContain("INDEX");
		expect(output).not.toContain("NEIGHBOUR");
	});

	it("reports a required path absent from the index", () => {
		const { output } = run(
			`gate_tmpdir
if gate_stage_out "$GATE_DIR" docs/gone.md; then echo READABLE; else echo MISSING; fi`,
			{ committed: { "docs/a.md": "a\n" } },
		);

		expect(output).toContain("MISSING");
	});

	it("drops an `opt:` path instead of failing, leaving no partial copy", () => {
		const { output } = run(
			`gate_tmpdir
if gate_stage_out "$GATE_DIR" docs/a.md opt:docs/gone.json; then echo READABLE; else echo MISSING; fi
ls "$GATE_DIR"`,
			{ committed: { "docs/a.md": "a\n" } },
		);

		expect(output).toContain("READABLE");
		expect(output).toContain("a.md");
		expect(output).not.toContain("gone.json");
	});

	it("leaves only the paths that failed in GATE_MISSING", () => {
		const { output } = run(
			`gate_tmpdir
gate_stage_out "$GATE_DIR" docs/a.md docs/gone.md opt:docs/also-gone.json || true
gate_skip_missing demo`,
			{ committed: { "docs/a.md": "a\n" } },
		);

		expect(output).toContain("not readable from the index: docs/gone.md.");
		expect(output).not.toContain("docs/a.md");
		expect(output).not.toContain("also-gone");
	});
});

describe("staged_gate", () => {
	const call = (mode: string, exit: string, advice = "") =>
		`staged_gate demo ${mode} ${exit} 'docs/a.md' 'node check.js "$sg_dir/a.md"' ${shellQuote(advice)}`;

	const buildWithChecker = (code: number) => ({
		committed: { "check.js": checker(code), "docs/a.md": "old\n" },
		staged: { "docs/a.md": "INDEX\n" },
	});

	it("passes a green check silently in hold mode", () => {
		const r = run(call("hold", "status"), buildWithChecker(0));

		expect(r.code).toBe(0);
		expect(r.output).toBe("");
	});

	it("lets a green check speak in live mode", () => {
		expect(run(call("live", "status"), buildWithChecker(0)).output).toContain(
			"CHECK-RAN",
		);
	});

	it("replays the held output and the advice on a failure", () => {
		const r = run(
			call("hold", "status", "  Fix: do the thing."),
			buildWithChecker(1),
		);

		expect(r.code).toBe(1);
		expect(r.output).toContain("CHECK-RAN");
		expect(r.output).toContain("Fix: do the thing.");
	});

	it("refuses with the checker's own code, keeping BROKEN distinguishable", () => {
		expect(run(call("hold", "status"), buildWithChecker(2)).code).toBe(2);
	});

	it("refuses with the literal code when one is declared", () => {
		expect(run(call("hold", "1"), buildWithChecker(2)).code).toBe(1);
	});

	it("warns and passes when the blob is not in the index, naming the check and the path, without running", () => {
		const r = run(call("hold", "status"), {
			committed: { "check.js": checker(1) },
		});

		expect(r.code).toBe(0);
		expect(r.output).toContain("skipped the demo check");
		expect(r.output).toContain("docs/a.md");
		expect(r.output).not.toContain("CHECK-RAN");
	});

	it("stages each blank-separated path whole", () => {
		const r = run(
			`staged_gate demo live status 'docs/a.md\t opt:docs/x.md  docs/b.md' 'node check.js "$sg_dir/a.md" "$sg_dir/b.md"' ""`,
			{
				committed: { "check.js": checker(0) },
				staged: { "docs/a.md": "A\n", "docs/b.md": "B\n" },
			},
		);

		expect(r.code).toBe(0);
		expect(r.output).toContain("ARG A\nARG B");
	});

	it("keeps a glob-shaped path literal rather than expanding it in the worktree (#5559)", () => {
		const r = run(call("live", "status").replace("docs/a.md", "docs/*.md"), {
			committed: { "check.js": checker(0), "docs/a.md": "A\n" },
		});

		expect(r.code).toBe(0);
		expect(r.output).toContain("docs/*.md");
		expect(r.output).not.toContain("CHECK-RAN");
	});

	it("returns cleanly from a green check rather than tripping sh -e", () => {
		const r = run(
			`${call("hold", "status")}\necho REACHED-THE-NEXT-GATE`,
			buildWithChecker(0),
		);

		expect(r.code).toBe(0);
		expect(r.output).toContain("REACHED-THE-NEXT-GATE");
	});
});

describe("armed (#1504)", () => {
	const arms = (pattern: string) =>
		`if armed ${shellQuote(pattern)}; then echo ARMED; else echo UNARMED; fi`;

	it("arms on a file moved OUT of the gate's prefix (mantahostels#2903, #1483)", () => {
		const { output } = run(`git mv docs/a.md elsewhere.md\n${arms("^docs/")}`, {
			committed: { "docs/a.md": "a\n" },
		});
		expect(output).toContain("ARMED");
		expect(output).not.toContain("UNARMED");
	});

	it("does not arm on a move with neither end in the prefix", () => {
		const { output } = run(`git mv notes/a.md notes/b.md\n${arms("^docs/")}`, {
			committed: { "notes/a.md": "a\n" },
		});
		expect(output).toContain("UNARMED");
	});

	it("arms on a non-ASCII path under the prefix (mantahostels#2869)", () => {
		const { output } = run(arms("^docs/"), {
			staged: { "docs/café.md": "x\n" },
		});
		expect(output).toContain("ARMED");
		expect(output).not.toContain("UNARMED");
	});

	it("does not arm on a non-ASCII path outside the prefix", () => {
		const { output } = run(arms("^docs/"), {
			staged: { "notes/café.md": "x\n" },
		});
		expect(output).toContain("UNARMED");
	});

	it("sets armed_paths to the matching paths alone", () => {
		const { output } = run(
			`armed '^docs/'; printf 'PATHS[%s]\\n' "$armed_paths"`,
			{ staged: { "docs/a.md": "x\n", "app/b.ts": "x\n" } },
		);
		expect(output).toContain("PATHS[docs/a.md]");
	});

	it("reads the staged list once per hook run", () => {
		const { output } = run(
			`armed '^docs/' || :
echo x > late.md; git add late.md
${arms("^late")}`,
			{ staged: { "docs/a.md": "x\n" } },
		);
		expect(output).toContain("UNARMED");
	});

	it("refuses the commit when git cannot read the staged list", () => {
		const { code, output } = run(
			`echo junk > bad-index
GIT_INDEX_FILE="$PWD/bad-index"; export GIT_INDEX_FILE
${arms("^docs/")}
echo REACHED`,
		);
		expect(code).toBe(1);
		expect(output).toContain("could not read this commit's staged paths");
		expect(output).not.toContain("REACHED");
	});
});
