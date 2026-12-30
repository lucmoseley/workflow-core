// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withHostConfig } from "./lib/config-testkit.ts";
import {
	buildPage,
	buildRefusedAnswer,
	type RouteAnswer,
	stubGhRoutes,
} from "./lib/gh-stub.ts";
import { keptSpawn } from "./lib/kept-spawn.js";

const SCRIPT = path.resolve(__dirname, "named-gates.mts");
const API = "repos/lucmoseley/health-and-fitness/issues";
const SINCE = "2026-12-03T00:00:00Z";
const NOW = "2026-12-10T08:00:00+08:00";
const WINDOW = {
	since: "2026-12-03T00:00:00.000Z",
	until: "2026-12-10T00:00:00.000Z",
};
const HOLDING =
	"**Gated until:** 2999-12-06 — only the republish to both fixed links is left";
const LAPSED = "**Gated until:** 2000-01-01 — long past";
const GATED_ON =
	"**Gated on:** the export lands — check: `gh pr list` — abandon if: the export is dropped";

let dir: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "named-gates-"));
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const buildRow = (
	number: number,
	body: string,
	extra: Record<string, unknown> = {},
) => ({
	number,
	title: `issue ${number}`,
	state: "open",
	body,
	html_url: `https://github.com/lucmoseley/health-and-fitness/issues/${number}`,
	parent_issue_url: null,
	closed_at: null,
	...extra,
});

const CHILD = buildRow(516, "Build the Health plan app.", {
	state: "closed",
	closed_at: "2026-12-03T09:00:00Z",
	parent_issue_url: `https://api.github.com/${API}/514`,
});

const PARENT = buildRow(
	514,
	"The pages' layout is #385's. Also lucmoseley/workflow-core#386, workflow-core#387, health-and-fitness#388 and #389, #390, #391, #514, #516.",
);

const OPEN = [
	buildRow(385, `Widen two reference pages.\n\n${HOLDING}\n`),
	buildRow(386, HOLDING),
	buildRow(387, HOLDING),
	buildRow(388, `x\n${GATED_ON}\n`),
	buildRow(389, "no gate here"),
	buildRow(390, LAPSED),
	buildRow(391, `\`\`\`\n${HOLDING}\n\`\`\``),
	buildRow(392, `${HOLDING} — named by nobody`),
	buildRow(514, HOLDING),
];

const routes = (over: Record<string, RouteAnswer> = {}) =>
	stubGhRoutes(dir, {
		[`${API}?state=all&since=*&per_page=100`]: buildPage("issuesPage", [
			CHILD,
			buildRow(600, "still open, only updated"),
		]),
		[`${API}?state=open&per_page=100`]: buildPage("issuesPage", OPEN),
		[`${API}/516`]: { kind: "issue", value: CHILD },
		[`${API}/514`]: { kind: "issue", value: PARENT },
		[`${API}/516/comments*`]: buildPage("commentsPage", []),
		...over,
	});

const run = (args: string[], stub = routes()) => {
	const r = keptSpawn("boundary").spawnSync(
		process.execPath,
		[SCRIPT, ...args],
		{
			encoding: "utf8",
			env: {
				...process.env,
				...stub.env,
				CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR,
				WFC_NOW: NOW,
			},
		},
	);
	return {
		status: r.status,
		stderr: r.stderr,
		json: r.status === 0 ? JSON.parse(r.stdout) : null,
	};
};

describe("named-gates.mts on a tracker", () => {
	withHostConfig({ tracker: "lucmoseley/health-and-fitness" });

	it("lists the date-gated sibling a closing child's parent names (health-and-fitness#516 → #385), and only holding gates on this tracker", () => {
		const r = run(["--since", SINCE]);
		expect(r.status).toBe(0);
		expect(r.json).toEqual({
			...WINDOW,
			unread: [],
			closes: [
				{
					closing: 516,
					closedAt: "2026-12-03T09:00:00Z",
					gated: [
						{
							number: 385,
							title: "issue 385",
							gateLine: HOLDING,
							parent: 514,
							dateByParentOnly: true,
						},
						{
							number: 388,
							title: "issue 388",
							gateLine: GATED_ON,
							parent: 514,
							dateByParentOnly: false,
						},
					],
				},
			],
		});
	});

	it("reads no names from a wayfinder:map parent's body, whose list names most of its children, where a spec parent's names count as in the health-and-fitness#516 → #385 case (#7473)", () => {
		const r = run(
			["--since", SINCE],
			routes({
				[`${API}/514`]: {
					kind: "issue",
					value: { ...PARENT, labels: [{ name: "wayfinder:map" }] },
				},
				[`${API}/516/comments*`]: buildPage("commentsPage", [
					{
						id: 1,
						body: "Evidence sits in #388.",
						user: { login: "x" },
						created_at: "2026-12-03T08:00:00Z",
					},
				]),
			}),
		);
		expect(r.status).toBe(0);
		expect(r.json.closes).toEqual([
			{
				closing: 516,
				closedAt: "2026-12-03T09:00:00Z",
				gated: [
					{
						number: 388,
						title: "issue 388",
						gateLine: GATED_ON,
						parent: 514,
						dateByParentOnly: false,
					},
				],
			},
		]);
	});

	it("marks a date gate the closing issue cites itself as not named by the parent's body alone (#8696)", () => {
		const r = run(
			["--since", SINCE],
			routes({
				[`${API}/516/comments*`]: buildPage("commentsPage", [
					{
						id: 1,
						body: "Leaves #385 to do.",
						user: { login: "x" },
						created_at: "2026-12-03T08:00:00Z",
					},
				]),
			}),
		);
		expect(r.status).toBe(0);
		expect(r.json.closes[0].gated[0]).toMatchObject({
			number: 385,
			dateByParentOnly: false,
		});
	});

	it("reports a close it cannot read and exits 0", () => {
		const r = run(
			["--since", SINCE],
			routes({ [`${API}/516`]: buildRefusedAnswer("HTTP 502: Bad Gateway") }),
		);
		expect(r.status).toBe(0);
		expect(r.json.closes).toEqual([]);
		expect(r.json.unread).toEqual([
			{ closing: 516, why: expect.stringContaining("502") },
		]);
	});

	it("exits 1 where the closes cannot be listed", () => {
		const r = run(
			["--since", SINCE],
			routes({
				[`${API}?state=all&since=*&per_page=100`]: buildRefusedAnswer(
					"HTTP 502: Bad Gateway",
				),
			}),
		);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("named-gates: ");
	});

	it("exits 2 on a --since that is no time", () => {
		const r = run(["--since", "yesterday"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"--since takes an RFC 3339 time with its offset",
		);
	});

	it("exits 2 on a zoneless --since rather than reading it as local", () => {
		const r = run(["--since", "2026-12-03T00:00:00"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"--since takes an RFC 3339 time with its offset",
		);
	});
});

describe("named-gates.mts where the checkout names no tracker", () => {
	withHostConfig({ contract: 1 });

	it("prints no closes and exits 0", () => {
		const r = run(["--since", SINCE]);
		expect(r.status).toBe(0);
		expect(r.json).toEqual({ ...WINDOW, closes: [], unread: [] });
	});
});
