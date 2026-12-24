// @vitest-environment node
import { describe, expect, it } from "vitest";
import { waitForChromeTurn } from "./chrome-turn.js";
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
	free = [true],
}: {
	windows?: WindowsRead[];
	free?: boolean[];
}) {
	let ms = 0;
	let reads = 0;
	let tries = 0;
	let isHeld = false;
	const said: string[] = [];
	const end = await waitForChromeTurn({
		turn: {
			acquire: () => {
				isHeld ||= at(free, tries++);
				return isHeld;
			},
			holder: () => 4242,
			release: () => {
				isHeld = false;
			},
		},
		say: (line) => said.push(line),
		waitMs: WAIT_MS,
		readWindows: () => at(windows, reads++),
		clock: () => ms,
		sleep: async (by) => {
			ms += by;
		},
	});
	return { end, said, isHeld, ms };
}

describe("#8541: a Chrome child waits for Windows' memory and for the machine's one turn", () => {
	it("launches at once, silently, where Windows has memory and no child runs", async () => {
		expect(await wait({})).toEqual({
			end: { ok: true, notes: [] },
			said: [],
			isHeld: true,
			ms: 0,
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
				notes: [expect.stringMatching(/^waited 20 s to launch: /)],
			});
			expect(isHeld).toBe(true);
		},
	);

	it("waits while another child has the turn, naming its launcher, then launches", async () => {
		const { end, said, ms } = await wait({ free: [false, true] });
		expect(ms).toBe(10_000);
		expect(said[0]).toContain("launcher pid 4242");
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

	it("names both limits where both hold", async () => {
		const { end } = await wait({ windows: [LOW], free: [false] });
		expect(end).toEqual({
			ok: false,
			why: expect.stringMatching(/launcher pid 4242.*300 MB free/),
		});
	});

	it("launches on a stale reading, noting it, and on no log at all", async () => {
		const stale = await wait({ windows: [{ state: "stale", why: "old" }] });
		expect(stale.end).toEqual({
			ok: true,
			notes: [expect.stringContaining("Windows memory unread")],
		});
		const absent = await wait({ windows: [{ state: "absent" }] });
		expect(absent.end).toEqual({ ok: true, notes: [] });
	});
});
