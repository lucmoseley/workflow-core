// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { freshSandbox, issueClaims } from "./lib/arbiter-testkit.ts";
import { subIssuesAnswer } from "./lib/gh-fake.ts";
import {
	buildPrintedAnswer,
	type RouteAnswer,
	stubGhRoutes,
} from "./lib/gh-stub.ts";
import { NEEDS_INPUT, POSTED, ROUND } from "./lib/round-ending-fixture.ts";
import { readStopGuardReason } from "./lib/stop-guard-testkit.ts";

const GUARD = path.join(__dirname, "guard-exhausted-map.js");
const ME = "sess-me";
const MAP = 700;
const AT = `repos/acme/widgets/issues/${MAP}`;

const sb = freshSandbox((s) => {
	fs.mkdirSync(path.join(s.repo, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(s.repo, ".claude", "workflow-core.json"),
		JSON.stringify({ contract: 1, founder: "T", tracker: "acme/widgets" }),
	);
});

const MAP_LABELS = ["wayfinder:map", "takes:wayfinder"];

const buildMapIssue = ({
	state = "open",
	labels = MAP_LABELS,
	body = "## Destination\n\nSomewhere.\n",
}: {
	state?: string;
	labels?: string[];
	body?: string;
} = {}): RouteAnswer => ({
	kind: "issue",
	value: {
		number: MAP,
		state,
		labels: labels.map((name) => ({ name })),
		body,
	},
});

const buildChild = (state: string, repo = "acme/widgets") => ({
	number: 701,
	state,
	repository_url: `https://api.github.com/repos/${repo}`,
});

const reasonFor = (
	routes: Record<string, RouteAnswer>,
	{
		claim = true,
		message = "Done.",
		job = false,
	}: { claim?: boolean; message?: string | null; job?: boolean } = {},
) => {
	if (claim) issueClaims.claimIssue(MAP, { sessionId: ME });
	return readStopGuardReason(GUARD, {
		dir: sb.repo,
		sid: ME,
		config: sb.home,
		message: message ?? undefined,
		job,
		env: stubGhRoutes(sb.dir, routes).env,
	});
};

const EXHAUSTED = {
	[AT]: buildMapIssue(),
	[`${AT}/sub_issues`]: subIssuesAnswer([]),
};

const ROUND_POSTED = {
	...EXHAUSTED,
	graphql: buildPrintedAnswer(
		JSON.stringify({
			data: {
				r0: {
					[`n${MAP}`]: {
						__typename: "Issue",
						state: "OPEN",
						comments: { nodes: [POSTED] },
					},
				},
			},
		}),
	),
};
const PARKING_ENDING = NEEDS_INPUT.replaceAll("#31", `#${MAP}`);

describe("a claimed exhausted map", () => {
	it("refuses, naming steps (a) to (c) in order", () => {
		const reason = reasonFor({
			[AT]: buildMapIssue(),
			[`${AT}/sub_issues`]: subIssuesAnswer([buildChild("closed")]),
		});
		expect(reason).toContain(`#${MAP}`);
		const a = reason.indexOf("(a) While *Not yet specified* holds anything");
		const b = reason.indexOf("(b) Once *Not yet specified* is empty");
		const c = reason.indexOf("(c) Where the map's destination is reached");
		expect(a).toBeGreaterThan(-1);
		expect(b).toBeGreaterThan(a);
		expect(c).toBeGreaterThan(b);
	});

	it("restates the rule's steps whole and each branch's opening, in order", () => {
		const rule = fs.readFileSync(
			path.join(__dirname, "../docs/agents/rules/wayfinder-ops-shapes.txt"),
			"utf8",
		);
		const lines = reasonFor(EXHAUSTED)
			.split("\n")
			.map((l) => l.trim());
		const steps = lines.filter((l) => /^\([a-c]\)/.test(l));
		expect(steps).toHaveLength(3);
		for (const step of steps) expect(rule).toContain(step);
		const branches = lines.filter((l) => l.startsWith("- "));
		const after = rule
			.slice(rule.indexOf("The three branches:"))
			.split("\n")
			.slice(1);
		const end = after.findIndex((l) => !l.startsWith("  - "));
		const ruleBranches = after
			.slice(0, end === -1 ? after.length : end)
			.map((l) => l.trim());
		expect(branches).toHaveLength(ruleBranches.length);
		branches.forEach((branch, i) => {
			const opening = branch.replace(/\.$/, "");
			expect(ruleBranches[i]?.slice(0, opening.length)).toBe(opening);
		});
	});

	it("refuses a background job's `needs input:` ending that carries no round, naming the map the round is posted on", () => {
		expect(
			reasonFor(ROUND_POSTED, {
				job: true,
				message: PARKING_ENDING.replace(ROUND, "Blocked on the parser."),
			}),
		).toContain(`#${MAP}`);
	});

	it("refuses where the map's date gate has passed, naming the map", () => {
		expect(
			reasonFor({
				...EXHAUSTED,
				[AT]: buildMapIssue({
					body: "**Gated until:** 2020-01-01 — the vendor ships v2.\n",
				}),
			}),
		).toContain(`#${MAP}`);
	});
});

describe("a stop it allows", () => {
	it("allows where an open sub-issue lives in another repo", () => {
		expect(
			reasonFor({
				[AT]: buildMapIssue(),
				[`${AT}/sub_issues`]: subIssuesAnswer([
					buildChild("closed"),
					buildChild("open", "acme/elsewhere"),
				]),
			}),
		).toBe("");
	});

	it.each([
		["parked", buildMapIssue({ labels: [...MAP_LABELS, "parked"] })],
		[
			"gated",
			buildMapIssue({
				body: "**Gated on:** the vendor ships v2 — abandon if: the vendor folds.\n\nBody.\n",
			}),
		],
		[
			"gated until a date still ahead",
			buildMapIssue({
				body: "**Gated until:** 2099-01-01 — the vendor ships v2.\n",
			}),
		],
		["closed", buildMapIssue({ state: "closed" })],
		[
			"relabelled off takes:wayfinder",
			buildMapIssue({ labels: ["wayfinder:map", "takes:to-spec"] }),
		],
		["not a map", buildMapIssue({ labels: ["takes:wayfinder"] })],
	])("allows where the map is %s", (_, issue) => {
		expect(
			reasonFor({ [AT]: issue, [`${AT}/sub_issues`]: subIssuesAnswer([]) }),
		).toBe("");
	});

	it("allows, never refuses, where a label row is malformed — a dropped `parked` label must not read as unparked", () => {
		const malformed = buildPrintedAnswer(
			JSON.stringify({
				number: MAP,
				state: "open",
				labels: [...MAP_LABELS.map((name) => ({ name })), "parked"],
				body: "",
			}),
		);
		expect(
			reasonFor({ [AT]: malformed, [`${AT}/sub_issues`]: subIssuesAnswer([]) }),
		).toBe("");
	});

	it("allows a background job's `needs input:` round posted on the map — the parking turn", () => {
		expect(
			reasonFor(ROUND_POSTED, { job: true, message: PARKING_ENDING }),
		).toBe("");
	});

	it("allows where the turn's message cannot be read", () => {
		expect(reasonFor(EXHAUSTED, { message: null })).toBe("");
	});

	it("allows a session holding no claim", () => {
		expect(
			reasonFor(
				{ [AT]: buildMapIssue(), [`${AT}/sub_issues`]: subIssuesAnswer([]) },
				{ claim: false },
			),
		).toBe("");
	});

	it.each([
		["the issue", { [`${AT}/sub_issues`]: subIssuesAnswer([]) }],
		[
			"its sub-issues",
			{ [AT]: buildMapIssue(), [`${AT}/sub_issues`]: subIssuesAnswer("fail") },
		],
	])("fails open where %s cannot be read", (_, routes) => {
		expect(reasonFor(routes)).toBe("");
	});
});
