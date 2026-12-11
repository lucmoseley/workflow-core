// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	areaOf,
	brakeCloseRefusal,
	brakeForTitle,
	brakesOf,
	heldBehind,
	isRankedBug,
	isReachAdded,
	reachRefusal,
	readFilings,
	replay as replayFilings,
	routeFinding,
} from "./family-brake.mts";
import { trackAreaFiles } from "./family-brake-testkit.ts";
import { fileIssueGh, NEW } from "./file-issue-gh-fake.ts";

const NOW = Date.parse("2026-12-07T03:00:00Z");
const DAY = 86_400_000;
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const FOUND = "origin:found-in-passing";
const SESSION = "0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0";
const REACHED = `Repro.\n\n**Reached by:** \`git -C ../x status\` in session ${SESSION}\n`;
const MIN_FILED = 8;

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "family-brake-"));
	trackAreaFiles(dir);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const put = (name: string, rows: unknown) =>
	fs.writeFileSync(path.join(dir, name), JSON.stringify(rows));
const readOr = (name: string) =>
	fs.existsSync(path.join(dir, name))
		? fs.readFileSync(path.join(dir, name), "utf8")
		: "";
const ghCalls = () => readOr("gh-calls").split("\n").filter(Boolean);

const buildFinding = (
	number: number,
	title: string,
	createdH: number,
	{
		closedH = null as number | null,
		labels = [FOUND],
		body = "",
	}: { closedH?: number | null; labels?: string[]; body?: string } = {},
) => ({
	number,
	title,
	labels: labels.map((name) => ({ name })),
	body,
	state: closedH === null ? "OPEN" : "CLOSED",
	createdAt: hoursAgo(createdH),
	closedAt: closedH === null ? null : hoursAgo(closedH),
});

const buildBrake = (
	number: number,
	area: string,
	closedH: number | null = null,
) => ({
	number,
	title: `Brake the ${area} findings family`,
	labels: [{ name: "family-brake" }],
	body: `**Area:** \`${area}\`\n\n## Question`,
	state: closedH === null ? "OPEN" : "CLOSED",
	createdAt: hoursAgo(200),
	closedAt: closedH === null ? null : hoursAgo(closedH),
});

const corners = (n: number, createdH = 5) =>
	Array.from({ length: n }, (_, i) =>
		buildFinding(i + 1, `shell-parse: corner ${i}`, createdH),
	);

describe("the area a title names", () => {
	it("is the first word naming a camelCase symbol or a tracked file, wherever it stands", () => {
		expect(
			[
				"walkGit drops a cwd",
				"Keep shell-parse.js from losing a cwd",
				"Re-measure the brake, then fix hook-escape",
				"Re-measure the multi-line corner",
				"GitHub rejects a label",
				"e.g. a corner",
			].map(areaOf),
		).toEqual(["walk-git", "shell-parse", "hook-escape", null, null, null]);
	});

	const brakes = new Map([
		["shell-parse", 90],
		["branch-publish", 91],
	]);

	it("matches every identifier in the title against the open brakes, whatever its dress", () => {
		expect(
			[
				"shell-parse: a heredoc hides a substitution",
				"Shell-parse misreads x",
				"`shell-parse` misreads x",
				"Guard shell-parse misreads",
				"shell-parse.js’s reader drops a cwd",
				"shell-parse.test: gap",
				"shellParse: x",
				"Keep scripts/lib/shell-parse.js from losing a cwd",
				"guard-branch-publish passes gh behind an empty head",
				"Keep a redirect stuck",
				"hook-escape: a corner",
				"Re-feed shell-parse a heredoc",
			].map((t) => brakeForTitle(t, brakes)),
		).toEqual([90, 90, 90, 90, 90, 90, 90, 90, 91, null, null, 90]);
	});

	it("keys the trip count on the title's first code word, siblings together, and no untracked hyphenated word", () => {
		const titled = (titles: string[]) =>
			titles.map((t, i) => buildFinding(i + 1, t, 40 - i));
		const tripped = replay(
			titled([
				...Array.from({ length: 2 }, () => "shell-parse: a corner"),
				"`shell-parse` reads a sibling",
				"shell-parse.js loses the cwd",
				"shell-parse.js’s reader",
				"shell-parse.test: gap",
				"shellParse: x",
				"guard-shell-parse misses a redirect",
				...Array.from({ length: 8 }, () => "Suite-detach the run"),
				...Array.from({ length: 8 }, () => "Re-measure the multi-line read"),
				...Array.from({ length: 8 }, () => "cut a corner"),
			]),
		);
		expect([...tripped.keys()]).toEqual(["shell-parse"]);
	});
});

const replay = (issues: object[]) =>
	replayFilings(
		readFilings(() => JSON.stringify(issues), "", [], ""),
		{
			from: NOW - 3 * DAY,
			to: NOW,
		},
	);

describe("isRankedBug", () => {
	it("ranks a found-in-passing or code-review bug only with a well-formed Reached by line", () => {
		const cases = [
			{ labels: ["bug", FOUND], body: "a corner" },
			{ labels: ["bug", "origin:code-review"], body: "" },
			{ labels: ["bug", FOUND], body: REACHED },
			{ labels: ["bug", FOUND], body: "**Reached by:** n/a" },
			{ labels: ["bug", FOUND], body: "**Reached by:** <command>" },
			{
				labels: ["bug", FOUND],
				body: `**Reached by:** \`<command>\` in session ${SESSION}`,
			},
			{ labels: ["bug", FOUND], body: "**Reached by:** `git status`" },
			{ labels: ["bug", "origin:triage"], body: "" },
			{ labels: ["bug"], body: "" },
			{ labels: [FOUND], body: REACHED },
		];
		expect(cases.map(isRankedBug)).toEqual([
			false,
			false,
			true,
			false,
			false,
			false,
			false,
			true,
			true,
			false,
		]);
	});
});

describe("the brake an open issue is held behind", () => {
	const brakes = brakesOf([
		{
			number: 95,
			state: "OPEN",
			labels: ["family-brake"],
			body: "**Area:** `shell-parse`",
		},
		{
			number: 90,
			state: "OPEN",
			labels: ["family-brake"],
			body: "**Area:** `shell-parse`",
		},
		{
			number: 91,
			state: "CLOSED",
			labels: ["family-brake"],
			body: "**Area:** `hook-escape`",
		},
		{ number: 92, state: "OPEN", labels: [], body: "**Area:** `cpu-load`" },
	]);

	it("reads only open, labelled brakes by their Area line, the oldest of two", () => {
		expect([...brakes]).toEqual([["shell-parse", 90]]);
	});

	it("holds every unreached filing in the area but a script's, the founder's or the brake's own child", () => {
		const held = (
			title: string,
			labels: string[],
			{ body = "", parent = null as number | null } = {},
		) => heldBehind({ title, labels, body, parent }, brakes);
		expect([
			held("shell-parse: a corner", [FOUND, "bug"]),
			held("Shell-parse misreads", ["origin:follow-up"]),
			held("shell-parse: a live one", [FOUND, "bug"], { body: REACHED }),
			held("shell-parse: lander drop", ["origin:lander-script"]),
			held("shell-parse: asked", ["origin:founder"]),
			held("shell-parse: redesign slice", ["origin:to-tickets-child"], {
				parent: 90,
			}),
			held("hook-escape: a corner", [FOUND]),
			held("shell-parse: the brake", ["family-brake"]),
		]).toEqual([90, 90, null, null, null, null, null, null]);
	});
});

describe("routeFinding", () => {
	const gh = () => fileIssueGh(dir);
	const base = {
		repo: "acme/widgets",
		title: "shell-parse: a new corner",
		labels: [FOUND, "bug"],
		body: "The corner.",
		parent: null,
		now: NOW,
	};

	it("posts any filing naming an open brake's area on it, whatever its origin, and files nothing", () => {
		put("brakes", [buildBrake(90, "shell-parse")]);
		expect(
			routeFinding(
				{
					...base,
					title: "Keep `shell-parse` from x",
					labels: ["origin:follow-up"],
				},
				gh(),
			),
		).toEqual({ kind: "routed", brake: 90, opened: null });
		expect(readOr("comments")).toContain(
			"**Finding:** Keep `shell-parse` from x",
		);
		expect(ghCalls().some((c) => c.startsWith("issue create"))).toBe(false);
	});

	it("opens an urgent brake where the area has just tripped", () => {
		put("window", corners(MIN_FILED - 1));
		expect(routeFinding(base, gh())).toMatchObject({
			kind: "routed",
			brake: NEW,
			opened: { area: "shell-parse", filed: MIN_FILED, closed: 0 },
		});
		const create = ghCalls().find((c) => c.startsWith("issue create")) ?? "";
		expect(create).toMatch(/family-brake.*urgent.*takes:wayfinder/);
		const body = readOr("body-seen");
		expect(body).toMatch(/^\*\*Area:\*\* `shell-parse`/);
		expect(body).toContain("`filed #<n>`");
		expect(body).toContain(
			"Rule: `docs/agents/issue-tracker.md` §Family brake.",
		);
		expect(readOr("comments")).toContain(`${NEW}\n**Finding:**`);
	});

	it("closes its own brake as a duplicate where another filer opened one first", () => {
		put("window", corners(MIN_FILED - 1));
		put("brakes-after-create", [
			buildBrake(90, "shell-parse"),
			buildBrake(NEW, "shell-parse"),
		]);
		expect(routeFinding(base, gh())).toEqual({
			kind: "routed",
			brake: 90,
			opened: null,
		});
		expect(ghCalls()).toContainEqual(
			expect.stringMatching(
				new RegExp(`^issue close ${NEW} .*Duplicate of #90`),
			),
		);
	});

	it("starts the window at the area's last brake close, so a ruled brake does not re-trip", () => {
		put("brakes", [buildBrake(80, "shell-parse", 24)]);
		put("window", corners(MIN_FILED, 30));
		expect(routeFinding(base, gh())).toEqual({ kind: "file" });
		put("window", corners(MIN_FILED - 1, 5));
		expect(routeFinding(base, gh())).toMatchObject({
			kind: "routed",
			brake: NEW,
		});
	});

	it("files once the area's brake has closed and its window is quiet", () => {
		put("brakes", [buildBrake(80, "shell-parse", 2)]);
		put("window", corners(2));
		expect(routeFinding(base, gh())).toEqual({ kind: "file" });
		expect(readOr("comments")).toBe("");
	});

	it("files a reached, a script's, the brake's own child, or an unnamed filing, reading the brakes only where needed", () => {
		put("brakes", [buildBrake(90, "shell-parse")]);
		expect(routeFinding({ ...base, body: REACHED }, gh())).toEqual({
			kind: "file",
		});
		expect(
			routeFinding({ ...base, labels: ["origin:lander-script"] }, gh()),
		).toEqual({ kind: "file" });
		expect(routeFinding({ ...base, title: "Keep a corner" }, gh())).toEqual({
			kind: "file",
		});
		expect(ghCalls()).toEqual([]);
		expect(routeFinding({ ...base, parent: 90 }, gh())).toEqual({
			kind: "file",
		});
	});

	it("hands back a warning where the brakes cannot be read", () => {
		fs.writeFileSync(path.join(dir, "brakes-fail"), "");
		expect(routeFinding(base, gh())).toMatchObject({
			kind: "unread",
			warning: expect.stringContaining("502"),
		});
	});

	it("hands back a warning, reading no brake, where the tracked files cannot be read", () => {
		fs.writeFileSync(path.join(dir, ".git", "index"), "not an index");
		expect(routeFinding(base, gh())).toMatchObject({
			kind: "unread",
			warning: expect.stringContaining("cannot read the files"),
		});
		expect(ghCalls()).toEqual([]);
	});
});

describe("reachRefusal", () => {
	const finding = { title: "shell-parse: a corner", body: REACHED };
	const typed =
		(commands: string[], edited: string[] = []) =>
		() => ({
			commands,
			edited,
		});

	it("passes a finding with no Reached by line, or one its session's transcript bears out", () => {
		expect(reachRefusal({ ...finding, body: "x" }, () => null)).toBeNull();
		expect(
			reachRefusal(
				finding,
				typed(["cd y && git -C ../x status"], ["/r/README.md"]),
			),
		).toBeNull();
	});

	it("refuses a placeholder, a line with no backticked command or no session", () => {
		for (const body of [
			"**Reached by:** n/a",
			"**Reached by:** <command>",
			`**Reached by:** \`<command>\` in session ${SESSION}`,
			"**Reached by:** `git status`",
		])
			expect(reachRefusal({ ...finding, body }, typed([]))).toContain(
				"not in its form",
			);
	});

	it("reads an upper-case session id as the lower-case id its transcript is keyed by (#7398)", () => {
		const asked: string[] = [];
		const body = REACHED.replace(SESSION, SESSION.toUpperCase());
		expect(
			reachRefusal({ ...finding, body }, (session) => {
				asked.push(session);
				return { commands: ["git -C ../x status"], edited: [] };
			}),
		).toBeNull();
		expect(asked).toEqual([SESSION]);
	});

	it("refuses a session with no transcript, one that never typed the command, or one editing the area", () => {
		expect(reachRefusal(finding, () => null)).toContain("no transcript");
		expect(reachRefusal(finding, typed(["git status"]))).toContain(
			"typed no Bash command",
		);
		expect(
			reachRefusal(
				finding,
				typed(["git -C ../x status"], ["/r/scripts/lib/shell-parse.js"]),
			),
		).toContain("edited /r/scripts/lib/shell-parse.js");
		expect(
			reachRefusal(
				{ ...finding, title: "Keep .claude/settings.json whole" },
				typed(["git -C ../x status"], ["/r/.claude/settings.json"]),
			),
		).toContain("edited /r/.claude/settings.json");
	});
});

describe("isReachAdded (#7262)", () => {
	it("is true only where the edit writes a first Reached by line the body did not hold", () => {
		expect(isReachAdded("Repro.\n", REACHED)).toBe(true);
		expect(isReachAdded("Repro.\n", "Repro.\n\nMore.\n")).toBe(false);
		expect(isReachAdded(REACHED, `${REACHED}\nMore.\n`)).toBe(false);
		expect(
			isReachAdded(REACHED, REACHED.replace("../x status", "../y status")),
		).toBe(true);
	});
});

describe("brakeCloseRefusal", () => {
	const comments = [
		{ body: "**Finding:** shell-parse: corner a\n\nbody" },
		{ body: "a ruling comment" },
		{ body: "**Finding:** shell-parse: corner b\n\nbody" },
	];

	it("refuses a close that disposes of a posted finding on no line", () => {
		const out = brakeCloseRefusal(
			90,
			comments,
			"- shell-parse: corner a — filed #700\n- shell-parse: corner b, seen",
		);
		expect(out).toContain("one posted finding");
		expect(out).toContain("  - shell-parse: corner b");
		expect(out).not.toContain("corner a\n");
	});

	it("passes once each finding is filed, folded or declined", () => {
		expect(
			brakeCloseRefusal(
				90,
				comments,
				"- shell-parse: corner a — folded\n- shell-parse: corner b — declined",
			),
		).toBe("");
	});
});
