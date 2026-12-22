import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, expect } from "vitest";
import { freshSandbox, gitRepo } from "./arbiter-testkit.ts";
import { GH_NOT_FOUND } from "./gh-fake.ts";
import {
	buildPage,
	buildPrintedAnswer,
	type RouteAnswer,
	stubGhRoutes,
} from "./gh-stub.ts";
import { runInProcess } from "./run-in-process.js";

export const SCRIPT = path.resolve(__dirname, "../park-blocked.sh");

export const ARBITER = path.resolve(__dirname, "../session-arbiter.js");

export const SID = "blocked-session";

export const sb = freshSandbox();

export function buildArbiterEnv(
	extra: Record<string, string> = {},
): NodeJS.ProcessEnv {
	return {
		...process.env,
		CLAUDE_CONFIG_DIR: sb.home,
		CLAUDE_PROJECT_DIR: sb.repo,
		CLAUDE_CODE_SESSION_ID: SID,
		...extra,
	};
}

function arbiter(...args: string[]): string {
	const r = runInProcess(ARBITER, args, {
		cwd: sb.repo,
		env: buildArbiterEnv(),
		stdin: "",
	});
	expect(r.status, r.stderr).toBe(0);
	return r.stdout;
}

export function claimIssue(issue: number) {
	arbiter("claim-issue", String(issue));
}

export function isIssueHeld(issue: number): boolean {
	return new RegExp(`^#${issue}\\s+${SID}\\s`, "m").test(
		arbiter("issue-claims"),
	);
}

let ghCallsFile: string;

let ghBin: string;

export function stubGh(
	opts: {
		labels?: string[];
		body?: string;
		labelsFail?: boolean;
		edges?: { state: string }[];
		apiFails?: boolean;
		failPath?: string;
		states?: Record<number, string>;
	} = {},
) {
	const {
		labels = [],
		body = "",
		labelsFail = false,
		edges = [],
		apiFails = false,
		failPath = "",
		states = {},
	} = opts;
	const routes: Record<string, RouteAnswer> = {};
	if (apiFails) routes["repos/*"] = GH_NOT_FOUND;
	if (failPath) {
		routes[`*${failPath}`] = GH_NOT_FOUND;
		routes[`*${failPath}?*`] = GH_NOT_FOUND;
	}
	routes["*/dependencies/blocked_by"] ??= buildPage("blockedByPage", edges);
	routes["*/issues?*"] ??= buildPage(
		"issuesPage",
		[9, ...Object.keys(states).filter((n) => states[Number(n)] === "open")].map(
			(n) => ({ number: Number(n) }),
		),
	);
	for (const [n, state] of Object.entries(states))
		routes[`*/issues/${n}`] ??= {
			kind: "issue",
			value: { state },
			slurp: true,
		};
	routes["repo view*"] = {
		kind: "repoView",
		value: { nameWithOwner: "acme/app" },
	};
	routes["issue view * --json labels *"] = labelsFail
		? GH_NOT_FOUND
		: buildPrintedAnswer(labels.map((l) => `${l}\n`).join(""));
	routes["issue view * --json body *"] = buildPrintedAnswer(body);
	routes["issue comment *"] = buildPrintedAnswer();
	routes["issue edit *"] = buildPrintedAnswer();
	ghBin = stubGhRoutes(sb.dir, routes, { log: ghCallsFile }).gh;
}

export function readGhCalls(): string[] {
	try {
		return fs.readFileSync(ghCallsFile, "utf8").split("\n").filter(Boolean);
	} catch {
		return [];
	}
}

export function run(
	args: string[],
	extraEnv: Record<string, string> = {},
): { stdout: string; stderr: string; code: number } {
	const r = spawnSync("bash", [SCRIPT, ...args], {
		cwd: sb.repo,
		encoding: "utf8",
		env: { ...buildArbiterEnv(), WFC_GH: ghBin, ...extraEnv },
	});
	return {
		stdout: r.stdout ?? "",
		stderr: r.stderr ?? "",
		code: r.status ?? -1,
	};
}

export function setUpParkStub(): void {
	beforeEach(() => {
		gitRepo(sb);
		ghCallsFile = path.join(sb.dir, "gh-calls");
		stubGh();
	});
}
