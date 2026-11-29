// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { NOT_A_TREE_VERDICT, newestVerdictRuns } from "./ci-verdict.js";

const ROOT = path.join(__dirname, "..", "..");

const buildRun = (
	workflowName: string,
	headSha: string,
	conclusion: string,
) => ({
	workflowName,
	headSha,
	conclusion,
});

it.each(["Named rerun", "Landing quiet 14h", "Queue ref waiting 2h"])(
	"skips a newer red %s and keys on the CI run behind it (#4676)",
	(name) => {
		const ci = buildRun("CI", "aaa", "success");
		expect(newestVerdictRuns([buildRun(name, "bbb", "failure"), ci])).toEqual([
			ci,
		]);
	},
);

it("keys on a newer red run of a workflow that judges the tree", () => {
	const red = buildRun("CI", "bbb", "failure");
	expect(newestVerdictRuns([red, buildRun("CI", "aaa", "success")])).toEqual([
		red,
	]);
});

it.each([
	".github/workflows/bisect.yml",
	".github/workflows/named-rerun.yml",
	".github/workflows/landing-quiet.yml",
	".github/workflows/queue-wait.yml",
	".github/workflows/warm-caches.yml",
])("denylists %s by the name GitHub reports for it", (file) => {
	const name = fs
		.readFileSync(path.join(ROOT, file), "utf8")
		.match(/^name: (.+)$/m)?.[1];
	expect(NOT_A_TREE_VERDICT.has(name ?? "")).toBe(true);
});
