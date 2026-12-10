// @vitest-environment node
// #2781

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { caught } from "./caught.js";
import {
	answerCited,
	answerLinkRead,
	asRecorded,
	buildChildRows,
	buildCreateAnswer,
	buildJqLines,
	CITED_GRAPHQL_FAKE,
	type GhAnswer,
	GRAPHQL_FAKE,
	ghAnswerHandler,
	ghComputed,
	ghFake,
	ghFakeScript,
	ghServe,
	LINK_READS,
	LINKS_GRAPHQL_FAKE,
	RECORDED_SHAPES,
	readGhAnswer,
} from "./gh-fake.ts";
import {
	buildLinkReadArms,
	buildPrintedAnswer,
	serveGhServer,
	stubGhRoutes,
	stubGhScript,
} from "./gh-stub.ts";
import { shellQuote } from "./sh-quote.mts";
import type { StubServer } from "./stub-server-kit.ts";
import { RELEASE_READS } from "./wsl-currency.js";

const LOGGED_OUT = path.join(__dirname, "fixtures/gh/logged-out.json");
const ISSUE_BODY = path.join(__dirname, "fixtures/gh/issue-body.json");
const ISSUE_LIST = path.join(__dirname, "fixtures/gh/issue-list.json");
const MAP_LIST = path.join(__dirname, "fixtures/gh/map-list.json");
const NOT_FOUND = path.join(__dirname, "fixtures/gh/not-found.json");
const SUB_ISSUES = path.join(__dirname, "fixtures/gh/sub-issues.json");
const SUB_ISSUES_NOT_FOUND = path.join(
	__dirname,
	"fixtures/gh/sub-issues-not-found.json",
);
const GRAPHQL_ISSUE_STATES = path.join(
	__dirname,
	"fixtures/gh/graphql-issue-states.json",
);
const GRAPHQL_LINKS = path.join(__dirname, "fixtures/gh/graphql-links.json");
const ISSUE_WITH_STATUS = path.join(
	__dirname,
	"fixtures/gh/issue-with-status.json",
);
const ISSUES_PAGE = path.join(__dirname, "fixtures/gh/issues-page.json");
const BLOCKED_BY_PAGE = path.join(
	__dirname,
	"fixtures/gh/blocked-by-page.json",
);
const TIMELINE_PAGE = path.join(__dirname, "fixtures/gh/timeline-page.json");
const PARENT_PAGE = path.join(__dirname, "fixtures/gh/parent-page.json");
const COMMENTS_PAGE = path.join(__dirname, "fixtures/gh/comments-page.json");
const COMMITS_PAGE = path.join(__dirname, "fixtures/gh/commits-page.json");
const COMMIT_FILES = path.join(__dirname, "fixtures/gh/commit-files.json");
const PARENT_NOT_FOUND = path.join(
	__dirname,
	"fixtures/gh/parent-not-found.json",
);
const GRAPHQL_NO_REPO = path.join(
	__dirname,
	"fixtures/gh/graphql-no-repo.json",
);
const REPO = path.join(__dirname, "fixtures/gh/repo.json");
const WSL_LATEST_RELEASE = path.join(
	__dirname,
	"fixtures/gh/wsl-latest-release.json",
);
const WSL_RELEASES = path.join(__dirname, "fixtures/gh/wsl-releases.json");
const REPO_VIEW = path.join(__dirname, "fixtures/gh/repo-view.json");
const RUN_LIST = path.join(__dirname, "fixtures/gh/run-list.json");
const RUN_JOBS = path.join(__dirname, "fixtures/gh/run-jobs.json");
const LABELS_PAGE = path.join(__dirname, "fixtures/gh/labels-page.json");
const ISSUE_LIST_ROWS = path.join(
	__dirname,
	"fixtures/gh/issue-list-rows.json",
);
const ISSUE_VIEW = path.join(__dirname, "fixtures/gh/issue-view.json");
const CHECKS_FORBIDDEN = path.join(
	__dirname,
	"fixtures/gh/checks-forbidden.json",
);
const IDLE_ISSUES_PAGE = path.join(
	__dirname,
	"fixtures/gh/idle-issues-page.json",
);
const ISSUE_CREATE = path.join(__dirname, "fixtures/gh/issue-create.json");
const ISSUE_COMMENT = path.join(__dirname, "fixtures/gh/issue-comment.json");
const ISSUE_CREATE_NO_REPO = path.join(
	__dirname,
	"fixtures/gh/issue-create-no-repo.json",
);
const ISSUE_COMMENT_NOT_FOUND = path.join(
	__dirname,
	"fixtures/gh/issue-comment-not-found.json",
);
const UNKNOWN_FLAG = path.join(__dirname, "fixtures/gh/unknown-flag.json");
const VALIDATION_FAILED = path.join(
	__dirname,
	"fixtures/gh/validation-failed.json",
);

const LINK_FIXTURES = {
	".full_name": path.join(__dirname, "fixtures/gh/repo-full-name.json"),
	".state": path.join(__dirname, "fixtures/gh/issue-state.json"),
	".labels[].name": path.join(__dirname, "fixtures/gh/issue-labels.json"),
	".id": path.join(__dirname, "fixtures/gh/issue-id.json"),
	[LINK_READS.children.jq]: path.join(
		__dirname,
		"fixtures/gh/sub-issue-refs.json",
	),
};

const LIB = path.resolve(__dirname, "gh.js");
const LINK_SCRIPT = path.resolve(__dirname, "../link-sub-issue.sh");

let dir: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "gh-contract-"));
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const realGh = (process.env.PATH ?? "")
	.split(path.delimiter)
	.map((d) => path.join(d, "gh"))
	.find((f) => {
		try {
			fs.accessSync(f, fs.constants.X_OK);
			return true;
		} catch {
			return false;
		}
	});

type Shape = string | Shape[] | { [key: string]: Shape };

function shapeOf(out: string): Shape {
	if (!out.trim()) return "empty";
	let value: unknown;
	try {
		value = JSON.parse(out);
	} catch {
		return "text";
	}
	const of = (v: unknown): Shape => {
		if (v === null) return "null";
		if (Array.isArray(v)) return v.length > 0 ? [of(v[0])] : [];
		if (typeof v === "object")
			return Object.fromEntries(
				Object.entries(v as object)
					.sort(([a], [b]) => a.localeCompare(b))
					.map(([k, x]) => [k, of(x)]),
			);
		return typeof v;
	};
	return of(value);
}

async function observe(call: (args: string[]) => string, args: string[]) {
	const { parseGhFailureReason } = await import(LIB);
	try {
		return { status: 0, verdict: "ok", shape: shapeOf(call(args)) };
	} catch (e) {
		const { status, stdout, stderr } = caught(e);
		return {
			status,
			verdict: parseGhFailureReason(e),
			shape: shapeOf(String(stdout ?? "")),
			stderr: String(stderr),
		};
	}
}

async function throughSeam(bin: string, args: string[]) {
	const { gh } = await import(LIB);
	vi.stubEnv("WFC_GH", bin);
	return observe(gh, args);
}

const withoutText = ({ stderr: _, ...rest }: { stderr?: string }) => rest;

const stubbed = (fixture: string) =>
	stubGhScript(path.join(dir, path.basename(fixture)), ghFakeScript(fixture))
		.gh;

async function throughServed(fixture: string, args: string[]) {
	const server = await serveGhServer(ghAnswerHandler(fixture));
	try {
		return await throughSeam(
			stubGhScript(fs.mkdtempSync(path.join(dir, "served-")), server.script).gh,
			args,
		);
	} finally {
		await server.close();
	}
}

describe.skipIf(!realGh)("offline: calls a logged-out gh answers", () => {
	const loggedOut = () => {
		for (const v of [
			"GH_TOKEN",
			"GITHUB_TOKEN",
			"GH_ENTERPRISE_TOKEN",
			"GITHUB_ENTERPRISE_TOKEN",
			"GH_HOST",
			"GITHUB_ACTIONS",
			"CI",
			"BUILD_NUMBER",
			"RUN_ID",
		])
			vi.stubEnv(v, undefined);
		vi.stubEnv("GH_CONFIG_DIR", fs.mkdtempSync(path.join(dir, "gh-config-")));
	};
	const args = ["api", "repos/o/r"];

	it("a logged-out call answers alike from the real gh, the stub, the served stub and the in-process fake (#2220, #3158)", async () => {
		loggedOut();
		const real = await throughSeam(realGh as string, args);
		expect(real).toMatchObject({ verdict: "unreachable" });
		expect(await throughSeam(stubbed(LOGGED_OUT), args)).toEqual(real);
		expect(await throughServed(LOGGED_OUT, args)).toEqual(real);
		expect(await observe(ghFake(LOGGED_OUT), args)).toEqual(real);
	});

	it.for([
		["repo", "set-default", "acme/widget"],
		[
			"issue",
			"list",
			"--repo",
			"acme/widget",
			"--state",
			"all",
			"--limit",
			"1",
			"--json",
			"number",
			"--jq",
			".[0].number",
		],
	])(
		"init's `%s %s` answers a logged-out gh alike from the real gh, the stub and the in-process fake",
		async (call) => {
			loggedOut();
			const real = await throughSeam(realGh as string, call);
			expect(real).toMatchObject({ verdict: "unreachable" });
			expect(await throughSeam(stubbed(LOGGED_OUT), call)).toEqual(real);
			expect(await observe(ghFake(LOGGED_OUT), call)).toEqual(real);
		},
	);

	it("an unknown flag answers alike from the real gh, the stub and the in-process fake", async () => {
		loggedOut();
		const flagged = [...args, "--slrup"];
		const real = await throughSeam(realGh as string, flagged);
		expect(real).toMatchObject({ verdict: "broken" });
		expect(
			withoutText(await throughSeam(stubbed(UNKNOWN_FLAG), flagged)),
		).toEqual(withoutText(real));
		expect(withoutText(await observe(ghFake(UNKNOWN_FLAG), flagged))).toEqual(
			withoutText(real),
		);
	});
});

function liveSkipReason(): string | undefined {
	if (!realGh) return "no gh on PATH";
	if (process.env.CI)
		return "CI: the live gh cases run on the founder's machine only";
	const { status } = spawnSync(realGh, ["auth", "status"], {
		stdio: "ignore",
		// measured 0.5 s, guess margin, #2781
		timeout: 30_000,
	});
	return status === 0 ? undefined : "gh auth status fails: gh is not logged in";
}
let liveSkip: { reason: string | undefined } | undefined;

describe("live: read-only calls", () => {
	it.for([
		{
			what: "an issue listing",
			fixture: ISSUE_LIST,
			args: [
				"issue",
				"list",
				"--limit",
				"1",
				"--state",
				"all",
				"--label",
				"kind:ticket",
				"--json",
				"number,state,title,labels",
			],
		},
		{
			what: "an issue's body, as the takes:human relabel fetches it",
			fixture: ISSUE_BODY,
			args: ["issue", "view", "1", "--json", "body", "--jq", '.body // ""'],
		},
		{
			what: "an issue as the close guard views it",
			fixture: ISSUE_VIEW,
			args: [
				"issue",
				"view",
				"948",
				"--json",
				"comments,title,parent,labels,body,subIssues,url,createdAt,number,state",
			],
		},
		{
			what: "a map listing, as the second-map limb reads it",
			fixture: MAP_LIST,
			args: [
				"issue",
				"list",
				"--label",
				"wayfinder:map",
				"--state",
				"all",
				"--limit",
				"1",
				"--json",
				"number,body",
			],
		},
		{
			what: "an issue with a status",
			fixture: ISSUE_WITH_STATUS,
			args: ["api", "repos/{owner}/{repo}/issues/5708"],
		},
		{
			what: "a missing issue",
			fixture: NOT_FOUND,
			args: ["api", "repos/{owner}/{repo}/issues/999999999"],
		},
		{
			what: "a container's sub-issues page",
			fixture: SUB_ISSUES,
			args: [
				"api",
				"repos/{owner}/{repo}/issues/2260/sub_issues",
				"--paginate",
				"--slurp",
			],
		},
		{
			what: "a missing issue's sub-issues",
			fixture: SUB_ISSUES_NOT_FOUND,
			args: [
				"api",
				"repos/{owner}/{repo}/issues/999999999/sub_issues",
				"--paginate",
				"--slurp",
			],
		},
		{
			what: "an issue-list page",
			fixture: ISSUES_PAGE,
			args: [
				"api",
				"repos/{owner}/{repo}/issues?state=closed&labels=enhancement,takes:triage,kind:spec&sort=created&direction=asc&per_page=100",
				"--paginate",
				"--slurp",
			],
		},
		{
			what: "an issue's blockers page",
			fixture: BLOCKED_BY_PAGE,
			args: [
				"api",
				"repos/{owner}/{repo}/issues/2331/dependencies/blocked_by",
				"--paginate",
				"--slurp",
			],
		},
		{
			what: "an issue's timeline page",
			fixture: TIMELINE_PAGE,
			args: [
				"api",
				"repos/{owner}/{repo}/issues/948/timeline?per_page=100",
				"--paginate",
				"--slurp",
			],
		},
		{
			what: "an issue's parent",
			fixture: PARENT_PAGE,
			args: [
				"api",
				"repos/{owner}/{repo}/issues/948/parent",
				"--paginate",
				"--slurp",
			],
		},
		{
			what: "an issue's latest-comment page, as check-issue-labels reads it",
			fixture: COMMENTS_PAGE,
			args: [
				"api",
				"repos/{owner}/{repo}/issues/948/comments?per_page=1&page=1",
				"--paginate",
				"--slurp",
			],
		},
		{
			what: "main's tip commit, as the outcome review reads it",
			fixture: COMMITS_PAGE,
			args: [
				"api",
				"repos/{owner}/{repo}/commits?sha=main&since=2026-06-25T01:00:00Z&until=2026-06-25T01:27:20Z&per_page=1",
			],
		},
		{
			what: "a commit's changed paths, as the outcome review reads them (#7374)",
			fixture: COMMIT_FILES,
			args: [
				"api",
				"repos/lucmoseley/workflow-core/commits/678c01ca47174ddd2f374c26b81c55aca966bf79",
				"--jq",
				".files[].filename",
			],
		},
		{
			what: "a parentless issue's parent",
			fixture: PARENT_NOT_FOUND,
			args: [
				"api",
				"repos/{owner}/{repo}/issues/1/parent",
				"--paginate",
				"--slurp",
			],
		},
		{
			what: "the WSL latest-release read",
			fixture: WSL_LATEST_RELEASE,
			args: RELEASE_READS.latest,
		},
		{
			what: "the WSL release list",
			fixture: WSL_RELEASES,
			args: RELEASE_READS.releases,
		},
		{
			what: "the repo read",
			fixture: REPO,
			args: ["api", "repos/{owner}/{repo}"],
		},
		{
			what: "the default-repo read",
			fixture: REPO_VIEW,
			args: ["repo", "view", "--json", "nameWithOwner"],
		},
		{
			what: "a suite run listing, with every field lib/actions-tester.js's listings ask for",
			fixture: RUN_LIST,
			args: [
				"run",
				"list",
				"--workflow",
				"scheduled-checks.yml",
				"--status",
				"completed",
				"--limit",
				"1",
				"--json",
				"databaseId,headSha,attempt,conclusion,displayTitle,headBranch,event,startedAt",
			],
		},
		{
			what: "a run's jobs, as lib/actions-tester.js's jobsOf reads them",
			fixture: RUN_JOBS,
			args: ["run", "view", "39747307904", "--json", "jobs"],
		},
		{
			what: "a check-runs read, which the founder's fine-grained token is refused",
			fixture: CHECKS_FORBIDDEN,
			args: [
				"api",
				"repos/{owner}/{repo}/commits/f46bfeab4aff66c57d6634b2f62fbbeaff833e11/check-runs",
			],
		},
		{
			what: "a malformed search",
			fixture: VALIDATION_FAILED,
			args: ["api", "search/issues?q="],
		},
		{
			what: "the labels page, as file-issue.js checks a label against it",
			fixture: LABELS_PAGE,
			args: ["api", "repos/{owner}/{repo}/labels", "--paginate", "--slurp"],
		},
		{
			what: "an issue listing with every field a stub's rows carry",
			fixture: ISSUE_LIST_ROWS,
			args: [
				"issue",
				"list",
				"--state",
				"closed",
				"--search",
				"sort:created-asc label:enhancement label:takes:triage label:kind:spec",
				"--limit",
				"1",
				"--json",
				"number,title,state,createdAt,closedAt,url,body,labels,comments",
			],
		},
		{
			what: "a create on a missing repository",
			fixture: ISSUE_CREATE_NO_REPO,
			args: [
				"issue",
				"create",
				"--repo",
				"wfc-no-such-owner-999999999/wfc-no-such-repo-999999999",
				"--title",
				"x",
				"--body",
				"x",
			],
		},
		{
			what: "a comment on a missing issue",
			fixture: ISSUE_COMMENT_NOT_FOUND,
			args: ["issue", "comment", "999999999", "--body", "x"],
		},
	])(
		"$what answers alike from the real gh, the stub and the in-process fake",
		async ({ fixture, args }, ctx) => {
			liveSkip ??= { reason: liveSkipReason() };
			const { reason } = liveSkip;
			if (reason) return ctx.skip(reason);
			const real = await throughSeam(realGh as string, args);
			expect(withoutText(await throughSeam(stubbed(fixture), args))).toEqual(
				withoutText(real),
			);
			expect(withoutText(await observe(ghFake(fixture), args))).toEqual(
				withoutText(real),
			);
		},
	);
});

describe("live: computed answers", () => {
	const answerGraphql = ghComputed(GRAPHQL_FAKE, "answerGraphql") as (
		argv: string[],
		closed: string[],
		missing: string[],
		missingRepos: string[],
	) => GhAnswer;

	const servers: StubServer[] = [];
	afterEach(async () => {
		await Promise.all(servers.splice(0).map((s) => s.close()));
	});
	const computedStub = async (source: string, call: string, log: string) => {
		const server = await serveGhServer(
			`${source}\nrequire("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify(argv) + "\\n");\nserveHandlerAnswer(${call});\n`,
		);
		servers.push(server);
		return stubGhScript(
			fs.mkdtempSync(path.join(dir, "computed-")),
			server.script,
		).gh;
	};

	const noRepo = "wfc-no-such-repo-999999999";
	let tracker: string | undefined;
	const readTracker = () => {
		tracker ??= spawnSync(
			realGh as string,
			["api", "repos/{owner}/{repo}", "--jq", ".full_name"],
			{ encoding: "utf8" },
		).stdout.trim();
		return tracker;
	};
	const readOwner = () => readTracker().split("/")[0];

	it("{owner}/{repo} resolves to the checkout's repo inside one and fails outside, alike from the real gh and stubGhRoutes's checkoutRepos", async ({
		skip,
	}) => {
		liveSkip ??= { reason: liveSkipReason() };
		if (liveSkip.reason) return skip(liveSkip.reason);
		const checkout = process.cwd();
		const outside = fs.mkdtempSync(path.join(dir, "no-checkout-"));
		const { gh } = stubGhRoutes(
			fs.mkdtempSync(path.join(dir, "routes-")),
			{ [`repos/${readTracker()}`]: buildPrintedAnswer(readTracker()) },
			{ checkoutRepos: { [checkout]: readTracker() } },
		);
		const ask = (bin: string, cwd: string) =>
			spawnSync(bin, ["api", "repos/{owner}/{repo}", "--jq", ".full_name"], {
				cwd,
				encoding: "utf8",
			});
		const real = ask(realGh as string, checkout);
		expect(real.status).toBe(0);
		expect(ask(gh, checkout).stdout.trim()).toBe(real.stdout.trim());
		expect(ask(realGh as string, outside).status).not.toBe(0);
		expect(ask(gh, outside).status).not.toBe(0);
	});

	it("each GraphQL fake builds from the fixture its live case holds", () => {
		expect(GRAPHQL_FAKE).toContain(
			JSON.stringify(readGhAnswer(GRAPHQL_ISSUE_STATES)),
		);
		expect(GRAPHQL_FAKE).toContain(
			JSON.stringify(readGhAnswer(GRAPHQL_NO_REPO).stdout),
		);
		expect(LINKS_GRAPHQL_FAKE).toContain(
			JSON.stringify(readGhAnswer(GRAPHQL_LINKS)),
		);
	});

	it.for([
		{
			what: "every issue found",
			refs: "#2327 (a)",
			missing: [] as string[],
			missingRepo: false,
		},
		{
			what: "one issue missing",
			refs: "#2327 (a), #999999999 (b)",
			missing: ["999999999"],
			missingRepo: false,
		},
		{
			what: "one issue and one repository missing",
			refs: `#2327 (a), #999999999 (b), ${noRepo}#3 (c)`,
			missing: ["999999999"],
			missingRepo: true,
		},
	])(
		"lib/outstanding-line.js's batched read, $what, answers alike from the real gh, the stub and the in-process fake",
		async ({ refs, missing, missingRepo }, ctx) => {
			liveSkip ??= { reason: liveSkipReason() };
			if (liveSkip.reason) return ctx.skip(liveSkip.reason);
			const { judge } = await import("./outstanding-line.js");
			const closed = ["2327"];
			const missingRepos = missingRepo ? [`${readOwner()}/${noRepo}`] : [];
			const asked: string[][] = [];
			const recording = (argv: string[]) => {
				asked.push(argv);
				return ghServe(answerGraphql(argv, closed, missing, missingRepos))(
					argv,
				);
			};
			judge(`**Outstanding:** ${refs}`, {
				grammar: "outstanding",
				tracker: readTracker(),
				log: null,
				gh: recording,
			});
			expect(asked).toHaveLength(1);
			const args = asked[0] as string[];
			const real = await throughSeam(realGh as string, args);
			const stub = await computedStub(
				GRAPHQL_FAKE,
				`answerGraphql(argv, ${JSON.stringify(closed)}, ${JSON.stringify(missing)}, ${JSON.stringify(missingRepos)})`,
				path.join(dir, "graphql-calls"),
			);
			expect(await throughSeam(stub, args)).toEqual(real);
			expect(
				await observe(
					ghServe(answerGraphql(args, closed, missing, missingRepos)),
					args,
				),
			).toEqual(real);
		},
	);

	const answerLinks = ghComputed(LINKS_GRAPHQL_FAKE, "answerLinks") as (
		argv: string[],
		nodeOf: (repo: string, n: number) => object | null,
	) => GhAnswer;
	const linkNodes = (_repo: string, n: number) =>
		n === 2331
			? {
					state: "closed",
					blockedBy: [
						{ number: 2327, state: "closed", labels: ["kind:ticket"] },
						{ number: 2328, state: "closed" },
					],
					subIssues: [],
				}
			: null;

	it.for([
		{
			caller: "lib/blocked-by-batch.js",
			read: async () => {
				const { blockedByMany } = await import("./blocked-by-batch.js");
				await blockedByMany([{ number: 2331 }, { number: 999_999_999 }], {
					repo: "{owner}/{repo}",
					home: null,
				});
			},
		},
		{
			caller: "lib/wait-graph.js",
			read: async () => {
				const { loops } = await import("./wait-graph.js");
				await loops(
					[
						{ repo: readTracker(), number: 2331 },
						{ repo: readTracker(), number: 999_999_999 },
					],
					{ home: readTracker() },
				);
			},
		},
	])(
		"$caller's batched link read answers alike from the real gh, the stub and the in-process fake",
		async ({ read }, ctx) => {
			liveSkip ??= { reason: liveSkipReason() };
			if (liveSkip.reason) return ctx.skip(liveSkip.reason);
			const log = path.join(dir, "link-calls");
			const stub = await computedStub(
				LINKS_GRAPHQL_FAKE,
				`argv[1] === "graphql" ? answerLinks(argv, ${linkNodes}) : ${JSON.stringify(readGhAnswer(NOT_FOUND))}`,
				log,
			);
			vi.stubEnv("WFC_GH", stub);
			await read();
			const args: string[] = fs
				.readFileSync(log, "utf8")
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line))
				.find((argv: string[]) => argv[1] === "graphql");
			const real = await throughSeam(realGh as string, args);
			expect(real).toMatchObject({ verdict: "broken" });
			expect(await throughSeam(stub, args)).toEqual(real);
			expect(
				await observe(ghServe(answerLinks(args, linkNodes)), args),
			).toEqual(real);
		},
	);

	it("lib/basis-cited-read.js's batched read answers alike from the real gh, the stub and the in-process fake", async ({
		skip,
	}) => {
		liveSkip ??= { reason: liveSkipReason() };
		if (liveSkip.reason) return skip(liveSkip.reason);
		const { readBasisFaults } = await import("./basis-cited-read.js");
		const root = fs.mkdtempSync(path.join(dir, "cited-root-"));
		fs.mkdirSync(path.join(root, ".claude"));
		fs.writeFileSync(
			path.join(root, ".claude", "workflow-core.json"),
			JSON.stringify({ contract: 1, tracker: readTracker() }),
		);
		const issues = {
			[readTracker().toLowerCase()]: {
				2331: { body: "x", comments: ["y"] },
			},
		};
		const log = path.join(dir, "cited-calls");
		const stub = await computedStub(
			CITED_GRAPHQL_FAKE,
			`answerCited(argv, ${JSON.stringify(issues)})`,
			log,
		);
		vi.stubEnv("WFC_GH", stub);
		const body = `**Gated until:** 2099-01-01 — a week after it lands\n**Gate basis:** #2331, #999999999 and ${noRepo}#3 set a week\n`;
		readBasisFaults([{ body }], {
			root,
			timeoutMs: 20_000,
			env: { ...process.env, WFC_GATE_CITED: "" },
		});
		const args: string[] = JSON.parse(
			fs.readFileSync(log, "utf8").trim().split("\n")[0] as string,
		);
		const real = await throughSeam(realGh as string, args);
		expect(real).toMatchObject({ verdict: "broken" });
		expect(await throughSeam(stub, args)).toEqual(real);
		expect(await observe(ghServe(answerCited(args, issues)), args)).toEqual(
			real,
		);
	});

	it("lib/gh.js's issues-since read answers alike from the real gh, the stub and the in-process fake", async ({
		skip,
	}) => {
		liveSkip ??= { reason: liveSkipReason() };
		if (liveSkip.reason) return skip(liveSkip.reason);
		const { ghIssuesUpdatedSince } = await import(LIB);
		const log = path.join(dir, "since-calls");
		vi.stubEnv(
			"WFC_GH",
			await computedStub(
				LINKS_GRAPHQL_FAKE,
				JSON.stringify(readGhAnswer(ISSUES_PAGE)),
				log,
			),
		);
		ghIssuesUpdatedSince("{owner}/{repo}", "2020-01-01T00:00:00Z");
		const sent: string[] = JSON.parse(
			fs.readFileSync(log, "utf8").trim().split("\n")[0] as string,
		);
		expect(sent).toContain("since=2020-01-01T00:00:00Z");
		const args = [
			...sent,
			"-f",
			"labels=enhancement,takes:triage,kind:spec",
			"-f",
			"sort=created",
			"-f",
			"direction=asc",
		];
		const real = await throughSeam(realGh as string, args);
		expect(withoutText(await throughSeam(stubbed(ISSUES_PAGE), args))).toEqual(
			withoutText(real),
		);
		expect(withoutText(await observe(ghFake(ISSUES_PAGE), args))).toEqual(
			withoutText(real),
		);
	});

	it("gh-issues-fake.js answers ghIssuesWithLabel's read in the real gh's shape, on the keys tracking-issue.js reads (#6110)", async ({
		skip,
	}) => {
		liveSkip ??= { reason: liveSkipReason() };
		if (liveSkip.reason) return skip(liveSkip.reason);
		const { answerIssuesRead } = await import("./gh-issues-fake.js");
		const { ghIssuesWithLabel } = await import(LIB);
		const log = path.join(dir, "labelled-calls");
		vi.stubEnv(
			"WFC_GH",
			await computedStub(
				LINKS_GRAPHQL_FAKE,
				JSON.stringify(buildPrintedAnswer("[[]]")),
				log,
			),
		);
		ghIssuesWithLabel("open", "wayfinder:map");
		const args: string[] = JSON.parse(
			fs.readFileSync(log, "utf8").trim().split("\n")[0] as string,
		);
		const read = (out: string) =>
			shapeOf(
				JSON.stringify(
					(JSON.parse(out) as Record<string, unknown>[][]).map((page) =>
						page.map(({ number, title, labels, closed_at, created_at }) => ({
							number,
							title,
							labels: (labels as { name: unknown }[]).map(({ name }) => ({
								name,
							})),
							closed_at,
							created_at,
						})),
					),
				),
			);
		const real = spawnSync(realGh as string, args, { encoding: "utf8" });
		expect(real.status).toBe(0);
		if ((JSON.parse(real.stdout) as unknown[][]).flat().length === 0)
			return skip("no open wayfinder:map issue to compare a row against");
		expect(
			read(
				answerIssuesRead(args, [
					{ number: 1, title: "T", labels: ["wayfinder:map"] },
				]) as string,
			),
		).toEqual(read(real.stdout));
	});

	it("gh-runs-fake.js answers the run listing in the real gh's shape, on the keys report-red-suite.js and alarm-notice.js read (#6399)", async ({
		skip,
	}) => {
		liveSkip ??= { reason: liveSkipReason() };
		if (liveSkip.reason) return skip(liveSkip.reason);
		const { answerRunsRead } = await import("./gh-runs-fake.js");
		const listing =
			"repos/{owner}/{repo}/actions/workflows/scheduled-checks.yml/runs?per_page=10&page=1";
		const read = (rows: Record<string, unknown>[]) =>
			shapeOf(
				JSON.stringify(
					rows.map(
						({
							id,
							head_sha,
							html_url,
							created_at,
							head_branch,
							conclusion,
							updated_at,
						}) => ({
							id,
							head_sha,
							html_url,
							created_at,
							head_branch,
							conclusion,
							updated_at,
						}),
					),
				),
			);
		const rowsOf = (out: string) =>
			(JSON.parse(out) as { workflow_runs: Record<string, unknown>[] })
				.workflow_runs;
		const real = spawnSync(realGh as string, ["api", listing], {
			encoding: "utf8",
		});
		expect(real.status).toBe(0);
		const settled = rowsOf(real.stdout).find(
			(r) =>
				typeof r.conclusion === "string" && typeof r.head_branch === "string",
		);
		if (settled === undefined)
			return skip("no settled scheduled-checks.yml run among the newest 10");
		expect(
			read(
				rowsOf(
					answerRunsRead(["api", listing], {
						"scheduled-checks.yml": [
							{
								databaseId: 1,
								headSha: "a",
								url: "u",
								createdAt: "d",
								conclusion: "success",
								updatedAt: "d",
							},
						],
					}) as string,
				),
			),
		).toEqual(read([settled]));
	});

	it("lib/idle-efforts.js's read answers alike from the real gh, the stub and the in-process fake", async ({
		skip,
	}) => {
		liveSkip ??= { reason: liveSkipReason() };
		if (liveSkip.reason) return skip(liveSkip.reason);
		const { QUERY } = await import("./idle-efforts.js");
		const open = "issues(states: OPEN, first: 50, after: $endCursor)";
		expect(QUERY).toContain(open);
		const [owner, name] = readTracker().split("/");
		const args = [
			"api",
			"graphql",
			"--paginate",
			"--slurp",
			"-f",
			`owner=${owner}`,
			"-f",
			`name=${name}`,
			"-f",
			`query=${QUERY.replace(
				open,
				'issues(states: CLOSED, first: 50, after: $endCursor, labels: ["waiting:external"], orderBy: {field: CREATED_AT, direction: ASC})',
			)}`,
		];
		const real = await throughSeam(realGh as string, args);
		expect(
			withoutText(await throughSeam(stubbed(IDLE_ISSUES_PAGE), args)),
		).toEqual(withoutText(real));
		expect(withoutText(await observe(ghFake(IDLE_ISSUES_PAGE), args))).toEqual(
			withoutText(real),
		);
	});

	it("lib/link-batch.js's batched read of a missing repository answers alike from the real gh, the stub and the in-process fake", async ({
		skip,
	}) => {
		liveSkip ??= { reason: liveSkipReason() };
		if (liveSkip.reason) return skip(liveSkip.reason);
		const { blockedByMany } = await import("./blocked-by-batch.js");
		const log = path.join(dir, "no-repo-calls");
		vi.stubEnv(
			"WFC_GH",
			await computedStub(
				LINKS_GRAPHQL_FAKE,
				JSON.stringify(readGhAnswer(GRAPHQL_NO_REPO)),
				log,
			),
		);
		await blockedByMany([{ number: 1 }], {
			repo: `${readOwner()}/${noRepo}`,
			home: null,
		});
		const args: string[] = JSON.parse(
			fs.readFileSync(log, "utf8").trim().split("\n")[0] as string,
		);
		expect(args[1]).toBe("graphql");
		const real = await throughSeam(realGh as string, args);
		expect(real).toMatchObject({ verdict: "broken" });
		expect(
			withoutText(await throughSeam(stubbed(GRAPHQL_NO_REPO), args)),
		).toEqual(withoutText(real));
		expect(withoutText(await observe(ghFake(GRAPHQL_NO_REPO), args))).toEqual(
			withoutText(real),
		);
	});
});

describe("live: link-sub-issue.sh's reads", () => {
	it("each answers alike from the real gh, the stub and both fakes", async ({
		skip,
	}) => {
		liveSkip ??= { reason: liveSkipReason() };
		if (liveSkip.reason) return skip(liveSkip.reason);
		const log = path.join(dir, "link-calls");
		const home = spawnSync(
			realGh as string,
			["api", "repos/{owner}/{repo}", "--jq", ".full_name"],
			{ encoding: "utf8" },
		).stdout.trim();
		const stub = stubGhScript(
			fs.mkdtempSync(path.join(dir, "link-")),
			`#!/bin/sh
printf '%s\\n' "$*" >> ${shellQuote(log)}
case "$*" in
${buildLinkReadArms({ repo: buildJqLines(home), children: buildChildRows(home, 2327) })}
  *"--method POST"*) exit 0 ;;
esac
exit 1
`,
		).gh;
		const run = spawnSync("bash", [LINK_SCRIPT, "2260", "2327"], {
			encoding: "utf8",
			env: {
				...process.env,
				CLAUDE_PROJECT_DIR: dir,
				WFC_GH: stub,
				WFC_LINK_REPO: "{owner}/{repo}",
				WFC_LINK_RETRIES: "1",
				WFC_LINK_SLEEP: "0",
			},
		});
		expect(run.status, run.stderr).toBe(0);
		const reads = fs
			.readFileSync(log, "utf8")
			.trim()
			.split("\n")
			.filter((call) => call.includes(" --jq "))
			.map((call) => call.split(" "));
		const filters = [...new Set(reads.map((args) => args.at(-1) as string))];
		expect(filters).toEqual(Object.values(LINK_READS).map((r) => r.jq));
		expect(filters.sort()).toEqual(Object.keys(LINK_FIXTURES).sort());
		expect(
			spawnSync(
				realGh as string,
				reads.find((args) => args.at(-1) === ".state") as string[],
				{ encoding: "utf8" },
			).stdout,
		).toMatch(/^(open|closed)\n$/);
		for (const args of reads) {
			const fixture = LINK_FIXTURES[args.at(-1) as keyof typeof LINK_FIXTURES];
			const real = await throughSeam(realGh as string, args);
			expect(withoutText(await throughSeam(stubbed(fixture), args))).toEqual(
				withoutText(real),
			);
			expect(withoutText(await observe(ghFake(fixture), args))).toEqual(
				withoutText(real),
			);
			expect(answerLinkRead(args)).toEqual(readGhAnswer(fixture));
			const lines = readGhAnswer(fixture).stdout.trim().split("\n");
			expect(
				withoutText(await observe(ghServe(buildJqLines(...lines)), args)),
			).toEqual(withoutText(real));
		}
	});
});

const STATUS_AT: Record<string, (status: object) => unknown> = {
	issue: (status) => ({ status }),
	issuesPage: (status) => [[{ status }]],
	blockedByPage: (status) => [[{ status }]],
	parentPage: (status) => [{ status }],
	subIssuesPage: (status) => [[{ status }]],
};

describe("offline: the recorded shapes", () => {
	it("builds from the fixture each live case holds", () => {
		for (const fixture of [
			ISSUE_WITH_STATUS,
			ISSUES_PAGE,
			BLOCKED_BY_PAGE,
			TIMELINE_PAGE,
			PARENT_PAGE,
			COMMENTS_PAGE,
			SUB_ISSUES,
			REPO,
			REPO_VIEW,
			LABELS_PAGE,
			ISSUE_LIST_ROWS,
			ISSUE_VIEW,
			IDLE_ISSUES_PAGE,
			RUN_LIST,
			RUN_JOBS,
		])
			expect(RECORDED_SHAPES).toContain(
				JSON.stringify(readGhAnswer(fixture).stdout),
			);
	});

	it("a landed write's recording prints its URL and nothing else", () => {
		const created = readGhAnswer(ISSUE_CREATE);
		expect(created).toMatchObject({ status: 0, stderr: "" });
		expect(created.stdout).toMatch(/^https:\/\/\S+\/issues\/\d+\n$/);
		const commented = readGhAnswer(ISSUE_COMMENT);
		expect(commented).toMatchObject({ status: 0, stderr: "" });
		expect(commented.stdout).toMatch(
			/^https:\/\/\S+\/issues\/\d+#issuecomment-\d+\n$/,
		);
	});

	it("a create's answer names the call's repository and its number", () => {
		expect(buildCreateAnswer("acme/wfc", 7)).toBe(
			"https://github.com/acme/wfc/issues/7\n",
		);
	});

	it("passes a subset of the recorded keys, a null and a listed pull request", () => {
		expect(
			JSON.parse(
				asRecorded("issuesPage", [
					[{ number: 1, parent_issue_url: null, pull_request: { url: "x" } }],
				]),
			),
		).toEqual([
			[{ number: 1, parent_issue_url: null, pull_request: { url: "x" } }],
		]);
		expect(asRecorded("repo", { open_issues_count: 3 })).toBe(
			'{"open_issues_count":3}',
		);
	});

	it.for(Object.entries(STATUS_AT))(
		"passes %s's status in gh's shape",
		([kind, at]) => {
			const value = at({ id: 2, name: "Backlog", category: "backlog" });
			expect(asRecorded(kind, value)).toBe(JSON.stringify(value));
		},
	);

	it.for([
		{
			kind: "issuesPage",
			what: "a key gh never sends",
			value: [[{ number: 1, repo: "o/r" }]],
			error: /gh never sends issuesPage\[\]\[\]\.repo/,
		},
		{
			kind: "issuesPage",
			what: "a nested key gh never sends",
			value: [[{ labels: [{ title: "x" }] }]],
			error: /gh never sends issuesPage\[\]\[\]\.labels\[\]\.title/,
		},
		{
			kind: "issuesPage",
			what: "a type gh never sends",
			value: [[{ number: "1" }]],
			error: /\.number is string where gh sends number/,
		},
		{
			kind: "issuesPage",
			what: "an object where gh sends a page",
			value: { number: 1 },
			error: /issuesPage is object where gh sends array/,
		},
		{
			kind: "repo",
			what: "an element where gh recorded an empty list",
			value: { topics: ["x"] },
			error: /repo\.topics holds elements gh's recorded answer lacks/,
		},
		...Object.entries(STATUS_AT).map(([kind, at]) => ({
			kind,
			what: `${kind}'s status of the wrong shape`,
			value: at({ id: "2" }),
			error: new RegExp(
				`^${kind}: ${kind}(\\[\\])*\\.status\\.id is string where gh sends number$`,
			),
		})),
		{
			kind: "pullRequest",
			what: "a kind with no recording",
			value: {},
			error: /no recorded answer for pullRequest/,
		},
	])("refuses $what, naming the offending path", ({ kind, value, error }) => {
		expect(() => asRecorded(kind, value)).toThrow(error);
	});
});
