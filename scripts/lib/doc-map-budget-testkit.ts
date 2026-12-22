import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach } from "vitest";
import { BUDGET_WORDS } from "../report-doc-map-budget.js";
import {
	buildPrintedAnswer,
	buildRefusedAnswer,
	stubGhRoutes,
} from "./gh-stub.ts";
import { defineTemplate, identityRepoTemplate } from "./git-fixture.ts";
import { fakeIssueBody } from "./issue-body-testkit.ts";
import { runInProcess } from "./run-in-process.js";

const SCRIPT = path.join(__dirname, "../report-doc-map-budget.js");

export const OVER = BUDGET_WORDS + 10_000;

export const TITLE =
	"doc-map §B — drain the entries over the 300-word prose cap";

export const LABEL = "documentation";

const { issuesPage } = require(path.join(__dirname, "gh-issues-fake.js"));

const temps: string[] = [];

const configuredRepo = defineTemplate(identityRepoTemplate);

afterEach(() => {
	for (const t of temps.splice(0))
		fs.rmSync(t, { recursive: true, force: true });
});

const mapDoc = (words: number) =>
	[
		"# Doc map",
		"",
		"v1.0 · 22 August 2026",
		"",
		"## Section A — authority register",
		"",
		"| Path | Role | Authority |",
		"",
		"## Section B",
		"",
		Array.from({ length: words - 3 }, (_, i) => `w${i}`).join(" "),
		"",
		"## Section C — question routes",
		"",
		"padding words that must not be counted",
		"",
	].join("\n");

export const prose = (n: number) =>
	Array.from({ length: n }, (_, i) => `p${i}`).join(" ");

export const entryMapDoc = (n: number) =>
	[
		"# Doc map",
		"",
		"v1.0 · 22 August 2026",
		"",
		"## Section A — authority register",
		"",
		"| Path | Role | Authority |",
		"",
		"## Section B",
		"",
		prose(OVER),
		"",
		...Array.from({ length: n }, (_, i) => [
			`### B${i + 1} · E${i + 1}`,
			"",
			"- **Owner:** x",
			"",
			"body",
			"",
		]).flat(),
		"## Section C — question routes",
		"",
		"padding words that must not be counted",
		"",
	].join("\n");

export function fixture(opts: {
	words: number;
	ghIssueList: unknown;
	existingBody?: string;
	mapText?: string;
	historyCommits?: { mapText: string; daysAgo: number }[];
	ghEditExitCode?: number;
	ghRefuses?: boolean;
}) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "b-budget-"));
	temps.push(root);
	if (opts.historyCommits) configuredRepo.instantiate(root);

	fs.mkdirSync(path.join(root, "docs"), { recursive: true });
	fs.writeFileSync(
		path.join(root, "docs", "doc-map.md"),
		opts.mapText ?? mapDoc(opts.words),
	);

	if (opts.historyCommits) {
		const git = (args: string[], env?: Record<string, string>) =>
			execFileSync("git", args, {
				cwd: root,
				encoding: "utf8",
				env: { ...process.env, ...env },
			});
		for (const c of opts.historyCommits) {
			fs.writeFileSync(path.join(root, "docs", "doc-map.md"), c.mapText);
			const date = new Date(
				Date.now() - c.daysAgo * 24 * 60 * 60 * 1000,
			).toISOString();
			git(["add", "--", "docs/doc-map.md"]);
			git(["commit", "-qm", `map at ${c.daysAgo}d`, "--", "docs/doc-map.md"], {
				GIT_AUTHOR_DATE: date,
				GIT_COMMITTER_DATE: date,
			});
		}
		fs.writeFileSync(
			path.join(root, "docs", "doc-map.md"),
			opts.mapText ?? mapDoc(opts.words),
		);
	}

	const issueBody = fakeIssueBody(root, opts.existingBody);

	return {
		root,
		argvLog: path.join(root, "gh-argv.log"),
		issueBody,
		issues: issuesPage(opts.ghIssueList, { state: "open", label: LABEL }),
		ghEditExitCode: opts.ghEditExitCode ?? 0,
		ghRefuses: opts.ghRefuses ?? false,
	};
}

const stubGh = (fx: ReturnType<typeof fixture>) =>
	stubGhRoutes(
		fx.root,
		{
			[`repos/*/issues?state=open&per_page=100&labels=${LABEL}`]:
				buildPrintedAnswer(fx.issues),
			"issue view*": buildPrintedAnswer(fx.issueBody.body()),
			"issue create*": buildPrintedAnswer(
				"https://github.com/o/r/issues/999\n",
			),
			"issue edit*": fx.ghEditExitCode
				? {
						...buildRefusedAnswer("label edit refused"),
						status: fx.ghEditExitCode,
					}
				: buildPrintedAnswer(),
		},
		{ log: fx.argvLog, failing: fx.ghRefuses },
	);

export function run(fx: ReturnType<typeof fixture>, ...args: string[]) {
	const r = runInProcess(SCRIPT, args, {
		cwd: fx.root,
		env: {
			...process.env,
			...stubGh(fx).env,
			WFC_ISSUE_BODY: fx.issueBody.script,
		},
	});
	return { code: r.status, output: r.stdout + r.stderr };
}

export const openIssue = (takes: string) => [
	{
		number: 42,
		title: TITLE,
		labels: ["documentation", takes],
	},
];
