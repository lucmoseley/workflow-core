// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	childDirFixture,
	chrome,
	isStdinClosed,
	OPEN_8,
	oneLine,
	openDesktop,
	readRecords,
	readSeen,
	readSent,
	readSentTexts,
	readSignals,
	writeTurns,
} from "./lib/claude-child-testkit.ts";

childDirFixture();

describe("chrome", () => {
	it("interrupts a child still running at its limit through stdin, never a signal first, then deletes its group", () => {
		writeTurns([[OPEN_8]]);
		const { desktop, env } = openDesktop();
		const r = chrome({ WFC_CHROME_CHILD_LIMIT_MS: "300", ...env });
		expect(readSeen().argv.join("\n")).toContain("or 0.3 seconds");
		const [, interrupt] = readSent();
		expect(interrupt).toMatchObject({
			type: "control_request",
			request: { subtype: "interrupt" },
		});
		expect(readSentTexts()).toHaveLength(1);
		expect(readSignals()).toEqual([]);
		const row = oneLine(r);
		expect(row.subtype).toBe("error_during_execution");
		expect(row.tabsLeftOpen).toEqual([]);
		expect(row.notes).toEqual([
			"claude-child: the child was interrupted at its 300 ms limit.",
		]);
		expect(desktop.readGroups()).toEqual([]);
		expect(readRecords()).toEqual([]);
	});

	it("stops by signal a child that gives no result row after its interrupt, its group deleted all the same", () => {
		writeTurns([[OPEN_8]], { ignoreInterrupt: true });
		const { desktop, env } = openDesktop();
		const r = chrome({
			WFC_CHROME_CHILD_LIMIT_MS: "300",
			WFC_CHROME_INTERRUPT_WAIT_MS: "300",
			...env,
		});
		expect(r.status).toBe(1);
		const row = oneLine(r);
		expect(row).toMatchObject({
			type: "result",
			subtype: "launcher_time_limit",
			result: null,
			tabsLeftOpen: [],
		});
		expect(readSignals()).toEqual(["SIGTERM"]);
		expect(isStdinClosed()).toBe(false);
		expect(desktop.readGroups()).toEqual([]);
		expect(readRecords()).toEqual([]);
	});

	it("deletes the record of a child it stopped by signal with no tab seen open and no window to look in", () => {
		writeTurns([[]], { ignoreInterrupt: true });
		const r = chrome({
			WFC_CHROME_CHILD_LIMIT_MS: "300",
			WFC_CHROME_INTERRUPT_WAIT_MS: "300",
		});
		expect(r.status).toBe(1);
		expect(oneLine(r).tabsLeftOpen).toEqual([]);
		expect(readSignals()).toEqual(["SIGTERM"]);
		expect(readRecords()).toEqual([]);
	});

	it("keeps the record of a child stopped in a Chrome call that listed no page, a Claude group of another page open", () => {
		const call = {
			type: "assistant",
			message: {
				id: "m1",
				content: [
					{ type: "tool_use", name: "mcp__claude-in-chrome__navigate" },
				],
			},
		};
		writeTurns([[call]], { ignoreInterrupt: true });
		const { desktop, env } = openDesktop();
		const r = chrome({
			WFC_CHROME_CHILD_LIMIT_MS: "300",
			WFC_CHROME_INTERRUPT_WAIT_MS: "300",
			...env,
		});
		expect(r.status).toBe(1);
		const row = oneLine(r);
		expect(row.notes.join("\n")).toContain("shows a page it never listed");
		expect(desktop.readGroups()).toHaveLength(1);
		expect(readRecords()).toEqual([`${row.sessionId}.json`]);
	});

	it("SIGKILLs a child that outlives SIGTERM by 1.5 s", () => {
		writeTurns([[OPEN_8]], { ignoreInterrupt: true, ignoreTerm: true });
		const r = chrome({
			WFC_CHROME_CHILD_LIMIT_MS: "300",
			WFC_CHROME_INTERRUPT_WAIT_MS: "300",
		});
		expect(readSignals()).toEqual(["SIGTERM"]);
		expect(oneLine(r).subtype).toBe("launcher_time_limit");
	});
});
