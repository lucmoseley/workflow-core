// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { initGitRepo, mkScratchDir } from "./git-fixture.ts";
import { parseGoverns } from "./governs-list.mts";
import { readWorkTree } from "./rulings-cli.mts";

let dir = "";

beforeAll(() => {
	dir = mkScratchDir("rulings-cli-");
	initGitRepo(dir, mkScratchDir("rulings-cli-hooks-"));
	fs.mkdirSync(path.join(dir, "docs"));
	fs.writeFileSync(
		path.join(dir, "docs/x.md"),
		"## Rules\n\n## Doses, 2.5kg\n",
	);
	fs.writeFileSync(path.join(dir, "LICENSE"), "MIT\n");
});

describe("reading a posted governs line back on the work tree (#8173)", () => {
	const read = (line: string) => {
		const tree = readWorkTree(dir);
		if (typeof tree === "string") throw new Error(tree);
		return parseGoverns(line, tree);
	};

	it.each([
		["docs/x.md#Rules, LICENSE", ["docs/x.md#Rules", "LICENSE"]],
		["docs/x.md#Doses, 2.5kg", ["docs/x.md#Doses, 2.5kg"]],
		[
			"docs/x.md#Rules, scripts/gone.js",
			["docs/x.md#Rules", "scripts/gone.js"],
		],
		[
			"docs/x.md#Rules, docs/gone.md#Old",
			["docs/x.md#Rules", "docs/gone.md#Old"],
		],
		["docs/x.md#Step 1 (19 Dec, 2026)", ["docs/x.md#Step 1 (19 Dec, 2026)"]],
	])("reads %s as %j", (line, want) => {
		expect(read(line)).toEqual(want);
	});
});
