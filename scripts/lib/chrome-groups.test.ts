// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readOwnIdentity } from "./arbiter-proc.js";
import { tabStateOf, writeRecord } from "./chrome-child-store.js";
import {
	listChildWindows,
	recordChildWindow,
} from "./chrome-child-windows.mts";
import { dropGroups } from "./chrome-groups.mts";
import {
	buildOpenGroup,
	buildSavedGroup,
	type FakeGroup,
} from "./chrome-windows-fake.ts";

type GroupOwner = Parameters<typeof dropGroups>[0][number];

const CHILD = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000b2";
const APP = "Chrome.UserData.Profile1";

let root = "";
beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-groups-"));
	vi.stubEnv("CLAUDE_CONFIG_DIR", root);
});
afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(root, { recursive: true, force: true });
});

function buildOwner({
	tabs = [],
	seen = [],
	...over
}: Partial<GroupOwner> = {}): GroupOwner {
	const listed = tabs.map((page, tabId) => ({ tabId, ...page }));
	return {
		sessionId: CHILD,
		session: null,
		profile: "Profile 1",
		tabs,
		seen,
		groups: [],
		tabState: tabStateOf({ ...buildLiveRecord(), tabs: listed, seen }),
		...over,
	};
}
const buildLiveRecord = () => {
	const me = readOwnIdentity();
	return {
		sessionId: OTHER,
		seat: root,
		profile: "Profile 1",
		launcherPid: me.pid,
		launcherStart: me.procStart,
		childPid: null,
		childStart: null,
		startedAt: "2026-12-25T12:00:00Z",
		attempts: 0,
	};
};
const buildPage = (title: string, url = "https://a.example/") => ({
	title,
	url,
});

function drop(
	owners: GroupOwner[],
	groups: FakeGroup[],
	{
		blank = [] as number[],
		windows = [{ hwnd: 4, title: "x", app: APP }],
	} = {},
) {
	const calls: string[][] = [];
	const outcomes = dropGroups(owners, {
		readState: () => ({ processes: 9, windows }),
		run: (args) => {
			calls.push(args);
			return JSON.stringify(
				args[0] === "read" ? { groups, bars: [4] } : { left: [], blank },
			);
		},
	}).map((d) => d.outcome);
	return { calls, outcomes, deleted: calls[1]?.slice(1) ?? [] };
}

describe("dropGroups", () => {
	it.each([
		["a title cut short", ["Quarterly rep…"], [buildPage("Quarterly report")]],
		[
			"a title with a new unread count",
			["(3) Inbox"],
			[buildPage("(1) Inbox")],
		],
		[
			"a page named by its address",
			["a.example/docs"],
			[buildPage("", "https://www.a.example/docs/")],
		],
		["a title holding a comma", ["Plans, 2026"], [buildPage("Plans, 2026")]],
		[
			"a blank tab beside a page of its own",
			["New tab", "Docs"],
			[buildPage("Docs")],
		],
	])("takes a group showing %s as the child's", (_, titles, tabs) => {
		const { deleted } = drop(
			[buildOwner({ tabs })],
			[buildOpenGroup(4, "42.1", ...titles)],
		);
		expect(deleted).toEqual(["4:42.1"]);
	});

	it("reads a long group past the tabs its label leaves out", () => {
		const group = buildOpenGroup(4, "42.1", "Docs");
		const name = group.name.replace(" – Expanded", ", + 3 more – Collapsed");
		const { deleted } = drop(
			[buildOwner({ tabs: [buildPage("Docs")] })],
			[{ ...group, name }],
		);
		expect(deleted).toEqual(["4:42.1"]);
	});

	it.each([
		["one page is not the child's", ["Docs", "Payroll"]],
		["nothing but a blank tab shows", ["New tab"]],
	])("leaves a group where %s", (_, titles) => {
		const { deleted, outcomes } = drop(
			[buildOwner({ tabs: [buildPage("Docs")] })],
			[
				buildOpenGroup(4, "42.1", ...titles),
				buildSavedGroup(4, "42.2", ...titles),
			],
		);
		expect(deleted).toEqual([]);
		expect(outcomes).toEqual(["failed"]);
	});

	it("leaves an open group showing a page of a child that closed its own tabs", () => {
		const { deleted, outcomes } = drop(
			[buildOwner({ seen: [buildPage("Docs")] })],
			[buildOpenGroup(4, "42.1", "Docs")],
		);
		expect(deleted).toEqual([]);
		expect(outcomes).toEqual(["gone"]);
	});

	it("fails where two open groups show the one child's page, deleting neither", () => {
		const { deleted, outcomes } = drop(
			[buildOwner({ tabs: [buildPage("Docs")] })],
			[buildOpenGroup(4, "42.1", "Docs"), buildOpenGroup(4, "42.2", "Docs")],
		);
		expect(deleted).toEqual([]);
		expect(outcomes).toEqual(["failed"]);
	});

	it("fails where the one open group shows a page a running child listed too", () => {
		const tabs = [{ ...buildPage("Docs"), tabId: 11 }];
		writeRecord({ ...buildLiveRecord(), tabs });
		const { deleted, outcomes } = drop(
			[buildOwner({ tabs })],
			[buildOpenGroup(4, "42.1", "Docs")],
		);
		expect(deleted).toEqual([]);
		expect(outcomes).toEqual(["failed"]);
	});

	it.each([
		{ end: "still runs", isLive: true, outcome: "failed", gone: [] },
		{ end: "ended too", isLive: false, outcome: "closed", gone: ["4:42.1"] },
	])(
		"ends $outcome where another child listed the group's page, its launcher died and it $end (#8576)",
		({ isLive, outcome, gone }) => {
			const tabs = [{ ...buildPage("Docs"), tabId: 11 }];
			const live = buildLiveRecord();
			writeRecord({
				...live,
				launcherStart: "1",
				childPid: live.launcherPid,
				childStart: isLive ? live.launcherStart : "1",
				tabs,
			});
			const { deleted, outcomes } = drop(
				[buildOwner({ tabs })],
				[buildOpenGroup(4, "42.1", "Docs")],
			);
			expect(deleted).toEqual(gone);
			expect(outcomes).toEqual([outcome]);
		},
	);

	it("takes both groups of two ended children that show one page", () => {
		const tabs = [buildPage("Docs")];
		const { deleted } = drop(
			[buildOwner({ tabs }), buildOwner({ sessionId: OTHER, tabs })],
			[buildOpenGroup(4, "42.1", "Docs"), buildOpenGroup(4, "42.2", "Docs")],
		);
		expect(deleted).toEqual(["4:42.1", "4:42.2"]);
	});

	it("leaves the group another child holds for the founder, whatever it shows", () => {
		writeRecord({ ...buildLiveRecord(), groups: ["4:42.2"] });
		const { deleted } = drop(
			[buildOwner({ tabs: [buildPage("Docs")] })],
			[buildOpenGroup(4, "42.1", "Docs"), buildOpenGroup(4, "42.2", "Docs")],
		);
		expect(deleted).toEqual(["4:42.1"]);
	});

	it("never calls gone the group of a child cut off before it listed a page", () => {
		const { outcomes } = drop(
			[buildOwner()],
			[buildOpenGroup(4, "42.1", "Docs")],
		);
		expect(outcomes).toEqual(["failed"]);
	});

	it("takes the group it was handed, whatever page it shows now", () => {
		const { deleted } = drop(
			[buildOwner({ seen: [buildPage("Docs")], groups: ["4:42.1"] })],
			[
				buildOpenGroup(4, "42.1", "Order placed"),
				buildOpenGroup(4, "42.2", "Payroll"),
			],
		);
		expect(deleted).toEqual(["4:42.1"]);
	});

	it("never calls gone the group of a child whose profile is not known", () => {
		const seen = [buildPage("Docs")];
		const { outcomes } = drop([buildOwner({ profile: null, seen })], []);
		expect(outcomes).toEqual(["failed"]);
	});

	const recordWindow = () =>
		recordChildWindow({
			hwnd: 4,
			profile: "Profile 1",
			session: null,
			child: CHILD,
			startedChrome: false,
		});
	const unknown = () => [buildOpenGroup(4, "42.1", "New tab")];

	it("takes the open group in the window the child opened, whatever it shows", () => {
		recordWindow();
		expect(drop([buildOwner()], unknown()).deleted).toEqual(["4:42.1"]);
	});

	it("leaves that window's groups where a second one stands in it", () => {
		recordWindow();
		const { deleted } = drop(
			[buildOwner()],
			[...unknown(), buildOpenGroup(4, "42.2", "Payroll")],
		);
		expect(deleted).toEqual([]);
	});

	it("judges that window's group by its pages while another child runs on the profile", () => {
		recordWindow();
		writeRecord(buildLiveRecord());
		expect(drop([buildOwner()], unknown()).deleted).toEqual([]);
	});

	it("reads each profile's windows together, another profile's group left out", () => {
		const windows = [
			{ hwnd: 4, title: "x", app: APP },
			{ hwnd: 5, title: "x", app: APP },
			{ hwnd: 6, title: "x", app: "Chrome" },
		];
		const seen = [buildPage("Docs")];
		const { calls } = drop([buildOwner({ seen })], [], { windows });
		expect(calls).toEqual([["read", "4,5"]]);
		const both = drop(
			[
				buildOwner({ seen }),
				buildOwner({ sessionId: "other", profile: "Default" }),
			],
			[buildOpenGroup(6, "42.6", "Docs")],
			{ windows },
		);
		expect(both.calls).toEqual([["read", "4,5", "6"]]);
	});

	it("records a window it left with one blank tab, so the window closer closes it", () => {
		drop(
			[buildOwner({ tabs: [buildPage("Docs")] })],
			[buildOpenGroup(4, "42.1", "Docs")],
			{ blank: [4] },
		);
		expect(listChildWindows()).toEqual([
			expect.objectContaining({ hwnd: 4, child: CHILD }),
		]);
	});
});
