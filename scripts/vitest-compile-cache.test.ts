// @vitest-environment node

import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("the suite's Node compile cache (#6240)", () => {
	it("reaches a spawned node, so its .mts libs skip the type-stripper", () => {
		const dir = execFileSync(
			process.execPath,
			["-p", "require('node:module').getCompileCacheDir() ?? ''"],
			{ encoding: "utf8" },
		).trim();
		expect(process.env.NODE_COMPILE_CACHE).toBeTruthy();
		expect(dir.startsWith(`${process.env.NODE_COMPILE_CACHE}/`)).toBe(true);
	});
});
