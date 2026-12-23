// @vitest-environment node
import { expect, it } from "vitest";
import {
	buildWaitLines,
	shaState,
	WAIT_BOUND_MS,
	WAIT_POLL_MS,
	waitForLanding,
} from "./landing-wait.js";

type ShaState = "landed" | "pending" | "dropped" | "left";
type Step = Record<string, ShaState> | { fault: number; network: boolean };

const NET = { fault: 1, network: true };
const LEDGER = { fault: 1, network: false };

const A = "a".repeat(40);
const B = "b".repeat(40);

const scripted = (...steps: Step[]) => {
	let clock = 0;
	let reads = 0;
	const waited: (readonly string[])[] = [];
	const read = (shas: readonly string[]) => {
		waited.push(shas);
		const step = steps[Math.min(reads++, steps.length - 1)];
		if ("fault" in step && typeof step.fault === "number")
			return { fault: step.fault, network: step.network === true };
		const states = new Map(Object.entries(step as Record<string, ShaState>));
		return { lines: [`read ${reads}`], states, queueRead: true };
	};
	const io = {
		sleep: (ms: number) => {
			clock += ms;
		},
		elapsed: () => clock,
	};
	return { read, io, reads: () => reads, waited };
};

it("exits at once, reading once, where nothing is queued", () => {
	const s = scripted({ [A]: "landed" });

	const o = waitForLanding(s.read, s.io);

	expect(o.kind).toBe("idle");
	expect(s.reads()).toBe(1);
	if (o.kind === "fault") throw new Error("fault");
	expect(buildWaitLines(o)).toEqual([
		"wait: nothing of this session's is queued, so there is nothing to wait for.",
	]);
});

it("exits landed on the first reading with every queued sha on main", () => {
	const s = scripted(
		{ [A]: "pending", [B]: "pending" },
		{ [A]: "landed", [B]: "pending" },
		{ [A]: "landed", [B]: "landed" },
	);

	const o = waitForLanding(s.read, s.io);

	expect(o).toMatchObject({ kind: "landed", ms: 2 * WAIT_POLL_MS });
	expect(s.reads()).toBe(3);
	if (o.kind !== "landed") throw new Error(o.kind);
	expect(o.reading.lines).toEqual(["read 3"]);
	expect(buildWaitLines(o)).toEqual([
		"wait: landed — every queued commit is on main, after 0 min 40 s.",
	]);
});

it("exits dropped on a dropped stay, naming the sha", () => {
	const s = scripted(
		{ [A]: "pending", [B]: "pending" },
		{ [A]: "dropped", [B]: "landed" },
	);

	const o = waitForLanding(s.read, s.io);

	expect(o).toMatchObject({ kind: "unlanded", dropped: [A], withdrawn: [] });
	if (o.kind !== "unlanded") throw new Error(o.kind);
	expect(buildWaitLines(o).join("\n")).toMatch(
		new RegExp(
			`^wait: dropped — ${A.slice(0, 9)} left the queue without landing, after 0 min 20 s; \`node \\S*landing-status\\.js\` shows why each was dropped\\.$`,
		),
	);
});

it.each([
	["the last reading lacks", {}],
	["HEAD still holds off its queue ref", { [A]: "left" }],
] as [string, Record<string, ShaState>][])(
	"exits withdrawn on a sha %s, paired with 'exits landed on the first reading with every queued sha on main' (#8471)",
	(_, gone) => {
		const s = scripted(
			{ [A]: "pending", [B]: "pending" },
			{ ...gone, [B]: "landed" },
		);

		const o = waitForLanding(s.read, s.io);

		expect(o).toMatchObject({ kind: "unlanded", dropped: [], withdrawn: [A] });
		if (o.kind !== "unlanded") throw new Error(o.kind);
		expect(buildWaitLines(o)).toEqual([
			`wait: withdrawn — ${A.slice(0, 9)} left the queue without landing, after 0 min 20 s; neither main nor this worktree's queue ref holds it, and no drop is recorded.`,
		]);
	},
);

it("gives a dropped and a withdrawn sha a line each (#8471)", () => {
	const s = scripted({ [A]: "pending", [B]: "pending" }, { [B]: "dropped" });

	const o = waitForLanding(s.read, s.io);

	if (o.kind !== "unlanded") throw new Error(o.kind);
	const lines = buildWaitLines(o);
	expect(lines).toHaveLength(2);
	expect(lines[0]).toContain(`wait: dropped — ${B.slice(0, 9)} `);
	expect(lines[1]).toContain(`wait: withdrawn — ${A.slice(0, 9)} `);
});

it("asks each later read for the shas it waits on (#8471)", () => {
	const s = scripted(
		{ [A]: "pending", [B]: "left" },
		{ [A]: "pending" },
		{ [A]: "landed" },
	);

	waitForLanding(s.read, s.io);

	expect(s.waited).toEqual([[], [A], [A]]);
});

it("waits on a sha queued after the start, but judges only those queued at it", () => {
	const s = scripted(
		{ [A]: "pending", [B]: "left" },
		{ [A]: "landed", [B]: "pending" },
		{ [A]: "landed", [B]: "left" },
	);

	const o = waitForLanding(s.read, s.io);

	expect(o.kind).toBe("landed");
	expect(s.reads()).toBe(3);
});

it("exits on its bound, under the 15-minute Bash wait, still queued", () => {
	const s = scripted({ [A]: "pending" });

	const o = waitForLanding(s.read, s.io);

	expect(WAIT_BOUND_MS).toBeLessThan(15 * 60_000);
	expect(o.kind).toBe("bound");
	if (o.kind !== "bound") throw new Error(o.kind);
	expect(o.ms).toBeLessThanOrEqual(WAIT_BOUND_MS);
	expect(o.ms + WAIT_POLL_MS).toBeGreaterThan(WAIT_BOUND_MS);
	expect(buildWaitLines(o)).toEqual([
		"wait: bound — still queued after 14 min 00 s; run it again to keep waiting.",
	]);
});

it("stops on a failed first read with its exit code", () => {
	const s = scripted(NET);
	expect(waitForLanding(s.read, s.io)).toEqual({ kind: "fault", code: 1 });
	expect(s.reads()).toBe(1);
});

it("retries a read that fails on the network mid-wait, and lands on the next good one", () => {
	const s = scripted({ [A]: "pending" }, NET, { [A]: "landed" });

	expect(waitForLanding(s.read, s.io).kind).toBe("landed");
	expect(s.reads()).toBe(3);
});

it("returns a mid-wait network fault still failing at the bound", () => {
	const s = scripted({ [A]: "pending" }, NET);

	expect(waitForLanding(s.read, s.io)).toEqual({ kind: "fault", code: 1 });
	expect(s.reads()).toBeGreaterThan(2);
});

const buildHalfReading = (states: Record<string, ShaState>) => ({
	lines: [],
	states: new Map(Object.entries(states)),
	queueRead: false,
});

it("polls on where the queue half would not read, naming the drop once it does (#8471)", () => {
	const s = scripted({ [A]: "pending" }, { [A]: "dropped" });
	let reads = 0;
	const read = (shas: readonly string[]) =>
		++reads === 2 ? buildHalfReading({}) : s.read(shas);

	const o = waitForLanding(read, s.io);

	expect(reads).toBe(3);
	expect(o).toMatchObject({ kind: "unlanded", dropped: [A], withdrawn: [] });
});

it("exits landed on commits read on main though the queue half would not read (#8471)", () => {
	const s = scripted({ [A]: "pending" });
	let reads = 0;
	const read = (shas: readonly string[]) =>
		++reads === 1 ? s.read(shas) : buildHalfReading({ [A]: "landed" });

	expect(waitForLanding(read, s.io).kind).toBe("landed");
});

it("exits on a fault where the queue half never reads, claiming no outcome (#8471)", () => {
	const s = scripted({ [A]: "pending" });
	let reads = 0;
	const read = (shas: readonly string[]) =>
		++reads === 1 ? s.read(shas) : buildHalfReading({});

	expect(waitForLanding(read, s.io)).toEqual({ kind: "fault", code: 1 });
});

it("stops at once on a mid-wait fault no retry fixes", () => {
	const s = scripted({ [A]: "pending" }, LEDGER, { [A]: "landed" });

	expect(waitForLanding(s.read, s.io)).toEqual({ kind: "fault", code: 1 });
	expect(s.reads()).toBe(2);
});

it.each([
	[
		"landed",
		"dropped",
		"landed",
		"a dropped sha that landed under a later push",
	],
	["queued", "dropped", "pending", "a dropped sha pushed again"],
	[
		"queued",
		"landed",
		"pending",
		"a sha queued again after an earlier stay landed",
	],
	["landed", "testing", "landed", "a landed commit whose batch record lags"],
	["unpushed", "dropped", "dropped", "a dropped sha off every ref"],
	["unpushed", undefined, "left", "a commit off every ref with no stay"],
	[undefined, "testing", "pending", "a stay no ledgered commit names"],
	["queued", undefined, "pending", "a queued commit with no stay"],
	[undefined, undefined, undefined, "nothing read"],
] as const)(
	"reads commit %s with stay %s as %s: %s",
	(commit, ref, want, _why) => {
		expect(shaState(commit, ref)).toBe(want);
	},
);
