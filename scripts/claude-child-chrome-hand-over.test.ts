// @vitest-environment node
import { describe, expect, it } from "vitest";
import { CLOSE_PROMPT, TRIM_PROMPT } from "./lib/chrome-child.js";
import { buildTabContext, buildToolResultRow } from "./lib/chrome-rows-fake.ts";
import {
	CLOSED_ROW,
	childDirFixture,
	chrome,
	NOW,
	Open8,
	Open89,
	oneLine,
	readStoredRecord,
	sentTexts,
	signals,
	stdinClosed,
	writeTurns,
} from "./lib/claude-child-testkit.ts";
import { buildResultRow } from "./lib/headless-run-fake.ts";

childDirFixture();

describe("chrome", () => {
	it("holds the one tab a --hand-over child leaves, naming it and the command that closes it", () => {
		writeTurns([[Open8, buildResultRow()]]);
		const r = chrome({ WFC_NOW: NOW }, ["--hand-over"]);
		expect(r.status).toBe(0);
		const row = oneLine(r);
		const tab = { tabId: 8, title: "Example", url: "https://example.com/" };
		expect(row.heldTab).toEqual(tab);
		expect(row.tabsLeftOpen).toEqual([]);
		expect(sentTexts()).toHaveLength(1);
		expect(signals()).toEqual(["SIGTERM"]);
		expect(stdinClosed()).toBe(false);
		expect(row.notes).toHaveLength(1);
		expect(row.notes[0]).toContain(row.sessionId);
		expect(row.notes[0]).toContain('"Example" (https://example.com/)');
		expect(row.notes[0]).toContain(`chrome-close --session ${row.sessionId}`);
		expect(row.notes[0]).not.toMatch(/the child left \d+ tab\(s\) open/);
		const record = readStoredRecord(row.sessionId);
		expect(record.heldTab).toEqual(tab);
		expect(record.heldSince).toBe(NOW);
	});

	it("trims a --hand-over child's group to one tab, then holds it", () => {
		writeTurns([
			[Open89, buildResultRow()],
			[
				buildToolResultRow(
					"Closed tab 8. 1 tab(s) remain.",
					buildTabContext([9, "https://example.com/b", "B"]),
				),
				buildResultRow(),
			],
		]);
		const row = oneLine(chrome({}, ["--hand-over"]));
		expect(sentTexts()[1]).toBe(TRIM_PROMPT);
		expect(row.heldTab).toMatchObject({ tabId: 9 });
		expect(row.tabsLeftOpen).toEqual([]);
	});

	it("holds every tab a --hand-over child could not trim, saying a hand-over leaves one", () => {
		writeTurns([[Open89, buildResultRow()], [buildResultRow()]]);
		const row = oneLine(chrome({}, ["--hand-over"]));
		expect(row.tabsLeftOpen).toEqual([]);
		expect(row.notes[0]).toContain("a hand-over leaves one tab");
		expect(readStoredRecord(row.sessionId).tabs).toHaveLength(2);
	});

	it("closes every tab without --hand-over, whatever the child left", () => {
		writeTurns([
			[Open8, buildResultRow()],
			[CLOSED_ROW, buildResultRow()],
		]);
		const row = oneLine(chrome());
		expect(sentTexts()[1]).toBe(CLOSE_PROMPT);
		expect(row.heldTab).toBeNull();
	});
});
