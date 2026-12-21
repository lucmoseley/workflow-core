// @vitest-environment node
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { readStoredSecrets } from "./env-file.js";
import { file, LONG_RUN, useSecretsFile } from "./env-file-testkit.ts";

describe("the secrets file's stored names and values (#3821)", () => {
	useSecretsFile();

	it.each([
		["openers", 'K="abcdefgh\n'.repeat(LONG_RUN), ["K"], "abcdefgh"],
		[
			"escaped quotes on their own lines",
			`K="abcdefgh\n${'\\"\n'.repeat(LONG_RUN)}`,
			["K"],
			"abcdefgh",
		],
	])(
		"reads a long run of %s within the test's timeout (#3917)",
		(_name, text, names, value) => {
			fs.writeFileSync(file, text);
			const read = readStoredSecrets();
			expect(read.names).toEqual(names);
			expect(read.values).toContain(value);
		},
	);
});
