import { describe, expect, it } from "vitest";
import {
	costReport,
	gateLines,
	implementTickets,
	isDroppedBranchOf,
	isDuetGated,
	pickReport,
	type Reading,
	statusReport,
	threadMessage,
} from "./duet-dispatch.mts";

type RefState = Extract<Reading, { ok: true }>["state"];

const buildTicket = (body: string, number = 7830) => ({
	number,
	title: "Mark a baseline unmeasurable",
	body,
});
const buildTree = (reached: string[] = []) => ({
	isFile: (rel: string) => !rel.endsWith("/"),
	isReached: (rel: string) => reached.includes(rel),
});
const NONE: ReadonlySet<number> = new Set();
const skipLine = (body: string, reached: string[] = []) =>
	pickReport([buildTicket(body)], buildTree(reached), 10, NONE)
		.split("\n")
		.find((l) => l.startsWith("  #7830"));

describe("pickReport — which tickets a Duet thread may take (#7891)", () => {
	it("takes a ticket whose Paths: line names only scripts/ code, listing its paths and owing no re-anchor", () => {
		const text = pickReport(
			[
				buildTicket(
					"Paths: scripts/lib/outcome-review.js, scripts/lib/outcome-review.test.ts",
				),
			],
			buildTree(),
			10,
			NONE,
		);
		expect(text).toContain(
			"ELIGIBLE (1; taking 1, the cap is 10 a day per account)",
		);
		expect(text).toContain(
			"  #7830  Mark a baseline unmeasurable\n      scripts/lib/outcome-review.js, scripts/lib/outcome-review.test.ts",
		);
		expect(text).toContain("SKIPPED (0)");
		expect(text).not.toContain("re-anchor owed");
	});

	it("lists eligible tickets past the cap as over the cap", () => {
		const text = pickReport(
			[
				buildTicket("Paths: scripts/a.js"),
				buildTicket("Paths: scripts/b.js", 7819),
			],
			buildTree(),
			1,
			NONE,
		);
		expect(text).toContain(
			"ELIGIBLE (2; taking 1, the cap is 1 a day per account)",
		);
		expect(text).toContain("  over the cap: #7819");
	});

	it("skips a ticket with no Paths: line, saying its files are unknown", () => {
		expect(skipLine("Fix `scripts/lib/x.js`.")).toBe(
			"  #7830  no Paths: line names its files",
		);
	});

	it("skips a path outside scripts/, or one that climbs out of it", () => {
		expect(skipLine("Paths: scripts/a.js, docs/agents/issue-tracker.md")).toBe(
			"  #7830  outside scripts/: docs/agents/issue-tracker.md",
		);
		expect(skipLine("Paths: scripts/../docs/x.md")).toBe(
			"  #7830  outside scripts/: scripts/../docs/x.md",
		);
	});

	it("skips a directory entry, whose reach cannot be tested", () => {
		expect(skipLine("Paths: scripts/")).toBe(
			"  #7830  names no tracked file, so its reach cannot be tested: scripts/",
		);
	});

	it("skips a ticket an earlier run kept for a local session", () => {
		const text = pickReport(
			[buildTicket("Paths: scripts/a.js")],
			buildTree(),
			10,
			new Set([7830]),
		);
		expect(text).toContain("ELIGIBLE (0;");
		expect(text).toContain(
			"  #7830  an earlier run record keeps it for a local session",
		);
	});

	it("skips a data file under scripts/, such as an anchors file", () => {
		expect(skipLine("Paths: scripts/instruction-surface-anchors.json")).toBe(
			"  #7830  not code: scripts/instruction-surface-anchors.json",
		);
	});

	it("takes a ticket that changes a guard, marking the re-anchor its thread owes (#7903, #8098)", () => {
		const text = pickReport(
			[buildTicket("Paths: scripts/lib/queue-log.js, scripts/lib/other.js")],
			buildTree(["scripts/lib/queue-log.js"]),
			10,
			NONE,
		);
		expect(text).toContain(
			"  #7830  Mark a baseline unmeasurable\n      scripts/lib/queue-log.js, scripts/lib/other.js\n      re-anchor owed: it changes the guard scripts/lib/queue-log.js\n",
		);
		expect(text).toContain("SKIPPED (0)");
	});
});

describe("implementTickets — reading pick-next's frontier", () => {
	it("keeps only takes:implement entries, each with the body its reader gives", () => {
		const got = implementTickets(
			{
				frontier: [
					{ number: 1, title: "a", takes: ["implement"] },
					{ number: 2, title: "b", takes: ["triage"] },
					{ number: 3, takes: ["implement"] },
				],
				bodiesDumped: { dir: "/d", count: 3, error: null },
			},
			(n) => `body ${n}`,
		);
		expect(got).toEqual([{ number: 1, title: "a", body: "body 1" }]);
	});

	it("throws where pick-next dumped no bodies, naming its error", () => {
		expect(() =>
			implementTickets(
				{ frontier: [], bodiesDumped: { error: "disk full" } },
				() => "",
			),
		).toThrow("pick-next.js dumped no ticket bodies: disk full");
	});

	it("throws where the output holds no frontier", () => {
		expect(() => implementTickets({}, () => "")).toThrow(
			"pick-next.js --json printed no frontier",
		);
	});
});

describe("threadMessage — the one Duet message that starts the day's threads (#7890 constraint 6)", () => {
	const msg = threadMessage(
		[
			buildTicket(
				"Line one with `code` and 'quotes' and \"double\" and $HOME and a\\b\n\nLine two",
			),
			buildTicket("Paths: scripts/lib/arbiter-testkit.ts", 7819),
		],
		"docs/agents/duet-thread-brief.md",
	);

	it("is one line that keeps each ticket's backticks, quotes, dollars and backslashes", () => {
		expect(msg).not.toContain("\n");
		expect(msg).toContain(
			"Line one with `code` and 'quotes' and \"double\" and $HOME and a\\b Line two",
		);
	});

	it("asks for one thread per ticket, names the brief file, and carries each ticket's number and text", () => {
		expect(msg).toContain("Start 2 thread sessions now");
		expect(msg).toContain("docs/agents/duet-thread-brief.md");
		expect(msg).toContain(
			"=== TICKET 7830: Mark a baseline unmeasurable — Line one with `code`",
		);
		expect(msg).toContain("Line two");
		expect(msg).toContain("=== TICKET 7819:");
	});

	it("approves every step the brief orders up front, so no thread stops to ask (#8438)", () => {
		expect(msg).toContain(
			"every step that brief orders is approved, npm ci and the push to queue/duet-<your ticket number> included, so do not ask leave for one; where it says stop or push nothing, do that",
		);
	});
});

describe("gateLines — the gate that holds a handed-off ticket off the frontier", () => {
	it("names the ref, the status check and an abandon condition, with a basis line beneath", () => {
		const [gate, basis] = gateLines(7830, "scripts/duet-dispatch.mts").split(
			"\n",
		);
		expect(gate).toMatch(
			/^\*\*Gated on:\*\* the Duet thread's ref queue\/duet-7830 lands/,
		);
		expect(gate).toContain(
			"check: `node scripts/duet-dispatch.mts status 7830`",
		);
		expect(gate).toContain("abandon if:");
		expect(basis).toMatch(/^\*\*Gate basis:\*\* /);
	});
});

describe("isDroppedBranchOf — the lander's plain and keyed drop names", () => {
	it("matches dropped/duet-<n> and dropped/duet-<n>-<sha9>, not another ticket's", () => {
		const sha = "0123456abcdef";
		expect(isDroppedBranchOf(7830, "dropped/duet-7830", sha)).toBe(true);
		expect(isDroppedBranchOf(7830, "dropped/duet-7830-0123456ab", sha)).toBe(
			true,
		);
		expect(isDroppedBranchOf(7830, "dropped/duet-78301", sha)).toBe(false);
	});
});

describe("statusReport — where each thread's ref stands", () => {
	const none: RefState = { queuedSha: null, dropped: null, lastEvent: null };
	const sha = "0123456789abcdef";
	const line = (state: RefState) =>
		statusReport([[7830, { ok: true, state }]]).text;

	it("reads a ref still on the remote as queued, unmet, even after an earlier land", () => {
		expect(
			line({
				...none,
				queuedSha: sha,
				lastEvent: { event: "land", sha: "f".repeat(16) },
			}),
		).toBe("unmet: queue/duet-7830 queued at 012345678\n");
	});

	it("reads a logged land with the ref gone as landed, met", () => {
		expect(line({ ...none, lastEvent: { event: "land", sha } })).toBe(
			"met: queue/duet-7830 landed at 012345678\n",
		);
	});

	it("reads a dropped/ ref as dropped, met, naming the ref the lander made", () => {
		expect(
			line({
				...none,
				dropped: { branch: "dropped/duet-7830-0123456ab", sha },
			}),
		).toBe(
			"met: queue/duet-7830 dropped to dropped/duet-7830-0123456ab at 012345678\n",
		);
	});

	it("reads a logged drop with no dropped/ ref left as dropped, met, naming no ref", () => {
		expect(line({ ...none, lastEvent: { event: "drop", sha } })).toBe(
			"met: queue/duet-7830 dropped at 012345678\n",
		);
	});

	it("reads no ref and no logged event as not pushed, unmet", () => {
		expect(line(none)).toBe("unmet: queue/duet-7830 not pushed\n");
	});

	it("exits 1 where any reading failed, naming why on its line", () => {
		const r = statusReport([
			[7830, { ok: true, state: none }],
			[7819, { ok: false, why: "git ls-remote origin failed: gone" }],
		]);
		expect(r.code).toBe(1);
		expect(r.text).toBe(
			"unmet: queue/duet-7830 not pushed\nunmet: queue/duet-7819 unread — git ls-remote origin failed: gone\n",
		);
	});
});

describe("isDuetGated — whose gates only the dispatch settles (#8314)", () => {
	it("knows the gate line gateLines writes", () => {
		expect(isDuetGated(`Fix a.\n\n${gateLines(7830, "x.mts")}`)).toBe(true);
	});

	it.each([
		["another gate", "**Gated on:** 5 runs — check: `x` — abandon if: never"],
		["a ref named outside the gate line", "See queue/duet-7830."],
	])("is false for %s", (_what, body) => {
		expect(isDuetGated(body)).toBe(false);
	});
});

describe("costReport", () => {
	it("prices each transcript and the total", () => {
		expect(
			costReport([
				["a.jsonl", 1.25],
				["b.jsonl", 2],
			]),
		).toBe("$1.25  a.jsonl\n$2.00  b.jsonl\n$3.25  total, at list price\n");
	});
});
