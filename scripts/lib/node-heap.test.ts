// @vitest-environment node

import path from "node:path";
import { describe, expect, it } from "vitest";
import { freshSandbox } from "./arbiter-testkit.ts";
import {
	buildToolCall,
	latchesAt,
	runCore,
	splitCheckout,
} from "./guard-core-testkit.ts";
import { decide } from "./node-heap.js";
import { readRuleText } from "./rule-text.js";

describe("a command touching the heap flag is handed the rule", () => {
	it.each([
		["export NODE_OPTIONS=--max-old-space-size=8192", "a raise"],
		[
			"sed -i 's/max-old-space-size=4096//' ~/.bashrc",
			"a removal from ~/.bashrc",
		],
		["node --max_old_space_size=6144 build.js", "V8's underscore spelling"],
	])("%s — %s", (command) => {
		expect(decide(command)).toEqual({ injectRules: ["node-heap"] });
	});
});

describe("it stays silent off the flag", () => {
	it.each([
		["echo $NODE_OPTIONS", "reads NODE_OPTIONS, names no heap flag"],
		["npm run build", "an unrelated command"],
		["node --max-semi-space-size=64 old.js", "another V8 heap flag"],
	])("%s — %s", (command) => {
		expect(decide(command)).toBeNull();
	});
});

describe("the rule carries its operative clauses", () => {
	it.each([
		["4096 STAYS: never remove it and never raise it", "the rule itself"],
		["cut concurrent sessions instead", "what to do instead"],
		["enlarges what one runaway can take down", "why the cap stays"],
		["is not a raise", "a per-command lowering is allowed"],
	])("names %s — %s", (clause) => {
		expect(readRuleText("node-heap").replace(/\s+/g, " ")).toContain(clause);
	});
});

describe("a heap flag from a session in its own worktree (#4242)", () => {
	let at: { main: string; worktree: string };
	freshSandbox((sb) => {
		at = splitCheckout(path.join(sb.dir, "split"));
	});

	const fromWorktree = () =>
		runCore(
			"guard-node-heap",
			buildToolCall("Bash", {
				command: "NODE_OPTIONS=--max-old-space-size=2048 node x.js",
			}),
			{
				root: at.main,
				worktree: at.worktree,
			},
		).output?.additionalContext ?? "";

	it("hands the rule once, latched in the main checkout's marker store", () => {
		const rule = readRuleText("node-heap");
		expect(fromWorktree()).toContain(rule);
		expect(latchesAt(at.main).length).toBe(1);
		expect(latchesAt(at.worktree)).toEqual([]);
		expect(fromWorktree()).not.toContain(rule);
	});
});
