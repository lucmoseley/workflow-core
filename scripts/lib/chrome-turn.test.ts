// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { readProcStartOf } from "./arbiter-proc.js";
import { writeRecord } from "./chrome-child-store.js";
import { takeChromeTurn } from "./chrome-turn.mts";
import { pidLock } from "./pid-lock.js";
import { plantLiveLock } from "./pid-lock-testkit.ts";
import type { WindowsRead } from "./windows-memory.js";

const CLEAR: WindowsRead = { state: "fresh", mb: 2000, ageS: 30 };
const LOW: WindowsRead = { state: "fresh", mb: 300, ageS: 30 };
const PAGING: WindowsRead = {
	state: "fresh",
	mb: 2000,
	ageS: 30,
	pagesIn: 100_000,
};
const WAIT_MS = 60_000;

const at = <T>(list: T[], i: number): T =>
	list[Math.min(i, list.length - 1)] as T;

async function wait({
	windows = [CLEAR],
	heldFor = 0,
	orphan,
}: {
	windows?: WindowsRead[];
	heldFor?: number;
	orphan?: { pid: number; start: string | null };
}) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-turn-"));
	onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	vi.stubEnv("CLAUDE_CONFIG_DIR", dir);
	if (orphan)
		writeRecord({
			sessionId: "00000000-0000-4000-8000-000000008541",
			seat: dir,
			launcherPid: 2 ** 22 + 1,
			launcherStart: "1",
			childPid: orphan.pid,
			childStart: orphan.start,
			startedAt: new Date().toISOString(),
			attempts: 0,
		});
	const file = path.join(dir, "running.lock");
	if (heldFor > 0) await plantLiveLock(file, "claude-child.js");
	const turn = pidLock(file, "claude-child.js");
	const holder = turn.holder();
	let ms = 0;
	let reads = 0;
	const said: string[] = [];
	const end = await takeChromeTurn({
		turn,
		say: (line) => said.push(line),
		waitMs: WAIT_MS,
		readWindows: () => at(windows, reads++),
		clock: () => ms,
		sleep: async (by) => {
			ms += by;
			if (heldFor > 0 && ms >= heldFor) fs.rmSync(file, { force: true });
		},
	});
	return { end, said, isHeld: fs.existsSync(file), ms, holder };
}

describe("#8541: a Chrome child waits for Windows' memory and for the machine's one turn", () => {
	it("launches at once, silently, where Windows has memory and no child runs", async () => {
		expect(await wait({})).toEqual({
			end: { ok: true, waited: false, notes: [] },
			said: [],
			isHeld: true,
			ms: 0,
			holder: null,
		});
	});

	it.each([
		["short of memory", LOW, "300 MB free"],
		["paging", PAGING, "100000 pages a minute"],
	])(
		"waits while Windows is %s, saying so, then launches",
		async (_, read, says) => {
			const { end, said, isHeld, ms } = await wait({
				windows: [read, read, CLEAR],
			});
			expect(ms).toBe(20_000);
			expect(said).toEqual([
				expect.stringMatching(/^waiting up to 60 s to launch: /),
			]);
			expect(said[0]).toContain(says);
			expect(end).toEqual({
				ok: true,
				waited: true,
				notes: [expect.stringMatching(/^waited 20 s to launch: /)],
			});
			expect(isHeld).toBe(true);
		},
	);

	it("waits while another child has the turn, naming its launcher, then launches", async () => {
		const { end, said, ms, holder } = await wait({ heldFor: 10_000 });
		expect(ms).toBe(10_000);
		expect(said[0]).toContain(`launcher pid ${holder}`);
		expect(end.ok).toBe(true);
	});

	it("refuses once the wait runs out, giving the turn back", async () => {
		const { end, isHeld, ms } = await wait({ windows: [LOW] });
		expect(ms).toBe(WAIT_MS);
		expect(end).toEqual({
			ok: false,
			why: expect.stringMatching(
				/after 60 s, .*300 MB free.*run this again later/,
			),
		});
		expect(isHeld).toBe(false);
	});

	it("refuses while a child whose launcher died still runs", async () => {
		const { end, isHeld } = await wait({
			orphan: { pid: process.pid, start: readProcStartOf(process.pid) },
		});
		expect(end).toEqual({
			ok: false,
			why: expect.stringContaining(
				`launcher died still runs (pid ${process.pid})`,
			),
		});
		expect(isHeld).toBe(false);
	});

	it("names both limits where both hold", async () => {
		const { end, holder } = await wait({
			windows: [LOW],
			heldFor: WAIT_MS * 2,
		});
		expect(end).toEqual({
			ok: false,
			why: expect.stringMatching(
				new RegExp(`launcher pid ${holder}\\b.*300 MB free`),
			),
		});
	});

	it("launches on a stale reading, noting it, and on no log at all", async () => {
		const stale = await wait({ windows: [{ state: "stale", why: "old" }] });
		expect(stale.end).toEqual({
			ok: true,
			waited: false,
			notes: [expect.stringContaining("Windows memory unread")],
		});
		const absent = await wait({ windows: [{ state: "absent" }] });
		expect(absent.end).toEqual({ ok: true, waited: false, notes: [] });
	});
});
