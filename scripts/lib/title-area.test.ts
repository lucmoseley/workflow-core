// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { areaOf } from "./title-area.mts";
import { trackAreaFiles } from "./title-area-testkit.ts";

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "title-area-"));
	trackAreaFiles(dir);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the area a title names", () => {
	it("is the first word naming a camelCase symbol or a tracked file, wherever it stands", () => {
		expect(
			[
				"walkGit drops a cwd",
				"Keep shell-parse.js from losing a cwd",
				"Re-measure the corner, then fix hook-escape",
				"Re-measure the multi-line corner",
				"GitHub rejects a label",
				"e.g. a corner",
			].map(areaOf),
		).toEqual(["walk-git", "shell-parse", "hook-escape", null, null, null]);
	});
});
