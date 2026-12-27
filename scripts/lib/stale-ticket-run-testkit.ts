import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { buildAgentsBranch } from "./agents-stop-fake.ts";
import { writeClaudeStub } from "./claude-stub.ts";
import {
	buildPrintedAnswer,
	type RouteAnswer,
	stubGhRoutes,
} from "./gh-stub.ts";
import { mkScratchDir } from "./git-fixture.ts";
import { fakeIssueBody } from "./issue-body-testkit.ts";
import { runInProcessAsync } from "./run-in-process.js";
import { buildShortlist } from "./shortlist-fake.ts";

const SCRIPT = path.join(__dirname, "../stale-ticket-run.js");

const DAY_MS = 86_400_000;

export const NOW = "2026-11-28T06:00:00.000Z";

export const ago = (days: number) =>
	new Date(Date.parse(NOW) - days * DAY_MS).toISOString();

const GATED =
	"**Gated on:** #8 closes — check: `true` — abandon if: never\n**Gate basis:** basis\n";

let dir: string;

export const at = (...p: string[]) => path.join(dir, ...p);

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

export const buildRaw = (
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
	"pick-next.js": buildShortlist(),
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

export const BODY_READ = "issue view 2 --repo o/a --json body";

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

export async function run(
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

export const record = () => at("refill", ".stale-run-record.jsonl");

export function setUpStaleRun(): void {
	beforeEach(() => {
		dir = mkScratchDir("stale-ticket-run-");
		checkout("core", "o/core");
		checkout("a", "o/a");
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
}
