// @vitest-environment node
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { readStoredSecrets } from "./env-file.js";
import { file, LONG_RUN, useSecretsFile } from "./env-file-testkit.ts";

describe("the secrets file's stored names and values (#3821)", () => {
	useSecretsFile();

	it.each([
		[
			"an unclosed opener's lines",
			`K="abcdefgh\n${"ijklmnop\n".repeat(LONG_RUN)}`,
			["K"],
			"abcdefgh",
		],
		[
			"lines inside a value that closes",
			`K="abcdefgh\n${"ijklmnop\n".repeat(LONG_RUN)}"`,
			["K"],
			"ijklmnop",
		],
		["separators", `K=abcdefgh${"\u2028".repeat(LONG_RUN)}`, ["K"], "abcdefgh"],
	])(
		"reads a long run of %s within the test's timeout (#3917)",
		(_name, text, names, value) => {
			fs.writeFileSync(file, text);
			const read = readStoredSecrets();
			expect(read.names).toEqual(names);
			expect(read.values).toContain(value);
		},
	);

	it.each([
		["name characters", "a".repeat(LONG_RUN)],
		["comment marks", "#".repeat(LONG_RUN)],
	])(
		"reads nothing off a long run of %s within the test's timeout (#3917)",
		(_name, text) => {
			fs.writeFileSync(file, text);
			expect(readStoredSecrets()).toEqual({ names: [], values: [] });
		},
	);

	it("reads an unclosed quote of 9M characters without overflowing the stack", () => {
		fs.writeFileSync(file, `K="${"a".repeat(9_000_000)}`);
		expect(readStoredSecrets().values).toHaveLength(1);
	});

	it("reads a long run of spaces inside a value in linear time", () => {
		fs.writeFileSync(file, `K=abcd${" ".repeat(2_000_000)}efgh`);
		const started = Date.now();
		expect(readStoredSecrets().names).toEqual(["K"]);
		// 11 ms measured, #5529
		expect(Date.now() - started).toBeLessThan(2000);
	});
});
