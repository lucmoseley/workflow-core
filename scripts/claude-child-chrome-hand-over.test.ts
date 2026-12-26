// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TRIM_PROMPT } from "./lib/chrome-child.js";
import {
	buildChromeAnswer,
	buildTabContext,
	buildToolResultRow,
} from "./lib/chrome-rows-fake.ts";
import { buildOpenGroup } from "./lib/chrome-windows-fake.ts";
import {
	childDirFixture,
	chrome,
	close,
	dir,
	isStdinClosed,
	NOW,
	OPEN_8,
	oneLine,
	openDesktop,
	readEnd,
	readRecords,
	readSent,
	readSentTexts,
	readSignals,
	readStoredRecord,
	seat,
	signIntoProfile,
	TAB_8,
	WINDOW_8,
	writeTurns,
} from "./lib/claude-child-testkit.ts";
import { writeFakeBin } from "./lib/fake-bin.ts";
import { buildResultRow } from "./lib/headless-run-fake.ts";
import { shellQuote } from "./lib/sh-quote.mts";

childDirFixture();

const OPEN_8_9 = buildChromeAnswer(
	"Created new tab. Tab ID: 9",
	buildTabContext(
		[8, "https://example.com/", "Example"],
		[9, "https://example.com/b", "B"],
	),
);
const TRIMMED = buildToolResultRow(
	"Closed tab 8. 1 tab(s) remain.",
	buildTabContext([9, "https://example.com/b", "B"]),
);
const buildAssistant = (id: string) => ({
	type: "assistant",
	message: { id, content: [{ type: "text", text: "closing" }] },
});
const readInterrupts = () =>
	readSent().filter((m) => m.type === "control_request");

describe("chrome", () => {
	it("holds the one tab a --hand-over child leaves, naming it and the command that closes it", () => {
		writeTurns([[...OPEN_8, buildResultRow()]]);
		const { desktop, env } = openDesktop();
		const r = chrome({ WFC_NOW: NOW, ...env }, ["--hand-over"]);
		expect(r.status).toBe(0);
		const row = oneLine(r);
		expect(row.heldTab).toEqual(TAB_8);
		expect(row.tabsLeftOpen).toEqual([]);
		expect(desktop.readGroups()).toHaveLength(1);
		expect(readSentTexts()).toHaveLength(1);
		expect(readSignals()).toEqual(["SIGTERM"]);
		expect(isStdinClosed()).toBe(false);
		expect(row.notes).toHaveLength(1);
		expect(row.notes[0]).toContain('"Example" (https://example.com/)');
		expect(row.notes[0]).toContain(`chrome-close --session ${row.sessionId}`);
		expect(readStoredRecord(row.sessionId)).toMatchObject({
			heldTab: TAB_8,
			heldSince: NOW,
		});
	});

	it("deletes the group of a --hand-over child that left nothing but a blank tab", () => {
		signIntoProfile(seat);
		writeTurns([
			[
				...OPEN_8,
				buildToolResultRow(
					"Closed tab 8. 1 tab(s) remain.",
					buildTabContext([9, "chrome://newtab/", "New tab"]),
				),
				buildResultRow(),
			],
		]);
		const r = chrome(openDesktop({ groups: [] }).env, ["--hand-over"]);
		expect(r.status).toBe(0);
		const row = oneLine(r);
		expect(row).toMatchObject({ heldTab: null, tabsLeftOpen: [], notes: [] });
		expect(readRecords()).toEqual([]);
	});

	it("leaves on a Chrome it started only the held tab's window, and shuts that and Chrome on the founder's done (#8580)", () => {
		signIntoProfile(seat);
		writeTurns([[...OPEN_8, buildResultRow()]]);
		const { desktop, env } = openDesktop({ windows: [] });
		desktop.writePowershell({ quitsUnshown: true });
		const shown = path.join(dir, "shown-after-tab.json");
		const blank = { ...WINDOW_8, hwnd: 1, title: "New tab - Google Chrome" };
		fs.writeFileSync(shown, JSON.stringify([blank, WINDOW_8]));
		const shutEnv = {
			...env,
			WFC_CHROME_EXE: writeFakeBin(dir, "chrome", ""),
			WFC_CHROME_PAIR_WAIT_MS: "1",
			WFC_CLAUDE_BIN: writeFakeBin(
				dir,
				"claude-with-window",
				`if [ "$1" = "-p" ]; then cp ${shellQuote(shown)} ${shellQuote(desktop.file)}; fi
exec ${shellQuote(path.join(dir, "claude"))} "$@"`,
			),
		};
		const { sessionId, heldTab } = oneLine(chrome(shutEnv, ["--hand-over"]));
		expect(heldTab).toMatchObject(TAB_8);
		expect(desktop.read()).toEqual([WINDOW_8]);
		expect(readEnd(close(["--session", sessionId], env))).toEqual({
			status: 0,
			outcome: "closed",
		});
		expect(desktop.read()).toEqual([]);
	});

	it("deletes a held tab's group on the founder's done, whatever page it shows by then", () => {
		signIntoProfile(seat);
		writeTurns([[...OPEN_8, buildResultRow()]]);
		const { desktop, env } = openDesktop();
		const r = chrome(env, ["--hand-over"]);
		expect(r.status).toBe(0);
		const { sessionId } = oneLine(r);
		desktop.writeGroups([buildOpenGroup(4, "42.8", "Order placed")]);
		expect(readEnd(close(["--session", sessionId], env))).toEqual({
			status: 0,
			outcome: "closed",
		});
		expect(desktop.readGroups()).toEqual([]);
	});

	it("trims a --hand-over child's group to one tab, then holds it", () => {
		writeTurns([
			[...OPEN_8_9, buildResultRow()],
			[TRIMMED, buildResultRow()],
		]);
		const row = oneLine(chrome({}, ["--hand-over"]));
		expect(readSentTexts()[1]).toBe(TRIM_PROMPT);
		expect(row.heldTab).toMatchObject({ tabId: 9 });
		expect(row.tabsLeftOpen).toEqual([]);
	});

	it("holds every tab a --hand-over child could not trim, saying a hand-over leaves one", () => {
		writeTurns([[...OPEN_8_9, buildResultRow()], [buildResultRow()]]);
		const r = chrome({}, ["--hand-over"]);
		expect(r.status).toBe(0);
		const row = oneLine(r);
		expect(row.tabsLeftOpen).toEqual([]);
		expect(row.notes[0]).toContain("a hand-over leaves one tab");
		expect(readStoredRecord(row.sessionId).tabs).toHaveLength(2);
	});

	it("interrupts the trim turn at a 6th assistant message", () => {
		writeTurns([
			[...OPEN_8_9, buildResultRow()],
			["m1", "m2", "m3", "m4", "m5", "m6"].map(buildAssistant),
		]);
		const r = chrome({}, ["--hand-over"]);
		expect(r.status).toBe(0);
		expect(oneLine(r).notes[0]).toContain("a hand-over leaves one tab");
		expect(readInterrupts()).toHaveLength(1);
		expect(readSignals()).toEqual(["SIGTERM"]);
	});

	it("lets the trim turn's 5th assistant message, however many rows it takes, finish its call", () => {
		writeTurns([
			[...OPEN_8_9, buildResultRow()],
			[
				...["m1", "m2", "m3", "m4", "m5", "m5", "m5"].map(buildAssistant),
				TRIMMED,
				buildResultRow(),
			],
		]);
		const r = chrome({}, ["--hand-over"]);
		expect(r.status).toBe(0);
		const row = oneLine(r);
		expect(readInterrupts()).toEqual([]);
		expect(row.heldTab).toMatchObject({ tabId: 9 });
	});

	it("caps the trim turn at its seconds too", () => {
		writeTurns([[...OPEN_8_9, buildResultRow()], [buildAssistant("m1")]]);
		const r = chrome({ WFC_CHROME_TRIM_CAP_MS: "300" }, ["--hand-over"]);
		expect(r.status).toBe(0);
		expect(oneLine(r).notes[0]).toContain("a hand-over leaves one tab");
		expect(readInterrupts()).toHaveLength(1);
	});
});
