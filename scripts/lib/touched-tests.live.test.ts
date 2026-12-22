// @vitest-environment node
import { execFileSync } from "node:child_process";
import path from "node:path";
import { expect, it } from "vitest";
import { escapeRe } from "./regex-group.mts";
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
		timeBound: () => null,
	}).files;
}

function family(prefix: string): string[] {
	const files = execFileSync(
		"git",
		["ls-files", `scripts/${prefix}*.test.ts`],
		{
			cwd: ROOT,
			encoding: "utf8",
		},
	)
		.split("\n")
		.filter((f) =>
			new RegExp(`^scripts/${escapeRe(prefix)}(-[\\w-]+)?\\.test\\.ts$`).test(
				f,
			),
		);
	expect(files).toContain(`scripts/${prefix}.test.ts`);
	return files;
}

it("the guard-registry anchors select the check-guard-registry family and the anchors-merge test", () => {
	expect(selectedBy(".claude/guard-registry-anchors.json")).toEqual(
		[
			...family("check-guard-registry"),
			"scripts/lib/registry-anchors-merge.test.ts",
		].sort(),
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
	expect(selectedBy("scripts/instruction-surface-anchors.json")).toEqual(
		[
			...family("check-instruction-surface"),
			"scripts/lib/generated-rule-copies.test.ts",
		].sort(),
	);
});
