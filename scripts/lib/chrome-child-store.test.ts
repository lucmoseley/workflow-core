// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readOwnIdentity } from "./arbiter-proc.js";
import {
	type ChildRecord,
	isRunning,
	shutTimeOf,
	tabStateOf,
} from "./chrome-child-store.js";

const TAB = { tabId: 8, title: "Example", url: "https://example.com/" };
const PAGE = { title: "Example", url: "https://example.com/" };
const SHUT_AT = "2026-12-25T12:00:00.000Z";

const me = readOwnIdentity();
const LIVE_LAUNCHER = { launcherPid: me.pid, launcherStart: me.procStart };
const LIVE_CHILD = { childPid: me.pid, childStart: me.procStart };

const buildRecord = (over: Partial<ChildRecord>): ChildRecord => ({
	sessionId: "00000000-0000-4000-8000-0000000000a1",
	seat: "/seat",
	launcherPid: me.pid,
	launcherStart: "gone",
	childPid: me.pid,
	childStart: "gone",
	startedAt: "2026-12-25T10:00:00.000Z",
	attempts: 0,
	...over,
});

describe("#8579: what a Chrome child's record means", () => {
	it.each<[string, Partial<ChildRecord>, boolean, string]>([
		["launcher and child dead, no tab list", {}, false, "unknown"],
		["launcher live, no tab list yet", LIVE_LAUNCHER, true, "unknown"],
		[
			"launcher dead, child live, a tab listed",
			{ ...LIVE_CHILD, tabs: [TAB], seen: [PAGE] },
			true,
			"open",
		],
		["a tab listed", { tabs: [TAB], seen: [PAGE] }, false, "open"],
		["cut off before it saw a page", { tabs: [], seen: [] }, false, "unknown"],
		[
			"every page it saw closed by the child",
			{ tabs: [], seen: [PAGE] },
			false,
			"none",
		],
		[
			"a tab held for the founder",
			{ tabs: [TAB], seen: [PAGE], heldTab: TAB },
			false,
			"held",
		],
		[
			"a held tab, its list empty",
			{ tabs: [], seen: [PAGE], heldTab: TAB },
			false,
			"held",
		],
		[
			"tabs shut by a close",
			{ tabs: [TAB], seen: [PAGE], tabsShut: true, shutAt: SHUT_AT },
			false,
			"shut",
		],
		[
			"shut with no page ever seen",
			{ tabs: [], tabsShut: true },
			false,
			"shut",
		],
		[
			"shut after the child closed every page",
			{ tabs: [], seen: [PAGE], tabsShut: true },
			false,
			"none",
		],
	])("%s", (_, over, runs, tabs) => {
		const record = buildRecord(over);
		expect(isRunning(record)).toBe(runs);
		expect(tabStateOf(record)).toBe(tabs);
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
