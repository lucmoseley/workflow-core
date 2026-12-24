// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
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
	readRecords,
	resumeWith,
	store,
	writeRecordFile,
	writeTurns,
} from "./lib/claude-child-testkit.ts";
import { buildResultRow } from "./lib/headless-run-fake.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { exitCodeOf } from "./lib/process-fixture.ts";
import { waitUntil } from "./lib/wait-for.ts";

childDirFixture();

const AT_ONCE = { WFC_CHROME_TURN_WAIT_MS: "1" };
const turnFile = () => path.join(store(), "running.lock");

const writeWindowsShort = () =>
	fs.writeFileSync(
		path.join(dir, "memwatch-minute.jsonl"),
		`${JSON.stringify({ ts: new Date().toISOString(), win_avail_mb: 300, win_age_s: 0 })}\n`,
	);

async function holdTurn() {
	const holder = path.join(dir, "claude-child.js");
	fs.mkdirSync(store(), { recursive: true });
	fs.writeFileSync(
		holder,
		`const { pidLock } = require(${JSON.stringify(path.resolve(import.meta.dirname, "lib/pid-lock.js"))});
pidLock(${JSON.stringify(turnFile())}, "claude-child.js").acquire();
setInterval(() => {}, 1000);
`,
	);
	const child = keptSpawn("concurrent").spawn(process.execPath, [holder], {
		stdio: "ignore",
	});
	await waitUntil("the turn to be held", () =>
		expect(fs.existsSync(turnFile())).toBe(true),
	);
	return child;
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
		expect(row.notes).toEqual([expect.stringContaining("300 MB free")]);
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
			expect.stringContaining(`launcher pid ${holder.pid}`),
		]);
		expect(hasLaunched()).toBe(false);
		holder.kill("SIGKILL");
		await exitCodeOf(holder);
		expect(chrome(AT_ONCE).status).toBe(0);
		expect(hasLaunched()).toBe(true);
		expect(fs.existsSync(turnFile())).toBe(false);
	});

	it("closes tabs whatever Windows has free and whoever has the turn", async () => {
		writeRecordFile();
		resumeWith([CLOSED_ROW, buildResultRow()]);
		writeWindowsShort();
		const holder = await holdTurn();
		const r = close(["--session", CLOSE_ID]);
		holder.kill("SIGKILL");
		expect(line(r)).toMatchObject({ outcome: "closed" });
	});
});
