// @vitest-environment node

import fs from "node:fs";
import { describe, expect, inject, it } from "vitest";
import { relativeUnder } from "./lib/is-under.mts";
import { keptSpawn } from "./lib/kept-spawn.js";

describe("the suite's Node compile cache (#6240)", () => {
	it("reaches a node a test spawns", () => {
		const root = process.env.NODE_COMPILE_CACHE ?? "";
		const dir = keptSpawn("boundary")
			.execFileSync(
				process.execPath,
				["-p", "require('node:module').getCompileCacheDir() ?? ''"],
				{ encoding: "utf8" },
			)
			.trim();
		expect(root).not.toBe("");
		expect(relativeUnder(root, dir)).toBeTruthy();
	});

	it("lives in this run's private root (#6257)", () => {
		const runRoot = inject("wfcTempRoot");
		expect(
			relativeUnder(runRoot, process.env.NODE_COMPILE_CACHE ?? ""),
		).toBeTruthy();
		expect(fs.statSync(runRoot).mode & 0o077).toBe(0);
	});
});
