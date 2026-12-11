// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readStylesIn } from "./output-styles.js";

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "output-styles-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("readStylesIn", () => {
	it.each([
		[
			"a closed frontmatter's name",
			"---\nname: Core voice\n---\nbody\n",
			"Core voice",
		],
		[
			"the filename where the frontmatter never closes",
			"---\nname: Core voice\nbody\n",
			"style",
		],
		[
			"the filename where a body --- has no top fence (#7391)",
			"# Style\n\n---\nname: Core voice\n---\n",
			"style",
		],
	])("reads %s", (_name, text, expected) => {
		fs.writeFileSync(path.join(dir, "style.md"), text);
		expect(readStylesIn(dir)).toEqual([expected]);
	});
});
