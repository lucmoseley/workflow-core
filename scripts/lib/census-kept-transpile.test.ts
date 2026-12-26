// #8585
// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { afterEach, beforeEach, expect, it } from "vitest";
import { watchReplays } from "./census-kept-testkit.ts";
import { identityRepoTemplate, mkScratchDir } from "./git-fixture.ts";
import { keptTranspile } from "./kept-readers.mts";

let dir: string;

const { storeDir } = watchReplays(() => dir);

beforeEach(() => {
	dir = mkScratchDir("census-kept-transpile-test-");
	identityRepoTemplate(dir);
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const TEXT = "let a = 1; // one\n";

const keep = (rel: string, text: string, answer: string) =>
	keptTranspile(dir, rel, text, () => answer);

const readEntries = () =>
	fs
		.readdirSync(storeDir("census-transpiles"))
		.map((name) => path.join(storeDir("census-transpiles"), name));

it("answers from the store only for the same path and the same text", () => {
	expect(keep("a.js", TEXT, "first")).toBe("first");
	expect(keep("a.js", TEXT, "second")).toBe("first");
	expect(keep("a.ts", TEXT, "second")).toBe("second");
	expect(keep("a.js", `${TEXT}\n`, "third")).toBe("third");
});

it.each([
	["cut short", (whole: string) => whole.slice(0, -4)],
	["empty", () => ""],
	[
		"holding no text",
		(whole: string) => JSON.stringify({ ...JSON.parse(whole), value: 1 }),
	],
	[
		"filed under another key",
		(whole: string) => JSON.stringify({ ...JSON.parse(whole), key: "other" }),
	],
])("works out again an entry %s", (_, damage) => {
	keep("a.js", TEXT, "first");
	for (const file of readEntries())
		fs.writeFileSync(file, damage(fs.readFileSync(file, "utf8")));
	expect(keep("a.js", TEXT, "second")).toBe("second");
	expect(keep("a.js", TEXT, "third")).toBe("second");
});

it("keys an entry on the version the compiler itself reports", () => {
	keep("a.js", TEXT, "first");
	const [file = ""] = readEntries();
	const { key } = JSON.parse(fs.readFileSync(file, "utf8"));
	expect(key.typescript).toContain(ts.version);
});
