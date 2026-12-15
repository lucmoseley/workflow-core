import fs from "node:fs";
import path from "node:path";
import type { appendRun } from "./commit-runs.mts";
import { readJsonl } from "./jsonl.js";

type CommitRun = Parameters<typeof appendRun>[1];

export function readRuns(dir: string): CommitRun[] {
	if (!fs.existsSync(dir)) return [];
	return fs
		.readdirSync(dir)
		.filter((n) => /^\d{4}-\d{2}\.jsonl$/.test(n))
		.sort()
		.flatMap(
			(n) =>
				(readJsonl(path.join(dir, n))?.rows ?? []) as unknown as CommitRun[],
		);
}

export function readProjectRuns(configDir: string): CommitRun[] {
	const projects = path.join(configDir, "projects");
	if (!fs.existsSync(projects)) return [];
	return fs
		.readdirSync(projects)
		.flatMap((p) => readRuns(path.join(projects, p, "commit-runs")));
}
