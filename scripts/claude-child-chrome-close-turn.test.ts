// @vitest-environment node
import { describe, expect, it } from "vitest";
import { CLOSE_PROMPT } from "./lib/chrome-child.js";
import {
	CLOSED_ROW,
	childDirFixture,
	chrome,
	isStdinClosed,
	OPEN_8,
	oneLine,
	readRecords,
	readSent,
	readSentTexts,
	readSignals,
	readStoredRecord,
	seat,
	writeTurns,
} from "./lib/claude-child-testkit.ts";
import { buildResultRow } from "./lib/headless-run-fake.ts";

childDirFixture();

const buildAssistant = (id: string) => ({
	type: "assistant",
	message: { id, content: [{ type: "text", text: "closing" }] },
});

describe("chrome", () => {
	it.each([
		["a success", buildResultRow()],
		[
			"error_max_turns",
			buildResultRow({ subtype: "error_max_turns", is_error: true }),
		],
	])(
		"sends one close-only turn after %s with tabs open, then lets the emptied child exit",
		(_, first) => {
			writeTurns([
				[OPEN_8, first],
				[CLOSED_ROW, buildResultRow()],
			]);
			const r = chrome();
			expect(readSentTexts()).toEqual([
				"Read example.com and report.\n",
				CLOSE_PROMPT,
			]);
			const row = oneLine(r);
			expect(row.subtype).toBe(first.subtype);
			expect(row.tabsLeftOpen).toEqual([]);
			expect(isStdinClosed()).toBe(true);
			expect(readRecords()).toEqual([]);
		},
	);

	it("interrupts the close turn at a 6th assistant message, then stops the child by signal, the record kept", () => {
		writeTurns([
			[OPEN_8, buildResultRow()],
			["m1", "m2", "m3", "m4", "m5", "m6"].map(buildAssistant),
		]);
		const r = chrome();
		const row = oneLine(r);
		expect(readSent().filter((m) => m.type === "control_request")).toHaveLength(
			1,
		);
		expect(readSignals()).toEqual(["SIGTERM"]);
		expect(isStdinClosed()).toBe(false);
		expect(row.tabsLeftOpen).toEqual([
			{ tabId: 8, title: "Example", url: "https://example.com/" },
		]);
		expect(row.notes[0]).toMatch(
			/^claude-child: the child left 1 tab\(s\) open in its Claude tab group: 8 \(https:\/\/example.com\/\)/,
		);
		expect(r.stderr).toContain(row.notes[0]);
		expect(readRecords()).toEqual([`${row.sessionId}.json`]);
		expect(readStoredRecord(row.sessionId)).toMatchObject({
			sessionId: row.sessionId,
			seat,
			attempts: 0,
			tabs: row.tabsLeftOpen,
		});
		expect(r.status).toBe(0);
	});

	it("lets a close turn's 5th assistant message finish its call", () => {
		writeTurns([
			[OPEN_8, buildResultRow()],
			[
				...["m1", "m2", "m3", "m4", "m5"].map(buildAssistant),
				CLOSED_ROW,
				buildResultRow(),
			],
		]);
		const r = chrome();
		expect(readSent().filter((m) => m.type === "control_request")).toEqual([]);
		expect(oneLine(r).tabsLeftOpen).toEqual([]);
		expect(readRecords()).toEqual([]);
	});

	it("counts a model turn's rows, one per content block, as one assistant message", () => {
		const block = buildAssistant("m1");
		writeTurns([
			[OPEN_8, buildResultRow()],
			[block, block, block, block, block, block, CLOSED_ROW, buildResultRow()],
		]);
		const row = oneLine(chrome());
		expect(readSent().filter((m) => m.type === "control_request")).toEqual([]);
		expect(row.tabsLeftOpen).toEqual([]);
		expect(readRecords()).toEqual([]);
	});

	it("caps the close turn at its seconds too", () => {
		writeTurns([[OPEN_8, buildResultRow()], [buildAssistant("m1")]]);
		const r = chrome({ WFC_CHROME_CLOSE_CAP_MS: "300" });
		expect(readSent().filter((m) => m.type === "control_request")).toHaveLength(
			1,
		);
		expect(oneLine(r).tabsLeftOpen).toHaveLength(1);
		expect(readSignals()).toEqual(["SIGTERM"]);
	});
});
