import fs from "node:fs";
import path from "node:path";
import { fileReach } from "./file-reach.js";
import { noop } from "./noop.js";

export const ROOT = path.resolve(__dirname, "..", "..");

export const MARKER = /code-edges (loads|caller): /;

export const DECLARING: Record<string, string> = {
	"scripts/check-guard-registry.test.ts": path.join(
		ROOT,
		"scripts/check-guard-registry.test.ts",
	),
	"scripts/guard-uncommitted-work.test.ts": path.join(
		ROOT,
		"scripts/guard-uncommitted-work.test.ts",
	),
	"scripts/hook-registrations.test.ts": path.join(
		ROOT,
		"scripts/hook-registrations.test.ts",
	),
	"scripts/lib/adopter-landing-testkit.ts": path.join(
		ROOT,
		"scripts/lib/adopter-landing-testkit.ts",
	),
	"scripts/lib/census-commit-testkit.ts": path.join(
		ROOT,
		"scripts/lib/census-commit-testkit.ts",
	),
	"scripts/lib/check-doc-map-testkit.ts": path.join(
		ROOT,
		"scripts/lib/check-doc-map-testkit.ts",
	),
	"scripts/lib/check-format-staged-testkit.ts": path.join(
		ROOT,
		"scripts/lib/check-format-staged-testkit.ts",
	),
	"scripts/lib/count-guard-fires-testkit.ts": path.join(
		ROOT,
		"scripts/lib/count-guard-fires-testkit.ts",
	),
	"scripts/lib/doc-map-budget-testkit.ts": path.join(
		ROOT,
		"scripts/lib/doc-map-budget-testkit.ts",
	),
	"scripts/lib/doc-map-gate-program-testkit.ts": path.join(
		ROOT,
		"scripts/lib/doc-map-gate-program-testkit.ts",
	),
	"scripts/lib/file-morning-review-testkit.ts": path.join(
		ROOT,
		"scripts/lib/file-morning-review-testkit.ts",
	),
	"scripts/lib/guard-core-load.js": path.join(
		ROOT,
		"scripts/lib/guard-core-load.js",
	),
	"scripts/lib/guard-dispatch-testkit.ts": path.join(
		ROOT,
		"scripts/lib/guard-dispatch-testkit.ts",
	),
	"scripts/lib/guard-inventory-testkit.ts": path.join(
		ROOT,
		"scripts/lib/guard-inventory-testkit.ts",
	),
	"scripts/lib/guard-judge.js": path.join(ROOT, "scripts/lib/guard-judge.js"),
	"scripts/lib/guard-unpushed-commits-testkit.ts": path.join(
		ROOT,
		"scripts/lib/guard-unpushed-commits-testkit.ts",
	),
	"scripts/lib/headless-sessions-testkit.ts": path.join(
		ROOT,
		"scripts/lib/headless-sessions-testkit.ts",
	),
	"scripts/lib/hook-bound-prepare-commit-msg.test.ts": path.join(
		ROOT,
		"scripts/lib/hook-bound-prepare-commit-msg.test.ts",
	),
	"scripts/lib/host-git-guard/git": path.join(
		ROOT,
		"scripts/lib/host-git-guard/git",
	),
	"scripts/lib/issue-close-census-testkit.ts": path.join(
		ROOT,
		"scripts/lib/issue-close-census-testkit.ts",
	),
	"scripts/lib/issue-close-testkit.ts": path.join(
		ROOT,
		"scripts/lib/issue-close-testkit.ts",
	),
	"scripts/lib/precommit-dispatch-testkit.ts": path.join(
		ROOT,
		"scripts/lib/precommit-dispatch-testkit.ts",
	),
	"scripts/lib/precommit-row-pool.mts": path.join(
		ROOT,
		"scripts/lib/precommit-row-pool.mts",
	),
	"scripts/lib/staged-gate-testkit.ts": path.join(
		ROOT,
		"scripts/lib/staged-gate-testkit.ts",
	),
	"scripts/lib/round-check-testkit.ts": path.join(
		ROOT,
		"scripts/lib/round-check-testkit.ts",
	),
	"scripts/lib/stop-guards-queued-job-testkit.ts": path.join(
		ROOT,
		"scripts/lib/stop-guards-queued-job-testkit.ts",
	),
	"scripts/lost-deny-rates.test.ts": path.join(
		ROOT,
		"scripts/lost-deny-rates.test.ts",
	),
	"scripts/session-checkout-land-merge.test.ts": path.join(
		ROOT,
		"scripts/session-checkout-land-merge.test.ts",
	),
	"scripts/session-checkout-land-review.test.ts": path.join(
		ROOT,
		"scripts/session-checkout-land-review.test.ts",
	),
	"scripts/session-checkout-land-store.test.ts": path.join(
		ROOT,
		"scripts/session-checkout-land-store.test.ts",
	),
	"scripts/stale-ticket-run.test.ts": path.join(
		ROOT,
		"scripts/stale-ticket-run.test.ts",
	),
	"vitest.setup.ts": path.join(ROOT, "vitest.setup.ts"),
};

export const reach = (at: string, text: string) =>
	fileReach(at, text, noop, null);

export interface MarkerLine {
	line: string;
	kind: "loads" | "caller";
	words: string[];
	without: string;
	isDeclaration: boolean;
}

export function readMarkerLines(at: string): MarkerLine[] {
	const text = fs.readFileSync(at, "utf8");
	const whole = JSON.stringify(reach(at, text));
	const lines = text.split("\n");
	return lines.flatMap((line, i) => {
		const m = MARKER.exec(line);
		if (!m) return [];
		const without = [...lines.slice(0, i), ...lines.slice(i + 1)].join("\n");
		return [
			{
				line,
				kind: m[1] === "caller" ? "caller" : "loads",
				words: line
					.slice((m.index ?? 0) + m[0].length)
					.trim()
					.split(/\s+/),
				without,
				isDeclaration: JSON.stringify(reach(at, without)) !== whole,
			},
		];
	});
}
