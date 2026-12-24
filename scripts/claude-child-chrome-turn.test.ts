// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { pidAlive } from "./lib/arbiter-proc.js";
import {
	buildRunEnv,
	CLOSE_ID,
	CLOSED_ROW,
	childDirFixture,
	chrome,
	close,
	closeStoreFixture,
	dir,
	hasLaunched,
	line,
	oneLine,
	prompt,
	readRecords,
	resumeWith,
	SCRIPT,
	seat,
	turnFile,
	writeRecordFile,
	writeTurns,
} from "./lib/claude-child-testkit.ts";
import { buildResultRow } from "./lib/headless-run-fake.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { plantLiveLock } from "./lib/pid-lock-testkit.ts";
import { closeCodeOf } from "./lib/process-fixture.ts";
import { waitUntil } from "./lib/wait-for.ts";

childDirFixture();

const AT_ONCE = { WFC_CHROME_TURN_WAIT_MS: "1" };

const writeWindowsShort = () =>
	fs.writeFileSync(
		path.join(dir, "memwatch-minute.jsonl"),
		`${JSON.stringify({ ts: new Date().toISOString(), win_avail_mb: 300, win_age_s: 0 })}\n`,
	);

async function holdTurn() {
	await plantLiveLock(turnFile(), path.basename(SCRIPT));
	return Number(fs.readFileSync(turnFile(), "utf8"));
}

describe("#8541: chrome launches only on Windows' memory and the machine's one turn", () => {
	closeStoreFixture();

	it("refuses in its one line, launching nothing, while Windows stays short", () => {
		writeTurns([[buildResultRow()]]);
		writeWindowsShort();
		const r = chrome(AT_ONCE);
		expect(r.status).toBe(1);
		const row = oneLine(r);
		expect(row.subtype).toBe("launcher_failed");
		expect(row.notes).toEqual([
			expect.stringMatching(/300 MB free.*run this again later/),
		]);
		expect(r.stderr).toContain("waiting up to");
		expect(hasLaunched()).toBe(false);
		expect(readRecords()).toEqual([]);
		expect(fs.existsSync(turnFile())).toBe(false);
	});

	it("refuses while another launcher has the turn, and launches once that one is killed", async () => {
		writeTurns([[buildResultRow()]]);
		const holder = await holdTurn();
		const refused = chrome(AT_ONCE);
		expect(refused.status).toBe(1);
		expect(oneLine(refused).notes).toEqual([
			expect.stringMatching(
				new RegExp(`launcher pid ${holder}\\b.*run this again later`),
			),
		]);
		expect(hasLaunched()).toBe(false);
		process.kill(holder, "SIGKILL");
		await waitUntil("the holder to end", () =>
			expect(pidAlive(holder)).toBe(false),
		);
		expect(chrome(AT_ONCE).status).toBe(0);
		expect(hasLaunched()).toBe(true);
		expect(fs.existsSync(turnFile())).toBe(false);
	});

	it("still prints its one line where it is killed while it waits", async () => {
		writeWindowsShort();
		const launcher = keptSpawn("concurrent").spawn(
			process.execPath,
			[
				SCRIPT,
				"chrome",
				"--config-dir",
				seat,
				"--pages",
				"1",
				"--prompt-file",
				prompt(),
			],
			{ env: buildRunEnv({}), stdio: ["ignore", "pipe", "pipe"] },
		);
		let stdout = "";
		let stderr = "";
		launcher.stdout.on("data", (d) => {
			stdout += d;
		});
		launcher.stderr.on("data", (d) => {
			stderr += d;
		});
		await waitUntil("the launcher to wait", () =>
			expect(stderr).toContain("waiting up to"),
		);
		launcher.kill("SIGTERM");
		expect(await closeCodeOf(launcher)).toBe(1);
		expect(oneLine({ stdout })).toMatchObject({
			subtype: "launcher_failed",
			notes: [expect.stringContaining("SIGTERM ended the wait")],
		});
		expect(hasLaunched()).toBe(false);
		expect(fs.existsSync(turnFile())).toBe(false);
	});

	it("closes tabs whatever Windows has free and whoever has the turn", async () => {
		writeRecordFile();
		resumeWith([CLOSED_ROW, buildResultRow()]);
		writeWindowsShort();
		await holdTurn();
		const r = close(["--session", CLOSE_ID]);
		expect(r.status).toBe(0);
		expect(line(r)).toMatchObject({ outcome: "closed" });
	});
});
