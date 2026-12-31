// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildFakeDesktop,
	buildSavedGroup,
} from "./lib/chrome-windows-fake.ts";
import {
	CLOSE_ID,
	childDirFixture,
	close,
	closeStoreFixture,
	dir,
	hasLaunched,
	line,
	NOW,
	openDesktop,
	PAGE_8,
	readClosedLog,
	readEnd,
	recordAt,
	run,
	SEAT_APP,
	store,
	TAB_8,
	WINDOW_8,
	writeBlankWindow,
	writeRecordFile,
} from "./lib/claude-child-testkit.ts";

childDirFixture();

const OTHER_ID = "00000000-0000-4000-8000-0000000000c2";
const ONE = ["--session", CLOSE_ID];

describe("chrome-close", () => {
	closeStoreFixture();

	it("deletes the group showing the record's page, and the window it leaves blank, running no model", () => {
		writeRecordFile({ tabs: [TAB_8] });
		const { desktop, env } = openDesktop();
		const r = close(ONE, env);
		expect(r).toMatchObject({ status: 0, stderr: "" });
		expect(line(r)).toEqual({ sessionId: CLOSE_ID, outcome: "closed" });
		expect(hasLaunched()).toBe(false);
		expect(desktop.readGroups()).toEqual([]);
		expect(desktop.read()).toEqual([]);
		expect(fs.existsSync(recordAt())).toBe(false);
		expect(readClosedLog()).toEqual([
			{ sessionId: CLOSE_ID, closedAt: NOW, by: "done" },
		]);
	});

	it("deletes the saved group of a child whose tabs are closed, leaving a Claude group of other pages", () => {
		writeRecordFile({ tabs: [], seen: [PAGE_8] });
		const other = buildSavedGroup(4, "42.9", "Example", "Payroll");
		const { desktop, env } = openDesktop({
			groups: [buildSavedGroup(4, "42.8", "Example"), other],
		});
		expect(readEnd(close(ONE, env))).toEqual({ status: 0, outcome: "closed" });
		expect(desktop.readGroups()).toEqual([other]);
		expect(desktop.read()).toEqual([WINDOW_8]);
	});

	it.each<[string, string, object, string]>([
		["deletes", "a tab that close shut", { tabs: [TAB_8] }, "closed"],
		["leaves", "a page the child closed", { tabs: [], seen: [PAGE_8] }, "gone"],
	])(
		"%s, on a retry after a close shut its tabs, an open group showing %s (#8579)",
		(_, __, pages, outcome) => {
			writeRecordFile({ ...pages, tabsShut: true });
			const { desktop, env } = openDesktop();
			const before = desktop.readGroups();
			expect(readEnd(close(ONE, env))).toEqual({ status: 0, outcome });
			expect(desktop.readGroups()).toEqual(outcome === "gone" ? before : []);
		},
	);

	it.each([
		["the killed child's closer", ["--session", CLOSE_ID]],
		["the sweep", ["--sweep"]],
	])(
		"closes, by %s, the blank window recorded for a child (#8515)",
		(_, args) => {
			if (args[0] === "--session")
				writeRecordFile({ profile: "Profile 1", session: null });
			const recorded = writeBlankWindow();
			const app = SEAT_APP;
			const page = { hwnd: 5, title: "Inbox - Google Chrome", app };
			const desktop = buildFakeDesktop(dir);
			desktop.write([{ hwnd: 4, title: "New tab - Google Chrome", app }, page]);
			const r = run(["chrome-close", ...args], {
				TMPDIR: dir,
				WFC_NOW: NOW,
				WFC_POWERSHELL: desktop.writePowershell(),
			});
			expect(r).toMatchObject({ status: 0, stderr: "" });
			expect(desktop.read()).toEqual([page]);
			expect(fs.existsSync(recorded)).toBe(false);
		},
	);

	const done = ["--session", CLOSE_ID];
	const trap = [...done, "--trap"];
	it.each<[string, string[], string, boolean]>([
		["closes, by the trap closer, its own", trap, CLOSE_ID, false],
		["closes, by the done closer, its own", done, CLOSE_ID, false],
		["leaves, by the trap closer, another child's", trap, OTHER_ID, true],
		["leaves, by the done closer, another child's", done, OTHER_ID, true],
		["leaves, by the sweep, the swept child's", ["--sweep"], CLOSE_ID, true],
	])(
		"%s page window, where no session launched the child (#8535)",
		(_, args, child, stays) => {
			writeRecordFile({ profile: "Profile 1", session: null });
			const recorded = path.join(store(), "windows", "4.json");
			fs.mkdirSync(path.dirname(recorded), { recursive: true });
			fs.writeFileSync(
				recorded,
				JSON.stringify({
					hwnd: 4,
					profile: "Profile 1",
					session: null,
					child,
					startedChrome: true,
				}),
			);
			const app = SEAT_APP;
			const page = { hwnd: 4, title: "Example - Google Chrome", app };
			const founder = { hwnd: 5, title: "Inbox - Google Chrome", app };
			const desktop = buildFakeDesktop(dir);
			desktop.write([page, founder]);
			const r = run(["chrome-close", ...args], {
				TMPDIR: dir,
				WFC_NOW: NOW,
				WFC_POWERSHELL: desktop.writePowershell(),
			});
			expect(r.status).toBe(0);
			expect(desktop.read()).toEqual(stays ? [page, founder] : [founder]);
			expect(r.stderr.includes("it shows a page")).toBe(stays);
			expect(fs.existsSync(recorded)).toBe(stays);
		},
	);

	it("keeps a held record's heldSince on its closed-log line, its hold ignored on --session", () => {
		const heldSince = NOW;
		writeRecordFile({ heldSince, heldTab: TAB_8 });
		expect(close(ONE, openDesktop().env).status).toBe(0);
		expect(readClosedLog()[0]).toMatchObject({ heldSince, by: "done" });
	});

	it("deletes a record whose group is no longer in Chrome", () => {
		writeRecordFile({ tabs: [TAB_8], heldSince: NOW });
		expect(readEnd(close(ONE, openDesktop({ groups: [] }).env))).toEqual({
			status: 0,
			outcome: "gone",
		});
		expect(fs.existsSync(recordAt())).toBe(false);
		expect(readClosedLog()[0]).not.toHaveProperty("heldSince");
	});
});
