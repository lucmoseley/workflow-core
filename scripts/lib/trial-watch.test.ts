// @vitest-environment node
import { describe, expect, it } from "vitest";
import { type Ports, runTrialWatch } from "./trial-watch.mts";

const DAY = 86_400_000;
const START = Date.parse("2026-12-12T02:54:31Z");

const fakePorts = (over: Partial<Ports> & { records?: string[] } = {}) => {
	const records = over.records ?? [];
	const posts: string[] = [];
	const said: string[] = [];
	let removed = 0;
	const ports: Ports = {
		now: () => START + 8 * DAY,
		readTrialStart: () => START,
		readIssueState: () => "OPEN",
		listCrashDumps: () => [],
		readPowerEvents: () => [],
		listLiveDumps: () => [],
		readWindowsAvailMb: () => [900, 1200, 1300, 1400],
		lastRecords: () => [...records],
		record: (line) => records.push(line),
		post: (body) => {
			posts.push(body);
			return null;
		},
		removeSelf: () => {
			removed++;
			return null;
		},
		say: (line) => said.push(line),
		...over,
	};
	return { ports, records, posts, said, removed: () => removed };
};

describe("runTrialWatch", () => {
	it("on a clean day posts nothing and logs one clean line with the memory figures", () => {
		const f = fakePorts();
		expect(runTrialWatch(f.ports)).toBe(0);
		expect(f.posts).toEqual([]);
		expect(f.records).toHaveLength(1);
		expect(f.records[0]).toMatch(
			/^\S+ clean win_avail_mb over 7 days: p10 900 MB, median 1200 MB \(4 minutes\)$/,
		);
	});

	it("leaves memory unjudged before trial day 7", () => {
		let asked = false;
		const f = fakePorts({
			now: () => START + 3 * DAY,
			readWindowsAvailMb: () => {
				asked = true;
				return [1];
			},
		});
		expect(runTrialWatch(f.ports)).toBe(0);
		expect(asked).toBe(false);
		expect(f.records[0]).toContain(
			"clean memory unjudged until trial day 7 (day 3)",
		);
	});

	it("posts a memory stop once on p10 under 600 MB, naming both figures, then only logs it", () => {
		const records: string[] = [];
		const low = () => [
			500, 1100, 1100, 1100, 1100, 1100, 1100, 1100, 1100, 1100,
		];
		const first = fakePorts({ records, readWindowsAvailMb: low });
		expect(runTrialWatch(first.ports)).toBe(0);
		expect(first.posts).toHaveLength(1);
		expect(first.posts[0]).toContain("**Trial watch: memory stop**");
		expect(first.posts[0]).toContain("p10 500 MB, median 1100 MB");
		const again = fakePorts({ records, readWindowsAvailMb: low });
		runTrialWatch(again.ports);
		expect(again.posts).toEqual([]);
		expect(records.map((r) => r.split(" ")[1])).toEqual([
			"memory-stop",
			"memory-stop",
		]);
	});

	it("stops on a median under 1,030 MB with p10 above 600 MB", () => {
		const f = fakePorts({ readWindowsAvailMb: () => [700, 1000, 1000, 1500] });
		runTrialWatch(f.ports);
		expect(f.posts[0]).toContain("memory stop");
	});

	it("fails on a bugcheck dump newer than the trial start and ignores older ones", () => {
		const f = fakePorts({
			listCrashDumps: () => [
				{ path: "/mnt/c/Windows/MEMORY.DMP", at: START - DAY },
				{ path: "/mnt/c/Windows/Minidump/121526-1-01.dmp", at: START + DAY },
			],
		});
		expect(runTrialWatch(f.ports)).toBe(0);
		expect(f.posts).toHaveLength(1);
		expect(f.posts[0]).toContain("**Trial watch: fail**");
		expect(f.posts[0]).toContain("121526-1-01.dmp");
		expect(f.posts[0]).not.toContain("MEMORY.DMP");
		expect(f.records[0]).toMatch(/^\S+ fail bugcheck dump/);
	});

	it("fails on a Kernel-Power 41 paired with a 142, and not on a lone 41", () => {
		const at = START + DAY;
		const paired = fakePorts({
			readPowerEvents: () => [
				{ id: 41, at, detail: "BugcheckCode 0" },
				{ id: 142, at: at + 1, detail: "ResetReasonMask 1" },
			],
		});
		runTrialWatch(paired.ports);
		expect(paired.posts[0]).toContain(
			"Kernel-Power 41 at 2026-12-13T02:54:31.000Z (BugcheckCode 0) with 142",
		);
		const lone = fakePorts({
			readPowerEvents: () => [{ id: 41, at, detail: "BugcheckCode 0" }],
		});
		runTrialWatch(lone.ports);
		expect(lone.posts).toEqual([]);
	});

	it("fails on a PFN flagged in two consecutive in-trial live dumps, not across a gap, an unscanned dump or the trial start", () => {
		const buildDump = (
			name: string,
			hours: number,
			flagged: string[] | null,
		) => ({
			name,
			at: START + hours * 3_600_000,
			flagged,
		});
		const f = fakePorts({
			listLiveDumps: () => [
				buildDump("watch-z.dmp", 9, ["0x9"]),
				buildDump("watch-y.dmp", 11, null),
				buildDump("watch-x.dmp", 13, ["0x9"]),
				buildDump("watch-a.dmp", -1, ["0x1"]),
				buildDump("watch-b.dmp", 1, ["0x1", "0x2"]),
				buildDump("watch-c.dmp", 3, []),
				buildDump("watch-d.dmp", 5, ["0x2", "0x3"]),
				buildDump("watch-e.dmp", 7, ["0x3"]),
			],
		});
		runTrialWatch(f.ports);
		expect(f.posts).toHaveLength(1);
		expect(f.posts[0]).toContain(
			"PFN 0x3 in two consecutive live dumps, watch-d.dmp and watch-e.dmp",
		);
		expect(f.posts[0]).not.toContain("0x1");
		expect(f.posts[0]).not.toContain("0x9");
		expect(f.posts[0]).not.toContain("0x2 ");
	});

	it("posts each fail's evidence once, and posts new evidence that follows", () => {
		const records: string[] = [];
		const first = { path: "/w/a.dmp", at: START + DAY };
		const second = { path: "/w/b.dmp", at: START + 2 * DAY };
		const one = fakePorts({ records, listCrashDumps: () => [first] });
		runTrialWatch(one.ports);
		const same = fakePorts({ records, listCrashDumps: () => [first] });
		runTrialWatch(same.ports);
		expect(same.posts).toEqual([]);
		const more = fakePorts({ records, listCrashDumps: () => [first, second] });
		runTrialWatch(more.ports);
		expect(more.posts).toHaveLength(1);
		expect(more.posts[0]).toContain("/w/b.dmp");
		expect(more.posts[0]).not.toContain("/w/a.dmp");
	});

	it("removes itself once the trial-read ticket closes, judging nothing", () => {
		const f = fakePorts({
			readIssueState: () => "CLOSED",
			listCrashDumps: () => [{ path: "/w/a.dmp", at: START + DAY }],
		});
		expect(runTrialWatch(f.ports)).toBe(0);
		expect(f.removed()).toBe(1);
		expect(f.posts).toEqual([]);
		expect(f.records).toEqual([]);
	});

	it("does nothing before a trial start is recorded", () => {
		const f = fakePorts({ readTrialStart: () => null });
		expect(runTrialWatch(f.ports)).toBe(0);
		expect(f.records).toEqual([]);
		expect(f.said).toEqual(["no trial start recorded; nothing to watch"]);
	});

	it("on a failed read posts once, logs it, and on the next failing run only logs", () => {
		const records: string[] = [];
		const broken = () => {
			throw new Error("wevtutil exited 5: Access is denied.");
		};
		const first = fakePorts({ records, readPowerEvents: broken });
		expect(runTrialWatch(first.ports)).toBe(1);
		expect(first.posts).toHaveLength(1);
		expect(first.posts[0]).toContain(
			"**The trial watch run failed** (#7839): wevtutil exited 5",
		);
		const again = fakePorts({ records, readPowerEvents: broken });
		expect(runTrialWatch(again.ports)).toBe(1);
		expect(again.posts).toEqual([]);
		expect(records.map((r) => r.split(" ")[1])).toEqual(["failed", "failed"]);
	});

	it("counts a 7-day window with no Windows reading as a failed run", () => {
		const f = fakePorts({ readWindowsAvailMb: () => [] });
		expect(runTrialWatch(f.ports)).toBe(1);
		expect(f.records[0]).toContain(
			"failed no win_avail_mb reading in the last 7 days",
		);
	});
	it("on a failed post records no outcome, so the next run posts the evidence again", () => {
		const records: string[] = [];
		const dumps = () => [{ path: "/w/a.dmp", at: START + DAY }];
		const down = fakePorts({
			records,
			listCrashDumps: dumps,
			post: () => "HTTP 502",
		});
		expect(runTrialWatch(down.ports)).toBe(1);
		expect(records.map((r) => r.split(" ")[1])).toEqual(["failed"]);
		expect(records[0]).toContain("could not post on #7840: HTTP 502");
		const up = fakePorts({ records, listCrashDumps: dumps });
		expect(runTrialWatch(up.ports)).toBe(0);
		expect(
			up.posts.filter((b) => b.includes("Trial watch: fail")),
		).toHaveLength(1);
	});

	it("with a fail and a memory stop both holding, posts each once", () => {
		const records: string[] = [];
		const over = {
			records,
			listCrashDumps: () => [{ path: "/w/a.dmp", at: START + DAY }],
			readWindowsAvailMb: () => [500, 900],
		};
		const first = fakePorts(over);
		runTrialWatch(first.ports);
		expect(first.posts).toHaveLength(2);
		const again = fakePorts(over);
		runTrialWatch(again.ports);
		expect(again.posts).toEqual([]);
	});
});
