// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { HistoryRow } from "./gate-projection.js";
import { buildLoopComment } from "./loop-comment.js";
import type {
	Act,
	Filing,
	HubNext,
	Plan,
	RunRow,
	SnapIssue,
	SnapRepo,
	Snapshot,
} from "./stale-run-plan.js";
import {
	actComment,
	bodyUnchanged,
	buildHubBody,
	buildRunRow,
	failedText,
	filedCauses,
	hubAfter,
	hubNext,
	NO_OUTCOMES,
	planStaleRun,
	reopenSteps,
} from "./stale-run-plan.js";
import { UPSTREAM_TRACKER } from "./workflow-core-config.js";

const NOW = "2026-11-28T06:00:00.000Z";
const REPO = "o/r";
const CORE = "o/core";
const daysAgo = (d: number) =>
	new Date(Date.parse(NOW) - d * 864e5).toISOString();

const buildIssue = (
	number: number,
	over: Partial<SnapIssue> = {},
): SnapIssue => ({
	number,
	title: `issue ${number}`,
	labels: ["takes:implement"],
	body: "",
	createdAt: daysAgo(10),
	assignees: [],
	blockedBy: [],
	subIssues: [],
	timeline: [],
	...over,
});

const buildRepo = (over: Partial<SnapRepo> = {}): SnapRepo => ({
	root: "/h/r",
	tracker: REPO,
	fault: null,
	served: true,
	servedSince: null,
	pin: null,
	bumps: [],
	frontier: [],
	issues: [],
	gates: [],
	checkFindings: [],
	containerRetags: [],
	staleClaims: [],
	claims: [],
	parkMarkers: [],
	closedRefs: [],
	watched: [],
	cycles: [],
	...over,
});

const buildSnapshot = (
	repos: SnapRepo[],
	over: Partial<Snapshot> = {},
): Snapshot => ({
	now: NOW,
	coreTracker: CORE,
	latestRelease: "v2.0.0",
	liveSessions: ["live-1"],
	previous: null,
	hub: null,
	causes: {},
	repos,
	...over,
});

const buildPlan = (repos: SnapRepo[], over: Partial<Snapshot> = {}) =>
	planStaleRun(buildSnapshot(repos, over));

const buildHubBodyNoOutcomes = (p: Plan) => buildHubBody(p, NO_OUTCOMES);
const buildHubNext = (repos: SnapRepo[], over: Partial<Snapshot> = {}) => {
	const s = buildSnapshot(repos, over);
	return hubNext(planStaleRun(s), s.hub, NO_OUTCOMES);
};

const causeKeys = (filing: Filing) => {
	if (filing.kind !== "cause")
		throw new Error(`a ${filing.kind} filing has no keys`);
	return filing.keys;
};

const texts = (p: { lines: { text: string }[] }) => p.lines.map((l) => l.text);
const classOf = (p: { lines: { number: number; cls: string }[] }, n: number) =>
	p.lines.filter((l) => l.number === n).map((l) => l.cls);

const buildGate = (cond: string, basis = "basis") =>
	`**Gated on:** ${cond} — check: \`echo x\` — abandon if: never\n**Gate basis:** ${basis}`;

describe("planStaleRun: repo lines", () => {
	it("writes a served repo's takeable count and oldest age", () => {
		const p = buildPlan([
			buildRepo({
				frontier: [1, 2],
				issues: [
					buildIssue(1, { createdAt: daysAgo(3) }),
					buildIssue(2, { createdAt: daysAgo(9) }),
				],
			}),
		]);
		expect(p.repoLines).toEqual(["o/r: 2 takeable, oldest 9 d, served"]);
	});

	it("names a pin behind the latest release before the served set", () => {
		const p = buildPlan([buildRepo({ served: false, pin: "v1.0.0" })]);
		expect(p.repoLines[0]).toBe(
			"o/r: 0 takeable, oldest 0 d, unserved because pin v1.0.0 is behind latest release v2.0.0",
		);
	});

	it("names an open, unlaunched release bump", () => {
		const p = buildPlan([
			buildRepo({
				served: false,
				pin: "v2.0.0",
				bumps: [{ number: 7, assigned: false }],
			}),
		]);
		expect(p.repoLines[0]).toContain("release bump #7 is open and unlaunched");
	});

	it("names a repo left out of the served set", () => {
		expect(buildPlan([buildRepo({ served: false })]).repoLines[0]).toContain(
			"unserved because not in the served set",
		);
	});

	it("gives a malformed checkout a repo line naming its fault", () => {
		const p = buildPlan([
			buildRepo({ tracker: null, fault: "workflow-core.json: bad JSON" }),
		]);
		expect(p.repoLines[0]).toBe(
			"/h/r: 0 takeable, oldest 0 d, unserved because config or tracker fault: workflow-core.json: bad JSON",
		);
	});
});

describe("planStaleRun: selection", () => {
	it("lists an issue just over 7 days from createdAt, not one at 7", () => {
		const p = buildPlan([
			buildRepo({
				frontier: [1, 2],
				issues: [
					buildIssue(1, { createdAt: daysAgo(8) }),
					buildIssue(2, { createdAt: daysAgo(7) }),
				],
			}),
		]);
		expect(p.lines.map((l: { number: number }) => l.number)).toEqual([1]);
	});

	it("lists an old issue whose updatedAt is fresh", () => {
		const p = buildPlan([
			buildRepo({
				frontier: [1],
				issues: [buildIssue(1, { updatedAt: NOW, createdAt: daysAgo(30) })],
			}),
		]);
		expect(classOf(p, 1)).toEqual(["unclassified"]);
	});

	it("counts an issue whose only cause is the unserved repo on the repo line", () => {
		const p = buildPlan([
			buildRepo({ served: false, frontier: [1], issues: [buildIssue(1)] }),
		]);
		expect(p.lines).toEqual([]);
		expect(p.repoLines[0]).toContain("1 takeable, oldest 10 d");
	});

	it("leaves out a gate with a fresh reading that states its basis", () => {
		const p = buildPlan(
			[
				buildRepo({
					issues: [buildIssue(1, { body: buildGate("x reaches 5") })],
					gates: [
						{
							number: 1,
							state: "READING",
							reading: "2 of 5",
							closed: false,
							history: [],
						},
					],
				}),
			],
			{
				previous: buildPrevRow({
					gates: { "o/r#1": { reading: "2 of 5", since: daysAgo(3) } },
				}),
			},
		);
		expect(p.lines).toEqual([]);
	});

	it("leaves out a Gated until date carrying a reason", () => {
		const p = buildPlan([
			buildRepo({
				issues: [
					buildIssue(1, { body: "**Gated until:** 2026-12-20 the sale ends" }),
				],
			}),
		]);
		expect(p.lines).toEqual([]);
	});

	it("lists no line for a container with an open child, in any class", () => {
		const p = buildPlan([
			buildRepo({
				frontier: [1],
				issues: [
					buildIssue(1, {
						labels: ["takes:children"],
						subIssues: [{ repo: null, number: 2, state: "open" }],
					}),
					buildIssue(2, { createdAt: daysAgo(2) }),
				],
				checkFindings: [{ tag: "NO-TAKES", number: 1 }],
			}),
		]);
		expect(p.lines).toEqual([]);
	});
});

const buildPrevRow = (over: Record<string, unknown> = {}) => ({
	date: daysAgo(1),
	repoLines: [],
	listed: [],
	owed: [],
	acts: [],
	filings: [],
	hub: { number: null, keys: [] },
	disposed: [],
	gates: {},
	...over,
});

describe("planStaleRun: the catalogue", () => {
	it("C1: a DEAD check gives its gate state and reading", () => {
		const p = buildPlan([
			buildRepo({
				issues: [buildIssue(1, { body: buildGate("x") })],
				gates: [
					{
						number: 1,
						state: "DEAD",
						reading: "exit 1, nothing on stdout",
						closed: false,
						history: [],
					},
				],
			}),
		]);
		expect(texts(p)).toEqual(["o/r#1 gate DEAD: exit 1, nothing on stdout"]);
	});

	it("C1: each repair state gives its state and reading", () => {
		const states = ["NO-OUTPUT", "NOT-A-COMMAND", "OVER-BUDGET"];
		const p = buildPlan([
			buildRepo({
				issues: states.map((_, i) =>
					buildIssue(i + 1, { body: buildGate("x") }),
				),
				gates: states.map((state, i) => ({
					number: i + 1,
					state,
					reading: `${state} reading`,
					closed: false,
					history: [],
				})),
			}),
		]);
		expect(texts(p)).toEqual(
			states.map((state, i) => `o/r#${i + 1} gate ${state}: ${state} reading`),
		);
	});

	it("a gate with no check: plans no C1 line or cause, and its other faults still list (#5914)", () => {
		const handGate = "**Gated on:** x — abandon if: never";
		const p = buildPlan([
			buildRepo({
				issues: [1, 2, 3].map((n) => buildIssue(n, { body: handGate })),
				gates: [1, 2, 3].map((number) => ({
					number,
					state: "NOT-STATED",
					reading: "no `check:` — judge the condition by hand",
					closed: false,
					history: [],
				})),
				checkFindings: [{ tag: "NO-TAKES", number: 3 }],
			}),
		]);
		expect(texts(p)).toEqual(["o/r#3 NO-TAKES"]);
		expect(classOf(p, 3)).toEqual(["C5"]);
		expect(p.filings).toEqual([]);
	});

	it("leaves a met gate naming a Duet thread's ref in place, listing nothing (#8314)", () => {
		const p = buildPlan([
			buildRepo({
				issues: [
					buildIssue(1, {
						body: buildGate("the Duet thread's ref queue/duet-1 lands on main"),
					}),
				],
				gates: [
					{
						number: 1,
						state: "READING",
						reading: "met: queue/duet-1 landed at abc",
						closed: false,
						history: [],
					},
				],
			}),
		]);
		expect(p.acts).toEqual([]);
		expect(p.lines).toEqual([]);
	});

	it("C2: a met reading is discharged, a closed watch one reopened too", () => {
		const p = buildPlan([
			buildRepo({
				issues: [buildIssue(1, { body: `x\n${buildGate("y")}` })],
				gates: [
					{
						number: 1,
						state: "READING",
						reading: "met: on main",
						closed: false,
						history: [],
					},
					{
						number: 3,
						state: "READING",
						reading: "5 of 5",
						closed: true,
						history: [],
					},
				],
			}),
		]);
		expect(p.acts).toMatchObject([
			{ kind: "discharge", number: 1, closed: false, body: "x" },
			{ kind: "discharge", number: 3, closed: true },
		]);
		expect(p.lines).toEqual([]);
	});

	it("C2: a changed reading with no verdict needs a judge", () => {
		const p = buildPlan(
			[
				buildRepo({
					issues: [buildIssue(1, { body: buildGate("x") })],
					gates: [
						{
							number: 1,
							state: "READING",
							reading: "now 4",
							closed: false,
							history: [],
						},
					],
				}),
			],
			{
				previous: buildPrevRow({
					gates: { "o/r#1": { reading: "now 3", since: daysAgo(9) } },
				}),
			},
		);
		expect(texts(p)).toEqual(["o/r#1 gate reading changed, needs a judge"]);
		expect(p.acts).toEqual([]);
	});

	const buildUnchangedPlan = (
		reading: string,
		numbers: number[],
		checkFindings: SnapRepo["checkFindings"] = [],
	) =>
		buildPlan(
			[
				buildRepo({
					checkFindings,
					issues: numbers.map((n) => buildIssue(n, { body: buildGate("x") })),
					gates: numbers.map((number) => ({
						number,
						state: "READING",
						reading,
						closed: false,
						history: [],
					})),
				}),
			],
			{
				previous: buildPrevRow({
					gates: Object.fromEntries(
						numbers.map((n) => [`o/r#${n}`, { reading, since: daysAgo(9) }]),
					),
				}),
			},
		);

	it.each(["unmet: no drag surface on main", "unmet: no step-1 session yet"])(
		"#6899, #8201: an unmet reading unchanged past a week lists nothing and files nothing, unlike the verdict-less case below: %s",
		(reading) => {
			const p = buildUnchangedPlan(reading, [1, 2]);
			expect(p.lines).toEqual([]);
			expect(p.filings).toEqual([]);
		},
	);

	it("an unmet reading leaves its issue's other faults listed", () => {
		const p = buildUnchangedPlan(
			"unmet: no drag surface on main",
			[1],
			[{ tag: "NO-TAKES", number: 1 }],
		);
		expect(texts(p)).toEqual(["o/r#1 NO-TAKES"]);
	});

	it("C1: a reading with no verdict unchanged past a week needs repair; two file one cause", () => {
		const p = buildUnchangedPlan("#3092 is OPEN", [1, 2]);
		expect(p.lines).toMatchObject([
			{
				number: 1,
				cls: "C1",
				sig: "C1 gate states no verdict",
				text: "o/r#1 gate READING states no verdict: #3092 is OPEN",
			},
			{ number: 2, cls: "C1", sig: "C1 gate states no verdict" },
		]);
		expect(p.filings).toMatchObject([
			{ kind: "cause", title: "Stale-ticket cause: C1 gate states no verdict" },
		]);
	});

	it("C3: an open blocker that is itself stuck is named with its class and age", () => {
		const p = buildPlan([
			buildRepo({
				issues: [
					buildIssue(1, {
						blockedBy: [{ repo: null, number: 2, state: "open" }],
					}),
					buildIssue(2, { createdAt: daysAgo(20) }),
				],
				checkFindings: [{ tag: "NO-TAKES", number: 2 }],
			}),
		]);
		expect(texts(p)).toContain("o/r#1 blocked by o/r#2 (C5, 20 d)");
	});

	it("C3: cycles and SHIPPED-GATED / PROSE-BLOCKED findings", () => {
		const p = buildPlan([
			buildRepo({
				issues: [buildIssue(1), buildIssue(2)],
				checkFindings: [
					{ tag: "SHIPPED-GATED", number: 1 },
					{ tag: "PROSE-BLOCKED", number: 2 },
				],
				cycles: [
					{
						members: [
							{ repo: REPO, number: 1 },
							{ repo: REPO, number: 2 },
						],
					},
				],
			}),
		]);
		expect(texts(p)).toEqual([
			"o/r#1 SHIPPED-GATED",
			"cycle: o/r#1 → o/r#2 → o/r#1",
			"o/r#2 PROSE-BLOCKED",
		]);
	});

	it("C3: clears a closed native blocker and a Gated on whose issue closed", () => {
		const p = buildPlan([
			buildRepo({
				issues: [
					buildIssue(1, {
						blockedBy: [{ repo: null, number: 9, state: "closed" }],
					}),
					buildIssue(2, { body: `keep\n${buildGate("#8 closes")}` }),
					buildIssue(3, {
						body: buildGate("#8 closes and the metric reaches 5"),
					}),
				],
				closedRefs: ["o/r#8"],
			}),
		]);
		expect(p.acts).toMatchObject([
			{ kind: "unblock", number: 1, blocker: { repo: REPO, number: 9 } },
			{ kind: "strip-gate", number: 2, blocker: "o/r#8", body: "keep" },
		]);
	});

	it("C3: leaves a closed native blocker on an issue the run does not list", () => {
		const closed = [{ repo: null, number: 9, state: "closed" }];
		const p = buildPlan([
			buildRepo({
				issues: [
					buildIssue(1, { blockedBy: closed, createdAt: daysAgo(3) }),
					buildIssue(2, { blockedBy: closed }),
				],
				frontier: [2],
			}),
		]);
		expect(
			p.acts.filter((a: { kind: string }) => a.kind === "unblock"),
		).toEqual([]);
	});

	it("a gate the run strips lists no gate line for its issue", () => {
		const p = buildPlan([
			buildRepo({
				issues: [buildIssue(2, { body: buildGate("#8 closes") })],
				gates: [
					{
						number: 2,
						state: "NO-OUTPUT",
						reading: "",
						closed: false,
						detail: "exit 0",
						history: [],
					},
				],
				closedRefs: ["o/r#8"],
			}),
		]);
		expect(p.acts.map((a: { kind: string }) => a.kind)).toEqual(["strip-gate"]);
		expect(texts(p)).toEqual([]);
	});

	it("C3: a Gated on whose open issue is stuck names that issue", () => {
		const p = buildPlan([
			buildRepo({
				issues: [
					buildIssue(1, { body: buildGate("#2 closes") }),
					buildIssue(2, { createdAt: daysAgo(20) }),
				],
				checkFindings: [{ tag: "NO-TAKES", number: 2 }],
			}),
		]);
		expect(texts(p)).toContain("o/r#1 blocked by o/r#2 (C5, 20 d)");
	});

	it("C3: a stuck blocker on another tracker is named with its own class", () => {
		const p = buildPlan([
			buildRepo({
				issues: [
					buildIssue(1, {
						blockedBy: [{ repo: "o/other", number: 5, state: "open" }],
					}),
				],
			}),
			buildRepo({
				root: "/h/other",
				tracker: "o/other",
				issues: [buildIssue(5, { createdAt: daysAgo(15) })],
				checkFindings: [{ tag: "MANY-TAKES", number: 5 }],
			}),
		]);
		expect(texts(p)).toContain("o/r#1 blocked by o/other#5 (C5, 15 d)");
	});

	it("C4: an undischarged map, an unplaced issue and a child under a closed parent", () => {
		const p = buildPlan([
			buildRepo({
				issues: [
					buildIssue(1),
					buildIssue(2),
					buildIssue(3, { parent: { repo: REPO, number: 9 } }),
					buildIssue(4, { parent: { repo: REPO, number: 8 } }),
				],
				checkFindings: [
					{ tag: "UNDISCHARGED-MAP", number: 1 },
					{ tag: "UNPLACED", number: 2 },
				],
				closedRefs: ["o/r#9"],
			}),
		]);
		expect(texts(p)).toEqual([
			"o/r#1 UNDISCHARGED-MAP",
			"o/r#2 UNPLACED",
			"o/r#3 open under closed parent o/r#9",
		]);
		expect(classOf(p, 3)).toEqual(["C4"]);
	});

	it("C3: names a stuck blocker whatever order its chain is read in", () => {
		const p = buildPlan([
			buildRepo({
				issues: [
					buildIssue(1, {
						blockedBy: [{ repo: null, number: 2, state: "open" }],
					}),
					buildIssue(2, {
						blockedBy: [{ repo: null, number: 3, state: "open" }],
					}),
					buildIssue(3),
				],
				checkFindings: [{ tag: "NO-TAKES", number: 3 }],
			}),
		]);
		expect(texts(p)).toContain("o/r#2 blocked by o/r#3 (C5, 10 d)");
		expect(texts(p)).toContain("o/r#1 blocked by o/r#2 (C3, 10 d)");
	});

	it("C4: a container under a closed parent, and a container that is an undischarged map", () => {
		const p = buildPlan([
			buildRepo({
				issues: [
					buildIssue(1, {
						labels: ["takes:children"],
						parent: { repo: REPO, number: 9 },
					}),
					buildIssue(2, { labels: ["takes:children"] }),
				],
				checkFindings: [{ tag: "UNDISCHARGED-MAP", number: 2 }],
				closedRefs: ["o/r#9"],
			}),
		]);
		expect(texts(p)).toEqual([
			"o/r#1 open under closed parent o/r#9",
			"o/r#2 UNDISCHARGED-MAP",
		]);
	});

	it("C4: a stale-container finding and the retag act", () => {
		const p = buildPlan([
			buildRepo({
				issues: [buildIssue(1, { labels: ["takes:children"] })],
				checkFindings: [{ tag: "STALE-CONTAINER", number: 1 }],
				containerRetags: [1],
			}),
		]);
		expect(texts(p)).toEqual(["o/r#1 STALE-CONTAINER"]);
		expect(p.acts).toEqual([
			{ kind: "retag", root: "/h/r", repo: REPO, numbers: [1] },
		]);
	});

	it("C5: label findings, a parked label with no marker, a stale urgent", () => {
		const p = buildPlan([
			buildRepo({
				issues: [
					buildIssue(1),
					buildIssue(2, { labels: ["takes:implement", "parked"] }),
					buildIssue(3, {
						labels: ["takes:human", "urgent"],
						timeline: [
							{
								event: "labeled",
								created_at: daysAgo(15),
								label: { name: "urgent" },
							},
						],
					}),
				],
				checkFindings: [{ tag: "MANY-TAKES", number: 1 }],
			}),
		]);
		expect(texts(p)).toEqual([
			"o/r#1 MANY-TAKES",
			"o/r#2 parked, its park marker is gone",
			"o/r#3 urgent, held on an answer 15 d",
		]);
	});

	it("C8, not C5: an unreviewed takes:human is owed once and lists no session line, #6566", () => {
		const p = buildPlan([
			buildRepo({
				issues: [buildIssue(1, { labels: ["takes:human"] })],
				checkFindings: [{ tag: "HUMAN-UNREVIEWED", number: 1 }],
			}),
		]);
		expect(p.lines).toEqual([]);
		expect(p.owed.map((o: { number: number }) => o.number)).toEqual([1]);
	});

	it("C8: a takes:human blocked by an open issue is owed only once its blocker closes, #6566", () => {
		const planWith = (state: string) =>
			buildPlan([
				buildRepo({
					issues: [
						buildIssue(1, {
							labels: ["takes:human"],
							blockedBy: [{ repo: null, number: 2, state }],
						}),
					],
				}),
			]);
		expect(planWith("open").owed).toEqual([]);
		expect(planWith("open").lines).toEqual([]);
		expect(
			planWith("closed").owed.map((o: { number: number }) => o.number),
		).toEqual([1]);
	});

	it("C8: a takes:human gated on an issue's closing is not owed, #6566", () => {
		const p = buildPlan([
			buildRepo({
				issues: [
					buildIssue(1, {
						labels: ["takes:human"],
						body: buildGate("#2 closes"),
					}),
				],
			}),
		]);
		expect(p.owed).toEqual([]);
	});

	it("C6: releases only an ended holder's claim, reports a live or unrecorded one", () => {
		const buildStaleClaim = (number: number) => ({
			number,
			ageDays: 20.4,
			assignees: ["me"],
		});
		const p = buildPlan([
			buildRepo({
				issues: [buildIssue(1), buildIssue(2), buildIssue(3)],
				staleClaims: [
					buildStaleClaim(1),
					buildStaleClaim(2),
					buildStaleClaim(3),
				],
				claims: [
					{ issue: 1, sessionId: "dead-1", claimedAt: daysAgo(20) },
					{ issue: 2, sessionId: "live-1", claimedAt: daysAgo(20) },
				],
			}),
		]);
		expect(p.acts).toEqual([
			{
				kind: "release",
				root: "/h/r",
				repo: REPO,
				number: 1,
				assignees: ["me"],
				sessionId: "dead-1",
			},
		]);
		expect(texts(p)).toEqual([
			"o/r#2 claim live, idle 20 d",
			"o/r#3 claim has no arbiter record, idle 20 d",
		]);
	});

	it("C6: releases nothing when the live sessions could not be read", () => {
		const p = buildPlan(
			[
				buildRepo({
					issues: [buildIssue(1)],
					staleClaims: [{ number: 1, ageDays: 20, assignees: ["me"] }],
					claims: [{ issue: 1, sessionId: "dead-1", claimedAt: daysAgo(20) }],
				}),
			],
			{ liveSessions: null },
		);
		expect(p.acts).toEqual([]);
		expect(texts(p)).toEqual(["o/r#1 claim live, idle 20 d"]);
	});

	it("C7: a check DEAD because its source is absent files a data-route ticket", () => {
		const p = buildPlan([
			buildRepo({
				issues: [buildIssue(1, { body: buildGate("x") })],
				gates: [
					{
						number: 1,
						state: "DEAD",
						reading: "exit 1, nothing on stdout",
						detail: "grep: data/log.jsonl: No such file or directory",
						closed: false,
						history: [],
					},
				],
			}),
		]);
		expect(texts(p)).toEqual([
			"o/r#1 data not accruing (exit 1, nothing on stdout, 0 d)",
		]);
		expect(p.filings).toMatchObject([
			{
				kind: "data-route",
				tracker: REPO,
				root: "/h/r",
				title: "Gate data not accruing: #1",
			},
		]);
	});

	const buildCountGatePlan = (
		reading: string,
		history: HistoryRow[],
		body = buildGate("x reaches 50"),
		{
			previous = null,
			tracker = REPO,
		}: { previous?: RunRow | null; tracker?: string } = {},
	) =>
		buildPlan(
			[
				buildRepo({
					tracker,
					issues: [buildIssue(1, { createdAt: daysAgo(20), body })],
					gates: [
						{ number: 1, state: "READING", reading, closed: false, history },
					],
				}),
			],
			{ previous },
		);
	const buildGateRow = (
		d: number,
		a: number,
		since: number,
		{ b = 50, issue = 1 } = {},
	) => ({
		repo: REPO,
		issue,
		command: "echo x",
		at: Date.parse(daysAgo(d)),
		counts: [{ a, b, since: Date.parse(daysAgo(since)) }],
	});
	const sessionDecidesSuffix =
		"; C1 wrong measure or C7 data not accruing, the session decides";
	const boundGate = buildGate(
		"x reaches 50",
		"the longer wait set at #5687 Q1",
	);
	const boundHistory = [
		buildGateRow(8, 1, 8),
		buildGateRow(2, 4, 2),
		buildGateRow(0, 5, 0),
	];

	it("C1: a count reading unmoved over its window plans one stall line and a data-route filing naming a route build or a watch close", () => {
		const p = buildCountGatePlan("3 of 50", [
			buildGateRow(9, 3, 9),
			buildGateRow(0, 3, 9),
		]);
		expect(texts(p)).toEqual([
			`o/r#1 gate READING: 3 of 50; unmoved 9 d${sessionDecidesSuffix}`,
		]);
		expect(p.filings).toMatchObject([
			{
				kind: "data-route",
				tracker: REPO,
				root: "/h/r",
				title: "Gate data not accruing: #1",
			},
		]);
		expect(p.filings[0].body).toContain("has not moved for 9 d");
		expect(p.filings[0].body).toContain("Build the route");
		expect(p.filings[0].body).toContain("watch:closed");
		expect(p.filings[0].body).toContain("print `unmet: <event> not yet`");
	});

	it.each([
		["0 of 1 round-log rows", 0, 1],
		["unmet: 7 of 8 such verdicts", 7, 8],
	])(
		"#6900: an event reading unmoved 10 d plans no line and files nothing: %s",
		(reading, a, b) => {
			const p = buildCountGatePlan(
				reading,
				[buildGateRow(10, a, 10, { b }), buildGateRow(0, a, 10, { b })],
				buildGate("x reaches 50"),
				{
					previous: buildPrevRow({
						gates: { "o/r#1": { reading, since: daysAgo(10) } },
					}),
				},
			);
			expect(p.lines).toEqual([]);
			expect(p.filings).toEqual([]);
		},
	);

	it("a count two events short unmoved 10 d plans one line and one data-route filing", () => {
		const p = buildCountGatePlan("0 of 5 proper", [
			buildGateRow(10, 0, 10, { b: 5 }),
			buildGateRow(0, 0, 10, { b: 5 }),
		]);
		expect(texts(p)).toEqual([
			`o/r#1 gate READING: 0 of 5 proper; unmoved 10 d${sessionDecidesSuffix}`,
		]);
		expect(p.filings).toMatchObject([{ kind: "data-route" }]);
	});

	it("#6900: two stalled count gates file one cause ticket", () => {
		const issues = [1, 2].map((n) =>
			buildIssue(n, {
				createdAt: daysAgo(20),
				body: buildGate("x reaches 50"),
			}),
		);
		const gates = [1, 2].map((n) => ({
			number: n,
			state: "READING",
			reading: "3 of 50",
			closed: false,
			history: [
				buildGateRow(9, 3, 9, { issue: n }),
				buildGateRow(0, 3, 9, { issue: n }),
			],
		}));
		const p = buildPlan([buildRepo({ issues, gates })]);
		expect(p.filings.filter((f: Filing) => f.kind === "cause")).toMatchObject([
			{ title: "Stale-ticket cause: C1 count gate unmoved" },
		]);
	});

	it("C1: a count reading projected past its bound files a data-route ticket naming the founder-round and watch remedies, not a route build (#8156)", () => {
		const p = buildCountGatePlan("5 of 50", [
			buildGateRow(8, 1, 8),
			buildGateRow(2, 4, 2),
			buildGateRow(0, 5, 0),
		]);
		expect(texts(p)).toEqual([
			`o/r#1 gate READING: 5 of 50; projected met 2027-02-26${sessionDecidesSuffix}`,
		]);
		expect(p.filings).toMatchObject([
			{ kind: "data-route", title: "Gate data not accruing: #1" },
		]);
		const body = String(p.filings[0]?.body);
		expect(body).toContain("longer wait set by #<n> Q<k>");
		expect(body).toContain("print `unmet: <event> not yet`");
		expect(body).toContain("watch:closed");
		expect(body).not.toContain("Build the route");
	});

	it("a count reading moving fast enough lists nothing and files nothing", () => {
		const p = buildCountGatePlan("40 of 50", [
			buildGateRow(7, 5, 7),
			buildGateRow(3, 25, 3),
			buildGateRow(0, 40, 0),
		]);
		expect(p.lines).toEqual([]);
		expect(p.filings).toEqual([]);
	});

	it("a projection past its bound on a basis citing a founder round lists nothing; unmoved still lists", () => {
		const ruled = buildGate("x reaches 50", "the longer wait set at #12 Q2");
		const projected = buildCountGatePlan(
			"5 of 50",
			[buildGateRow(8, 1, 8), buildGateRow(2, 4, 2), buildGateRow(0, 5, 0)],
			ruled,
		);
		expect(projected.lines).toEqual([]);
		expect(projected.filings).toEqual([]);
		const unmoved = buildCountGatePlan(
			"3 of 50",
			[buildGateRow(9, 3, 9), buildGateRow(0, 3, 9)],
			ruled,
		);
		expect(classOf(unmoved, 1)).toEqual(["C1"]);
	});

	it("a projection past its bound on a basis citing a round only as a window warrant lists (#8040)", () => {
		const warrant = buildGate(
			"x reaches 50",
			"50 is #12 Q2's sample; no longer wait",
		);
		const p = buildCountGatePlan(
			"5 of 50",
			[buildGateRow(8, 1, 8), buildGateRow(2, 4, 2), buildGateRow(0, 5, 0)],
			warrant,
		);
		expect(classOf(p, 1)).toEqual(["C1"]);
	});

	it("a basis citing only the bound's own round lists on workflow-core's own tracker", () => {
		const p = buildCountGatePlan("5 of 50", boundHistory, boundGate, {
			tracker: UPSTREAM_TRACKER,
		});
		expect(classOf(p, 1)).toEqual(["C1"]);
	});

	it("a basis citing #5687 Q1 in an adopter reads as its own founder round", () => {
		const p = buildCountGatePlan("5 of 50", boundHistory, boundGate);
		expect(p.lines).toEqual([]);
		expect(p.filings).toEqual([]);
	});

	it("a flat count reading on under a week of history lists nothing", () => {
		const p = buildCountGatePlan("3 of 50", [
			buildGateRow(1.5, 3, 1.5),
			buildGateRow(0, 3, 1.5),
		]);
		expect(p.lines).toEqual([]);
		expect(p.filings).toEqual([]);
	});

	it("a count reading with no history falls back to the run record's unmoved line", () => {
		const p = buildCountGatePlan("3 of 50", [], buildGate("x reaches 50"), {
			previous: buildPrevRow({
				gates: { "o/r#1": { reading: "3 of 50", since: daysAgo(8) } },
			}),
		});
		expect(p.lines).toMatchObject([
			{
				sig: "C1 count gate unmoved",
				text: `o/r#1 gate READING: 3 of 50; unmoved 8 d${sessionDecidesSuffix}`,
			},
		]);
		expect(p.filings).toEqual([]);
	});

	it("a stalled count gate with no basis gets its basis line and its data-route filing", () => {
		const p = buildCountGatePlan(
			"3 of 50",
			[buildGateRow(9, 3, 9), buildGateRow(0, 3, 9)],
			"**Gated on:** x reaches 50 — check: `echo x` — abandon if: never",
		);
		expect(texts(p)).toEqual([
			`o/r#1 gate READING: 3 of 50; unmoved 9 d${sessionDecidesSuffix}`,
			"o/r#1 gate READING states no basis: 3 of 50",
		]);
		expect(p.filings).toHaveLength(1);
	});

	it("C8: a takes:human and a parked question are owed", () => {
		const p = buildPlan([
			buildRepo({
				issues: [
					buildIssue(2, {
						labels: ["takes:human"],
						timeline: [
							{
								event: "labeled",
								created_at: daysAgo(12),
								label: { name: "takes:human" },
							},
						],
					}),
					buildIssue(3, { labels: ["takes:implement", "parked"] }),
					buildIssue(4, {
						blockedBy: [{ repo: null, number: 2, state: "open" }],
						createdAt: daysAgo(2),
					}),
				],
				parkMarkers: [{ sessionId: "s", issues: [3] }],
			}),
		]);
		expect(p.owed.map((o: { text: string }) => o.text)).toEqual([
			`o/r#2 asked ${daysAgo(12).slice(0, 10)}, 12 d, holds 1 issue`,
			`o/r#3 asked ${daysAgo(10).slice(0, 10)}, 10 d, holds 0 issues`,
		]);
		expect(p.lines).toEqual([]);
	});

	const buildParkedRound = (after: { body: string; created_at: string }[]) =>
		buildIssue(1, {
			labels: ["takes:implement", "parked"],
			timeline: [
				{
					event: "commented",
					created_at: daysAgo(9),
					body: "❓ **Q1** which?",
				},
				{
					event: "labeled",
					created_at: daysAgo(8.9),
					label: { name: "parked" },
				},
				{
					event: "commented",
					created_at: daysAgo(8.8),
					body: buildLoopComment(
						"stopped QUESTION park on this issue's session.",
					),
				},
				...after.map((c) => ({ event: "commented", ...c })),
			],
		});
	const buildParkedPlan = (after: { body: string; created_at: string }[]) =>
		buildPlan([
			buildRepo({
				issues: [buildParkedRound(after)],
				parkMarkers: [{ sessionId: "s", issues: [1], cause: "QUESTION" }],
			}),
		]);

	it("C8: no comment after the park label, agent-written or not, answers it, so the parked question stays owed, #5912 and #7360 (only the label's removal answers it)", () => {
		const p = buildParkedPlan([
			{
				created_at: daysAgo(8),
				body: "> *This was generated by AI during triage.*\n\nGate re-read: unmet.",
			},
			{ created_at: daysAgo(6), body: "**Hand-off:**\n- Base: abc1234" },
			{ created_at: daysAgo(2), body: "Seen again at abc1234's pre-commit." },
			{ created_at: daysAgo(1), body: "B, go." },
		]);
		expect(p.owed.map((o: { text: string }) => o.text)).toEqual([
			`o/r#1 asked ${daysAgo(8.9).slice(0, 10)}, 8 d, holds 0 issues`,
		]);
		expect(p.lines).toEqual([]);
	});

	it("C8: an unparked round owes nothing, newest comment or followed by an agent's note, #7375 (a parked round stays owed)", () => {
		const round = {
			event: "commented",
			created_at: daysAgo(9),
			body: "❓ **Q1** which?",
		};
		const p = buildPlan([
			buildRepo({
				issues: [
					buildIssue(1, { timeline: [round] }),
					buildIssue(2, {
						timeline: [
							round,
							{
								event: "commented",
								created_at: daysAgo(8),
								body: "> *This was generated by AI during triage.*\n\nGate re-read: unmet.",
							},
						],
					}),
				],
			}),
		]);
		expect(p.owed).toEqual([]);
	});

	it("C8: an issue body naming the round marker in backticks owes nothing, #7375 (a parked round stays owed)", () => {
		const p = buildPlan([
			buildRepo({
				issues: [
					buildIssue(1, {
						body: "The run owes a `❓ **Q` round only through `parked`.",
					}),
				],
			}),
		]);
		expect(p.owed).toEqual([]);
	});

	it("C8: an ask under the founder-owed floor is not listed", () => {
		const p = buildPlan([
			buildRepo({
				issues: [
					buildIssue(1, {
						labels: ["takes:human"],
						timeline: [
							{
								event: "labeled",
								created_at: daysAgo(3),
								label: { name: "takes:human" },
							},
						],
					}),
				],
			}),
		]);
		expect(p.owed).toEqual([]);
	});

	it("C12: waiting:external over 14 d, parked on another cause, the stall alarm", () => {
		const p = buildPlan([
			buildRepo({
				issues: [
					buildIssue(1, {
						labels: ["takes:implement", "waiting:external"],
						body: "**Waiting on:** the bank",
						timeline: [
							{
								event: "labeled",
								created_at: daysAgo(15),
								label: { name: "waiting:external" },
							},
						],
					}),
					buildIssue(2, { labels: ["takes:implement", "parked"] }),
					buildIssue(3, {
						title: "Landing queue stalled: main has not moved for 2 h",
					}),
				],
				parkMarkers: [{ sessionId: "s", issues: [2], cause: "API_ERROR" }],
			}),
		]);
		expect(p.owed.map((o: { text: string }) => o.text)).toEqual([
			"o/r#1 waiting on the bank 15 d",
		]);
		expect(texts(p)).toEqual([
			"o/r#2 parked (API_ERROR)",
			"o/r#3 lander stall alarm open",
		]);
	});

	it("unclassified: takeable over the floor with its claim count", () => {
		const p = buildPlan([
			buildRepo({
				frontier: [1],
				issues: [
					buildIssue(1, {
						timeline: [
							{ event: "assigned", created_at: daysAgo(8) },
							{ event: "assigned", created_at: daysAgo(4) },
						],
					}),
				],
			}),
		]);
		expect(texts(p)).toEqual(["o/r#1 takeable 10 d, never picked (claims: 2)"]);
	});

	const buildReleased = (gatedUntil: string, previous: RunRow | null = null) =>
		buildPlan(
			[
				buildRepo({
					frontier: [1],
					issues: [
						buildIssue(1, {
							createdAt: daysAgo(12),
							body: `**Gated until:** ${gatedUntil}`,
						}),
					],
				}),
			],
			{ previous },
		);

	it("unclassified: counts the floor from a lapsed dated gate, not createdAt (#6117)", () => {
		const today = buildReleased("2026-11-28");
		expect(today.lines).toEqual([]);
		expect(today.takeable).toEqual({
			"o/r": { 1: "2026-11-27T16:00:00.000Z" },
		});
		expect(buildReleased("2026-11-26").lines).toEqual([]);
		expect(texts(buildReleased("2026-11-19"))).toEqual([
			"o/r#1 takeable 9 d, never picked (claims: 0)",
		]);
	});

	it("unclassified: a carried takeable-since date holds; one the repo's record lacks starts now (#6117)", () => {
		const carried = (since: string) =>
			buildReleased(
				"2026-11-01",
				buildPrevRow({ takeable: { "o/r": { 1: since } } }),
			);
		expect(carried(daysAgo(3)).lines).toEqual([]);
		expect(carried(daysAgo(3)).takeable).toEqual({ "o/r": { 1: daysAgo(3) } });
		expect(texts(carried(daysAgo(9)))).toEqual([
			"o/r#1 takeable 9 d, never picked (claims: 0)",
		]);
		const fresh = buildReleased(
			"2026-11-19",
			buildPrevRow({ takeable: { "o/r": { 2: daysAgo(20) } } }),
		);
		expect(fresh.lines).toEqual([]);
		expect(fresh.takeable).toEqual({ "o/r": { 1: NOW } });
	});

	it("unclassified: a repo the last record never read falls back to its lapsed gate (#6117)", () => {
		const unseen = buildReleased(
			"2026-11-19",
			buildPrevRow({ takeable: { "o/q": { 1: daysAgo(1) } } }),
		);
		expect(texts(unseen)).toEqual([
			"o/r#1 takeable 9 d, never picked (claims: 0)",
		]);
	});

	const buildPlanServedSince = (servedSince: string | null) =>
		buildPlan([
			buildRepo({
				servedSince,
				frontier: [2],
				issues: [
					buildIssue(1, {
						blockedBy: [{ repo: null, number: 2, state: "open" }],
					}),
					buildIssue(2, { createdAt: daysAgo(29) }),
				],
			}),
		]);

	it("unclassified: a repo ticked within the floor lists no ticket it waited out unserved, nor one blocked by it (#8613)", () => {
		const p = buildPlanServedSince(daysAgo(1));
		expect(p.lines).toEqual([]);
		expect(p.takeable).toEqual({ "o/r": { 2: daysAgo(29) } });
	});

	it("unclassified: past the floor, the days count from the tick (#8613)", () => {
		expect(texts(buildPlanServedSince(daysAgo(8)))).toContain(
			"o/r#2 takeable 8 d, never picked (claims: 0)",
		);
	});

	it("unclassified: a tick older than the takeable date, or none known, leaves the count on the takeable date (#8613)", () => {
		for (const since of [daysAgo(40), null])
			expect(texts(buildPlanServedSince(since))).toEqual([
				"o/r#2 takeable 29 d, never picked (claims: 0)",
				"o/r#1 blocked by o/r#2 (unclassified, 29 d)",
			]);
	});

	it("unclassified: a frontier error or tracker fault carries the repo's takeable record forward (#6117)", () => {
		const previous = buildPrevRow({
			takeable: { "o/r": { 1: daysAgo(5) }, "o/q": { 2: daysAgo(6) } },
		});
		const erred = buildPlan([buildRepo({ frontier: { error: "exit 1" } })], {
			previous,
		});
		expect(erred.takeable).toEqual({ "o/r": { 1: daysAgo(5) } });
		const faulted = buildPlan(
			[buildRepo({ fault: "tracker unread: gh exit 1" })],
			{ previous },
		);
		expect(faulted.takeable).toEqual({ "o/r": { 1: daysAgo(5) } });
	});
});

describe("planStaleRun: filings", () => {
	const buildNoTakes = (n: number) => ({ tag: "NO-TAKES", number: n });

	it("files nothing for one issue and one cause ticket for two, across repos", () => {
		const one = buildPlan([
			buildRepo({ issues: [buildIssue(1)], checkFindings: [buildNoTakes(1)] }),
		]);
		expect(one.filings).toEqual([]);
		const two = buildPlan([
			buildRepo({ issues: [buildIssue(1)], checkFindings: [buildNoTakes(1)] }),
			buildRepo({
				root: "/h/q",
				tracker: "o/q",
				issues: [buildIssue(5)],
				checkFindings: [buildNoTakes(5)],
			}),
		]);
		expect(two.filings).toMatchObject([
			{
				kind: "cause",
				tracker: CORE,
				title: "Stale-ticket cause: C5 NO-TAKES",
			},
		]);
		expect(two.filings[0].body).toContain("o/q#5 NO-TAKES");
	});

	const buildBlockedPlan = (tags: [string, string]) =>
		buildPlan([
			buildRepo({
				issues: [
					buildIssue(1, {
						blockedBy: [{ repo: null, number: 3, state: "open" }],
					}),
					buildIssue(2, {
						blockedBy: [{ repo: null, number: 4, state: "open" }],
					}),
					buildIssue(3),
					buildIssue(4),
				],
				checkFindings: [
					{ tag: tags[0], number: 3 },
					{ tag: tags[1], number: 4 },
				],
			}),
		]);
	const causeTitles = (p: ReturnType<typeof buildPlan>) =>
		p.filings
			.filter((f: { kind: string }) => f.kind === "cause")
			.map((f: { title: string }) => f.title);

	it("files no cause for stuck-blocker lines, which borrow their blocker's class (#5913)", () => {
		const p = buildBlockedPlan(["NO-TAKES", "UNPLACED"]);
		expect(texts(p)).toContain("o/r#1 blocked by o/r#3 (C5, 10 d)");
		expect(texts(p)).toContain("o/r#2 blocked by o/r#4 (C4, 10 d)");
		expect(causeTitles(p)).toEqual([]);
	});

	it("still files the blockers' own cause when they share a signature", () => {
		expect(causeTitles(buildBlockedPlan(["NO-TAKES", "NO-TAKES"]))).toEqual([
			"Stale-ticket cause: C5 NO-TAKES",
		]);
	});

	it("files nothing for two containers with open children, across repos, unlike two NO-TAKES issues (#5911)", () => {
		const buildParentIssue = (n: number) =>
			buildIssue(n, {
				labels: ["takes:children"],
				subIssues: [{ repo: null, number: n + 1, state: "open" }],
			});
		const p = buildPlan([
			buildRepo({
				issues: [buildParentIssue(1), buildIssue(2, { createdAt: daysAgo(2) })],
			}),
			buildRepo({
				root: "/h/q",
				tracker: "o/q",
				issues: [buildParentIssue(5), buildIssue(6, { createdAt: daysAgo(2) })],
			}),
		]);
		expect(p.lines).toEqual([]);
		expect(p.filings).toEqual([]);
	});

	it("files the same title on a second run, so fileOrRefresh refreshes it", () => {
		const repos = [
			buildRepo({
				issues: [buildIssue(1), buildIssue(2)],
				checkFindings: [buildNoTakes(1), buildNoTakes(2)],
			}),
		];
		expect(buildPlan(repos).filings[0].title).toBe(
			buildPlan(repos, { previous: buildPrevRow() }).filings[0].title,
		);
	});
});

describe("planStaleRun: a cause ticket's close (#5998)", () => {
	const noTakesSig = "C5 NO-TAKES";
	const buildNoTakesRepo = (ns: number[]) =>
		buildRepo({
			issues: ns.map((n) => buildIssue(n)),
			checkFindings: ns.map((n) => ({ tag: "NO-TAKES", number: n })),
		});
	const keysOf = (ns: number[]) => ns.map((n) => `o/r#${n}:C5`);
	const runTwo = (
		ns: number[],
		state: "open" | "closed",
		over: Record<string, unknown> = {},
	) => {
		const run1 = buildSnapshot([buildNoTakesRepo([1, 2])]);
		const p1 = planStaleRun(run1);
		const row = buildRunRow(p1, run1, {
			acts: [],
			filings: [],
			hub: hubAfter(p1, { action: "refresh" }, { filed: 40, before: null }),
			causes: { [noTakesSig]: { number: 50, keys: causeKeys(p1.filings[0]) } },
		});
		return planStaleRun(
			buildSnapshot([buildNoTakesRepo(ns)], {
				previous: row,
				causes: { [noTakesSig]: { number: 50, state } },
				...over,
			}),
		);
	};

	it("files nothing for a closed cause's same keys, and the hub still lists them", () => {
		const p = runTwo([1, 2], "closed");
		expect(p.filings).toEqual([]);
		expect(p.lines.map((l: { key: string }) => l.key)).toEqual(keysOf([1, 2]));
		expect(p.disposed).toEqual([]);
		expect(hubNext(p, null, NO_OUTCOMES)).toEqual({ action: "refresh" });
		expect(p.causesDisposed).toEqual({ [noTakesSig]: keysOf([1, 2]) });
		expect(p.causes).toEqual({});
	});

	it("refiles once a key the closed ticket did not list appears, listing all three", () => {
		const p = runTwo([1, 2, 3], "closed");
		expect(p.filings).toMatchObject([
			{ kind: "cause", sig: noTakesSig, keys: keysOf([1, 2, 3]) },
		]);
		for (const n of [1, 2, 3])
			expect(p.filings[0].body).toContain(`o/r#${n} NO-TAKES`);
	});

	it("still refreshes an open cause ticket, and carries its record", () => {
		const p = runTwo([1, 2], "open");
		expect(p.filings).toMatchObject([{ kind: "cause", sig: noTakesSig }]);
		expect(p.causes).toEqual({
			[noTakesSig]: { number: 50, keys: keysOf([1, 2]) },
		});
		expect(p.causesDisposed).toEqual({});
	});

	it("keeps disposal across runs and drops a key once it is no longer listed", () => {
		const closed = runTwo([1, 2], "closed");
		const next = (ns: number[]) =>
			planStaleRun(
				buildSnapshot([buildNoTakesRepo(ns)], {
					previous: buildPrevRow({ causesDisposed: closed.causesDisposed }),
				}),
			);
		expect(next([1, 2]).filings).toEqual([]);
		expect(next([2, 3]).causesDisposed).toEqual({ [noTakesSig]: keysOf([2]) });
		expect(next([2, 3]).filings).toMatchObject([{ sig: noTakesSig }]);
	});

	it("files nothing and keeps the record while the ticket's state is unread", () => {
		const p = runTwo([1, 2], "closed", { causes: {} });
		expect(p.filings).toEqual([]);
		expect(p.causesDisposed).toEqual({});
		expect(p.causes).toEqual({
			[noTakesSig]: { number: 50, keys: keysOf([1, 2]) },
		});
	});

	it("keeps a disposed key whose repo went unread this run", () => {
		const closed = runTwo([1, 2], "closed");
		const p = planStaleRun(
			buildSnapshot([buildRepo({ fault: "workflow-core.json: bad JSON" })], {
				previous: buildPrevRow({ causesDisposed: closed.causesDisposed }),
			}),
		);
		expect(p.causesDisposed).toEqual({ [noTakesSig]: keysOf([1, 2]) });
	});

	it("records a cause only for a filing that wrote a numbered ticket", () => {
		const p = runTwo([1, 2, 3], "closed");
		const data: Filing = {
			kind: "data-route",
			tracker: REPO,
			root: "/h/r",
			title: "t",
			body: "",
		};
		expect(filedCauses([...p.filings, data], [61, 62])).toEqual({
			[noTakesSig]: { number: 61, keys: keysOf([1, 2, 3]) },
		});
		expect(filedCauses(p.filings, [null])).toEqual({});
	});

	it("records the ticket a run files over the one it carried", () => {
		const s = buildSnapshot([buildNoTakesRepo([1, 2, 3])], {
			previous: buildPrevRow({
				causes: { [noTakesSig]: { number: 50, keys: keysOf([1, 2]) } },
			}),
			causes: { [noTakesSig]: { number: 50, state: "closed" } },
		});
		const p = planStaleRun(s);
		const row = buildRunRow(p, s, {
			acts: [],
			filings: [],
			hub: hubAfter(p, { action: "refresh" }, { filed: 40, before: null }),
			causes: { [noTakesSig]: { number: 61, keys: keysOf([1, 2, 3]) } },
		});
		expect(row.causes).toEqual({
			[noTakesSig]: { number: 61, keys: keysOf([1, 2, 3]) },
		});
		expect(row.causesDisposed).toEqual({ [noTakesSig]: keysOf([1, 2]) });
	});
});

describe("planStaleRun: review fixes", () => {
	it("lists no gate line and files nothing for an issue under the floor", () => {
		const p = buildPlan([
			buildRepo({
				issues: [
					buildIssue(1, { createdAt: daysAgo(2), body: buildGate("y") }),
				],
				gates: [
					{
						number: 1,
						state: "DEAD",
						reading: "ENOENT: no such file",
						closed: false,
						history: [],
					},
				],
			}),
		]);
		expect(p.lines).toEqual([]);
		expect(p.filings).toEqual([]);
	});

	it("discharges a closed watch:closed issue with its body read", () => {
		const p = buildPlan([
			buildRepo({
				watched: [buildIssue(3, { body: `x\n${buildGate("y")}` })],
				gates: [
					{
						number: 3,
						state: "READING",
						reading: "5 of 5",
						closed: true,
						history: [],
					},
				],
			}),
		]);
		expect(p.acts).toMatchObject([
			{ kind: "discharge", number: 3, closed: true, body: "x" },
		]);
	});

	it("files no cause for two lines of one signature on one issue", () => {
		const buildOpenRef = (n: number) => ({
			repo: null,
			number: n,
			state: "open",
		});
		const p = buildPlan([
			buildRepo({
				issues: [
					buildIssue(1, { blockedBy: [buildOpenRef(2), buildOpenRef(3)] }),
					buildIssue(2, { labels: [] }),
					buildIssue(3, { labels: [] }),
				],
			}),
		]);
		expect(
			p.filings
				.filter((f: { kind: string }) => f.kind === "cause")
				.map((f: { title: string }) => f.title),
		).not.toContain("Stale-ticket cause: C3 stuck blocker");
	});

	it("lists lucmoseley/mantahostels#3978, parked on a question and since commented on only by agents, under waits, #7360 (C5 false positive)", () => {
		const buildComment = (createdAt: string, body: string) => ({
			event: "commented",
			created_at: createdAt,
			body,
		});
		const p = buildPlan(
			[
				buildRepo({
					tracker: "lucmoseley/mantahostels",
					issues: [
						buildIssue(3978, {
							labels: ["takes:implement", "origin:found-in-passing", "parked"],
							createdAt: "2026-11-29T09:24:54Z",
							timeline: [
								buildComment(
									"2026-11-29T22:51:40Z",
									"**Deviations:**\n\n- Asked: re-copy",
								),
								buildComment(
									"2026-11-29T22:52:07Z",
									"**Captured fact:** the hook-copy criterion cannot be done from an agent session",
								),
								buildComment(
									"2026-11-29T22:56:24Z",
									"**Hand-off:**\n- Base: d35ef0de7",
								),
								{
									event: "labeled",
									created_at: "2026-11-29T22:57:01Z",
									label: { name: "parked" },
								},
								buildComment(
									"2026-11-29T22:57:04Z",
									buildLoopComment(
										"stopped QUESTION park mantahostels /implement 3978",
									),
								),
								buildComment(
									"2026-11-29T23:15:23Z",
									"> *This was generated by AI during triage.*\n\nGate re-read 30 Nov 2026: unmet.",
								),
								buildComment(
									"2026-11-29T23:16:41Z",
									buildLoopComment(
										"stopped QUESTION park mantahostels /triage 3978",
									),
								),
								buildComment(
									"2026-11-30T10:47:13Z",
									"Seen again at 3154db89c's pre-commit (30 Nov): now 2 differences",
								),
								buildComment(
									"2026-12-02T06:33:35Z",
									"Still live on 2 Dec 2026, reported by the after-commit drift check on fbedef98c",
								),
							],
						}),
					],
					parkMarkers: [{ sessionId: "s", issues: [3978], cause: "QUESTION" }],
				}),
			],
			{ now: "2026-12-08T02:09:51Z" },
		);
		expect(p.owed.map((o: { text: string }) => o.text)).toEqual([
			"lucmoseley/mantahostels#3978 asked 2026-11-29, 8 d, holds 0 issues",
		]);
		expect(p.lines).toEqual([]);
		expect(buildHubBodyNoOutcomes(p)).toContain(
			"## Waits no session can clear\n\n- lucmoseley/mantahostels#3978 asked",
		);
	});
});

describe("planStaleRun: the hub issue", () => {
	const listed = [
		buildRepo({
			issues: [buildIssue(1)],
			checkFindings: [{ tag: "NO-TAKES", number: 1 }],
		}),
	];

	it("is refreshed while an undisposed session-owed line exists", () => {
		const p = buildPlan(listed);
		expect(buildHubNext(listed)).toEqual({ action: "refresh" });
		expect(buildHubBodyNoOutcomes(p)).toContain("o/r#1 NO-TAKES (new)");
		expect(
			hubAfter(p, { action: "refresh" }, { filed: 77, before: null }),
		).toEqual({ number: 77, keys: ["o/r#1:C5"] });
	});

	it("a close disposes its keys, which stay out until the class changes", () => {
		const closing: Partial<Snapshot> = {
			previous: buildPrevRow({ hub: { number: 40, keys: ["o/r#1:C5"] } }),
			hub: { number: 40, state: "closed" },
		};
		const closed = buildPlan(listed, closing);
		expect(closed.disposed).toEqual(["o/r#1:C5"]);
		expect(buildHubNext(listed, closing)).toEqual({ action: "none" });

		expect(
			buildHubNext(listed, {
				previous: buildPrevRow({ disposed: closed.disposed }),
			}),
		).toEqual({ action: "none" });

		const regated = [
			buildRepo({
				issues: [buildIssue(1)],
				checkFindings: [{ tag: "SHIPPED-GATED", number: 1 }],
			}),
		];
		const after = { previous: buildPrevRow({ disposed: closed.disposed }) };
		expect(buildPlan(regated, after).disposed).toEqual([]);
		expect(buildHubNext(regated, after)).toEqual({ action: "refresh" });
	});

	it("lists the acts done and gives a failed-acts section only when one failed", () => {
		const p = buildPlan(listed);
		const clean = buildHubBody(p, { done: ["cleared: o/r#2"], failed: [] });
		expect(clean).toContain("## Restored this run\n\n- cleared: o/r#2\n");
		expect(clean).not.toContain("## Failed this run");
		const failed = buildHubBody(p, {
			done: [],
			failed: ["discharged: o/r#3 (met) — failed: refused"],
		});
		expect(failed).toContain("## Restored this run\n\nNone.\n");
		expect(failed).toContain("## Failed this run\n\nThe next run tries");
		expect(failed).toContain(
			"two runs running needs a session to fix its cause.\n\n- discharged: o/r#3 (met) — failed: refused\n",
		);
	});

	it("bounds a failure to its first line, capped, in a code span", () => {
		const act: Act = {
			kind: "strip-gate",
			root: "/h/r",
			repo: "o/r",
			number: 3,
			blocker: "o/r#8",
			body: "",
			wasBody: "",
		};
		expect(failedText(act, "gh `refused`\n## injected @someone")).toBe(
			"cleared: o/r#3 gated on o/r#8, which has closed — failed: `gh 'refused'`",
		);
		expect(failedText(act, "x".repeat(300))).toContain(
			`\`${"x".repeat(200)}…\``,
		);
	});

	it("closes an open hub issue once nothing undisposed is left", () => {
		expect(
			buildHubNext([buildRepo()], { hub: { number: 40, state: "open" } }),
		).toEqual({
			action: "close",
			number: 40,
		});
	});

	it("refreshes, not closes or leaves unfiled, a hub with every line disposed when an act failed (#5931)", () => {
		const failed = { done: [], failed: ["cleared: o/r#2 — failed: `x`"] };
		const disposedAll = { previous: buildPrevRow({ disposed: ["o/r#1:C5"] }) };
		const withOpen = buildSnapshot(listed, {
			...disposedAll,
			hub: { number: 40, state: "open" },
		});
		const p = planStaleRun(withOpen);
		expect(hubNext(p, withOpen.hub, NO_OUTCOMES)).toEqual({
			action: "close",
			number: 40,
		});
		const next = hubNext(p, withOpen.hub, failed);
		expect(next).toEqual({ action: "refresh" });
		expect(hubAfter(p, next, { filed: null, before: 40 })).toEqual({
			number: 40,
			keys: ["o/r#1:C5"],
		});
		const unfiled = buildSnapshot(listed, disposedAll);
		const q = planStaleRun(unfiled);
		expect(hubNext(q, unfiled.hub, NO_OUTCOMES)).toEqual({ action: "none" });
		const filed = hubNext(q, unfiled.hub, failed);
		expect(filed).toEqual({ action: "refresh" });
		expect(hubAfter(q, filed, { filed: 77, before: null })).toEqual({
			number: 77,
			keys: ["o/r#1:C5"],
		});
	});

	it("never names who an owed line waits on", () => {
		const p = buildPlan([
			buildRepo({
				issues: [buildIssue(1, { labels: ["takes:human"] }), buildIssue(2)],
				checkFindings: [{ tag: "NO-TAKES", number: 2 }],
			}),
		]);
		expect(buildHubBodyNoOutcomes(p)).not.toMatch(/founder|@/i);
	});
});

describe("the executor's decisions", () => {
	const buildDischarge = (
		closed: boolean,
	): Extract<Act, { kind: "discharge" }> => ({
		kind: "discharge",
		root: "/h/r",
		repo: REPO,
		number: 3,
		reading: "3 of 3",
		seen: "3 of 3",
		closed,
		body: "",
		wasBody: "",
	});

	it("reopens a closed discharge and drops its watch label, and leaves an open one", () => {
		expect(reopenSteps(buildDischarge(true))).toEqual([
			["reopen"],
			["edit", "--remove-label", "watch:closed"],
		]);
		expect(reopenSteps(buildDischarge(false))).toEqual([]);
	});

	it("writes a body only while it still reads as the plan saw it", () => {
		expect(bodyUnchanged("a\n", "a")).toBe(true);
		expect(bodyUnchanged("a, edited", "a")).toBe(false);
	});

	it("comments a kept marker on a discharge whose body changed, and nothing on a kept strip", () => {
		expect(
			actComment(buildDischarge(false), { stripped: false })?.text,
		).toContain("the marker is left for a session to strip");
		expect(
			actComment(buildDischarge(false), { stripped: true })?.text,
		).toContain("marker is stripped");
		const strip: Act = {
			kind: "strip-gate",
			root: "/h/r",
			repo: REPO,
			number: 2,
			blocker: "o/r#8",
			body: "",
			wasBody: "x",
		};
		expect(actComment(strip, { stripped: false })).toBeNull();
		expect(actComment(strip, { stripped: true })).toMatchObject({ number: 2 });
		expect(
			actComment(
				{ kind: "retag", root: "/h/r", repo: REPO, numbers: [1] },
				{ stripped: false },
			),
		).toBeNull();
	});

	it("keeps a line's first-listed date across runs and stamps a new one today", () => {
		const listed = [
			buildRepo({
				issues: [buildIssue(1), buildIssue(2)],
				checkFindings: [
					{ tag: "NO-TAKES", number: 1 },
					{ tag: "NO-TAKES", number: 2 },
				],
			}),
		];
		const s = buildSnapshot(listed, {
			previous: buildPrevRow({
				listed: [{ key: "o/r#1:C5", cls: "C5", firstListed: daysAgo(4) }],
			}),
		});
		const p = planStaleRun(s);
		const row = buildRunRow(p, s, {
			acts: [],
			filings: [],
			hub: hubAfter(p, { action: "refresh" }, { filed: null, before: 40 }),
			causes: {},
		});
		expect(row.listed).toEqual([
			{ key: "o/r#1:C5", cls: "C5", firstListed: daysAgo(4) },
			{ key: "o/r#2:C5", cls: "C5", firstListed: NOW },
		]);
		expect(row.hub).toEqual({ number: 40, keys: ["o/r#1:C5", "o/r#2:C5"] });
	});

	it("records the hub a refresh names, else the one open before; none after a close", () => {
		const p = buildPlan([buildRepo()]);
		const refresh: HubNext = { action: "refresh" };
		expect(hubAfter(p, refresh, { filed: 77, before: 40 }).number).toBe(77);
		expect(hubAfter(p, refresh, { filed: null, before: 40 }).number).toBe(40);
		expect(
			hubAfter(p, { action: "close", number: 40 }, { filed: null, before: 40 }),
		).toEqual({ number: null, keys: [] });
	});
});

describe("planStaleRun: an unread timeline (#6138)", () => {
	const unread = { error: "HTTP 502" };
	const buildOneRepoPlan = (
		issues: SnapIssue[],
		over: Partial<Snapshot> = {},
		repo: Partial<SnapRepo> = {},
	) => buildPlan([buildRepo({ issues, ...repo })], over);

	it("ages no takes:human issue from its creation and names it unread, where the read one is owed", () => {
		const human = { labels: ["takes:human"] };
		expect(buildOneRepoPlan([buildIssue(1, human)]).owed).toHaveLength(1);
		const p = buildOneRepoPlan([buildIssue(1, { ...human, timeline: unread })]);
		expect(p.owed).toEqual([]);
		expect(p.lines).toEqual([]);
		expect(p.unread).toEqual(["o/r#1 timeline unread (HTTP 502)"]);
	});

	it("gives no waiting age for an issue it could not read, where the read one is owed", () => {
		const waiting = {
			labels: ["takes:implement", "waiting:external"],
			createdAt: daysAgo(30),
		};
		expect(buildOneRepoPlan([buildIssue(1, waiting)]).owed).toHaveLength(1);
		const p = buildOneRepoPlan([
			buildIssue(1, { ...waiting, timeline: unread }),
		]);
		expect(p.owed).toEqual([]);
		expect(p.lines).toEqual([]);
		expect(p.unread).toEqual(["o/r#1 timeline unread (HTTP 502)"]);
	});

	it("counts no never-picked line for a takeable issue, where the read one is unclassified", () => {
		const takeable = { frontier: [1] };
		expect(texts(buildOneRepoPlan([buildIssue(1)], {}, takeable))).toEqual([
			"o/r#1 takeable 10 d, never picked (claims: 0)",
		]);
		const p = buildOneRepoPlan(
			[buildIssue(1, { timeline: unread })],
			{},
			takeable,
		);
		expect(p.lines).toEqual([]);
		expect(p.unread).toEqual(["o/r#1 timeline unread (HTTP 502)"]);
	});

	it("reads no park marker, where the read one finds it gone, and keeps every finding the timeline does not feed", () => {
		const parked = { labels: ["takes:implement", "parked"] };
		expect(texts(buildOneRepoPlan([buildIssue(2, parked)]))).toEqual([
			"o/r#2 parked, its park marker is gone",
		]);
		const p = buildOneRepoPlan(
			[
				buildIssue(1, { timeline: unread }),
				buildIssue(2, { ...parked, timeline: unread }),
				buildIssue(3, {
					title: "Landing queue stalled: main has not moved for 2 h",
					timeline: unread,
				}),
			],
			{},
			{ checkFindings: [{ tag: "NO-TAKES", number: 1 }] },
		);
		expect(p.owed).toEqual([]);
		expect(texts(p)).toEqual([
			"o/r#1 NO-TAKES",
			"o/r#3 lander stall alarm open",
		]);
		expect(p.unread).toHaveLength(3);
	});

	it("keeps an earlier run's disposed keys for the issue it could not read", () => {
		const previous = buildPrevRow({
			disposed: ["o/r#1:owed", "o/r#2:owed"],
			causesDisposed: { "C5 NO-TAKES": ["o/r#1:C5", "o/r#2:C5"] },
		});
		const p = buildOneRepoPlan(
			[buildIssue(1, { timeline: unread }), buildIssue(2)],
			{ previous },
		);
		expect(p.disposed).toEqual(["o/r#1:owed"]);
		expect(p.causesDisposed).toEqual({ "C5 NO-TAKES": ["o/r#1:C5"] });
	});

	it("names no unread issue the plan never judges, nor keeps its disposed keys", () => {
		const p = buildOneRepoPlan(
			[buildIssue(1, { labels: ["takes:children"], timeline: unread })],
			{ previous: buildPrevRow({ disposed: ["o/r#1:owed"] }) },
		);
		expect(p.unread).toEqual([]);
		expect(p.disposed).toEqual([]);
	});

	it("refreshes the hub and lists the unread issue in its body, where the read one closes it", () => {
		const hub: Partial<Snapshot> = { hub: { number: 40, state: "open" } };
		const read = buildSnapshot([buildRepo({ issues: [buildIssue(1)] })], hub);
		expect(hubNext(planStaleRun(read), read.hub, NO_OUTCOMES)).toEqual({
			action: "close",
			number: 40,
		});
		const s = buildSnapshot(
			[buildRepo({ issues: [buildIssue(1, { timeline: unread })] })],
			{ hub: { number: 40, state: "open" } },
		);
		const p = planStaleRun(s);
		expect(hubNext(p, s.hub, NO_OUTCOMES)).toEqual({ action: "refresh" });
		expect(buildHubBodyNoOutcomes(p)).toContain(
			"## Timelines unread this run\n\nThese issues' timelines could not be read",
		);
		expect(buildHubBodyNoOutcomes(p)).toContain(
			"- o/r#1 timeline unread (HTTP 502)",
		);
	});
});
