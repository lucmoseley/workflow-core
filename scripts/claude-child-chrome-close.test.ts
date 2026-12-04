// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readProcStartOf } from "./lib/arbiter-proc.js";
import { buildToolResultRow } from "./lib/chrome-rows-fake.ts";
import {
	ago,
	buildOverflowJobEnv,
	CLOSE_ID,
	CLOSED_ROW,
	childDirFixture,
	close,
	closedLog,
	closeStoreFixture,
	dir,
	findFile,
	Hour,
	launched,
	line,
	NOW,
	OVERFLOW_REFUSAL,
	otherSeat,
	readSeen,
	recordAt,
	resumeWith,
	run,
	seat,
	stdinClosed,
	store,
	storedRecord,
	writeRecordFile,
} from "./lib/claude-child-testkit.ts";
import { buildResultRow } from "./lib/headless-run-fake.ts";

childDirFixture();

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
		expect(closedLog()).toEqual([
			expect.objectContaining({ sessionId: CLOSE_ID, by: "done" }),
		]);
		expect(stdinClosed()).toBe(true);
	});

	it("keeps a held record's heldSince on its closed-log line, its hold ignored on --session", () => {
		const heldSince = NOW;
		writeRecordFile({ heldSince });
		resumeWith([CLOSED_ROW, buildResultRow()]);
		expect(close(["--session", CLOSE_ID]).status).toBe(0);
		expect(closedLog()[0]).toMatchObject({ heldSince, by: "done" });
	});

	it("deletes a record whose group is gone", () => {
		writeRecordFile();
		resumeWith([
			buildToolResultRow("This session's tab group no longer exists."),
			buildResultRow(),
		]);
		expect(line(close(["--session", CLOSE_ID])).outcome).toBe("gone");
		expect(fs.existsSync(recordAt())).toBe(false);
		expect(closedLog()).toEqual([]);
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
		expect(storedRecord()).toMatchObject({
			attempts: 0,
			lastReason: "not-connected",
		});
		expect(stdinClosed()).toBe(false);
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
		expect(storedRecord().lastReason).toMatch(OVERFLOW_REFUSAL);
		expect(storedRecord().lastReason).not.toContain(
			"the seat is not logged in",
		);
		expect(launched()).toBe(false);
	});

	it("counts an attempt for any other failure", () => {
		writeRecordFile();
		resumeWith([buildResultRow({ result: "out of allowance" })]);
		expect(line(close(["--session", CLOSE_ID])).outcome).toBe("failed");
		expect(storedRecord()).toMatchObject({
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
			startedAt: ago(8 * 24 * Hour),
		});
		resumeWith([CLOSED_ROW, buildResultRow()]);
		expect(line(close(["--session", CLOSE_ID])).outcome).toBe("given-up");
		expect(launched()).toBe(false);
	});

	it("refuses a record whose launcher still runs", () => {
		writeRecordFile({
			launcherPid: process.pid,
			launcherStart: readProcStartOf(process.pid),
		});
		const r = close(["--session", CLOSE_ID]);
		expect(r.status).toBe(2);
		expect(line(r).outcome).toBe("refused");
		expect(launched()).toBe(false);
	});

	it("lists held records with their seat, hold start, title and URL", () => {
		const heldSince = NOW;
		writeRecordFile({
			heldSince,
			heldTab: { tabId: 8, title: "Example", url: "https://example.com/" },
		});
		const r = close(["--held"]);
		expect(r.status).toBe(0);
		expect(line(r).held).toEqual([
			expect.objectContaining({
				sessionId: CLOSE_ID,
				seat: otherSeat(),
				heldSince,
				title: "Example",
				url: "https://example.com/",
			}),
		]);
	});

	it.each([
		["no form", [], "one of --session, --sweep or --held"],
		["two forms", ["--sweep", "--held"], "one of --session"],
		["--trap alone", ["--sweep", "--trap"], "--trap goes with --session"],
		["a session that is no id", ["--session", "../x"], "not a session id"],
		[
			"a --config-dir",
			["--held", "--config-dir", "SEAT"],
			"takes no --config-dir",
		],
	])("refuses %s", (_, args, says) => {
		const r = close(args.map((a) => (a === "SEAT" ? seat : a)));
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(says);
	});
});
