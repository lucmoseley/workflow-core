// @vitest-environment node

import { describe, expect, it } from "vitest";
import { keptSpawn } from "./kept-spawn.js";

const gateThatCrashes = ({ refusedFirst }: { refusedFirst: boolean }) => {
	const lib = JSON.stringify(require.resolve("./pre-push-gate.js"));
	const child = keptSpawn("fd").spawn(
		process.execPath,
		[
			"-e",
			`process.stdin.resume().on("end", () => { ${refusedFirst ? `require(${lib}).refuse("refused\\n");` : ""} process.stderr.write("a report through process.stderr\\n"); });`,
		],
		{ stdio: ["pipe", "ignore", "pipe"] },
	);
	const status = new Promise<number | null>((resolve) =>
		child.on("close", resolve),
	);
	child.stderr.destroy();
	child.stdin.end();
	return status;
};

describe("refuse (#6812)", () => {
	it("holds the refusal exit when a later write meets the closed stderr reader and crashes the gate", async () => {
		expect(await gateThatCrashes({ refusedFirst: true })).toBe(2);
	});

	it("leaves the same crash before any refusal at exit 1, which .husky/pre-push lets through", async () => {
		expect(await gateThatCrashes({ refusedFirst: false })).toBe(1);
	});
});
