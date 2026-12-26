// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createTabTally } from "./chrome-child.js";
import { buildChromeAnswer, buildTabContext } from "./chrome-rows-fake.ts";

const recorded: { harness: string; rows: unknown[] } = JSON.parse(
	fs.readFileSync(
		path.join(__dirname, "..", "fixtures", "chrome-rows.json"),
		"utf8",
	),
);
const fake: unknown[] = JSON.parse(
	JSON.stringify(
		buildChromeAnswer(
			"Created new tab. Tab ID: 9",
			buildTabContext(
				[8, "chrome://newtab/", "New tab"],
				[9, "chrome://newtab/", "New tab"],
			),
		),
	),
);

const readLeft = (rows: unknown[]) => {
	const tally = createTabTally();
	for (const row of rows) tally.read(row);
	return tally.left();
};

const readShape = (value: unknown): unknown => {
	if (Array.isArray(value)) return value.map(readShape);
	if (typeof value !== "object" || value === null) return typeof value;
	return Object.fromEntries(
		Object.entries(value).map(([key, held]) => [key, readShape(held)]),
	);
};

describe(`a Chrome call and its answer, as ${recorded.harness} wrote them (#8576)`, () => {
	it("leave the tally holding the tabs they list", () => {
		expect(readLeft(recorded.rows).map((t) => t.tabId)).toEqual([8, 9]);
	});

	it("are read the same as the fake's", () => {
		expect(readLeft(fake)).toEqual(readLeft(recorded.rows));
	});

	it("have the fake's fields and types", () => {
		expect(readShape(fake)).toEqual(readShape(recorded.rows));
	});
});
