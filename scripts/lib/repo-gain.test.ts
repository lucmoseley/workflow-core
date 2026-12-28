import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { judgeBalance, parseIdleWork, parseStates } from "./repo-balance.mts";
import {
	buildGainRow,
	buildGainText,
	buildSlipLine,
	type ClaimWindow,
	daysSinceNewest,
	parseGainRows,
	type SeatRow,
} from "./repo-gain.mts";
import { readSessionUse, readTypedPrompts } from "./repo-gain-reads.mts";

const buildClaim = (
	issue: number,
	processingMin: number,
	labels: string[] | null = [],
	tracker = "o/a",
): ClaimWindow => ({ tracker, issue, labels, processingMin });
const buildRow = (over: Partial<Parameters<typeof buildGainRow>[0]> = {}) =>
	buildGainRow({
		repo: "a",
		tracker: "o/a",
		date: "2026-12-28",
		window: { start: "2026-11-30T00:00:00Z", end: "2026-12-28T00:00:00Z" },
		closed: 10,
		claims: [],
		goal: null,
		use: { usd: 50, hours: 20, rounds: 2 },
		total: { usd: 200, hours: 80, rounds: 9 },
		prompts: 5,
		feltHere: 1,
		quality: { date: "2026-12-28", per100: 1.2, standing: "own" },
		...over,
	});
const SEATS: SeatRow = {
	kind: "seats",
	date: "2026-12-28",
	seats: [
		{ dir: ".claude", sevenDay: 56, stale: true },
		{ dir: ".claude2", sevenDay: 12, stale: false },
	],
};

describe("a repo's gain row (#8637)", () => {
	it("adds a ticket's claims together and leaves version bumps and other repos out", () => {
		const row = buildRow({
			claims: [
				buildClaim(1, 10),
				buildClaim(1, 20),
				buildClaim(2, 50, ["bug"]),
				buildClaim(3, 10),
				buildClaim(6, 10),
				buildClaim(4, 900, ["origin:release-bump"]),
				buildClaim(5, 900, [], "o/b"),
			],
		});
		expect(row.speed).toMatchObject({ tickets: 4, median: 20, mean: 25 });
		expect(row.usdShare).toBe(0.25);
	});

	it("reads back what it wrote", () => {
		const goal = { step: [1, 4], support: [2], neither: [] };
		const rows = [buildRow({ claims: [buildClaim(1, 10)], goal }), SEATS];
		expect(parseGainRows(JSON.parse(JSON.stringify(rows)), "d")).toEqual(rows);
		expect(daysSinceNewest(rows, Date.parse("2027-01-25T05:00:00Z"))).toBe(28);
	});

	it("prints three readings a repo, a stale seat as unread, and a repo with no own work as such", () => {
		const text = buildGainText([
			...["a1", "a2", "a3", "a4"].map((end) =>
				buildRow({ window: { start: "", end } }),
			),
			buildRow({ repo: "idle", closed: 0 }),
			SEATS,
		]);
		expect(text).not.toContain("| a1 |");
		expect(text).toContain("| a4 | 10 |");
		expect(text).toMatch(/\| idle \| 2026-12-28 \| no own work \| – \|/);
		expect(text).toContain(".claude unread, .claude2 12%");
	});
});

describe("what the logs on disk show (#8637)", () => {
	let home: string;
	let repo: { repo: string; root: string };
	beforeEach(() => {
		home = fs.mkdtempSync(path.join(os.tmpdir(), "repo-gain-"));
		repo = { repo: "a", root: path.join(home, "a") };
	});
	afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

	const Start = Date.parse("2026-12-01T00:00:00Z");
	const at = (min: number) => new Date(Start + min * 60_000).toISOString();
	const buildSaid = (min: number, text: string) => ({
		type: "assistant",
		timestamp: at(min),
		message: { content: [{ type: "text", text }] },
	});
	const buildTyped = (min: number) => ({
		type: "user",
		timestamp: at(min),
		origin: { kind: "human" },
		message: { content: "go on" },
	});
	const buildPrompt = (
		sessionId: string,
		timestamp: number,
		display: string,
	) => ({ sessionId, timestamp, display, project: repo.root });
	const writeRows = (rel: string, rows: object[]) => {
		const file = path.join(home, rel);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(
			file,
			`${rows.map((r) => JSON.stringify(r)).join("\n")}\ntorn\n`,
		);
	};

	it("caps a gap at 5 minutes, leaves out the wait for a typed prompt, and counts a re-posted round once", () => {
		const round = "❓ **Q1** — Which?";
		const slug = repo.root.replace(/[^a-zA-Z0-9]/g, "-");
		writeRows(`seat/projects/${slug}/s.jsonl`, [
			buildSaid(0, "a"),
			buildSaid(2, round),
			buildSaid(62, round),
			buildTyped(120),
			buildSaid(121, "❓ **Q2** — And?"),
			buildSaid(99_999, "later"),
		]);
		const got = readSessionUse(
			[repo],
			{ fromMs: Start, toMs: Date.parse(at(1000)) },
			[path.join(home, "seat")],
		);
		const use = got.byRepo.get("a");
		expect((use?.hours ?? 0) * 60).toBeCloseTo(8);
		expect(use?.rounds).toBe(2);
		expect(got.badLines).toBe(1);
	});

	it("counts prompts typed by hand, not commands, scripts or launch texts", () => {
		writeRows("seat/history.jsonl", [
			buildPrompt("s1", 1, "Publish the guide"),
			buildPrompt("s2", 2, "Publish the guide"),
			buildPrompt("s3", 3, "/implement 5"),
			buildPrompt("s3", 4, "accept"),
			buildPrompt("s3", 4, "accept"),
			buildPrompt("s1", 5, "accept"),
			buildPrompt("s1", 6, "[refill loop] resume — back"),
		]);
		const got = readTypedPrompts([repo], { fromMs: 0, toMs: 100 }, [
			path.join(home, "seat"),
			path.join(home, "unused"),
		]);
		expect(got.byRepo.get("a")).toBe(2);
		expect(got.badLines).toBe(1);
	});
});

describe("a balance slip (R8623-6)", () => {
	const States = parseStates(
		[
			{ repo: "a", state: "active", important: true, blocks: [] },
			{ repo: "b", state: "resting", important: false, blocks: ["a"] },
			{ repo: "c", state: "active", important: false, blocks: [] },
			{ repo: "d", state: "resting", important: true, blocks: [] },
		],
		"states",
	);
	const Day = 86_400_000;
	const readWork = (idleOf: Record<string, number[] | null>) =>
		parseIdleWork(
			{
				trackers: Object.entries(idleOf).map(([repo, days]) => ({
					repo: `o/${repo}`,
					error: days === null ? "gh failed" : null,
					idle: [
						...(days ?? []).map((d) => ({ idleMs: d * Day, skip: null })),
						{ idleMs: 99 * Day, skip: "waiting:external" },
					],
				})),
			},
			new Map(Object.keys(idleOf).map((r) => [`o/${r}`, r])),
			"idle",
		);
	const judge = (coreShare: number, idleOf: Record<string, number[] | null>) =>
		judgeBalance({
			date: "2026-12-28",
			coreShare,
			states: States,
			work: readWork(idleOf),
		});

	it("names the active important repos, and those that block one, with ready work waiting", () => {
		const row = judge(0.5, { a: [3, 9], b: [4], c: [5], d: [6] });
		expect(row.slips).toEqual([
			{ repo: "a", tickets: 2, oldestDays: 9 },
			{ repo: "b", tickets: 1, oldestDays: 4 },
		]);
		expect(buildSlipLine([row], "2026-12-27T07:00:00Z")).toContain(
			"took 50.0% of session hours",
		);
		expect(buildSlipLine([row], "2026-12-29T07:00:00Z")).toBeNull();
	});

	it("names none where they had no ready work, or the core took a third or less", () => {
		expect(judge(0.5, { a: [], b: [], c: [5] }).slips).toEqual([]);
		expect(judge(0.33, { a: [3], b: [] }).slips).toEqual([]);
	});

	it("names a counted repo whose ready work went unread", () => {
		const row = judge(0.5, { a: null, b: [] });
		expect(row.unread).toEqual(["a"]);
		expect(buildGainText([row])).toContain("Ready work not read in a.");
	});
});
