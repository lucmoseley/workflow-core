// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readProcStartOf } from "./lib/arbiter-proc.js";
import { buildChromeAnswer, buildTabContext } from "./lib/chrome-rows-fake.ts";
import {
	buildFakeDesktop,
	buildOpenGroup,
	buildSavedGroup,
} from "./lib/chrome-windows-fake.ts";
import {
	ago,
	CLOSE_ID,
	childDirFixture,
	close,
	closeStoreFixture,
	dir,
	GROUP_8,
	HOUR_MS,
	hasLaunched,
	line,
	NOW,
	openDesktop,
	otherSeat,
	PAGE_8,
	readClosedLog,
	readEnd,
	readStoredRecord,
	recordAt,
	run,
	SEAT_APP,
	seat,
	signIntoProfile,
	store,
	TAB_8,
	WINDOW_8,
	writeRecordFile,
} from "./lib/claude-child-testkit.ts";

childDirFixture();

const OTHER_ID = "00000000-0000-4000-8000-0000000000c2";
const ONE = ["--session", CLOSE_ID];

const findFile = (root: string, name: string): string => {
	const hit = (fs.readdirSync(root, { recursive: true }) as string[]).find(
		(f) => path.basename(f) === name,
	);
	if (!hit) throw new Error(`no ${name} under ${root}`);
	return path.join(root, hit);
};
const readGivenUp = () =>
	JSON.parse(
		fs.readFileSync(path.join(store(), "given-up", `${CLOSE_ID}.json`), "utf8"),
	);
const stuckDesktop = () =>
	openDesktop({ groups: [{ ...GROUP_8, isStuck: true }] });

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

	const writeBlankWindow = () => {
		const recorded = path.join(store(), "windows", "4.json");
		fs.mkdirSync(path.dirname(recorded), { recursive: true });
		fs.writeFileSync(
			recorded,
			JSON.stringify({
				hwnd: 4,
				profile: "Profile 1",
				session: null,
				startedChrome: false,
			}),
		);
		return recorded;
	};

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

	it.each([
		["Chrome keeps the group", () => stuckDesktop(), "Chrome kept the group"],
		[
			"an open Claude group shows a page the record never listed",
			() => openDesktop({ groups: [buildOpenGroup(4, "42.8", "Payroll")] }),
			"shows a page it never listed",
		],
	])("counts an attempt where %s", (_, build, why) => {
		writeRecordFile({ tabs: [TAB_8] });
		const { desktop, env } = build();
		const before = desktop.readGroups();
		const r = close(ONE, env);
		expect(readEnd(r)).toEqual({ status: 1, outcome: "failed" });
		expect(desktop.readGroups()).toEqual(before);
		expect(readStoredRecord(CLOSE_ID)).toMatchObject({
			attempts: 1,
			lastReason: expect.stringContaining(why),
		});
	});

	it("spends no attempt where Chrome cannot be read", () => {
		writeRecordFile({ tabs: [TAB_8] });
		const r = close(ONE, { WFC_POWERSHELL: path.join(dir, "absent") });
		expect(readEnd(r)).toEqual({ status: 1, outcome: "unread" });
		expect(readStoredRecord(CLOSE_ID)).toMatchObject({
			attempts: 0,
			lastReason: "unread",
		});
	});

	it("keeps, no longer held and holding no window open, a record whose profile shows no window, for its saved group", () => {
		writeRecordFile({ heldSince: NOW, heldTab: TAB_8 });
		expect(readEnd(close(ONE))).toEqual({ status: 1, outcome: "no-window" });
		const record = readStoredRecord(CLOSE_ID);
		expect(record).toMatchObject({
			attempts: 0,
			tabs: [TAB_8],
			tabsShut: true,
		});
		expect(record).not.toHaveProperty("heldSince");
		expect(record).not.toHaveProperty("heldTab");
	});

	it("counts an attempt where the bar of saved groups is hidden, closing the dead child's blank window all the same", () => {
		writeBlankWindow();
		writeRecordFile({ tabs: [TAB_8], profile: "Profile 1" });
		const { desktop, env } = openDesktop({
			groups: [],
			windows: [{ ...WINDOW_8, title: "New tab - Google Chrome" }],
			hasBar: false,
		});
		expect(readEnd(close(ONE, env))).toEqual({ status: 1, outcome: "no-bar" });
		expect(readStoredRecord(CLOSE_ID)).toMatchObject({
			attempts: 1,
			lastReason: expect.stringContaining("is hidden"),
		});
		expect(desktop.read()).toEqual([]);
	});

	it("looks for the group of a record naming no profile in its seat's own", () => {
		signIntoProfile(otherSeat());
		writeRecordFile({ tabs: [TAB_8], profile: undefined });
		const { env } = openDesktop({
			groups: [],
			windows: [{ ...WINDOW_8, app: "Chrome" }],
		});
		expect(readEnd(close(ONE, env))).toEqual({
			status: 1,
			outcome: "no-window",
		});
		expect(readStoredRecord(CLOSE_ID).profile).toBe("Profile 1");
	});

	it("gives a record up on its third failed attempt, reporting its tab for a session to pass on", () => {
		writeRecordFile({ attempts: 2, tabs: [TAB_8] });
		expect(readEnd(close(ONE, stuckDesktop().env))).toEqual({
			status: 1,
			outcome: "given-up",
		});
		expect(fs.existsSync(recordAt())).toBe(false);
		expect(readGivenUp()).toMatchObject({
			attempts: 3,
			reason: "Chrome kept the group",
			givenUpAt: NOW,
		});
		const report = findFile(seat, `chrome-give-up-${CLOSE_ID}.report.json`);
		const { text } = JSON.parse(fs.readFileSync(report, "utf8"));
		for (const part of [
			'"Example" (https://example.com/)',
			otherSeat(),
			CLOSE_ID,
		])
			expect(text).toContain(part);
	});

	it("tries a record past its 7 days once more before it gives it up", () => {
		const old = { startedAt: ago(8 * 24 * HOUR_MS), tabs: [TAB_8] };
		writeRecordFile(old);
		expect(readEnd(close(ONE, stuckDesktop().env))).toEqual({
			status: 1,
			outcome: "given-up",
		});
		writeRecordFile(old);
		expect(readEnd(close(ONE, openDesktop().env))).toEqual({
			status: 0,
			outcome: "closed",
		});
	});

	it("clears a given-up record once its group is gone", () => {
		writeRecordFile({ attempts: 2, tabs: [TAB_8] });
		close(ONE, stuckDesktop().env);
		expect(readEnd(close(ONE, openDesktop({ groups: [] }).env))).toEqual({
			status: 0,
			outcome: "gone",
		});
		expect(fs.readdirSync(path.join(store(), "given-up"))).toEqual([]);
		expect(fs.existsSync(recordAt())).toBe(false);
	});

	it("refuses a record whose launcher still runs", () => {
		writeRecordFile({
			launcherPid: process.pid,
			launcherStart: readProcStartOf(process.pid),
		});
		const r = close(ONE);
		expect(readEnd(r)).toEqual({ status: 1, outcome: "refused" });
	});
});

describe("chrome-close --own", () => {
	const writeTranscript = () => {
		const slug = path.join(seat, "projects", "-repo");
		fs.mkdirSync(slug, { recursive: true });
		const rows = buildChromeAnswer(
			buildTabContext([8, "https://example.com/", "Example"]),
		);
		fs.writeFileSync(
			path.join(slug, `${OTHER_ID}.jsonl`),
			rows
				.map((r) => `${JSON.stringify({ ...r, timestamp: ago(HOUR_MS) })}\n`)
				.join(""),
		);
	};
	const markers = () => path.join(dir, ".claude", "tmp", "markers");
	const own = (env: Record<string, string>) =>
		close(["--own"], {
			CLAUDE_CODE_SESSION_ID: OTHER_ID,
			WFC_REPO_ROOT: dir,
			...env,
		});

	const writeUsedMarker = () => {
		fs.mkdirSync(markers(), { recursive: true });
		const used = path.join(markers(), `.chrome-tools-used-${OTHER_ID}`);
		fs.writeFileSync(used, "");
		return used;
	};

	it("deletes the group of the session that runs it, its window and its used marker with it", () => {
		writeTranscript();
		const used = writeUsedMarker();
		const { desktop, env } = openDesktop();
		const r = own(env);
		expect(line(r)).toEqual({ sessionId: OTHER_ID, outcome: "closed" });
		expect(desktop.readGroups()).toEqual([]);
		expect(desktop.read()).toEqual([]);
		expect(fs.existsSync(used)).toBe(false);
	});

	it("clears the used marker where no window of the profile is open, leaving the record for the sweep", () => {
		writeTranscript();
		const used = writeUsedMarker();
		expect(readEnd(own({}))).toEqual({ status: 0, outcome: "no-window" });
		expect(readStoredRecord(OTHER_ID)).toMatchObject({
			tabsShut: true,
			shutAt: NOW,
		});
		expect(fs.existsSync(used)).toBe(false);
	});

	it("leaves a record for the sweep, and the used marker, where the group stays", () => {
		writeTranscript();
		const used = writeUsedMarker();
		const r = own(stuckDesktop().env);
		expect(r.status).toBe(1);
		expect(readStoredRecord(OTHER_ID)).toMatchObject({
			tabs: [TAB_8],
			attempts: 1,
		});
		expect(fs.existsSync(used)).toBe(true);
	});

	it("refuses outside a session", () => {
		const r = own({ CLAUDE_CODE_SESSION_ID: "" });
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("--own needs CLAUDE_CODE_SESSION_ID");
	});
});
