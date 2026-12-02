// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freshSandbox } from "./arbiter-testkit.ts";
import {
	buildToolCall,
	latchesAt,
	runCore,
	splitCheckout,
} from "./guard-core-testkit.ts";
import { treePorts } from "./guard-host-ports.js";
import { fakeKitContext } from "./kit-context-fake.ts";
import { readRuleText } from "./rule-text.js";
import { COLLECTED_TEST, isTestKind } from "./test-kind.mts";
import { decide } from "./test-rules-inject.js";

let dir: string;
let repo: string;

beforeAll(() => {
	dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "test-rules-")));
	repo = path.join(dir, "repo");
	fs.mkdirSync(repo);
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const judged = (file: string) =>
	decide(
		`${repo}/${file}`,
		fakeKitContext({
			...treePorts(repo),
			env: {},
			exists: () => false,
			isFile: () => false,
			session: "s-fake",
			tree: () => treePorts(repo),
		}),
	);

const RULES = {
	injectRules: ["test-run-cost", "test-time-seam", "test-reads-visible"],
};

describe("a test-file write", () => {
	it("is handed §X8, §X9 and §X10, in that order", () => {
		expect(judged("scripts/foo.test.ts")).toEqual(RULES);
	});

	it.each([
		"app/a.test.jsx",
		"scripts/test_foo.py",
		"lib/fixtures/data.json",
		"lib/stubs/gh.js",
		"lib/fake-clock.js",
		"scripts/lib/run-harness.js",
		"pkg/a.test.py",
		"src/a.spec.ts",
	])(
		"is handed them on %s, a path base §X binds or a runner collects (#2101, #2109)",
		(file) => {
			expect(isTestKind(file) || COLLECTED_TEST.test(file)).toBe(true);
			expect(judged(file)).toEqual(RULES);
		},
	);

	it("is handed them on a mid-path `..` that stays inside the checkout (#2546)", () => {
		expect(judged("sub/../tests/a.ts")).toEqual(RULES);
	});
});

describe("any other write", () => {
	it.each([
		"docs/notes.md",
		"x.ipynb",
		"docs/latest.md",
		"scripts/stubborn.js",
		"lib/inspect.ts",
	])("is handed nothing on %s, a path the shared predicate refuses", (file) => {
		expect(judged(file)).toBeNull();
	});

	it.each(["../tests/notes.md", "sub/../../tests/a.ts"])(
		"is handed nothing on %s, a write outside the checkout (#2101, #2546)",
		(file) => {
			expect(judged(file)).toBeNull();
		},
	);
});

describe("a test write from a session in its own worktree (#4242)", () => {
	let at: { main: string; worktree: string };
	freshSandbox((sb) => {
		at = splitCheckout(path.join(sb.dir, "split"));
	});

	const told = (worktree?: string) =>
		runCore(
			"inject-test-rules",
			buildToolCall("Write", {
				file_path: path.join(at.worktree, "tests", "a.ts"),
				content: "x\n",
			}),
			{ root: at.main, worktree },
		).output?.additionalContext ?? "";

	it("hands the rules on a test named by its path in the worktree, latched at the main checkout", () => {
		expect(told(at.worktree)).toContain(readRuleText("test-run-cost"));
		expect(latchesAt(at.main)).not.toEqual([]);
		expect(latchesAt(at.worktree)).toEqual([]);
	});

	it("is silent on the same file judged from the main checkout, where it lies outside the tree", () => {
		expect(told()).toBe("");
	});
});
