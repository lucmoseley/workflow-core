// @vitest-environment node

import { describe, expect, it } from "vitest";
import { readOwnIdentity } from "./arbiter-proc.js";
import type { ChildRecord } from "./chrome-child-store.js";
import type { ChildWindow } from "./chrome-child-windows.mts";
import { type Asker, judgeWindows } from "./chrome-window-verdict.mts";
import type { OpenedWindow } from "./chrome-windows.mts";

const SID = "session-of-the-window";
const OTHER_SID = "another-session";
const CHILD = "child-of-the-window";
const SIBLING = "sibling-child";
const HWND = 4;
const PAGE = "Example Domain - Google Chrome";
const BLANK = "New tab - Google Chrome";
const me = readOwnIdentity();

const onMarker: OpenedWindow = {
	hwnd: HWND,
	title: "as recorded",
	profile: "Profile 1",
};
const warm: ChildWindow = {
	hwnd: HWND,
	profile: "Profile 1",
	session: SID,
	child: CHILD,
	startedChrome: false,
};
const cold = { ...warm, startedChrome: true };

const buildSibling = (over: Partial<ChildRecord> = {}): ChildRecord => ({
	sessionId: SIBLING,
	seat: "/h/.claude3",
	profile: "Profile 1",
	session: OTHER_SID,
	launcherPid: me.pid,
	launcherStart: "gone",
	childPid: null,
	childStart: null,
	startedAt: "2026-12-27T10:00:00.000Z",
	attempts: 0,
	...over,
});
const running = buildSibling({ launcherStart: me.procStart });
const heldTab = { tabId: 8, title: "", url: "" };
const holding = buildSibling({ heldTab });
const cutOff = buildSibling({ session: SID });
const leftTab = { ...cutOff, tabs: [heldTab] };

const byOwnChild: Asker = {
	by: "child",
	self: CHILD,
	session: SID,
	profile: "Profile 1",
};
const askers = {
	child: byOwnChild,
	"later child": { ...byOwnChild, self: SIBLING },
	"child asked with no session": { ...byOwnChild, session: null },
	"other session": { ...byOwnChild, self: SIBLING, session: OTHER_SID },
	sweep: { by: "child", self: null, session: undefined, profile: null },
	session: { by: "session", session: SID },
	stop: { by: "stop", session: SID, message: "result: done." },
	"stop naming it": {
		by: "stop",
		session: SID,
		message: "act in the tab Example Domain",
	},
	desktop: { by: "desktop" },
} satisfies Record<string, Asker>;
type AskerName = keyof typeof askers;

interface Case {
	title?: string;
	app?: string;
	opened?: OpenedWindow[];
	handed?: number[];
	childWindows?: ChildWindow[];
	children?: ChildRecord[];
}

function judge(
	{
		title = PAGE,
		app = "Chrome.UserData.Profile1",
		opened = [],
		handed = [],
		childWindows = [],
		children = [],
	}: Case,
	asker: Asker,
) {
	const state = { processes: 9, windows: [{ hwnd: HWND, title, app }] };
	return judgeWindows({ opened, handed, childWindows, children }, state, asker);
}

function verdictOf(at: Case, asker: Asker) {
	const [verdict, ...more] = judge(at, asker).verdicts;
	expect(more).toEqual([]);
	if (!verdict) return "not its window";
	return verdict.close ? "close" : verdict.why;
}

const NOT_ITS = "not its window";
const buildSame = (verdict: string): Record<AskerName, string> => ({
	child: verdict,
	"later child": verdict,
	"child asked with no session": verdict,
	"other session": verdict,
	sweep: verdict,
	session: verdict,
	stop: verdict,
	"stop naming it": verdict,
	desktop: NOT_ITS,
});
const forNoChild = {
	...buildSame(NOT_ITS),
	session: "close",
	stop: "close",
	"stop naming it": "named",
	desktop: "close",
};

describe("#8616: one table answers, for each window and asker, close it or leave it and why", () => {
	it.each<[string, Case, Record<AskerName, string>]>([
		[
			"a window only the session's marker lists",
			{ opened: [onMarker] },
			forNoChild,
		],
		[
			"a blank window only the session's marker lists",
			{ title: BLANK, opened: [onMarker] },
			{ ...forNoChild, "stop naming it": "close" },
		],
		[
			"a child's blank window",
			{ title: BLANK, childWindows: [warm] },
			buildSame("close"),
		],
		[
			"a child's window that shows a page",
			{ childWindows: [warm] },
			{ ...buildSame("page"), "stop naming it": "named" },
		],
		[
			"the page window of a child that started Chrome (R8535-1)",
			{ childWindows: [cold] },
			{
				...buildSame("close"),
				"child asked with no session": "page",
				"other session": "page",
				sweep: "page",
				"stop naming it": "named",
			},
		],
		[
			"the page window of a child launched with no session (R8535-1)",
			{ childWindows: [{ ...cold, session: null }] },
			{
				...buildSame("page"),
				child: "close",
				"child asked with no session": "close",
				session: NOT_ITS,
				stop: NOT_ITS,
				"stop naming it": NOT_ITS,
			},
		],
		[
			"a blank window on a profile where a sibling still runs",
			{ title: BLANK, childWindows: [warm], children: [running] },
			{
				...buildSame("running"),
				"later child": "close",
				"other session": "close",
			},
		],
		[
			"a window holding a tab left for the founder (R7738-839)",
			{ childWindows: [cold], children: [holding] },
			buildSame("tab"),
		],
		[
			"a window a tab held in another window does not sit in",
			{
				title: BLANK,
				childWindows: [warm],
				children: [{ ...holding, tabWindows: [HWND + 1] }],
			},
			buildSame("close"),
		],
		[
			"a window on both ledgers showing a page",
			{ opened: [onMarker], childWindows: [warm] },
			{
				...buildSame("page"),
				session: "close",
				stop: "close",
				"stop naming it": "named",
				desktop: "recorded",
			},
		],
		[
			"a blank window on both ledgers",
			{ title: BLANK, opened: [onMarker], childWindows: [warm] },
			{ ...buildSame("close"), desktop: "recorded" },
		],
		[
			"a blank window on the marker that another session's child opened",
			{
				title: BLANK,
				opened: [onMarker],
				childWindows: [{ ...warm, session: OTHER_SID }],
			},
			{
				...buildSame("close"),
				session: NOT_ITS,
				stop: NOT_ITS,
				"stop naming it": NOT_ITS,
				desktop: "recorded",
			},
		],
		[
			"a window on both ledgers that a running sibling uses",
			{ opened: [onMarker], childWindows: [cold], children: [running] },
			{
				...buildSame("running"),
				"later child": "close",
				"other session": "page",
				desktop: "recorded",
			},
		],
		[
			"a window on both ledgers that holds a tab left for the founder",
			{ opened: [onMarker], childWindows: [cold], children: [holding] },
			{
				...buildSame("tab"),
				session: "close",
				stop: "close",
				"stop naming it": "named",
				desktop: "recorded",
			},
		],
		[
			"a window whose number is another profile's by now",
			{ app: "Chrome", childWindows: [cold] },
			buildSame(NOT_ITS),
		],
	])("%s", (_, at, verdicts) => {
		const got = Object.entries(askers).map(([name, asker]) => [
			name,
			verdictOf(at, asker),
		]);
		expect(Object.fromEntries(got)).toEqual(verdicts);
	});

	it.each<[string, Case, string]>([
		["on the marker, as stranded", { opened: [onMarker] }, "stranded"],
		["not on the marker, as stranded", {}, "stranded"],
		["named in an earlier reply, as named", { handed: [HWND] }, "named"],
		[
			"whose tab is on record, as holding a tab",
			{ children: [leftTab] },
			"tab",
		],
		[
			"on the marker whose tab is on record, as stranded",
			{ opened: [onMarker], children: [leftTab] },
			"stranded",
		],
	])(
		"names, at the stop, the ended child that may have left a tab in a window %s",
		(_, over, verdict) => {
			const at = { childWindows: [cold], children: [cutOff], ...over };
			expect(judge(at, askers.stop).stranded).toMatchObject([
				{ child: SIBLING, window: { hwnd: HWND } },
			]);
			expect(verdictOf(at, askers.stop)).toBe(verdict);
		},
	);

	it("closes a blank window an ended child was cut off in, naming no tab", () => {
		const at = { title: BLANK, childWindows: [cold], children: [cutOff] };
		expect(judge(at, askers.stop).stranded).toEqual([]);
		expect(verdictOf(at, askers.stop)).toBe("close");
	});

	it("judges for a child only windows its own profile may hold", () => {
		const at = { title: BLANK, childWindows: [warm] };
		const buildOnProfile = (profile: string) => ({ ...byOwnChild, profile });
		expect(verdictOf(at, buildOnProfile("Profile 1"))).toBe("close");
		expect(verdictOf(at, buildOnProfile("Profile 2"))).toBe(NOT_ITS);
	});

	it("gives each window under the title it shows now", () => {
		const { verdicts } = judge({ opened: [onMarker] }, askers.session);
		expect(verdicts).toEqual([
			{ window: { ...onMarker, title: PAGE }, close: true },
		]);
	});

	it("passes over a recorded window that is no longer open", () => {
		const gone = HWND + 1;
		const at = {
			opened: [{ ...onMarker, hwnd: gone }],
			childWindows: [{ ...cold, hwnd: gone }],
		};
		expect(judge(at, askers.stop).verdicts).toEqual([]);
		expect(judge(at, askers.sweep).verdicts).toEqual([]);
	});
});
