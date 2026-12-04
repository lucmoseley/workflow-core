// @vitest-environment node

import { describe, expect, it } from "vitest";

const {
	memoScriptParse,
	withScriptParseMemo,
}: typeof import("./script-parse-memo.mts") = require("./script-parse-memo.mts");
const {
	parseCommand,
	TEXT_ONLY_PORTS,
	unmask,
	walkCommands,
}: typeof import("./shell-parse.js") = require("./shell-parse.js");

function counted() {
	let calls = 0;
	const compute = () => {
		calls += 1;
		return calls;
	};
	return { compute, calls: () => calls };
}

function walkRuns(command: string) {
	const parsed = parseCommand(command);
	const runs: string[][] = [];
	walkCommands(
		parsed,
		(cmd) => {
			for (const run of cmd.runs())
				runs.push(run.words.map((w) => unmask(w, cmd.spans)));
		},
		{ ...TEXT_ONLY_PORTS, cwd: "/r" },
	);
	return runs;
}

describe("memoScriptParse", () => {
	it("computes equal inputs once inside the scope and every time outside it", () => {
		const inside = counted();
		withScriptParseMemo(() => {
			memoScriptParse(["s", ["a"], null], inside.compute);
			withScriptParseMemo(() =>
				memoScriptParse(["s", ["a"], null], inside.compute),
			);
			memoScriptParse(["s", ["b"], null], inside.compute);
		});
		expect(inside.calls()).toBe(2);
		const outside = counted();
		memoScriptParse(["s", ["a"], null], outside.compute);
		memoScriptParse(["s", ["a"], null], outside.compute);
		expect(outside.calls()).toBe(2);
	});

	it("starts each scope empty", () => {
		const twice = counted();
		withScriptParseMemo(() => memoScriptParse(["s"], twice.compute));
		withScriptParseMemo(() => memoScriptParse(["s"], twice.compute));
		expect(twice.calls()).toBe(2);
	});
});

describe("a shared script parse", () => {
	it("gives every core of a dispatch the runs a lone parse gives (#6718)", () => {
		const command = `bash -c "echo 'a b'; ls \\"x y\\" && sh -c 'rm \\"q r\\"'"`;
		const alone = walkRuns(command);
		expect(alone.map((words) => words[0])).toEqual(["echo", "ls", "rm"]);
		const shared = withScriptParseMemo(() => [
			walkRuns(command),
			walkRuns(command),
			walkRuns(command),
		]);
		for (const runs of shared) expect(runs).toEqual(alone);
	});
});
