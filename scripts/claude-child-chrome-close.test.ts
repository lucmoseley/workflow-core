// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readProcStartOf } from "./lib/arbiter-proc.js";
import { buildToolResultRow } from "./lib/chrome-rows-fake.ts";
import { buildFakeDesktop } from "./lib/chrome-windows-fake.ts";
import {
	ago,
	buildOverflowJobEnv,
	CLOSE_ID,
	CLOSED_ROW,
	childDirFixture,
	close,
	closeStoreFixture,
	dir,
	HOUR_MS,
	hasLaunched,
	isStdinClosed,
	line,
	NOW,
	OVERFLOW_REFUSAL,
	otherSeat,
	readClosedLog,
	readSeen,
	readStoredRecord,
	recordAt,
	resumeWith,
	run,
	seat,
	store,
	writeRecordFile,
} from "./lib/claude-child-testkit.ts";
import { buildResultRow } from "./lib/headless-run-fake.ts";

childDirFixture();

const OTHER_ID = "00000000-0000-4000-8000-0000000000c2";

const findFile = (root: string, name: string): string => {
	const hit = (fs.readdirSync(root, { recursive: true }) as string[]).find(
		(f) => path.basename(f) === name,
	);
	if (!hit) throw new Error(`no ${name} under ${root}`);
	return path.join(root, hit);
};

describe("chrome-close", () => {
	closeStoreFixture();

	it("resumes the session on the record's seat, from an empty directory, with the two tab tools alone", () => {
		writeRecordFile();
		resumeWith([CLOSED_ROW, buildResultRow()]);
		const r = close(["--session", CLOSE_ID]);
		expect(r.status).toBe(0);
		expect(line(r)).toMatchObject({ sessionId: CLOSE_ID, outcome: "closed" });
		const { argv, sessionId, env, cwd } = readSeen();
		expect(sessionId).toBe(CLOSE_ID);
		expect(argv).toEqual(
			expect.arrayContaining([
				"--resume",
				CLOSE_ID,
				"--chrome",
				"--input-format",
			]),
		);
		expect(argv[argv.indexOf("--allowedTools") + 1]).toBe(
			"mcp__claude-in-chrome__tabs_context_mcp,mcp__claude-in-chrome__tabs_close_mcp",
		);
		expect(env.CLAUDE_CONFIG_DIR).toBe(otherSeat());
		expect(path.basename(cwd)).toMatch(/^wfc-chrome-close-/);
		expect(fs.readdirSync(cwd)).toEqual([]);
		expect(fs.existsSync(recordAt())).toBe(false);
		expect(readClosedLog()).toEqual([
			expect.objectContaining({ sessionId: CLOSE_ID, by: "done" }),
		]);
		expect(isStdinClosed()).toBe(true);
	});

	it.each([
		["the killed child's closer", ["--session", CLOSE_ID]],
		["the sweep", ["--sweep"]],
	])(
		"closes, by %s, the blank window recorded for a child (#8515)",
		(_, args) => {
			if (args[0] === "--session")
				writeRecordFile({ profile: "Profile 1", session: null });
			resumeWith([CLOSED_ROW, buildResultRow()]);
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
			const app = "Chrome.UserData.Profile1";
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
			resumeWith([CLOSED_ROW, buildResultRow()]);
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
			const app = "Chrome.UserData.Profile1";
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
		writeRecordFile({ heldSince });
		resumeWith([CLOSED_ROW, buildResultRow()]);
		expect(close(["--session", CLOSE_ID]).status).toBe(0);
		expect(readClosedLog()[0]).toMatchObject({ heldSince, by: "done" });
	});

	it("deletes a record whose group is gone", () => {
		writeRecordFile();
		resumeWith([
			buildToolResultRow("This session's tab group no longer exists."),
			buildResultRow(),
		]);
		expect(line(close(["--session", CLOSE_ID])).outcome).toBe("gone");
		expect(fs.existsSync(recordAt())).toBe(false);
		expect(readClosedLog()).toEqual([]);
	});

	it("gives up a record whose resume cannot see its group, its report naming its tabs, since they may still be open (#7828; a gone group still deletes)", () => {
		writeRecordFile({
			tabs: [{ tabId: 8, title: "Billing", url: "https://x.test/" }],
		});
		resumeWith([
			buildToolResultRow(
				"This session has no tab group of its own. Any tabs opened earlier in this conversation may still be open in Chrome, in a group this session cannot see or control.",
			),
			buildResultRow(),
		]);
		const r = close(["--session", CLOSE_ID]);
		expect(line(r)).toMatchObject({
			outcome: "given-up",
			reason: "the resumed session cannot see its tab group",
		});
		expect(fs.existsSync(recordAt())).toBe(false);
		expect(readClosedLog()).toEqual([]);
		const report = findFile(seat, `chrome-give-up-${CLOSE_ID}.report.json`);
		const { text } = JSON.parse(fs.readFileSync(report, "utf8"));
		expect(text).toContain('"Billing" (https://x.test/)');
	});

	it("deletes a record naming no tab whose resume cannot see its group, giving nothing up (#7828)", () => {
		writeRecordFile({ tabs: [] });
		resumeWith([
			buildToolResultRow("This session has no tab group of its own."),
			buildResultRow(),
		]);
		expect(line(close(["--session", CLOSE_ID])).outcome).toBe("gone");
		expect(fs.existsSync(recordAt())).toBe(false);
		expect(
			fs.existsSync(path.join(store(), "given-up", `${CLOSE_ID}.json`)),
		).toBe(false);
	});

	it("spends no attempt where the bridge is not connected, stopping the resume by signal", () => {
		writeRecordFile();
		resumeWith([
			buildToolResultRow("Browser extension is not connected."),
			buildResultRow(),
		]);
		const r = close(["--session", CLOSE_ID]);
		expect(r.status).toBe(1);
		expect(line(r).outcome).toBe("not-connected");
		expect(readStoredRecord(CLOSE_ID)).toMatchObject({
			attempts: 0,
			lastReason: "not-connected",
		});
		expect(isStdinClosed()).toBe(false);
	});

	it("refuses a resume on an overflow job's seat with no login, naming the seat (#6831)", () => {
		writeRecordFile();
		resumeWith([CLOSED_ROW, buildResultRow()]);
		const r = run(["chrome-close", "--session", CLOSE_ID], {
			TMPDIR: dir,
			WFC_NOW: NOW,
			...buildOverflowJobEnv("~/.claude2"),
		});
		expect(line(r).outcome).toBe("failed");
		expect(readStoredRecord(CLOSE_ID).lastReason).toMatch(OVERFLOW_REFUSAL);
		expect(readStoredRecord(CLOSE_ID).lastReason).not.toContain(
			"the seat is not logged in",
		);
		expect(hasLaunched()).toBe(false);
	});

	it("counts an attempt for any other failure", () => {
		writeRecordFile();
		resumeWith([buildResultRow({ result: "out of allowance" })]);
		expect(line(close(["--session", CLOSE_ID])).outcome).toBe("failed");
		expect(readStoredRecord(CLOSE_ID)).toMatchObject({
			attempts: 1,
			lastReason: "out of allowance",
		});
	});

	it("gives a record up on its third failed attempt, reporting its tab for a session to pass on", () => {
		writeRecordFile({
			attempts: 2,
			tabs: [{ tabId: 8, title: "Example", url: "https://example.com/" }],
		});
		resumeWith([buildResultRow({ result: "still open" })]);
		expect(line(close(["--session", CLOSE_ID])).outcome).toBe("given-up");
		expect(fs.existsSync(recordAt())).toBe(false);
		const gone = JSON.parse(
			fs.readFileSync(
				path.join(store(), "given-up", `${CLOSE_ID}.json`),
				"utf8",
			),
		);
		expect(gone).toMatchObject({ attempts: 3, reason: "still open" });
		expect(Date.parse(gone.givenUpAt)).not.toBeNaN();
		const report = findFile(seat, `chrome-give-up-${CLOSE_ID}.report.json`);
		const { text } = JSON.parse(fs.readFileSync(report, "utf8"));
		for (const part of [
			'"Example" (https://example.com/)',
			otherSeat(),
			CLOSE_ID,
		])
			expect(text).toContain(part);
	});

	it("gives up without resuming a record past its 7 days", () => {
		writeRecordFile({
			startedAt: ago(8 * 24 * HOUR_MS),
		});
		resumeWith([CLOSED_ROW, buildResultRow()]);
		expect(line(close(["--session", CLOSE_ID])).outcome).toBe("given-up");
		expect(hasLaunched()).toBe(false);
	});

	it("refuses a record whose launcher still runs", () => {
		writeRecordFile({
			launcherPid: process.pid,
			launcherStart: readProcStartOf(process.pid),
		});
		const r = close(["--session", CLOSE_ID]);
		expect(r.status).toBe(1);
		expect(line(r).outcome).toBe("refused");
		expect(hasLaunched()).toBe(false);
	});
});
