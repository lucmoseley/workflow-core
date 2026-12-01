// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { SessionsListed } from "./agent-liveness.js";
import {
	dispatchAge,
	dispatchLiveness,
	dispatchLivenessCell,
	dispatchLivenessLabel,
	holdingDispatch,
} from "./pick-next-dispatched.js";

const NOW = Date.parse("2026-11-05T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const buildEntry = (over: Record<string, unknown> = {}) => ({
	ts: hoursAgo(0.2),
	issues: [2],
	model: "opus",
	prompt: "/implement 2",
	session: "launcher",
	jobId: null,
	...over,
});
const buildLedger = (...recs: ReturnType<typeof buildEntry>[]) => ({
	byIssue: new Map([[2, recs]]),
});
const buildListed = (
	ids: string[],
	terminal: string[] = [],
): SessionsListed => ({
	ids: new Set(ids),
	names: new Map(),
	finished: new Set(),
	terminal: new Set(terminal),
	pids: new Map(),
	cwds: new Map(),
});
const buildJob = (id: string, rec: Record<string, unknown>) => ({
	seat: "s",
	job: id,
	rec,
});

describe("which ledger entry holds an issue (#752)", () => {
	it("names the launch that excluded it, with its age and prompt", () => {
		expect(
			dispatchAge(
				buildEntry({ ts: hoursAgo(0.5), prompt: "/implement 2 7" }),
				NOW,
			),
		).toBe("0.5h ago — /implement 2 7");
	});

	it("holds an issue carrying no takes: value, having nothing to compare", () => {
		const rec = buildEntry({ prompt: "/triage 2" });
		expect(holdingDispatch(buildLedger(rec), 2, [])).toBe(rec);
		expect(holdingDispatch(buildLedger(rec), 2, ["wayfinder"])).toBeUndefined();
	});

	it("reads every entry on the issue, not only the latest", () => {
		const older = buildEntry({ prompt: "/wayfinder 2", ts: hoursAgo(0.8) });
		const newer = buildEntry({ prompt: "/triage 2", ts: hoursAgo(0.3) });
		const rec = holdingDispatch(buildLedger(older, newer), 2, ["wayfinder"]);
		expect(rec).toBe(older);
		expect(dispatchAge(rec, NOW)).toBe("0.8h ago — /wayfinder 2");
	});

	it("names the most recent of two holding launches, so the age shown is the newest", () => {
		const older = buildEntry({ ts: hoursAgo(0.8) });
		const newer = buildEntry({ ts: hoursAgo(0.3) });
		expect(holdingDispatch(buildLedger(older, newer), 2, ["implement"])).toBe(
			newer,
		);
	});
});

describe("whether the dispatched launch's own job is still alive (mantahostels#3488)", () => {
	const jobs = [buildJob("job1", { state: "done", sessionId: "worker1" })];

	it("reads finished: done off a job whose own state.json reads done", () => {
		expect(
			dispatchLiveness(
				buildEntry({ jobId: "job1" }),
				buildListed(["self"]),
				jobs,
			),
		).toEqual({ state: "finished", detail: "done" });
	});

	it("prints finished: done in the text table", () => {
		expect(
			dispatchLivenessLabel(
				dispatchLiveness(
					buildEntry({ jobId: "job1" }),
					buildListed(["self"]),
					jobs,
				),
			),
		).toBe("finished: done");
	});

	it("reads finished off the oracle's own terminal state where the job record only says working", () => {
		const working = [
			buildJob("job1", { state: "working", sessionId: "worker1" }),
		];
		const rec = buildEntry({ jobId: "job1" });
		expect(
			dispatchLiveness(
				rec,
				buildListed(["self", "worker1"], ["worker1"]),
				working,
			),
		).toEqual({ state: "finished", detail: "oracle reads it terminal" });
		expect(
			dispatchLiveness(rec, buildListed(["self", "worker1"]), working),
		).toEqual({ state: "live" });
	});

	it("reads unknown, never live, on a pre-mantahostels#3488 entry with no job id", () => {
		expect(
			dispatchLiveness(buildEntry(), buildListed(["self", "worker1"]), jobs),
		).toEqual({ state: "unknown", why: "no job id recorded on this entry" });
	});

	it("prints unknown, never live, in the text table on a pre-mantahostels#3488 entry with no job id", () => {
		expect(
			dispatchLivenessLabel(
				dispatchLiveness(buildEntry(), buildListed(["self", "worker1"]), jobs),
			),
		).toBe("unknown");
	});

	it("prints unknown with its reason in the text table's liveness cell on a pre-mantahostels#3488 entry with no job id, and no reason after live or finished", () => {
		const cell = (
			rec: ReturnType<typeof buildEntry>,
			ids: string[],
			js = jobs,
		) => dispatchLivenessCell(dispatchLiveness(rec, buildListed(ids), js));
		expect(cell(buildEntry(), ["self", "worker1"])).toBe(
			"unknown (no job id recorded on this entry)",
		);
		expect(cell(buildEntry({ jobId: "job1" }), ["self"])).toBe(
			"finished: done",
		);
		const working = [
			buildJob("job1", { state: "working", sessionId: "worker1" }),
		];
		expect(
			cell(buildEntry({ jobId: "job1" }), ["self", "worker1"], working),
		).toBe("live");
	});

	it("reads unknown, never live, where the job id names no readable job record", () => {
		expect(
			dispatchLiveness(
				buildEntry({ jobId: "ghost" }),
				buildListed(["self"]),
				jobs,
			),
		).toEqual({ state: "unknown", why: "no job record found for ghost" });
	});
});
