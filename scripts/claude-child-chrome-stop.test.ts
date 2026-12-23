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
	readSeen,
	readSent,
	readSentTexts,
	readSignals,
	writeTurns,
} from "./lib/claude-child-testkit.ts";
import { buildResultRow } from "./lib/headless-run-fake.ts";

childDirFixture();

describe("chrome", () => {
	it("interrupts a child still running at its limit through stdin, never a signal first, then closes its tabs", () => {
		writeTurns([[OPEN_8], [CLOSED_ROW, buildResultRow()]]);
		const r = chrome({ WFC_CHROME_CHILD_LIMIT_MS: "300" });
		expect(readSeen().argv.join("\n")).toContain("or 0.3 seconds");
		const [, interrupt] = readSent();
		expect(interrupt).toMatchObject({
			type: "control_request",
			request: { subtype: "interrupt" },
		});
		expect(readSentTexts()[1]).toBe(CLOSE_PROMPT);
		expect(readSignals()).toEqual([]);
		const row = oneLine(r);
		expect(row.subtype).toBe("error_during_execution");
		expect(row.tabsLeftOpen).toEqual([]);
		expect(row.notes).toEqual([
			"claude-child: the child was interrupted at its 300 ms limit.",
		]);
		expect(readRecords()).toEqual([]);
	});

	it("stops by signal a child that gives no result row after its interrupt, the record kept", () => {
		writeTurns([[OPEN_8]], { ignoreInterrupt: true });
		const r = chrome({
			WFC_CHROME_CHILD_LIMIT_MS: "300",
			WFC_CHROME_INTERRUPT_WAIT_MS: "300",
		});
		expect(r.status).toBe(1);
		const row = oneLine(r);
		expect(row).toMatchObject({
			type: "result",
			subtype: "launcher_time_limit",
			result: null,
		});
		expect(row.tabsLeftOpen).toHaveLength(1);
		expect(readSignals()).toEqual(["SIGTERM"]);
		expect(isStdinClosed()).toBe(false);
		expect(readRecords()).toEqual([`${row.sessionId}.json`]);
	});

	it("keeps the record of a child it stopped by signal with no tab seen open", () => {
		writeTurns([[]], { ignoreInterrupt: true });
		const r = chrome({
			WFC_CHROME_CHILD_LIMIT_MS: "300",
			WFC_CHROME_INTERRUPT_WAIT_MS: "300",
		});
		const row = oneLine(r);
		expect(row.tabsLeftOpen).toEqual([]);
		expect(readSignals()).toEqual(["SIGTERM"]);
		expect(readRecords()).toEqual([`${row.sessionId}.json`]);
	});

	it("SIGKILLs a child that outlives SIGTERM by 1.5 s", () => {
		writeTurns([[OPEN_8, buildResultRow()], [buildResultRow()]], {
			ignoreTerm: true,
		});
		const r = chrome();
		expect(readSignals()).toEqual(["SIGTERM"]);
		expect(oneLine(r).tabsLeftOpen).toHaveLength(1);
	});
});
