// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { ExecFn } from "./dirty-tree.js";
import { mkScratchDir } from "./git-fixture.ts";
import { readVitestCollected } from "./vitest-collected.js";

let dir: string;
beforeEach(() => {
	dir = mkScratchDir("vitest-collected-");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

it("lists the suite unfiltered and keeps the listed files among those given (#7189)", () => {
	fs.writeFileSync(path.join(dir, "vitest.config.mjs"), "");
	const calls: string[][] = [];
	const execFn: ExecFn = (_bin, args) => {
		calls.push(args);
		return "a.test.ts\nuntracked.test.ts\n";
	};
	const got = readVitestCollected(
		dir,
		["a.test.ts", "excluded.test.ts", "readme.md"],
		execFn,
	);
	expect(calls).toEqual([["list", "--filesOnly"]]);
	expect(got).toEqual(["a.test.ts"]);
});
