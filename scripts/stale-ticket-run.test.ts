// @vitest-environment node
// #5872
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildAgentsBranch } from "./lib/agents-stop-fake.ts";
import { writeClaudeStub } from "./lib/claude-stub.ts";
import {
	buildPrintedAnswer,
	buildRefusedAnswer,
	type RouteAnswer,
	stubGhRoutes,
} from "./lib/gh-stub.ts";
import { mkScratchDir } from "./lib/git-fixture.ts";
import { fakeIssueBody } from "./lib/issue-body-testkit.ts";
import { runInProcessAsync } from "./lib/run-in-process.js";

const SCRIPT = path.join(__dirname, "stale-ticket-run.js");
const DAY_MS = 86_400_000;
const NOW = "2026-11-28T06:00:00.000Z";
const ago = (days: number) =>
	new Date(Date.parse(NOW) - days * DAY_MS).toISOString();
const GATED =
	"**Gated on:** #8 closes — check: `true` — abandon if: never\n**Gate basis:** basis\n";

let dir: string;
const at = (...p: string[]) => path.join(dir, ...p);

const checkout = (name: string, tracker: string) => {
	const root = at("home", name);
	fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
	execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
	fs.writeFileSync(
		path.join(root, ".claude", "workflow-core.json"),
		JSON.stringify({ tracker }),
	);
	return root;
};

const buildRaw = (
	number: number,
	title: string,
	body: string,
	labels: string[],
) => ({
	number,
	title,
	state: "open",
	labels: labels.map((name) => ({ name })),
	body,
	created_at: ago(30),
	updated_at: ago(1),
	assignees: [],
});
const ISSUES = [
	buildRaw(2, "A gated ticket", GATED, ["takes:implement"]),
	buildRaw(
		4,
		"A ticket on a broken gate",
		"**Gated on:** the sky turns green — check: `true` — abandon if: never\n**Gate basis:** basis\n",
		["takes:implement"],
	),
	buildRaw(6, "A ticket with no takes label", "", []),
];

const ENVELOPES: Record<string, unknown> = {
	"pick-next.js": {
		frontier: [],
		resumeOnly: [],
		resumeOnlyGraph: { candidates: [], inFlight: [] },
		pulledIn: [],
		pulledInUnread: [],
		conflictGraph: { candidates: [], inFlight: [] },
	},
	"check-gates.js": {
		rows: [{ number: 4, state: "NO-OUTPUT", reading: "", closed: false }],
	},
	"check-issue-labels.js": {
		findings: [
			{
				severity: "FAIL",
				tag: "NO-TAKES",
				message: "no takes: label",
				number: 6,
			},
		],
	},
	"check-open-maps.js": { findings: [] },
	"check-issue-orphans.js": { findings: [] },
	"retire-stale-containers.js": { stale: [] },
	"check-stale-claims.js": { stale: [] },
};

function seedChildren(over: Record<string, unknown>) {
	const children = at("children");
	fs.mkdirSync(children);
	for (const [name, envelope] of Object.entries({ ...ENVELOPES, ...over }))
		fs.writeFileSync(
			path.join(children, name),
			`process.stdout.write(${JSON.stringify(JSON.stringify(envelope))});\n`,
		);
	return children;
}

const BODY_READ = "issue view 2 --repo o/a --json body";

function stubGh(extra: Record<string, RouteAnswer>) {
	const base: Record<string, RouteAnswer> = {
		"repos/o/a": buildPrintedAnswer(JSON.stringify({ full_name: "o/a" })),
		"repos/o/core": buildPrintedAnswer(JSON.stringify({ full_name: "o/core" })),
		"repos/o/a/issues?state=open&per_page=100": buildPrintedAnswer(
			JSON.stringify([ISSUES]),
		),
		"repos/o/a/issues/8": buildPrintedAnswer("closed\n"),
		[`${BODY_READ} --jq .body`]: buildPrintedAnswer(GATED),
		[BODY_READ]: buildPrintedAnswer(JSON.stringify({ body: GATED })),
	};
	const fallbacks: Record<string, RouteAnswer> = {
		"issue create *": buildPrintedAnswer(
			"https://github.com/o/core/issues/77\n",
		),
		"issue comment *": buildPrintedAnswer(),
		"label create *": buildPrintedAnswer(),
		"issue list *": buildPrintedAnswer("[]\n"),
		"repos/*": buildPrintedAnswer("[]\n"),
	};
	return stubGhRoutes(
		dir,
		{
			...base,
			...extra,
			...Object.fromEntries(
				Object.entries(fallbacks).filter(([key]) => !(key in extra)),
			),
		},
		{
			log: at("gh.log"),
			checkoutRepos: {
				[at("home", "a")]: "o/a",
				[at("home", "core")]: "o/core",
			},
		},
	).gh;
}

async function run(
	args: string[],
	{
		real = false,
		routes = {},
		envelopes = {},
		history = at("refill", ".gate-history.jsonl"),
	}: {
		real?: boolean;
		routes?: Record<string, RouteAnswer>;
		envelopes?: Record<string, unknown>;
		history?: string;
	} = {},
) {
	const issueBody = fakeIssueBody(dir, GATED);
	const core = at("home", "core");
	const oracle = writeClaudeStub(at("claude"), [buildAgentsBranch([])]);
	const r = await runInProcessAsync(SCRIPT, args, {
		cwd: core,
		env: {
			...process.env,
			...(real ? {} : { WFC_STALE_RUN_CHILDREN: seedChildren(envelopes) }),
			WFC_GATE_HISTORY: history,
			WFC_NOW: NOW,
			HOME: at("home"),
			CLAUDE_PROJECT_DIR: core,
			WFC_REPO_ROOT: core,
			WFC_REFILL_DIR: at("refill"),
			WFC_GH: stubGh(routes),
			WFC_ISSUE_BODY: issueBody.script,
			WFC_CLAUDE_BIN: oracle,
		},
	});
	const log = fs.existsSync(at("gh.log"))
		? fs.readFileSync(at("gh.log"), "utf8")
		: "";
	return { ...r, log, issueBody };
}

const record = () => at("refill", ".stale-run-record.jsonl");

beforeEach(() => {
	dir = mkScratchDir("stale-ticket-run-");
	checkout("core", "o/core");
	checkout("a", "o/a");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("stale-ticket-run", () => {
	it("prints a repo line per tracker and writes nothing on a dry run, its children run for real", async () => {
		const r = await run(["--dry-run"], { real: true });
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/^o\/a: \d+ takeable, oldest \d+ d, /m);
		expect(r.stdout).toMatch(/^o\/core: /m);
		expect(r.stdout).toContain("would: cleared: o/a#2 gated on o/a#8");
		expect(r.stdout).toMatch(/^C1 {2}o\/a#4 gate NO-OUTPUT/m);
		expect(r.stdout).not.toMatch(/o\/a#2 gate /);
		expect(r.stdout).toMatch(/^C5 {2}o\/a#6 NO-TAKES/m);
		expect(r.stdout).toContain("hub: refresh");
		expect(r.log).not.toMatch(/issue (comment|create|close|edit)/);
		expect(r.issueBody.calls()).toEqual([]);
		expect(fs.existsSync(record())).toBe(false);
	});

	it("strips a gate on a closed blocker, files the hub and appends one record row", async () => {
		const r = await run([]);
		expect(r.status).toBe(0);
		expect(r.issueBody.calls().join("\n")).toContain("replace 2");
		expect(r.log).toMatch(
			/issue comment 2 --repo o\/a --body Cleared by the daily stale-ticket run/,
		);
		expect(r.log).toContain("issue create");
		expect(r.log).toContain("Stale tickets: daily report");
		expect(r.log).toContain("--label origin:stale-run --label takes:triage");
		expect(r.log).toMatch(
			/label create origin:stale-run --repo o\/core --color EDEDED .* --force/,
		);
		const rows = fs.readFileSync(record(), "utf8").trim().split("\n");
		expect(rows).toHaveLength(1);
		const row = JSON.parse(rows[0]);
		expect(row.acts).toEqual([
			"cleared: o/a#2 gated on o/a#8, which has closed",
		]);
		expect(row.repoLines).toHaveLength(2);
		expect(row.listed.map((l: { key: string }) => l.key)).toEqual([
			"o/a#4:C1",
			"o/a#6:C5",
		]);
		expect(row.hub.number).toBe(77);
	});

	it("warns of a failed act, records only the acts that landed, and files the hub listing it as failed", async () => {
		const r = await run([], {
			routes: { [BODY_READ]: buildRefusedAnswer("gh refused") },
		});
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(
			"cleared: o/a#2 gated on o/a#8, which has closed — failed:",
		);
		const row = JSON.parse(fs.readFileSync(record(), "utf8").trim());
		expect(row.acts).toEqual([]);
		expect(row.hub.number).toBe(77);
		const hub = r.log.slice(r.log.indexOf("issue create"));
		expect(hub).toMatch(/## Restored this run\s+None\./);
		expect(hub).toMatch(
			/## Failed this run\s+The next run tries[^\n]*\s+- cleared: o\/a#2 gated on o\/a#8, which has closed — failed: /,
		);
		expect(hub).not.toContain("gh refused");
	});

	it("refreshes an open hub it would have closed when an act failed, every line disposed (#5931)", async () => {
		const disposed = ["o/a#4:C1", "o/a#6:C5"];
		fs.mkdirSync(at("refill"), { recursive: true });
		fs.writeFileSync(
			record(),
			`${JSON.stringify({
				date: NOW,
				repoLines: [],
				listed: [],
				owed: [],
				acts: [],
				filings: [],
				hub: { number: 40, keys: [] },
				disposed,
				gates: {},
			})}\n`,
		);
		const r = await run([], {
			routes: {
				[BODY_READ]: buildRefusedAnswer("gh refused"),
				"issue view 40 --repo o/core --json state": buildPrintedAnswer(
					JSON.stringify({ state: "OPEN" }),
				),
			},
		});
		expect(r.status).toBe(0);
		expect(r.stderr).not.toContain("hub state unread");
		expect(r.stdout).toContain("hub: refresh");
		expect(r.log).not.toMatch(/issue close 40/);
		expect(r.log).toMatch(/## Failed this run/);
		const rows = fs.readFileSync(record(), "utf8").trim().split("\n");
		const row = JSON.parse(rows.at(-1) ?? "{}");
		expect(row.disposed).toEqual(disposed);
		expect(row.hub.number).not.toBeNull();
		expect(row.hub.keys).toEqual(disposed);
	});

	describe("a cause ticket across runs (#5998)", () => {
		const causeTitle = "Stale-ticket cause: C5 NO-TAKES";
		const causeKeys = ["o/a#4:C5", "o/a#6:C5"];
		const twoNoTakes = {
			"check-issue-labels.js": {
				findings: [4, 6].map((number) => ({
					severity: "FAIL",
					tag: "NO-TAKES",
					message: "no takes: label",
					number,
				})),
			},
		};
		const newestRow = () =>
			JSON.parse(
				fs.readFileSync(record(), "utf8").trim().split("\n").at(-1) ?? "{}",
			);

		it("files a cause on two issues and records its ticket and keys", async () => {
			const r = await run([], { envelopes: twoNoTakes });
			expect(r.status).toBe(0);
			expect(r.log).toContain(causeTitle);
			expect(newestRow().causes).toEqual({
				"C5 NO-TAKES": { number: 77, keys: causeKeys },
			});
		});

		it("files nothing for the same keys once the ticket has closed", async () => {
			fs.mkdirSync(at("refill"), { recursive: true });
			fs.writeFileSync(
				record(),
				`${JSON.stringify({
					date: NOW,
					repoLines: [],
					listed: [],
					owed: [],
					acts: [],
					filings: [],
					hub: { number: null, keys: [] },
					disposed: [],
					causes: { "C5 NO-TAKES": { number: 50, keys: causeKeys } },
					gates: {},
				})}\n`,
			);
			const r = await run([], {
				envelopes: twoNoTakes,
				routes: {
					"issue view 50 --repo o/core --json state": buildPrintedAnswer(
						JSON.stringify({ state: "CLOSED" }),
					),
				},
			});
			expect(r.status).toBe(0);
			expect(r.log).not.toContain(causeTitle);
			const row = newestRow();
			expect(row.causes).toEqual({});
			expect(row.causesDisposed).toEqual({ "C5 NO-TAKES": causeKeys });
		});
	});

	describe("a count gate's reading history", () => {
		const Counted = {
			"check-gates.js": {
				rows: [
					{
						number: 4,
						state: "READING",
						reading: "3 of 50",
						command: "true",
						closed: false,
					},
				],
			},
		};

		it("lists a count gate unmoved in the history as one C1-or-C7 stall line (#6900)", async () => {
			const history = at("refill", ".gate-history.jsonl");
			fs.mkdirSync(path.dirname(history), { recursive: true });
			const since = Date.parse(ago(9));
			fs.writeFileSync(
				history,
				`${JSON.stringify({ repo: "o/a", issue: 4, command: "true", at: since, counts: [{ a: 3, b: 50, since }] })}\n`,
			);
			const r = await run(["--dry-run"], { envelopes: Counted, history });
			expect(r.status).toBe(0);
			expect(r.stdout).toMatch(
				/^C1 {2}o\/a#4 gate READING: 3 of 50; unmoved 9 d; C1 wrong measure or C7 data not accruing, the session decides/m,
			);
			expect(r.stdout).not.toMatch(/^C7 {2}o\/a#4/m);
		});

		it("warns when the history cannot be read, and still completes", async () => {
			const history = at("refill", "unreadable");
			fs.mkdirSync(history, { recursive: true });
			const r = await run(["--dry-run"], { envelopes: Counted, history });
			expect(r.status).toBe(0);
			expect(r.stderr).toContain("o/a#4: gate history unread");
			expect(r.stdout).toMatch(/^o\/a: /m);
		});
	});

	it("names an issue whose timeline read failed as unread, with the reason, and reads the rest (#6138)", async () => {
		const r = await run(["--dry-run"], {
			routes: {
				"repos/o/a/issues/6/timeline?per_page=100":
					buildRefusedAnswer("HTTP 502"),
			},
		});
		expect(r.status).toBe(0);
		expect(r.stderr.match(/o\/a#\d+: timeline unread/g)).toEqual([
			"o/a#6: timeline unread",
		]);
		const unread = r.stdout.split("\n").filter((l) => l.startsWith("unread"));
		expect(unread).toHaveLength(1);
		expect(unread[0]).toMatch(
			/^unread {2}o\/a#6 timeline unread \(.*HTTP 502.*\)$/,
		);
		expect(r.stdout).toMatch(/^C5 {2}o\/a#6 NO-TAKES/m);
		expect(r.stdout).toMatch(/^C1 {2}o\/a#4 gate NO-OUTPUT/m);
	});

	it("exits 1 when the host checkout resolves no tracker", async () => {
		fs.writeFileSync(at("home", "core", ".claude", "workflow-core.json"), "{}");
		const r = await run(["--dry-run"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("stale-ticket run: no tracker resolves for");
	});

	it("refuses an unknown argument", async () => {
		const r = await run(["--bogus"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("usage: node");
	});
});
