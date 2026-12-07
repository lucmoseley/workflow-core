// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	areaOf,
	brakesOf,
	heldBehind,
	MIN_FILED,
	ranksAsBug,
	replay,
	routeFinding,
	tripVerdict,
	WINDOW_DAYS,
} from "./family-brake.js";

const NOW = Date.parse("2026-12-07T03:00:00Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const FOUND = "origin:found-in-passing";
const REACHED = "Repro.\n\n**Reached by:** `git -C ../x status`\n";

const buildFinding = (
	number: number,
	title: string,
	createdH: number,
	{ closedH = null as number | null, labels = [FOUND] } = {},
) => ({
	number,
	title,
	labels,
	createdAt: hoursAgo(createdH),
	closedAt: closedH === null ? null : hoursAgo(closedH),
});

describe("areaOf", () => {
	it("keys a title on its leading code identifier, siblings together", () => {
		expect(
			[
				"shell-parse: a heredoc hides a substitution",
				"shell-parse reads a sibling assignment",
				"shell-parse.js loses the cwd",
				"guard-branch-publish passes gh behind an empty head",
				"branch-publish passes a git push run through eval",
				"trackExport holds no && export",
			].map(areaOf),
		).toEqual([
			"shell-parse",
			"shell-parse",
			"shell-parse",
			"branch-publish",
			"branch-publish",
			"trackexport",
		]);
	});

	it("names no area for a title opening on an ordinary word", () => {
		expect(
			[
				"Keep a redirect stuck",
				"A new ticket",
				"Suite-detach the run",
				"cut",
			].map(areaOf),
		).toEqual([null, null, null, null]);
	});
});

describe("ranksAsBug", () => {
	it("ranks a found-in-passing or code-review bug only with a Reached by line", () => {
		const cases = [
			{ labels: ["bug", FOUND], body: "a corner" },
			{ labels: ["bug", "origin:code-review"], body: "" },
			{ labels: ["bug", FOUND], body: REACHED },
			{ labels: ["bug", "origin:triage"], body: "" },
			{ labels: ["bug"], body: "" },
			{ labels: [FOUND], body: REACHED },
		];
		expect(cases.map(ranksAsBug)).toEqual([
			false,
			false,
			true,
			true,
			true,
			false,
		]);
	});
});

describe("the brake an open finding is held behind", () => {
	const brakes = brakesOf([
		{
			number: 90,
			state: "OPEN",
			labels: ["family-brake"],
			body: "**Area:** `shell-parse`\n\n## Question",
		},
		{
			number: 91,
			state: "CLOSED",
			labels: ["family-brake"],
			body: "**Area:** `hook-escape`",
		},
		{ number: 92, state: "OPEN", labels: [], body: "**Area:** `cpu-load`" },
	]);

	it("reads only open, labelled brakes by their Area line", () => {
		expect([...brakes]).toEqual([["shell-parse", 90]]);
	});

	it("holds an unreached finding in the area, and nothing else", () => {
		const held = (title: string, labels: string[], body = "") =>
			heldBehind({ title, labels, body }, brakes);
		expect([
			held("shell-parse: a corner", [FOUND, "bug"]),
			held("shell-parse: a live one", [FOUND, "bug"], REACHED),
			held("shell-parse: a spec child", ["origin:to-tickets-child"]),
			held("hook-escape: a corner", [FOUND]),
			held("shell-parse: the brake", ["family-brake", FOUND]),
		]).toEqual([90, null, null, null, null]);
	});
});

describe("tripVerdict", () => {
	const burst = (n: number, closed: number) => [
		...Array.from({ length: n }, (_, i) =>
			buildFinding(i + 1, `shell-parse: corner ${i}`, 10, {
				closedH: i < closed ? 2 : null,
			}),
		),
	];

	it(`trips once ${MIN_FILED} filed in ${WINDOW_DAYS} days outnumber those closed`, () => {
		expect(tripVerdict("shell-parse", burst(MIN_FILED - 1, 0), NOW).trips).toBe(
			false,
		);
		expect(
			tripVerdict("shell-parse", burst(MIN_FILED - 1, 0), NOW, {
				pending: true,
			}),
		).toMatchObject({ filed: MIN_FILED, closed: 0, trips: true });
		expect(
			tripVerdict("shell-parse", burst(MIN_FILED, MIN_FILED), NOW).trips,
		).toBe(false);
	});

	it("counts only the area's findings inside the window", () => {
		const issues = [
			...burst(MIN_FILED, 0),
			buildFinding(50, "shell-parse: old", WINDOW_DAYS * 24 + 1),
			buildFinding(51, "hook-escape: other area", 1),
			buildFinding(52, "shell-parse: spec child", 1, {
				labels: ["origin:to-spec"],
			}),
		];
		expect(tripVerdict("shell-parse", issues, NOW)).toMatchObject({
			filed: MIN_FILED,
			closed: 0,
		});
	});
});

describe("replay", () => {
	it("diverts each later unreached finding in a tripped area, never an ordinary one", () => {
		const issues = [
			...Array.from({ length: 12 }, (_, i) =>
				buildFinding(i + 1, `shell-parse: corner ${i}`, 40 - i),
			),
			{ ...buildFinding(30, "shell-parse: live", 20), body: REACHED },
			...Array.from({ length: 6 }, (_, i) =>
				buildFinding(40 + i, `cpu-load: corner ${i}`, 30 - i),
			),
		];
		const tripped = replay(issues, { from: NOW - 3 * 86_400_000, to: NOW });
		expect([...tripped.keys()]).toEqual(["shell-parse"]);
		expect(tripped.get("shell-parse")).toMatchObject({
			number: MIN_FILED,
			diverted: [8, 9, 10, 11, 12],
		});
	});
});

describe("routeFinding", () => {
	const fakeGh = (brakeRows: object[], windowRows: object[]) => {
		const calls: { args: string[]; input?: string }[] = [];
		const gh = (args: string[], opts: { input?: unknown } = {}) => {
			calls.push({ args, input: opts.input as string | undefined });
			if (args[1] === "list" && args.includes("family-brake"))
				return JSON.stringify(brakeRows);
			if (args[1] === "list")
				return JSON.stringify(args.includes(FOUND) ? windowRows : []);
			if (args[1] === "create")
				return "https://github.com/acme/widgets/issues/700\n";
			return "";
		};
		return { gh, calls };
	};
	const base = {
		repo: "acme/widgets",
		title: "shell-parse: a new corner",
		labels: [FOUND, "bug"],
		body: "The corner.",
		now: NOW,
	};
	const window = Array.from({ length: MIN_FILED }, (_, i) => ({
		number: i + 1,
		title: `shell-parse: corner ${i}`,
		labels: [{ name: FOUND }],
		createdAt: hoursAgo(5),
		closedAt: null,
	}));

	it("posts a finding on its area's open brake and files nothing", () => {
		const { gh, calls } = fakeGh(
			[
				{
					number: 90,
					labels: [{ name: "family-brake" }],
					body: "**Area:** `shell-parse`",
				},
			],
			[],
		);
		expect(routeFinding(base, gh)).toEqual({ routed: 90, opened: null });
		expect(calls.map((c) => c.args.slice(0, 3).join(" "))).toEqual([
			"issue list --repo",
			"issue comment 90",
		]);
		expect(calls[1].input).toContain("**Finding:** shell-parse: a new corner");
	});

	it("opens an urgent brake where the area has just tripped", () => {
		const { gh, calls } = fakeGh([], window);
		const routed = routeFinding(base, gh);
		expect(routed).toMatchObject({
			routed: 700,
			opened: { area: "shell-parse", filed: MIN_FILED + 1, closed: 0 },
		});
		const create = calls.find((c) => c.args[1] === "create");
		expect(create?.args).toEqual(
			expect.arrayContaining(["family-brake", "urgent", "takes:wayfinder"]),
		);
		expect(create?.input).toMatch(/^\*\*Area:\*\* `shell-parse`/);
		expect(calls.at(-1)?.args.slice(0, 3)).toEqual(["issue", "comment", "700"]);
	});

	it("files where the area has not tripped, a Reached by line is given, or no area is named", () => {
		const quiet = fakeGh([], window.slice(0, 2));
		expect(routeFinding(base, quiet.gh)).toBeNull();
		expect(quiet.calls.some((c) => c.args[1] === "create")).toBe(false);
		const none = fakeGh([], window);
		expect(routeFinding({ ...base, body: REACHED }, none.gh)).toBeNull();
		expect(
			routeFinding({ ...base, title: "Keep a corner" }, none.gh),
		).toBeNull();
		expect(
			routeFinding({ ...base, labels: ["origin:triage"] }, none.gh),
		).toBeNull();
		expect(none.calls).toEqual([]);
	});

	it("hands back a warning where the tracker cannot be read", () => {
		const gh = () => {
			throw Object.assign(new Error("gh failed"), {
				stderr: "HTTP 502: Bad Gateway\n",
			});
		};
		expect(routeFinding(base, gh)).toHaveProperty("warning");
	});
});
