// @vitest-environment node
import { describe, expect, it } from "vitest";
import { CLOSE_PROMPT } from "./lib/chrome-child.js";
import {
	CLOSED_ROW,
	childDirFixture,
	chrome,
	Open8,
	oneLine,
	records,
	sent,
	sentTexts,
	signals,
	stdinClosed,
	writeTurns,
} from "./lib/claude-child-testkit.ts";
import { buildResultRow } from "./lib/headless-run-fake.ts";

childDirFixture();

describe("chrome", () => {
	it("interrupts a child still running at its limit through stdin, never a signal first, then closes its tabs", () => {
		writeTurns([[Open8], [CLOSED_ROW, buildResultRow()]]);
		const r = chrome({ WFC_CHROME_CHILD_LIMIT_MS: "300" });
		const [, interrupt] = sent();
		expect(interrupt).toMatchObject({
			type: "control_request",
			request: { subtype: "interrupt" },
		});
		expect(sentTexts()[1]).toBe(CLOSE_PROMPT);
		expect(signals()).toEqual([]);
		const row = oneLine(r);
		expect(row.subtype).toBe("error_during_execution");
		expect(row.tabsLeftOpen).toEqual([]);
		expect(row.notes).toEqual([
			"claude-child: the child was interrupted at its 300 ms limit.",
		]);
		expect(records()).toEqual([]);
	});

	it("stops by signal a child that gives no result row after its interrupt, the record kept", () => {
		writeTurns([[Open8]], { ignoreInterrupt: true });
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
		expect(signals()).toEqual(["SIGTERM"]);
		expect(stdinClosed()).toBe(false);
		expect(records()).toEqual([`${row.sessionId}.json`]);
	});

	it("keeps the record of a child it stopped by signal with no tab seen open", () => {
		writeTurns([[]], { ignoreInterrupt: true });
		const r = chrome({
			WFC_CHROME_CHILD_LIMIT_MS: "300",
			WFC_CHROME_INTERRUPT_WAIT_MS: "300",
		});
		const row = oneLine(r);
		expect(row.tabsLeftOpen).toEqual([]);
		expect(signals()).toEqual(["SIGTERM"]);
		expect(records()).toEqual([`${row.sessionId}.json`]);
	});

	it("SIGKILLs a child that outlives SIGTERM by 1.5 s", () => {
		writeTurns([[Open8, buildResultRow()], [buildResultRow()]], {
			ignoreTerm: true,
		});
		const r = chrome();
		expect(signals()).toEqual(["SIGTERM"]);
		expect(oneLine(r).tabsLeftOpen).toHaveLength(1);
	});
});
