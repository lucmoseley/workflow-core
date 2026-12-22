import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, expect, vi } from "vitest";
import { freshSandbox } from "./arbiter-testkit.ts";
import { checkerFake } from "./checker-run-fake.ts";
import { fileIssueFake } from "./file-issue-fake.ts";
import { defineTemplate, emptyRepoTemplate } from "./git-fixture.ts";
import { fileMorningReview } from "./morning-review-filing.js";
import { morningReviewFixture } from "./morning-review-fixture.ts";

export const sb = freshSandbox();

const fixture = morningReviewFixture(
	sb,
	path.resolve(__dirname, "..", "file-morning-review.js"),
);

const { ghPort, stubRunEnv } = fixture;

export const { ago, readCreated, refillFile, buildRunEnv, seed, stub, wfc } =
	fixture;

beforeEach(() => stubRunEnv());

export const file = async ({
	dryRun = false,
	at,
	envelopes = {},
	answer = () => 0,
	filer,
}: {
	dryRun?: boolean;
	at?: string;
	envelopes?: Record<string, object>;
	answer?: (tracker: string, dryRun: boolean) => number;
	filer?: Parameters<typeof fileMorningReview>[0]["ports"]["file"];
} = {}) => {
	if (at) vi.useFakeTimers({ toFake: ["Date"], now: new Date(at) });
	const gh = ghPort();
	const streams = { stdout: "", stderr: "" };
	try {
		const status = await fileMorningReview({
			tracker: "acme/wfc",
			dryRun,
			ports: {
				now: () => new Date(),
				out: (text: string) => {
					streams.stdout += text;
				},
				err: (text: string) => {
					streams.stderr += text;
				},
				gh,
				file: filer ?? fileIssueFake(gh, "acme/wfc"),
				...checkerFake(envelopes),
				answer,
			},
		});
		return { status, ...streams };
	} finally {
		if (at) vi.useRealTimers();
	}
};

export const reviewAt = async (at: string) => {
	expect((await file({ at })).status).toBe(0);
};

export const appendDecision = (
	root: string,
	at: string,
	issue: number,
	question: string,
) => {
	const repo = `acme/${path.basename(root)}`;
	fs.appendFileSync(
		path.join(root, ".claude", "tmp", "markers", "delegated-decisions.jsonl"),
		`${JSON.stringify({
			at,
			repo,
			issue,
			comment: `https://github.com/${repo}/issues/${issue}#issuecomment-1`,
			question,
			taken: { option: "(A) keep", figure: 52 },
			runnerUp: { option: "(B) drop", figure: 48 },
			rungs: { rulings: "none", web: "none", subagent: "none" },
			stillClose: true,
			reverse: "drop it",
		})}\n`,
	);
};

export const emptyRepo = defineTemplate(emptyRepoTemplate);

export function buildTableRepo() {
	const root = wfc();
	fs.rmSync(path.join(root, ".git"), { recursive: true });
	emptyRepo.instantiate(root);
	const git = (args: string[], env: object = {}) =>
		execFileSync("git", args, {
			cwd: root,
			env: {
				...process.env,
				GIT_AUTHOR_NAME: "T",
				GIT_AUTHOR_EMAIL: "t@example.com",
				GIT_COMMITTER_NAME: "T",
				GIT_COMMITTER_EMAIL: "t@example.com",
				...env,
			},
			encoding: "utf8",
		});
	const table = (...rows: string[]) =>
		[
			"# Standards",
			"",
			"## Primitives",
			"",
			"| Job | Primitive | Exemplar | Rule | Enforcing check |",
			"|---|---|---|---|---|",
			...rows,
			"",
		].join("\n");
	const commit = (text: string, at: string) => {
		fs.mkdirSync(path.join(root, "docs"), { recursive: true });
		fs.writeFileSync(path.join(root, "docs", "code-standards.md"), text);
		git(["add", "docs/code-standards.md"]);
		git(["commit", "-qm", "table", "--date", at], {
			GIT_COMMITTER_DATE: at,
		});
		return git(["rev-parse", "--short", "HEAD"]).trim();
	};
	return { git, table, commit };
}

export const row = (job: string, exemplar = "a.js") =>
	`| ${job} | \`${job}\` | \`${exemplar}\` | §0 | Standards axis criterion |`;
