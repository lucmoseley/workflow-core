// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dropGroups, runGroups } from "./chrome-groups.mts";
import { readChromeState } from "./chrome-windows.mts";
import { buildFakeDesktop, buildOpenGroup } from "./chrome-windows-fake.ts";
import {
	itNamesItsRecorder,
	type Recording,
	readRecording,
} from "./windows-tool-recording-testkit.ts";

const recorded = readRecording(
	path.join(__dirname, "..", "fixtures", "chrome-groups.json"),
) as Recording<{ read: unknown; delete: unknown }>;

const REAL = "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";
const APP = "Chrome.UserData.Profile1";
const PAGE = { title: "Example Domain", url: "https://example.com/" };
const OWNER = {
	sessionId: "00000000-0000-4000-8000-0000000000a1",
	session: null,
	profile: "Profile 1",
	tabs: [PAGE],
	seen: [],
	groups: [],
};

let dir = "";
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-groups-contract-"));
	vi.stubEnv("CLAUDE_CONFIG_DIR", dir);
});
afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(dir, { recursive: true, force: true });
});

function checkRead(answer: unknown) {
	expect(answer).toEqual({
		groups: expect.any(Array),
		bars: expect.any(Array),
	});
	const { groups, bars } = answer as { groups: unknown[]; bars: unknown[] };
	for (const g of groups)
		expect(g).toEqual({
			hwnd: expect.any(Number),
			id: expect.stringMatching(/^\d+(\.\d+)+$/),
			kind: expect.stringMatching(/^(open|saved)$/),
			name: expect.any(String),
			tabs: expect.any(Array),
		});
	for (const hwnd of bars) expect(hwnd).toEqual(expect.any(Number));
}

const checkDelete = (answer: unknown) =>
	expect(answer).toEqual({
		left: expect.any(Array),
		blank: expect.any(Array),
	});

function checkVerdict(
	hwnd: number,
	{ read, delete: deleted }: { read: unknown; delete: unknown },
) {
	const asked: string[][] = [];
	const [dropped] = dropGroups([OWNER], {
		readState: () => ({
			processes: 9,
			windows: [{ hwnd, title: "x", app: APP }],
		}),
		run: (args) => {
			asked.push(args);
			return JSON.stringify(args[0] === "read" ? read : deleted);
		},
	});
	expect(dropped?.outcome).toBe("closed");
	expect(asked[1]).toHaveLength(2);
}

describe("the recorded chrome-groups.ps1", () => {
	const { responses } = recorded;

	itNamesItsRecorder(recorded, "chrome-groups");

	it("lists a group and deletes it in the shape its reader takes", () => {
		checkRead(responses.read);
		checkDelete(responses.delete);
		const { groups } = responses.read as { groups: { hwnd: number }[] };
		checkVerdict(groups[0]?.hwnd ?? 0, responses);
	});
});

describe("the fake chrome-groups.ps1", () => {
	it("lists a group and deletes it in the shape its reader takes", () => {
		const desktop = buildFakeDesktop(dir);
		desktop.write([{ hwnd: 4, title: "x", app: APP }]);
		desktop.writeGroups([buildOpenGroup(4, "42.1", PAGE.title)]);
		for (const [name, value] of Object.entries(desktop.buildEnv({})))
			vi.stubEnv(name, value);
		const read = JSON.parse(runGroups(["read", "4"]));
		const deleted = JSON.parse(runGroups(["delete", "4:42.1"]));
		checkRead(read);
		checkDelete(deleted);
		checkVerdict(4, { read, delete: deleted });
	});
});

const isLive = fs.existsSync(REAL) && !process.env.CI;

describe.skipIf(!isLive)("the live chrome-groups.ps1, read only", () => {
	it("lists the groups of Chrome's open windows", { timeout: 60_000 }, ({
		skip,
	}) => {
		vi.stubEnv("WFC_POWERSHELL", REAL);
		const state = readChromeState();
		const windows = "windows" in state ? state.windows : [];
		if (windows.length === 0) skip("no Chrome window open");
		checkRead(
			JSON.parse(runGroups(["read", windows.map((w) => w.hwnd).join(",")])),
		);
	});
});
