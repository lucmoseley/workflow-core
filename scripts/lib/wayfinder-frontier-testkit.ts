import fs from "node:fs";
import path from "node:path";
import { freshSandbox, registerSession, SCRIPT } from "./arbiter-testkit.ts";
import { GH_NOT_FOUND, subIssuesAnswer } from "./gh-fake.ts";
import {
	buildPage,
	installGhRoutesGraphql,
	type RouteAnswer,
	stubGhRoutes,
} from "./gh-stub.ts";
import {
	committedRepoTemplate,
	cutWorktree,
	defineTemplate,
	emptyRepoTemplate,
} from "./git-fixture.ts";
import { runInProcess, runInProcessAsync } from "./run-in-process.js";

const routesGraphql = installGhRoutesGraphql();

export const FRONTIER = path.join(__dirname, "../wayfinder-frontier.js");

export const emptyRepo = defineTemplate(emptyRepoTemplate);

const committedRepo = defineTemplate(committedRepoTemplate);

export const sb = freshSandbox((s) => {
	committedRepo.instantiate(s.repo);
});

export const linkedWorktree = () => cutWorktree(sb.repo);

export const oracle = () => path.join(sb.dir, "bin", "claude");

type Row = string | { sessionId: string; kind: string; state: string };

export function fakeClaude(rows: Row[], code = 0) {
	fs.mkdirSync(path.join(sb.dir, "bin"), { recursive: true });
	fs.writeFileSync(
		oracle(),
		`#!/bin/sh\ncat <<'JSON'\n${JSON.stringify(
			rows.map((r) => (typeof r === "string" ? { sessionId: r } : r)),
		)}\nJSON\nexit ${code}\n`,
	);
	fs.chmodSync(oracle(), 0o755);
}

export function claimBy(sessionId: string, issue: string) {
	registerSession(sb, sessionId, process.pid);
	runInProcess(SCRIPT, ["claim-issue", issue], {
		cwd: sb.repo,
		env: { ...process.env, CLAUDE_CODE_SESSION_ID: sessionId },
	});
}

export const asAlice = (args: string[] = [], cwd = sb.repo) =>
	runInProcessAsync(FRONTIER, args, {
		cwd,
		env: {
			...process.env,
			CLAUDE_CODE_SESSION_ID: "alice",
			WFC_CLAUDE_BIN: oracle(),
		},
	});

export function fakeGh(routes: Record<string, unknown>, fails: string[] = []) {
	const table: Record<string, RouteAnswer> = {};
	for (const p of fails) table[p] = GH_NOT_FOUND;
	for (const [p, rows] of Object.entries(routes))
		if (!fails.includes(p)) table[p] = pageOf(p, rows);
	table["*"] = GH_NOT_FOUND;
	return stubGhRoutes(sb.dir, table, {
		log: ghLog(),
		graphql: routesGraphql(),
	}).gh;
}

function pageOf(p: string, rows: unknown): RouteAnswer {
	if (p.endsWith("/sub_issues")) return subIssuesAnswer(rows as unknown[]);
	if (p.endsWith("/dependencies/blocked_by"))
		return buildPage("blockedByPage", rows as unknown[]);
	throw new Error(`no recorded answer for route ${p}`);
}

const ghLog = () => path.join(sb.dir, "gh-argv.log");

export const ghCalls = () =>
	fs.readFileSync(ghLog(), "utf8").trim().split("\n").filter(Boolean);

export const mapAsAlice = (n: number, gh: string, args: string[] = []) =>
	runInProcessAsync(FRONTIER, ["--map", String(n), ...args], {
		cwd: sb.repo,
		env: {
			...process.env,
			CLAUDE_CODE_SESSION_ID: "alice",
			WFC_CLAUDE_BIN: oracle(),
			WFC_GH: gh,
			CLAUDE_PROJECT_DIR: sb.repo,
		},
	});

export const subIssues = (map: number) =>
	`repos/{owner}/{repo}/issues/${map}/sub_issues`;

export const blockedBy = (n: number) =>
	`repos/{owner}/{repo}/issues/${n}/dependencies/blocked_by`;

export const TASK = [{ name: "wayfinder:task" }];

export function buildMapRoutes(map: number, children: [number, string][]) {
	const routes: Record<string, unknown> = {
		[subIssues(map)]: children.map(([number, state]) => ({
			number,
			state,
			labels: TASK,
		})),
	};
	for (const [number] of children) routes[blockedBy(number)] = [];
	return routes;
}
