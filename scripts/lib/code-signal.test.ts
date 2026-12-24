// @vitest-environment node

import { describe, expect, it } from "vitest";
import { LANG_OF_EXTENSION } from "./code-file-ext.mts";
import { loadCodeGlobs } from "./code-globs-testkit.ts";

describe("the code globs both backstops read (#8543)", () => {
	it("names every extension code-file-ext.mts holds, and .husky/", () => {
		expect(loadCodeGlobs()).toEqual({
			status: 0,
			globs: [
				...[...LANG_OF_EXTENSION.keys()].map((ext) => `*.${ext}`),
				".husky/",
			],
		});
	});

	it("fails with a glob matching no file where the module does not load", () => {
		expect(loadCodeGlobs("CS_EXTENSIONS=/nonexistent/ext.mts")).toEqual({
			status: 1,
			globs: [":(exclude)*"],
		});
	});
});
