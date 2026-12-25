// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readOwnIdentity } from "./arbiter-proc.js";
import { writeRecord } from "./chrome-child-store.js";
import {
	listChildWindows,
	recordChildWindow,
} from "./chrome-child-windows.mts";
import { dropGroups, type GroupOwner } from "./chrome-groups.mts";
import {
	buildOpenGroup,
	buildSavedGroup,
	type FakeGroup,
} from "./chrome-windows-fake.ts";

const CHILD = "00000000-0000-4000-8000-0000000000a1";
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

const buildOwner = (over: Partial<GroupOwner> = {}): GroupOwner => ({
	sessionId: CHILD,
	session: null,
	profile: "Profile 1",
	tabs: [],
	seen: [],
	...over,
});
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
	])("takes a group showing %s as the child's", (_, titles, seen) => {
		const { deleted } = drop(
			[buildOwner({ seen })],
			[buildOpenGroup(4, "42.1", ...titles)],
		);
		expect(deleted).toEqual(["4:42.1"]);
	});

	it("reads a long group past the tabs its label leaves out", () => {
		const group = buildOpenGroup(4, "42.1", "Docs");
		const name = group.name.replace(" – Expanded", ", + 3 more – Collapsed");
		const { deleted } = drop(
			[buildOwner({ seen: [buildPage("Docs")] })],
			[{ ...group, name }],
		);
		expect(deleted).toEqual(["4:42.1"]);
	});

	it.each([
		["one page is not the child's", ["Docs", "Payroll"]],
		["nothing but a blank tab shows", ["New tab"]],
	])("leaves a group where %s", (_, titles) => {
		const { deleted, outcomes } = drop(
			[buildOwner({ seen: [buildPage("Docs")] })],
			[
				buildOpenGroup(4, "42.1", ...titles),
				buildSavedGroup(4, "42.2", ...titles),
			],
		);
		expect(deleted).toEqual([]);
		expect(outcomes).toEqual(["gone"]);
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

	it("judges that window's group by its pages while another child runs on the profile", () => {
		recordWindow();
		const me = readOwnIdentity();
		writeRecord({
			sessionId: "00000000-0000-4000-8000-0000000000b2",
			seat: root,
			profile: "Profile 1",
			launcherPid: me.pid,
			launcherStart: me.procStart,
			childPid: null,
			childStart: null,
			startedAt: "2026-12-25T12:00:00Z",
			attempts: 0,
		});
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
			[buildOwner({ seen: [buildPage("Docs")] })],
			[buildOpenGroup(4, "42.1", "Docs")],
			{ blank: [4] },
		);
		expect(listChildWindows()).toEqual([
			expect.objectContaining({ hwnd: 4, child: CHILD }),
		]);
	});
});
