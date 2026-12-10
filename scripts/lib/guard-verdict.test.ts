// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	deny,
	denyText,
	open,
	ruleOrFallback,
	walkVerdict,
} from "./guard-verdict.js";
import { noop } from "./noop.js";
import type { Command } from "./shell-parse.js";
import { parseCommand, walkCommands } from "./shell-parse.js";

const WALK = {
	judged: null,
	cwd: "/repo",
	fallbackCwd: "/repo",
	vars: {},
	isDir: () => true,
};

const ctx = { corePaths: (t: string) => t.replaceAll("@P@", "/root") };

const buildEchoed = (segment: string) => ({ segment, spans: [] });

const VERDICT_PORTS = {
	...WALK,
	...ctx,
	ruleText: (id: string) => `the ${id} rule`,
	docPath: (name: string) => name,
};

describe("walkVerdict", () => {
	it("answers the walk's refusal of a fallback-read command with the shared deny (#7141)", () => {
		const out = walkVerdict(
			parseCommand('x="a\nb"; echo hi; echo "\ngit s"', [], {}),
			noop,
			{ ...VERDICT_PORTS, judged: (cmd: Command) => cmd.words[1] === "hi" },
		);
		expect(out).toEqual({
			deny: "The parser could read this part only by guessing, where it reads a multi-line command one line at a time (rule:parse-fallback): echo hi\n\nthe parse-fallback rule",
		});
	});

	it("answers the first Stop's decision, judging no command after it", () => {
		const seen: string[] = [];
		const out = walkVerdict(
			parseCommand("echo a; echo b; echo c", [], {}),
			(cmd: Command) => {
				seen.push(cmd.words[1] ?? "");
				if (cmd.words[1] === "b") deny(ctx, cmd, "no: @CMD@");
			},
			VERDICT_PORTS,
		);
		expect(out).toEqual({ deny: "no: echo b" });
		expect(seen).toEqual(["a", "b"]);
	});

	it("answers undefined where the walk runs to its end, and null for a fail-open", () => {
		const judged: string[] = [];
		expect(
			walkVerdict(
				parseCommand("echo a; echo b", [], {}),
				(cmd: Command) => judged.push(cmd.segment),
				VERDICT_PORTS,
			),
		).toBeUndefined();
		expect(judged).toHaveLength(2);
		const logs: string[] = [];
		const out = walkVerdict(
			parseCommand("echo a", [], {}),
			() => open({ log: (w: string) => logs.push(w) }, "unread — allowed"),
			VERDICT_PORTS,
		);
		expect(out).toBeNull();
		expect(logs).toEqual(["unread — allowed"]);
	});

	it("lets any other throw through", () => {
		expect(() =>
			walkVerdict(
				parseCommand("echo a", [], {}),
				() => {
					throw new Error("broke");
				},
				VERDICT_PORTS,
			),
		).toThrow("broke");
	});
});

describe("denyText", () => {
	it("splices a segment holding & or $& as typed, never as a replacement pattern", () => {
		expect(denyText(ctx, buildEchoed("foo & bar $& baz"), "ran: @CMD@")).toBe(
			"ran: foo & bar $& baz",
		);
	});

	it("splices a segment holding a backslash as typed", () => {
		expect(denyText(ctx, buildEchoed("a\\b"), "ran: @CMD@")).toBe("ran: a\\b");
	});

	it("splices the segment as unmask shows it, after the path rewrite", () => {
		const echoed: Command[] = [];
		walkCommands(
			parseCommand("gh issue edit 1 --body @P@ 'quoted'", [], {}),
			(c: Command) => {
				echoed.push(c);
			},
			WALK,
		);
		expect(
			denyText(ctx, echoed[0] ?? buildEchoed(""), "@P@ refuses @CMD@ @CMD@"),
		).toBe(
			'/root refuses gh issue edit 1 --body @P@ "…" gh issue edit 1 --body @P@ "…"',
		);
	});

	it("splices the verbatim text unrespelled, and neither splice into the other (#6310)", () => {
		expect(
			denyText(
				ctx,
				buildEchoed("echo @VERBATIM@"),
				"@P@ @CMD@ / @VERBATIM@",
				"@P@ @CMD@",
			),
		).toBe("/root echo @VERBATIM@ / @P@ @CMD@");
	});
});

describe("ruleOrFallback", () => {
	it("answers the fragment, or the fallback built from the one id where the read throws, telling onFault only then", () => {
		const faults: string[] = [];
		const onFault = () => faults.push("fault");
		const reads: string[] = [];
		const store = {
			ruleText: (id: string) => {
				reads.push(id);
				return "the rule";
			},
			docPath: (name: string) => `/core/docs/${name}`,
		};
		expect(ruleOrFallback(store, "a-rule", "Lead", onFault)).toBe("the rule");
		expect(reads).toEqual(["a-rule"]);
		expect(faults).toEqual([]);
		const empty = {
			...store,
			ruleText: () => {
				throw new Error("no store");
			},
		};
		expect(ruleOrFallback(empty, "a-rule", "Lead", onFault)).toBe(
			"Lead; the rule could not be read from /core/docs/agents/rules/a-rule.txt. Restore that file from origin/main, or revert the change that removed it, then read it before doing anything else.",
		);
		expect(faults).toEqual(["fault"]);
	});
});
