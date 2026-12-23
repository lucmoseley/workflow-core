// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	type ChromeEnded,
	chromeOutcome,
	chromeStandingLines,
	createCloseReader,
	createTabTally,
	named,
} from "./chrome-child.js";
import { buildTabContext, buildToolResultRow } from "./chrome-rows-fake.ts";

const NEW_TAB = { tabId: 1, title: "New tab", url: "chrome://newtab/" };
const CONTEXT = buildTabContext(
	[1, "chrome://newtab/", "New tab"],
	[2, "https://example.com/a?b=(c)", 'Say "hi" (now)'],
);

const left = (...rows: unknown[]) => {
	const tally = createTabTally();
	for (const row of rows) tally.read(row);
	return tally.left();
};

describe("createTabTally", () => {
	it("holds the tabs the newest Tab Context block lists, quotes and brackets in a title or URL kept", () => {
		expect(
			left(buildToolResultRow("Created new tab. Tab ID: 2", CONTEXT)),
		).toEqual([
			NEW_TAB,
			{
				tabId: 2,
				title: 'Say "hi" (now)',
				url: "https://example.com/a?b=(c)",
			},
		]);
	});

	it("drops a closed tab, and every tab once the group is gone", () => {
		expect(
			left(
				buildToolResultRow(CONTEXT),
				buildToolResultRow("Closed tab 2. 1 tab(s) remain."),
			),
		).toEqual([NEW_TAB]);
		expect(
			left(
				buildToolResultRow(CONTEXT),
				buildToolResultRow(
					"Closed tab 2. Group is now empty (auto-removed).",
					"\n\nTab Context:\n- Available tabs:\n",
				),
			),
		).toEqual([]);
	});

	it("reads a batch's closes and creates off its lines, where a failed batch lists no tabs", () => {
		expect(
			left(
				buildToolResultRow(CONTEXT),
				buildToolResultRow(
					"[tabs_close_mcp] Closed tab 2. 1 tab(s) remain.\n[tabs_create_mcp] Created new tab. Tab ID: 3\nactions[2] (find) failed (2 completed, 1 remaining)",
				),
			),
		).toEqual([NEW_TAB, { tabId: 3, title: "", url: "" }]);
	});

	it("keeps the tabs of a group the session was cut off from, beside its new group's", () => {
		expect(
			left(
				buildToolResultRow(buildTabContext([1, "chrome://newtab/", "New tab"])),
				buildToolResultRow(
					"This session has no tab group of its own. Any tabs opened earlier in this conversation may still be open in Chrome, in a group this session cannot see or control. Use createIfEmpty: true to create this session's group.",
				),
				buildToolResultRow(buildTabContext([9, "https://example.com/"])),
			),
		).toEqual([
			NEW_TAB,
			{ tabId: 9, title: "A page", url: "https://example.com/" },
		]);
	});

	it("keeps its reading across a result that lists no tabs", () => {
		expect(
			left(
				buildToolResultRow(CONTEXT),
				buildToolResultRow("Navigated to https://example.com/"),
			),
		).toHaveLength(2);
	});

	it("reads a result whose content is one string", () => {
		expect(
			left({
				type: "user",
				message: { content: [{ type: "tool_result", content: CONTEXT }] },
			}),
		).toHaveLength(2);
	});

	it("reads no tab list out of page text or the assistant's own words", () => {
		expect(
			left(
				buildToolResultRow(`Page text: ${CONTEXT}`),
				{
					type: "assistant",
					message: { content: [{ type: "text", text: CONTEXT }] },
				},
				null,
				"a string",
				{ type: "user", message: { content: "typed text" } },
			),
		).toEqual([]);
	});
});

describe("chromeOutcome", () => {
	const Session = "0b8e1c2a-0000-4000-8000-000000000000";
	const ran: ChromeEnded = {
		kind: "ended",
		cappedAtMs: undefined,
		status: 0,
		signal: null,
		stopped: false,
	};
	const stoppedRun: ChromeEnded = { ...ran, stopped: true };
	const ended = {
		sessionId: Session,
		row: undefined,
		left: [],
		held: [],
		ending: ran,
		said: [],
		closeCommand: `claude-child.js chrome-close --session ${Session}`,
	};
	const result = { type: "result", subtype: "success" };
	const LeftOpen = /claude-child: the child left \d+ tab\(s\) open/;
	const line = (out: { stdout: string }) => {
		expect(out.stdout.endsWith("\n")).toBe(true);
		expect(out.stdout.trimEnd().split("\n")).toHaveLength(1);
		return JSON.parse(out.stdout);
	};

	it("prints the result row with no tab left, saying nothing, at the child's status", () => {
		const out = chromeOutcome({
			...ended,
			row: result,
			ending: { ...ran, status: 3 },
		});
		expect(line(out)).toEqual({
			...result,
			sessionId: Session,
			tabsLeftOpen: [],
			heldTab: null,
			notes: [],
		});
		expect(out.stderr).toBe("");
		expect(out.exit).toBe(3);
	});

	it("names each tab left, in the row and on stderr, the note mirrored word for word", () => {
		const out = chromeOutcome({
			...ended,
			row: result,
			left: [NEW_TAB],
			ending: stoppedRun,
		});
		const row = line(out);
		expect(row.tabsLeftOpen).toEqual([NEW_TAB]);
		expect(out.stderr).toMatch(
			/^claude-child: the child left 1 tab\(s\) open in its Claude tab group: 1 \(chrome:\/\/newtab\/\)/,
		);
		expect(out.stderr).toContain(Session);
		expect(row.notes).toEqual([out.stderr.trimEnd()]);
		expect(out.exit).toBe(0);
	});

	it("holds one hand-over tab out of tabsLeftOpen and out of the fault's wording", () => {
		const out = chromeOutcome({
			...ended,
			row: result,
			held: [NEW_TAB],
			ending: stoppedRun,
		});
		const row = line(out);
		expect(row.tabsLeftOpen).toEqual([]);
		expect(row.heldTab).toEqual(NEW_TAB);
		expect(out.stderr).not.toMatch(LeftOpen);
		expect(out.stderr).toContain('"New tab" (chrome://newtab/)');
		expect(out.stderr).toContain(ended.closeCommand);
		expect(out.exit).toBe(0);
	});

	it("says a hand-over leaves one tab where the child held more, still not in the fault's wording", () => {
		const other = { tabId: 2, title: "B", url: "https://example.com/" };
		const out = chromeOutcome({
			...ended,
			row: result,
			held: [NEW_TAB, other],
			ending: stoppedRun,
		});
		expect(out.stderr).toContain("a hand-over leaves one tab");
		expect(out.stderr).not.toMatch(LeftOpen);
		expect(line(out).heldTab).toEqual(other);
	});

	it("fails a stopped child whose result was an error", () => {
		const out = chromeOutcome({
			...ended,
			row: { ...result, subtype: "error_max_turns", is_error: true },
			left: [NEW_TAB],
			ending: stoppedRun,
		});
		expect(out.exit).toBe(1);
	});

	it("mirrors what the launcher noted along the way into notes and stderr", () => {
		const out = chromeOutcome({
			...ended,
			row: result,
			said: ["could not update the child's record (EACCES)."],
		});
		const note = "claude-child: could not update the child's record (EACCES).";
		expect(line(out).notes).toEqual([note]);
		expect(out.stderr).toBe(`${note}\n`);
	});

	it.each<
		[string, Parameters<typeof chromeOutcome>[0]["ending"], string, string]
	>([
		[
			"a child that gave no row after its interrupt",
			{
				kind: "ended",
				cappedAtMs: 1500,
				status: null,
				signal: "SIGTERM",
				stopped: true,
			},
			"launcher_time_limit",
			"claude-child: the child gave no result row after its interrupt at its 1500 ms limit, and was stopped.",
		],
		[
			"a child killed from outside",
			{ ...ran, status: null, signal: "SIGKILL" },
			"launcher_no_result",
			"claude-child: the child was killed by SIGKILL.",
		],
		[
			"a child that ended clean with no result row",
			ran,
			"launcher_no_result",
			"claude-child: the child ended with no result row.",
		],
		[
			"a launch that failed before the child ran",
			{ kind: "failed", why: "the child did not finish (spawn ENOENT)." },
			"launcher_failed",
			"claude-child: the child did not finish (spawn ENOENT).",
		],
		[
			"a launcher killed by a signal",
			{ kind: "killed", signal: "SIGTERM" },
			"launcher_killed",
			`claude-child: the launcher was killed by SIGTERM; a closer resumes session ${Session} to close the child's tabs.`,
		],
	])(
		"fails %s with a launcher row, saying which",
		(_, ending, subtype, note) => {
			const out = chromeOutcome({ ...ended, ending });
			expect(line(out)).toMatchObject({
				type: "result",
				subtype,
				result: null,
				sessionId: Session,
				notes: [note],
			});
			expect(out.stderr).toBe(`${note}\n`);
			expect(out.exit).toBe(1);
		},
	);

	it("prints the row of a child interrupted at its limit, saying so, at the stopped row's own exit", () => {
		const out = chromeOutcome({
			...ended,
			row: result,
			ending: { ...stoppedRun, cappedAtMs: 1500 },
		});
		const note =
			"claude-child: the child was interrupted at its 1500 ms limit.";
		expect(line(out)).toEqual({
			...result,
			sessionId: Session,
			tabsLeftOpen: [],
			heldTab: null,
			notes: [note],
		});
		expect(out.exit).toBe(0);
	});

	it("prints the row of a child whose launcher was killed after it, failing the run", () => {
		const out = chromeOutcome({
			...ended,
			row: result,
			ending: { kind: "killed", signal: "SIGINT" },
		});
		expect(line(out)).toMatchObject({
			...result,
			notes: [expect.stringContaining("killed by SIGINT")],
		});
		expect(out.exit).toBe(1);
	});
});

describe("createCloseReader", () => {
	const outcome = (...rows: unknown[]) => {
		const reader = createCloseReader();
		for (const row of rows) reader.read(row);
		return reader.outcome();
	};

	it.each([
		[
			"closed, where the last close empties the group",
			[
				buildToolResultRow(CONTEXT),
				buildToolResultRow("Closed tab 2. 1 tab(s) remain."),
				buildToolResultRow("Closed tab 1. Group is now empty (auto-removed)."),
			],
			"closed",
		],
		[
			"closed, where the tab context lists no tab",
			[buildToolResultRow("\n\nTab Context:\n- Available tabs:\n")],
			"closed",
		],
		[
			"gone, where the group no longer exists",
			[
				buildToolResultRow(
					"This session's tab group no longer exists. Use createIfEmpty: true to create a new group.",
				),
			],
			"gone",
		],
		[
			"unseen, where the session has no group of its own",
			[
				buildToolResultRow(
					"This session has no tab group of its own. Any tabs opened earlier in this conversation may still be open in Chrome.",
				),
			],
			"unseen",
		],
		[
			"unseen, where a group listed empty after it is a new one",
			[
				buildToolResultRow("This session has no tab group of its own."),
				buildToolResultRow("\n\nTab Context:\n- Available tabs:\n"),
			],
			"unseen",
		],
		[
			"not-connected, where the bridge did not answer",
			[buildToolResultRow("Browser extension is not connected.")],
			"not-connected",
		],
		[
			"failed, where tabs are still listed",
			[
				buildToolResultRow(CONTEXT),
				buildToolResultRow("Closed tab 2. 1 tab(s) remain."),
			],
			"failed",
		],
		["failed, where no tool ran", [], "failed"],
	])("reads %s", (_, rows, want) => {
		expect(outcome(...rows)).toBe(want);
	});

	it("reads the model's own words as nothing", () => {
		expect(
			outcome({
				type: "assistant",
				message: { content: [{ type: "text", text: "Group is now empty" }] },
			}),
		).toBe("failed");
	});
});

describe("named", () => {
	it("quotes a tab's title before its URL", () => {
		expect(named({ tabId: 1, title: "A", url: "https://a.example/" })).toBe(
			'"A" (https://a.example/)',
		);
	});

	it("names an untitled tab as such", () => {
		expect(named({ tabId: 1, title: "", url: "https://a.example/" })).toBe(
			"an untitled tab (https://a.example/)",
		);
	});
});

describe("chromeStandingLines", () => {
	const limits = { maxTurns: 15, limitMs: 300_000 };

	it("tells every child to close its own tabs and no other", () => {
		expect(chromeStandingLines(false, limits)).toContain(
			"close every tab in your own tab group",
		);
		expect(chromeStandingLines(false, limits)).toContain(
			"whatever the task says about leaving a tab open",
		);
		for (const handOver of [false, true])
			expect(chromeStandingLines(handOver, limits)).toContain(
				"Never close a tab or window outside your own tab group.",
			);
	});

	it("states the turn and time limits and asks for a report before either", () => {
		for (const handOver of [false, true])
			expect(chromeStandingLines(handOver, limits)).toMatch(
				/ended at 15 turns or 300 seconds[\s\S]*Before you reach either limit, stop and report what you have/,
			);
	});

	it("tells a hand-over child to leave exactly one tab, every allowed step taken", () => {
		const lines = chromeStandingLines(true, limits);
		expect(lines).toContain("leave exactly one tab open");
		expect(lines).toContain("Take every step you are allowed to take");
		expect(lines).toContain(
			"stops you with an allowed step still to take, leave no tab",
		);
		expect(lines).not.toContain("whatever the task says");
	});
});
