import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { denyOf } from "./decision-testkit.ts";
import {
	type GhAnswer,
	GRAPHQL_FAKE,
	ghComputed,
	ghFake,
	ghServe,
	readGhAnswer,
} from "./gh-fake.ts";
import { defineTemplate } from "./git-fixture.ts";
import { hostAdapters } from "./guard-host-ports.js";
import { decide } from "./issue-close.js";
import { buildHostPorts } from "./issue-close-host.js";
import { fakeKitContext } from "./kit-context-fake.ts";
import { noop } from "./noop.js";

// code-edges loads: ./issue-close.js
// code-edges loads: ./issue-close-host.js
// code-edges loads: ./guard-host-ports.js

export const treeAt = (at: string) => () => hostAdapters(at, noop);

const ISSUE_BODY = path.join(__dirname, "fixtures/gh/issue-body.json");

const LOGGED_OUT = path.join(__dirname, "fixtures/gh/logged-out.json");

const answerGraphql = ghComputed(GRAPHQL_FAKE, "answerGraphql") as (
	argv: string[],
	closed: string[],
	missing: string[],
) => GhAnswer;

export let dir: string;

export let shared: string;

export let faults: string[];

export let calls: string[];

let clock: number;

export const clearFaults = () => {
	faults = [];
};
export const clearCalls = () => {
	calls = [];
};
export const advanceClock = (ms: number) => {
	clock += ms;
};

export interface Issue {
	title?: string;
	comments?: string[];
	body?: string;
	labels?: string[];
	parent?: number;
	subIssues?: { number: number; state: "OPEN" | "CLOSED"; url?: string }[];
	createdAt?: string;
	state?: "OPEN" | "CLOSED";
}

export interface Gh {
	issue?: Issue;
	issues?: Record<string, Issue>;
	closed?: string[];
	missing?: string[];
	fail?: boolean;
	gqlFail?: boolean;
	absent?: boolean;
	slow?: number;
}

const DEFAULT_ISSUE: Required<Omit<Issue, "parent">> = {
	state: "OPEN",
	title: "An issue carrying no card-id prefix at all",
	comments: ["a resolution comment with no disposition line"],
	body: "",
	labels: [],
	subIssues: [],
	createdAt: "2000-01-01T00:00:00Z",
};

const ISSUES_URL = "https://github.com/acme/tracker/issues/";

function answering(stdout: string): string {
	const at = path.join(dir, `answer-${calls.length}.json`);
	fs.writeFileSync(at, JSON.stringify({ ...readGhAnswer(ISSUE_BODY), stdout }));
	return at;
}

export const ghPort = (setup: Gh) => (args: string[]) => {
	calls.push(args.join(" "));
	clock += setup.slow ?? 0;
	if (setup.absent)
		throw Object.assign(new Error("spawnSync gh ENOENT"), { code: "ENOENT" });
	if (setup.fail) return ghFake(LOGGED_OUT)(args);
	if (args[0] === "api") {
		if (setup.gqlFail) return ghFake(LOGGED_OUT)(args);
		return ghServe(
			answerGraphql(args, setup.closed ?? [], setup.missing ?? []),
		)(args);
	}
	const issue = {
		...DEFAULT_ISSUE,
		...setup.issue,
		...setup.issues?.[args[2] ?? ""],
	};
	const payload = {
		comments: issue.comments.map((body) => ({ body })),
		title: issue.title,
		body: issue.body,
		labels: issue.labels.map((name) => ({ name })),
		parent: issue.parent ? { number: issue.parent } : null,
		subIssues: {
			nodes: issue.subIssues.map((k) => ({
				title: `child ${k.number}`,
				url: `${ISSUES_URL}${k.number}`,
				...k,
			})),
		},
		url: `${ISSUES_URL}${args[2]}`,
		createdAt: issue.createdAt,
		state: issue.state,
	};
	return ghFake(answering(JSON.stringify(payload)))(args);
};

export const host = () => buildHostPorts({ root: shared });

export const decideOn = (
	command: string,
	setup: Gh,
	ports: Record<string, unknown> = {},
) =>
	decide(
		command,
		fakeKitContext({
			...host(),
			fallbackCwd: shared,
			vars: { ...process.env },
			isDir: (p: string) =>
				fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false,
			log: (what: string, detail?: string) =>
				faults.push(detail === undefined ? what : `${what}: ${detail}`),
			gh: ghPort(setup),
			now: () => clock,
			tree: treeAt(shared),
			...ports,
		}),
	);

export const run = (...args: Parameters<typeof decideOn>) => {
	const d = decideOn(...args);
	return d && "passSteps" in d ? null : d;
};

export const verdict = (
	command: string,
	setup: Gh = {},
	ports: Record<string, unknown> = {},
) => (run(command, setup, ports) ? "deny" : "allow");

export const readDenyReason = (command: string, setup: Gh = {}) => {
	const reason = denyOf(run(command, setup));
	if (reason === undefined) throw new Error(`expected a deny for: ${command}`);
	return reason;
};

export const buildNewest = (body: string, more: Gh = {}): Gh => ({
	...more,
	issue: { ...more.issue, comments: [body] },
});

export const writeTracker = (config: object) =>
	fs.writeFileSync(
		path.join(shared, ".claude", "workflow-core.json"),
		JSON.stringify({ contract: 1, ...config }),
	);

const seededShared = defineTemplate((at) => {
	for (const args of [
		["init", "-q"],
		["commit", "-q", "--allow-empty", "-m", "seed"],
		["update-ref", "refs/remotes/origin/main", "HEAD"],
	])
		execFileSync(
			"git",
			["-c", "user.email=t@t", "-c", "user.name=t", ...args],
			{
				cwd: at,
			},
		);
});

export function setUpIssueClose(): void {
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "issue-close-"));
		shared = path.join(dir, "shared");
		faults = [];
		calls = [];
		clock = 0;
		seededShared.instantiate(shared);
		fs.mkdirSync(path.join(shared, ".claude"), { recursive: true });
		writeTracker({ tracker: "acme/tracker" });
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
}
