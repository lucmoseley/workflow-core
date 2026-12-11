import { readJson } from "./file-read.js";
import { spawnGitSync } from "./git.js";
import { asObject } from "./json-shape.mts";
import { readJsonl } from "./jsonl.js";

const SHA = "[0-9a-f]{40}(?:[0-9a-f]{24})?";
const OBJECT_NAME = new RegExp(`\\b${SHA}\\b`, "g");
const MISSING_LINE = new RegExp(
	`^(?:missing \\w+ |error: Could not read |\\s+to\\s+\\w+\\s+)(${SHA})$`,
);
const BROKEN_FROM = new RegExp(`^broken link from\\s+\\w+\\s+${SHA}$`);

interface FsckRun {
	repo: string;
	ts: string;
	status: number | null;
	out: string;
}

export type Recheck =
	| { kind: "none" }
	| { kind: "unrun"; named: string[] }
	| { kind: "ran"; missing: string[] };

export type FsckFailure = FsckRun & { unexplained: number; recheck: Recheck };

function newestFailingRuns(log: string): FsckRun[] {
	const rows =
		readJsonl(log, (line: string) => line.includes('"event":"fsck"'))?.rows ??
		[];
	const newest = new Map<string, FsckRun & { ok: boolean }>();
	for (const row of rows) {
		if (row.event !== "fsck" || typeof row.repo !== "string") continue;
		newest.set(row.repo, {
			repo: row.repo,
			ts: String(row.ts),
			ok: row.ok === true,
			status: typeof row.status === "number" ? row.status : null,
			out: typeof row.out === "string" ? row.out : "",
		});
	}
	return [...newest.values()]
		.filter((r) => !r.ok)
		.map(({ ok: _, ...run }) => run);
}

function readMissingNames(out: string) {
	const lines = out.split("\n").filter((l) => l.trim() !== "");
	const named = new Set(lines.flatMap((l) => l.match(MISSING_LINE)?.[1] ?? []));
	const unexplained = lines.filter((l) => {
		if (MISSING_LINE.test(l) || BROKEN_FROM.test(l)) return false;
		const ids = l.match(OBJECT_NAME) ?? [];
		return ids.length === 0 || ids.some((id) => !named.has(id));
	}).length;
	return { named: [...named], unexplained };
}

function missingNow(repo: string, ids: string[]): string[] | null {
	const r = spawnGitSync(["-C", repo, "cat-file", "--batch-check"], {
		input: `${ids.join("\n")}\n`,
		encoding: "utf8",
	});
	if (r.error || r.status !== 0) return null;
	return String(r.stdout)
		.split("\n")
		.filter((l) => l.endsWith(" missing"))
		.map((l) => l.slice(0, -" missing".length));
}

function recheck(run: FsckRun): FsckFailure | null {
	const { named, unexplained } = readMissingNames(run.out);
	if (named.length === 0)
		return { ...run, unexplained, recheck: { kind: "none" } };
	const missing = missingNow(run.repo, named);
	if (missing === null)
		return { ...run, unexplained, recheck: { kind: "unrun", named } };
	if (missing.length === 0 && unexplained === 0) return null;
	return { ...run, unexplained, recheck: { kind: "ran", missing } };
}

export function readFsckFailures(log: string, seen: Record<string, string>) {
	const fresh: FsckFailure[] = [];
	const stamp: Record<string, string> = {};
	for (const run of newestFailingRuns(log)) {
		if (seen[run.repo] === run.ts) {
			stamp[run.repo] = run.ts;
			continue;
		}
		const failure = recheck(run);
		if (failure === null) continue;
		fresh.push(failure);
		stamp[run.repo] = run.ts;
	}
	return { fresh, stamp };
}

export function readFsckSeen(
	file: string,
	onUnreadable: (line: string) => void,
): Record<string, string> {
	const got = readJson(file);
	if (got.state === "absent") return {};
	const seen = got.state === "read" ? asObject(got.data) : null;
	if (seen === null) {
		onUnreadable(
			`${file} will not read as the fsck stamp${got.state === "unreadable" ? `: ${got.message}` : ""}; every failing fsck is named again`,
		);
		return {};
	}
	return Object.fromEntries(
		Object.entries(seen).flatMap(([repo, ts]) =>
			typeof ts === "string" ? [[repo, ts]] : [],
		),
	);
}
