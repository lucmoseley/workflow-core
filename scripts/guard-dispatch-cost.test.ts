// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertPin, callCost } from "./lib/call-cost-harness.js";
import {
	type CostFixture,
	defineCostFixture,
} from "./lib/hook-cost-testkit.ts";
import { SHIM_MARK } from "./lib/hook-shim.js";
import {
	HUSKY_LOOKUP,
	pinHooks,
	shimPaths,
	writeSetting,
} from "./lib/husky-shim.js";

const ENTRY = path.join(__dirname, "guard-dispatch.js");

const costFixture = defineCostFixture();

let fx: CostFixture;

beforeEach(() => {
	fx = costFixture("dispatch-cost-");
});

afterEach(() => {
	fs.rmSync(fx.dir, { recursive: true, force: true });
});

type Payload = Record<string, unknown>;

const dispatch = (payload: Payload) =>
	callCost(ENTRY, [], {
		cwd: fx.repo,
		env: fx.env,
		stdin: JSON.stringify({
			session_id: "sess-5338",
			transcript_path: path.join(fx.dir, "home", "transcript.jsonl"),
			cwd: fx.repo,
			...payload,
		}),
	});

const ls = { tool_name: "Bash", tool_input: { command: "ls" } };
const buildWrite = (rel = "notes.txt", content = "a note\n") => ({
	tool_name: "Write",
	tool_input: { file_path: path.join(fx.repo, rel), content },
});

describe("guard-dispatch.js's per-call cost under PreToolUse (#5338)", () => {
	it("keeps a plain Bash call within its load pin, and starts nothing", () => {
		const r = dispatch({ hook_event_name: "PreToolUse", ...ls });
		// #1497
		assertPin(r, {
			deny: {
				"lib/arbiter-core.js": "#2899",
				"lib/arbiter-store.js": "#2788",
				"lib/build-arbiter-command.js": "#6485",
				"lib/check.js": "#3566",
				"lib/commit-sha.js": "#4485",
				"lib/core-contract.js": "#4543",
				"lib/deny-capable.js": "#3272",
				"lib/echo-record.js": "#2787",
				"lib/git-file.js": "#5933",
				"lib/git-objects.js": "#3139",
				"lib/git-tree.js": "#3137",
				"lib/hook-envelope.js": "#2786",
				"lib/hook-events.js": "#3438",
				"lib/launch-route.js": "#5800",
				"lib/level-main.js": "#4248",
				"lib/live-tree-words.mts": "#8402",
				"lib/marker-root.js": "#2784",
				"lib/rule-emission.js": "#2786",
				"lib/rule-text.js": "#3137",
				"lib/scratch-stem.mts": "#7368",
				"lib/session-id.js": "#7393",
				"lib/suite-handoff.js": "#2931",
				"lib/sweep-budget.js": "#2790",
			},
			// measured 1046671, #7718
			maxBytes: 1_309_000,
		});
		expect(r.children).toEqual([]);
	});

	describe("starts nothing for a plain Bash call (#8531, #8561)", () => {
		const plantHusky = (line: string) => {
			const common = path.join(fx.repo, ".git");
			const { hooks, shim } = shimPaths(common);
			fs.mkdirSync(hooks, { recursive: true });
			fs.writeFileSync(shim, `#!/usr/bin/env sh\n${HUSKY_LOOKUP}\n`);
			fs.writeFileSync(
				path.join(fx.repo, ".husky", "pre-commit"),
				`#!/usr/bin/env sh\n${line}\n`,
			);
			return common;
		};
		const expectNoChild = () => {
			const r = dispatch({ hook_event_name: "PreToolUse", ...ls });
			expect(r.children).toEqual([]);
		};

		it("where install-hooks.js pinned husky's hooks", () => {
			expect(pinHooks(plantHusky("npm test"))).toBe("stock");
			expectNoChild();
		});

		it("in an adopter where install-hooks.js ran and .husky was set again", () => {
			const common = plantHusky(SHIM_MARK);
			pinHooks(common);
			writeSetting(common, ["core.hooksPath", ".husky"]);
			expectNoChild();
		});

		it.each([
			["an adopter pinned to .husky", ".husky", SHIM_MARK],
			["a stock husky never adopted", ".husky/_", "npm test"],
		])("in %s", (_, at, line) => {
			writeSetting(plantHusky(line), ["core.hooksPath", at]);
			expectNoChild();
		});
	});

	it("keeps a plain Write within its load pin, and starts these", () => {
		const r = dispatch({ hook_event_name: "PreToolUse", ...buildWrite() });
		// #1497
		assertPin(r, {
			deny: {
				"lib/arbiter-core.js": "#2899",
				"lib/core-contract.js": "#4543",
				"lib/deny-capable.js": "#3272",
				"lib/gh-binary.js": "#5564",
				"lib/git-objects.js": "#3139",
				"lib/hook-events.js": "#3438",
				"lib/level-main.js": "#4248",
				"lib/npm-options.js": "#6628",
				"lib/rule-emission.js": "#2786",
				"lib/rule-text.js": "#3137",
				"lib/session-id.js": "#7393",
				"lib/sleep-sync.mts": "#6148",
			},
			// measured 839853, #7718
			maxBytes: 1_050_000,
		});
		expect(r.children).toEqual([
			"git rev-parse",
			"node session-arbiter.js",
			"git rev-parse",
			"git -C",
			"git check-ignore",
			"git config",
		]);
	});

	it("keeps a Write of an ordinary program within its load pin, and starts these", () => {
		const r = dispatch({
			hook_event_name: "PreToolUse",
			...buildWrite("scripts/tool.js", "module.exports = {};\n"),
		});
		// #1497
		assertPin(r, {
			deny: {
				"lib/arbiter-core.js": "#2899",
				"lib/core-contract.js": "#4543",
				"lib/deny-capable.js": "#3272",
				"lib/gh-binary.js": "#5564",
				"lib/git-objects.js": "#3139",
				"lib/level-main.js": "#4248",
				"lib/local-requires.js": "#6170",
				"lib/npm-options.js": "#6628",
				"lib/session-id.js": "#7393",
				"lib/sleep-sync.mts": "#6148",
			},
			// measured 924781, #7718
			maxBytes: 1_156_000,
		});
		expect(r.children).toEqual([
			"git rev-parse",
			"node session-arbiter.js",
			"git rev-parse",
			"git -C",
			"git check-ignore",
			"git config",
		]);
	});
	it("keeps a Bash call only naming git within its load pin, and starts these (#6075)", () => {
		const r = dispatch({
			hook_event_name: "PreToolUse",
			tool_name: "Bash",
			tool_input: { command: 'grep -n "git log" notes.txt' },
		});
		assertPin(r, {
			deny: {
				"lib/after-commit-notice.js": "#6226",
				"lib/check.js": "#3566",
				"lib/core-contract.js": "#4543",
				"lib/deny-capable.js": "#3272",
				"lib/echo-record.js": "#2787",
				"lib/git-file.js": "#5933",
				"lib/guard-fires.js": "#8585",
				"lib/hook-envelope.js": "#2786",
				"lib/hook-events.js": "#3438",
				"lib/issue-gate.js": "#8585",
				"lib/launch-route.js": "#5800",
				"lib/level-main.js": "#4248",
				"lib/part-suite-peak.js": "#5366",
				"lib/refill-decide.js": "#5293",
				"lib/rule-emission.js": "#2786",
				"lib/run-memory.js": "#5175",
				"lib/scratch-stem.mts": "#7368",
				"lib/seat-reading.js": "#5940",
				"lib/suite-handoff.js": "#2931",
				"lib/sweep-budget.js": "#2790",
				"lib/test-file-timings.js": "#2770",
				"lib/tree-drift.js": "#1464",
				"lib/vitest-runner.mts": "#6140",
			},
			// measured 1276601, #8585
			maxBytes: 1_596_000,
		});
		expect(r.children).toEqual(["git rev-parse"]);
	});
	it("keeps a code-review Skill call within its load pin, and starts nothing", () => {
		const r = dispatch({
			hook_event_name: "PreToolUse",
			tool_name: "Skill",
			tool_input: { skill: "code-review" },
		});
		assertPin(r, {
			deny: {
				"lib/arbiter-core.js": "#2899",
				"lib/arbiter-store.js": "#2792",
				"lib/commit-sha.js": "#4049",
				"lib/core-contract.js": "#4543",
				"lib/deny-capable.js": "#3272",
				"lib/gh-binary.js": "#5564",
				"lib/git-objects.js": "#3139",
				"lib/git-tree.js": "#3137",
				"lib/hook-events.js": "#3438",
				"lib/npm-options.js": "#6628",
				"lib/rule-emission.js": "#2786",
				"lib/rule-text.js": "#3137",
				"lib/scratch-stem.mts": "#7368",
				"lib/sleep-sync.mts": "#6148",
			},
			// measured 781908, #7718
			maxBytes: 978_000,
		});
		expect(r.children).toEqual([]);
	});
});

describe("guard-dispatch.js's per-call cost under PostToolUse (#5338)", () => {
	it("keeps a plain Bash call within its load pin, and starts these", () => {
		const r = dispatch({
			hook_event_name: "PostToolUse",
			...ls,
			tool_response: {
				stdout: "README.md\n",
				stderr: "",
				interrupted: false,
				isImage: false,
			},
		});
		// #1497
		assertPin(r, {
			deny: {
				"lib/agent-liveness.js": "#8585",
				"lib/arbiter-store.js": "#8585",
				"lib/core-contract.js": "#6219",
				"lib/deny-capable.js": "#3272",
				"lib/session-scope.js": "#8664",
				"lib/git-file.js": "#5933",
				"lib/git-tree.js": "#3137",
				"lib/hook-envelope.js": "#2786",
				"lib/hook-events.js": "#3438",
				"lib/npm-options.js": "#6628",
				"lib/part-suite-peak.js": "#5366",
				"lib/refill-decide.js": "#5293",
				"lib/rule-emission.js": "#2786",
				"lib/rule-text.js": "#3137",
				"lib/run-memory.js": "#5175",
				"lib/scratch-stem.mts": "#7368",
				"lib/seat-reading.js": "#5940",
				"lib/shell-parse.js": "#8585",
				"lib/suite-handoff.js": "#3632",
				"lib/test-file-timings.js": "#2770",
				"lib/tree-drift.js": "#1464",
				"lib/vitest-runner.mts": "#6140",
			},
			// measured 417368, #8585
			maxBytes: 522_000,
		});
		expect(r.children).toEqual([
			"git ls-files",
			"git hash-object",
			"git rev-parse",
		]);
	});

	it("keeps a Bash call running gh within its load pin, and starts what a plain one does (#6684)", () => {
		const response = {
			stdout: "",
			stderr: "",
			interrupted: false,
			isImage: false,
		};
		const plain = dispatch({
			hook_event_name: "PostToolUse",
			...ls,
			tool_response: response,
		});
		const r = dispatch({
			hook_event_name: "PostToolUse",
			tool_name: "Bash",
			tool_input: { command: "gh issue view 7" },
			tool_response: response,
		});
		assertPin(r, {
			deny: {
				"lib/agent-liveness.js": "#8585",
				"lib/arbiter-store.js": "#8585",
				"lib/core-contract.js": "#6219",
				"lib/deny-capable.js": "#3272",
				"lib/session-scope.js": "#8664",
				"lib/git-file.js": "#5933",
				"lib/git-tree.js": "#3137",
				"lib/hook-envelope.js": "#2786",
				"lib/hook-events.js": "#3438",
				"lib/npm-options.js": "#6628",
				"lib/part-suite-peak.js": "#5366",
				"lib/refill-decide.js": "#5293",
				"lib/rule-emission.js": "#2786",
				"lib/rule-text.js": "#3137",
				"lib/run-memory.js": "#5175",
				"lib/scratch-stem.mts": "#7368",
				"lib/seat-reading.js": "#5940",
				"lib/suite-handoff.js": "#3632",
				"lib/test-file-timings.js": "#2770",
				"lib/tree-drift.js": "#1464",
				"lib/vitest-runner.mts": "#6140",
			},
			// measured 1062416, #8585
			maxBytes: 1_328_000,
		});
		expect(r.children).toEqual(plain.children);
	});

	it("starts one gh issue view per created issue, and no shell, on a gh issue create (#6704)", () => {
		const response = {
			stdout: "https://github.com/o/r/issues/7\n",
			stderr: "",
			interrupted: false,
			isImage: false,
		};
		const plain = dispatch({
			hook_event_name: "PostToolUse",
			...ls,
			tool_response: response,
		});
		const gh = path.join(fx.dir, "gh");
		fs.writeFileSync(gh, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
		fx.env.WFC_GH = gh;
		const r = dispatch({
			hook_event_name: "PostToolUse",
			tool_name: "Bash",
			tool_input: { command: "gh issue create -t x -b y" },
			tool_response: response,
		});
		expect(r.children).toEqual([...plain.children, "gh issue"]);
	});

	it("keeps a plain Write within its load pin, and starts these", () => {
		const call = buildWrite();
		fs.writeFileSync(call.tool_input.file_path, call.tool_input.content);
		const r = dispatch({
			hook_event_name: "PostToolUse",
			...call,
			tool_response: {
				type: "create",
				filePath: call.tool_input.file_path,
				content: call.tool_input.content,
				structuredPatch: [],
			},
		});
		// #1497
		assertPin(r, {
			deny: {
				"lib/after-commit-notice.js": "#6226",
				"lib/agent-liveness.js": "#8585",
				"lib/arbiter-store.js": "#8585",
				"lib/baseline-cache.mts": "#6226",
				"lib/core-contract.js": "#4543",
				"lib/deny-capable.js": "#3272",
				"lib/session-scope.js": "#8664",
				"lib/fault-diff.js": "#1801",
				"lib/fault-profiles.js": "#2975",
				"lib/git-file.js": "#5933",
				"lib/git-options.js": "#5933",
				"lib/git-tree.js": "#3137",
				"lib/hook-events.js": "#3438",
				"lib/if-clause.js": "#3224",
				"lib/notify-report.js": "#1974",
				"lib/part-suite-peak.js": "#5366",
				"lib/plugin-tree.js": "#2787",
				"lib/refill-decide.js": "#5293",
				"lib/rule-emission.js": "#2786",
				"lib/rule-text.js": "#3137",
				"lib/run-memory.js": "#5175",
				"lib/scratch-stem.mts": "#7368",
				"lib/seat-reading.js": "#5940",
				"lib/shell-parse.js": "#7513",
				"lib/suite-handoff.js": "#3632",
				"lib/test-file-timings.js": "#2770",
				"lib/tree-drift.js": "#1464",
				"lib/tree-listing.mts": "#6237",
				"lib/vitest-runner.mts": "#6140",
			},
			// measured 644316, #8585
			maxBytes: 806_000,
		});
		expect(r.children).toEqual(["git rev-parse"]);
	});
});
