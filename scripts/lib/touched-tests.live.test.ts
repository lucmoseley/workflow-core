// @vitest-environment node
import { execFileSync } from "node:child_process";
import path from "node:path";
import { expect, it } from "vitest";
import { selectTouched } from "./touched-tests.js";

const ROOT = path.resolve(__dirname, "../..");

function selectedBy(file: string): string[] {
	execFileSync("git", ["ls-files", "--error-unmatch", file], {
		cwd: ROOT,
		stdio: "ignore",
	});
	return selectTouched(ROOT, {
		ownWork: { paths: [file], dropped: [], carriesUntracked: true },
		renderEdges: () => ({}),
	}).files;
}

it("the guard-registry anchors select the check-guard-registry family and the anchors-merge test", () => {
	const files = selectedBy(".claude/guard-registry-anchors.json");
	const family = execFileSync(
		"git",
		["ls-files", "scripts/check-guard-registry*.test.ts"],
		{ cwd: ROOT, encoding: "utf8" },
	)
		.split("\n")
		.filter((f) =>
			/^scripts\/check-guard-registry(-[\w-]+)?\.test\.ts$/.test(f),
		);
	expect(family).toContain("scripts/check-guard-registry.test.ts");
	expect(files).toEqual(
		[...family, "scripts/lib/registry-anchors-merge.test.ts"].sort(),
	);
});

it("the read-edge manifest selects the generated-rule-copies test", () => {
	expect(selectedBy("docs/test-read-edges.json")).toEqual([
		"scripts/lib/generated-rule-copies.test.ts",
	]);
});

it("a lib in a copied program's closure selects that program's test (#5855)", () => {
	expect(selectedBy("scripts/lib/jev-gateway.js")).toContain(
		"scripts/guard-jev-advisory.test.ts",
	);
});

it("the instruction-surface anchors select their checker tests and the generated-rule-copies test", () => {
	expect(selectedBy("scripts/instruction-surface-anchors.json")).toEqual([
		"scripts/check-instruction-surface-cost.test.ts",
		"scripts/check-instruction-surface-git.test.ts",
		"scripts/check-instruction-surface-reanchor-replayed.test.ts",
		"scripts/check-instruction-surface-reanchor-stops.test.ts",
		"scripts/check-instruction-surface-reanchor-uncommitted.test.ts",
		"scripts/check-instruction-surface-replay-anchor.test.ts",
		"scripts/check-instruction-surface-touched-by-broken.test.ts",
		"scripts/check-instruction-surface-touched-by-closure.test.ts",
		"scripts/check-instruction-surface-touched-by-own.test.ts",
		"scripts/check-instruction-surface-touched-by-payloads.test.ts",
		"scripts/check-instruction-surface-touched-by-reach-reads.test.ts",
		"scripts/check-instruction-surface-touched-by.test.ts",
		"scripts/check-instruction-surface-verdicts.test.ts",
		"scripts/check-instruction-surface.test.ts",
		"scripts/lib/generated-rule-copies.test.ts",
	]);
});
