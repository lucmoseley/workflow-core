// @vitest-environment node

import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LANG_OF_EXTENSION } from "./code-file-ext.mts";

const CODE_SIGNAL = path.join(__dirname, "code-signal.sh");

const loadGlobs = (before = ":") => {
	const r = spawnSync(
		"bash",
		[
			"-c",
			`source "$1" || exit 9
${before}
load_code_globs || exit 1
printf '%s\\n' "\${CODE[@]}" -- "\${NOT_CODE[@]}"`,
			"globs",
			CODE_SIGNAL,
		],
		{ encoding: "utf8" },
	);
	const [code = "", excluded = ""] = r.stdout.split("--\n");
	const lines = (text: string) => text.split("\n").filter(Boolean);
	return { status: r.status, code: lines(code), excluded: lines(excluded) };
};

describe("the code globs both backstops read (#8543)", () => {
	it("names every extension code-file-ext.mts holds, and .husky/", () => {
		const { status, code, excluded } = loadGlobs();
		expect(status).toBe(0);
		expect(code).toEqual([
			...[...LANG_OF_EXTENSION.keys()].map((ext) => `*.${ext}`),
			".husky/",
		]);
		expect(excluded).toEqual(code.map((glob) => `:(exclude)${glob}`));
	});

	it("fails rather than answer with no globs where the module does not load", () => {
		expect(loadGlobs("CS_EXTENSIONS=/nonexistent/ext.mts").status).toBe(1);
	});
});
