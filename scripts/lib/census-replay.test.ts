// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	entryProgramsOf,
	isRefusal,
	outcomeText,
	PayloadFault,
	payloadsOf,
} from "./census-replay.mts";
import { buildEchoing, commit, settle } from "./census-replay-testkit.ts";

const PRINTS_OUT = `const o = JSON.parse(require("node:fs").readFileSync("scripts/out.json", "utf8"));
process.stdout.write(o.out);
process.exitCode = o.exit;`;

const outcomesOf = (
	was: { exit: number; out: string },
	now: { exit: number; out: string },
) => {
	commit("scripts/out.json", JSON.stringify(was));
	commit("scripts/out.json", JSON.stringify(now));
	const [moved] =
		settle([buildEchoing("out", PRINTS_OUT)])["scripts/guard.js"] ?? [];
	if (!moved) throw new Error("the payload's output did not move");
	return moved;
};

describe("a moved payload's outcome (#8179)", () => {
	it("reads the exit, whether stdout is empty, the control fields and which told-fields are present", () => {
		expect(
			outcomesOf(
				{ exit: 2, out: "refused" },
				{
					exit: 0,
					out: '{"decision":"block","reason":"no","hookSpecificOutput":{"additionalContext":"x"}}',
				},
			),
		).toEqual({
			name: "out",
			was: { exit: "2", stdout: true, controls: {}, told: [] },
			now: {
				exit: "0",
				stdout: true,
				controls: { decision: '"block"' },
				told: ["reason", "additionalContext"],
			},
		});
	});

	it("reads a non-zero exit, a block and a deny as refusals, and nothing else", () => {
		const { was, now } = outcomesOf(
			{ exit: 2, out: "" },
			{ exit: 0, out: '{"decision":"block"}' },
		);
		expect([isRefusal(was), isRefusal(now)]).toEqual([true, true]);
		const denied = outcomesOf(
			{ exit: 0, out: '{"hookSpecificOutput":{"permissionDecision":"deny"}}' },
			{ exit: 0, out: '{"reason":"x"}' },
		);
		expect([isRefusal(denied.was), isRefusal(denied.now)]).toEqual([
			true,
			false,
		]);
	});

	it("gives one text to two outputs differing only in wording", () => {
		const { was, now } = outcomesOf(
			{ exit: 0, out: '{"reason":"a"}' },
			{ exit: 0, out: '{"reason":"b"}' },
		);
		expect(outcomeText(was)).toBe(outcomeText(now));
	});
});

describe("payloadsOf (#7020)", () => {
	it("reads a row with no payloads as none", () => {
		expect(payloadsOf("g.js", undefined)).toEqual([]);
	});

	it.each([
		["not a list", {}, "g.js's payloads is not a list"],
		["no name", [{ argv: ["x"], stdin: "" }], "payload 1 has no name"],
		[
			"a repeated name",
			[
				{ name: "a", argv: ["x"], stdin: "" },
				{ name: "a", argv: ["x"], stdin: "" },
			],
			"payload 2 repeats the name a",
		],
		["an empty argv", [{ name: "a", argv: [], stdin: "" }], "no argv"],
		["no stdin", [{ name: "a", argv: ["x"] }], "(a) has no stdin"],
		[
			"an env of non-strings",
			[{ name: "a", argv: ["x"], stdin: "", env: { N: 1 } }],
			"env of non-strings",
		],
		[
			"a shell naming no program path",
			[{ name: "a", argv: ["sh", "-c", "echo scripts/x.js"], stdin: "" }],
			"(a) runs a shell naming no program path",
		],
		[
			"a mask that is no regex",
			[{ name: "a", argv: ["x"], stdin: "", mask: ["("] }],
			"has a mask that is no regex: (",
		],
	])("refuses %s", (_, raw, message) => {
		expect(() => payloadsOf("g.js", raw)).toThrow(PayloadFault);
		expect(() => payloadsOf("g.js", raw)).toThrow(message);
	});
});

describe("entryProgramsOf (#7479)", () => {
	it("reads the program each payload's argv runs, past node's own flags", () => {
		expect(
			entryProgramsOf([
				{ argv: ["node", "scripts/guard-dispatch.js", "--only", "g"] },
				{ argv: ["node", "--no-warnings", "./scripts/run.js"] },
				{ argv: ["scripts/guard.sh"] },
			]),
		).toEqual([
			"scripts/guard-dispatch.js",
			"scripts/run.js",
			"scripts/guard.sh",
		]);
	});

	it("steps over a flag's value to the program it runs (#8059)", () => {
		expect(
			entryProgramsOf([
				{ argv: ["node", "--require", "./scripts/pre.js", "scripts/x.js"] },
				{ argv: ["bash", "-o", "pipefail", "-c", "node scripts/y.js"] },
				{ argv: ["dash", "-c", "node scripts/z.js"] },
			]),
		).toEqual(["scripts/x.js", "scripts/y.js", "scripts/z.js"]);
	});

	it("reads no program from inline code, an absolute path or a malformed payload", () => {
		expect(
			entryProgramsOf([
				{ argv: ["node", "-e", "require('./scripts/x.js')"] },
				{ argv: ["/usr/bin/env", "x"] },
				{ argv: ["$TREE/scripts/x.js"] },
				{ name: "no argv" },
				"not a payload",
			]),
		).toEqual([]);
		expect(entryProgramsOf(undefined)).toEqual([]);
	});

	it("reads each program a sh -c script runs (#7884)", () => {
		expect(
			entryProgramsOf([
				{
					argv: [
						"sh",
						"-c",
						"git init -q \"$FIX\" && exec node scripts/guard-dispatch.js --only g; node -e 'node scripts/inline.js'",
					],
				},
				{ argv: ["/bin/sh", "-ec", "bash scripts/canary.sh 2>&1|cat"] },
				{ argv: ["bash", "scripts/bare.sh"] },
				{
					argv: ["sh", "-c", 'cd "$S/r"; node --no-warnings "$T/scripts/a.js"'],
					env: { T: "$TREE", S: "$STATE" },
				},
				{
					argv: ["sh", "-c", `T=$PWD; cd x && exec node "\${T}/scripts/b.js"`],
				},
				{
					argv: [
						"sh",
						"-c",
						'node "$S/gw.js"; node "$PWD/scripts/c.js"; cd y; node "$PWD/scripts/d.js"; cd ../scripts && node e.js; cd "$S"; node f.js',
					],
				},
			]),
		).toEqual([
			"scripts/guard-dispatch.js",
			"scripts/canary.sh",
			"scripts/bare.sh",
			"scripts/a.js",
			"scripts/b.js",
			"scripts/c.js",
			"scripts/e.js",
		]);
	});
});
