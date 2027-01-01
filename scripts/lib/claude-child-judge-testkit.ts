import path from "node:path";
import { beforeEach } from "vitest";
import { childDirFixture, dir, run, seat } from "./claude-child-testkit.ts";
import {
	installJudgeFake,
	type JudgeFakePlan,
	readJudgeCalls,
} from "./gate-judge-fake.ts";
import { JUDGE_SCHEMA, judgeFlags } from "./gate-judge-mode.js";

export const judgeLog = () => path.join(dir, "judge-calls.jsonl");
export const JUDGE_SPEC = {
	model: "sonnet",
	effort: "medium",
	schema: JUDGE_SCHEMA,
};
export const JUDGE_FLAGS = judgeFlags(JUDGE_SPEC);
// guess, #8729
export const BOUND_MS = "60000";
export const judge = (ms = BOUND_MS, extra: Record<string, string> = {}) =>
	run(
		["judge", "--config-dir", seat, "--timeout-ms", ms, ...JUDGE_FLAGS],
		{ WFC_CLAUDE_BIN: path.join(dir, "claude-judge"), ...extra },
		"What waits does this body make?\n",
	);
export const readJudged = () => {
	const seen = readJudgeCalls(judgeLog()).at(-1);
	if (!seen) throw new Error("the judge child was never launched");
	return seen;
};

export const judgeFixture = () => {
	const judgeFake = installJudgeFake();
	childDirFixture();
	const write = (plan: JudgeFakePlan) =>
		judgeFake.write(path.join(dir, "claude-judge"), judgeLog(), plan);
	beforeEach(() => {
		write({ stdout: "child said hello\n" });
	});
	return write;
};
