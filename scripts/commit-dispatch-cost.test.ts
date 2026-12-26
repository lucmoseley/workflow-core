// @vitest-environment node
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertPin, callCostAsync } from "./lib/call-cost-harness.js";
import {
	type CommitFixture,
	defineCommitFixture,
} from "./lib/hook-cost-testkit.ts";

const HUSKY = path.resolve(__dirname, "..", ".husky");

const commitFixture = defineCommitFixture();

let c: CommitFixture;

beforeEach(() => {
	c = commitFixture("commit-dispatch-cost-");
});

afterEach(() => c.remove());

const dispatcher = (name: string, args: string[] = []) =>
	callCostAsync(path.join(__dirname, name), args, {
		cwd: c.wt.wt,
		env: {
			...c.env,
			PATH: `${path.join(c.fx.repo, "node_modules", ".bin")}:${c.env.PATH}`,
		},
		allowStderr: true,
	});

describe("the git-hook dispatchers' cost on an ordinary commit (#5338)", () => {
	it("keeps precommit-dispatch.js within its load pin, and starts these", async () => {
		const r = await dispatcher("precommit-dispatch.js");
		// #1497
		assertPin(r, {
			deny: {
				"lib/baseline-cache.mts": "#6226",
				"lib/code-edges.js": "#5178",
				"lib/core-owned-files.js": "#8267",
				"lib/fail-open-logger.js": "#6228",
				"lib/fault-diff.js": "#1801",
				"lib/fault-profiles.js": "#2975",
				"lib/left-behind.js": "#6010",
				"lib/level-main.js": "#4248",
				"lib/notify-report.js": "#1974",
				"lib/plugin-tree.js": "#5296",
				"lib/refill-decide.js": "#5293",
				"lib/shell-dirs.js": "#5082",
				"lib/shell-parse.js": "#4863",
				"lib/sleep-sync.mts": "#6148",
				"lib/suite-output.js": "#6008",
				"lib/tree-listing.mts": "#6237",
				"lib/verdict-probe.js": "#6007",
			},
			// measured 932167, #7718
			maxBytes: 1_166_000,
		});
		expect(r.children).toEqual([
			"git rev-parse",
			"git rev-parse",
			"git -c",
			"git write-tree",
			"git cat-file",
			"git cat-file",
		]);
	});

	it("keeps prepare-commit-msg-dispatch.js within its load pin, and starts these", async () => {
		c.stamped();
		const r = await dispatcher("prepare-commit-msg-dispatch.js", [
			"--husky",
			HUSKY,
			c.message,
			"message",
		]);
		// #1497
		assertPin(r, {
			deny: {
				"lib/arbiter-core.js": "#1044",
				"lib/baseline-cache.mts": "#6226",
				"lib/code-edges.js": "#5178",
				"lib/fail-open-logger.js": "#5208",
				"lib/fault-diff.js": "#1801",
				"lib/fault-profiles.js": "#2975",
				"lib/gh-binary.js": "#5564",
				"lib/home-path.js": "#7288",
				"lib/merge-heads.js": "#4582",
				"lib/notify-report.js": "#1974",
				"lib/read-fd.js": "#4017",
				"lib/review-hold.js": "#5153",
				"lib/tree-listing.mts": "#6237",
			},
			// measured 257266, #7718
			maxBytes: 322_000,
		});
		expect(r.children).toEqual([
			"git rev-parse",
			"git write-tree",
			"git config",
		]);
	});

	it("keeps commit-msg-dispatch.js within its load pin, and starts these", async () => {
		const r = await dispatcher("commit-msg-dispatch.js", [c.message]);
		// #1497
		assertPin(r, {
			deny: {
				"lib/arbiter-core.js": "#1044",
				"lib/baseline-cache.mts": "#6226",
				"lib/code-edges.js": "#5178",
				"lib/delegated-decision.js": "#8472",
				"lib/deny-capable.js": "#3272",
				"lib/fault-diff.js": "#1801",
				"lib/fault-profiles.js": "#2975",
				"lib/gh-binary.js": "#5564",
				"lib/home-path.js": "#7288",
				"lib/if-clause.js": "#3224",
				"lib/merge-heads.js": "#4582",
				"lib/notify-report.js": "#1974",
				"lib/read-fd.js": "#4017",
				"lib/ruling-anchors.mts": "#8372",
				"lib/rulings-cli.mts": "#8472",
				"lib/rulings-shown.mts": "#8553",
				"lib/rulings-touches.mts": "#8553",
				"lib/sleep-sync.mts": "#6148",
				"lib/test-pass-marker.js": "#7798",
				"lib/tree-listing.mts": "#6237",
			},
			// measured 278611, #7718
			maxBytes: 349_000,
		});
		expect(r.children).toEqual([
			"git rev-parse",
			"git config",
			"git config",
			"git rev-parse",
			"git -c",
			"git config",
			// #8175
			"git diff",
			// #8219
			"git show",
			"git rev-parse",
			"git -c",
		]);
	});

	it("keeps post-commit-dispatch.js within its load pin, and starts these", async () => {
		c.committed();
		const r = await dispatcher("post-commit-dispatch.js");
		// #1497
		assertPin(r, {
			deny: {
				"lib/check.js": "#5208",
				"lib/core-contract.js": "#6219",
				"lib/git-file.js": "#5933",
				"lib/held-unit.js": "#4495",
				"lib/outstanding-line.js": "#4495",
				"lib/part-suite-peak.js": "#5366",
				"lib/queue-lander.js": "#4458",
				"lib/refill-decide.js": "#5293",
				"lib/run-memory.js": "#5175",
				"lib/seat-reading.js": "#5940",
				"lib/suite-handoff.js": "#3632",
				"lib/test-file-timings.js": "#2770",
				"lib/tree-drift.js": "#1464",
				"lib/tsc-seed.mts": "#6355",
				"lib/tsc-slot.js": "#7499",
				"lib/user-scope.js": "#4707",
				"lib/vitest-runner.mts": "#6140",
			},
			// measured 729808, #7718
			maxBytes: 913_000,
		});
		expect(r.children).toEqual([
			"git -C",
			"git symbolic-ref",
			"git rev-parse",
			"git rev-parse",
			"git rev-parse",
			"git rev-parse",
			"git rev-parse",
			"git rev-list",
			"git rev-parse",
			"git rev-parse",
			"git -c",
			"git rev-parse",
			"git rev-parse",
			"git -C",
			"sh -c",
			"git -C",
			"git reflog",
			"git diff-tree",
			"git rev-parse",
			"node after-commit-run.mts",
		]);
	});
});
