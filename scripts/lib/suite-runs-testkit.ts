import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { defineTemplate, setIdentity } from "./git-fixture.ts";

export const SLOW = "scripts/report-slow-test-files.test.ts";
export const OVER_LIMIT = "scripts/check-file-ci-time.test.ts";
export const FAST = "scripts/lib/file-ci-time.test.ts";

export const BATCH = "lander/batch-0";

export const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const commit = (at: string, tag: string, files: string[]) => {
	for (const file of files) {
		fs.mkdirSync(path.dirname(path.join(at, file)), { recursive: true });
		fs.writeFileSync(path.join(at, file), tag);
	}
	git(at, "add", ".");
	git(at, "commit", "-qm", tag);
	git(at, "tag", tag);
};

const REPO = defineTemplate((at) => {
	git(at, "init", "-q", "-b", "main");
	setIdentity(at);
	git(at, "remote", "add", "origin", ".");
	commit(at, "uncut", [SLOW, OVER_LIMIT, FAST]);
	commit(at, "cut", [SLOW]);
	git(at, "update-ref", "refs/remotes/origin/main", "main");
	git(at, "checkout", "-q", "-b", "side");
	commit(at, "dropped", ["side.md"]);
	git(at, "checkout", "-q", "main");
});

type Tag = "uncut" | "cut" | "dropped";

const shas = new Map<Tag, string>();

export function writeReport(
	reports: string,
	root: string,
	runId: string,
	files: Record<string, number | null>,
) {
	const shard = path.join(reports, runId, "vitest-report-1");
	fs.mkdirSync(shard, { recursive: true });
	const testResults = Object.entries(files).map(([file, seconds]) => ({
		name: path.join(root, file),
		...(seconds === null ? {} : { duration: seconds * 1000 }),
		status: "passed",
		assertionResults: [],
	}));
	fs.writeFileSync(
		path.join(shard, "vitest-1.json"),
		JSON.stringify({ testResults }),
	);
}

export function buildSuiteRuns(dir: string) {
	const repo = REPO.instantiate(path.join(dir, "repo"));
	const reports = path.join(dir, "reports");
	const runs: { databaseId: number; headBranch: string; headSha: string }[] =
		[];
	const readSha = (tag: Tag) => {
		const sha = shas.get(tag) ?? git(repo, "rev-parse", tag);
		shas.set(tag, sha);
		return sha;
	};
	const writeRun = (
		runId: string,
		files: Record<string, number | null>,
		{ at = "cut", branch = "main" }: { at?: Tag; branch?: string } = {},
	) => {
		runs.push({
			databaseId: Number(runId),
			headBranch: branch,
			headSha: readSha(at),
		});
		writeReport(reports, repo, runId, files);
		fs.writeFileSync(path.join(reports, "runs.json"), JSON.stringify(runs));
	};
	return { repo, reports, writeRun };
}
