// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readOwnIdentity } from "./arbiter-proc.js";
import {
	type ChildRecord,
	isRunning,
	shutTimeOf,
	type TabState,
	tabStateOf,
} from "./chrome-child-store.js";

const TAB = { tabId: 8, title: "Example", url: "https://example.com/" };
const PAGE = { title: "Example", url: "https://example.com/" };
const SHUT_AT = "2026-12-25T12:00:00.000Z";

const ME = readOwnIdentity();
const LIVE_LAUNCHER = { launcherPid: ME.pid, launcherStart: ME.procStart };
const LIVE_CHILD = { childPid: ME.pid, childStart: ME.procStart };

const buildRecord = (over: Partial<ChildRecord>): ChildRecord => ({
	sessionId: "00000000-0000-4000-8000-0000000000a1",
	seat: "/seat",
	launcherPid: ME.pid,
	launcherStart: "gone",
	childPid: ME.pid,
	childStart: "gone",
	startedAt: "2026-12-25T10:00:00.000Z",
	attempts: 0,
	...over,
});

describe("#8579: what a Chrome child's record means", () => {
	it.each<[string, TabState, boolean, Partial<ChildRecord>]>([
		["launcher and child dead, no tab list", "unknown", false, {}],
		["launcher live, no tab list yet", "unknown", true, LIVE_LAUNCHER],
		[
			"launcher dead, child live, a tab listed",
			"open",
			true,
			{ ...LIVE_CHILD, tabs: [TAB], seen: [PAGE] },
		],
		["a tab listed", "open", false, { tabs: [TAB], seen: [PAGE] }],
		["cut off before it saw a page", "unknown", false, { tabs: [], seen: [] }],
		[
			"every page it saw closed by the child",
			"none",
			false,
			{ tabs: [], seen: [PAGE] },
		],
		[
			"a tab held for the founder",
			"held",
			false,
			{ tabs: [TAB], seen: [PAGE], heldTab: TAB },
		],
		[
			"a held tab, its list empty",
			"held",
			false,
			{ tabs: [], seen: [PAGE], heldTab: TAB },
		],
		[
			"tabs shut by a close",
			"shut",
			false,
			{ tabs: [TAB], seen: [PAGE], tabsShut: true, shutAt: SHUT_AT },
		],
		[
			"shut with no page ever seen",
			"shut",
			false,
			{ tabs: [], tabsShut: true },
		],
		[
			"shut after the child closed every page",
			"none",
			false,
			{ tabs: [], seen: [PAGE], tabsShut: true },
		],
	])("reads a child with %s: tab %s, running %s", (_, tabState, runs, over) => {
		const record = buildRecord(over);
		expect(isRunning(record)).toBe(runs);
		expect(tabStateOf(record)).toBe(tabState);
	});

	it.each<[string, Partial<ChildRecord>, number | null]>([
		[
			"when a close shut its tabs",
			{ tabsShut: true, shutAt: SHUT_AT },
			Date.parse(SHUT_AT),
		],
		[
			"no end to a shut that names no time",
			{ tabsShut: true },
			Number.POSITIVE_INFINITY,
		],
		["nothing where no close shut them", { tabs: [TAB] }, null],
	])("says %s", (_, over, at) => {
		expect(shutTimeOf(buildRecord(over))).toBe(at);
	});
});
