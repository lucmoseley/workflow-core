// @vitest-environment node

import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { relativeUnder } from "./lib/is-under.mts";

describe("the suite's Node compile cache (#6240)", () => {
	it("reaches a node a test spawns", () => {
		const root = process.env.NODE_COMPILE_CACHE ?? "";
		const dir = execFileSync(
			process.execPath,
			["-p", "require('node:module').getCompileCacheDir() ?? ''"],
			{ encoding: "utf8" },
		).trim();
		expect(root).not.toBe("");
		expect(relativeUnder(root, dir)).toBeTruthy();
	});
});
