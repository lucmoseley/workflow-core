import type { Ctx } from "./check.js";
import type { Sweep } from "./file-ci-time.js";
import { SWEEPS_JUDGED } from "./file-ci-time.js";
import { gitOutcome } from "./git.js";
import { VERIFIED_BRANCH, VERIFIED_REF } from "./landing-refs.js";
import { listSuiteRuns, readRuns } from "./sweep-reports.js";

const MAIN = `refs/remotes/${VERIFIED_REF}`;

type Git = (...args: string[]) => string[];

const gitLines =
	(ctx: Ctx, root: string): Git =>
	(...args) => {
		const r = gitOutcome(["-c", "core.quotePath=false", ...args], [], root);
		return r.ok
			? r.out.split("\n").filter(Boolean)
			: ctx.skip(`git ${args[0]} failed in ${root}: ${r.why}`);
	};

function buildCanTime(git: Git, shaOf: ReadonlyMap<string, string>) {
	const changedSince = new Map<string, ReadonlySet<string>>();
	const filesChangedSince = (run: string) => {
		const known = changedSince.get(run);
		if (known) return known;
		const files = new Set(
			git(
				"log",
				"--format=",
				"--name-only",
				"--no-renames",
				"--diff-merges=combined",
				`${shaOf.get(run)}..${MAIN}`,
			),
		);
		changedSince.set(run, files);
		return files;
	};
	return (file: string, run: string) => !filesChangedSince(run).has(file);
}

export interface CurrentTimes {
	sweeps: Sweep[];
	waiting: string[];
	isWaiting: (file: string) => boolean;
}

export function readCurrentTimes(ctx: Ctx, root: string): CurrentTimes {
	const git = gitLines(ctx, root);
	const listed = listSuiteRuns(ctx);
	if (!ctx.has("--reports"))
		git(
			"fetch",
			"--quiet",
			"--no-tags",
			"--no-auto-maintenance",
			"origin",
			`+refs/heads/${VERIFIED_BRANCH}:${MAIN}`,
		);
	const onMain = new Set(git("rev-list", MAIN));
	const runs = listed.filter((r) => onMain.has(r.sha));
	const canTime = buildCanTime(git, new Map(runs.map((r) => [r.id, r.sha])));

	const seen = new Set<string>();
	const sweeps = readRuns(
		ctx,
		runs.map((r) => r.id),
		{
			canTime,
			keep: ({ run, rows }) => {
				for (const { file } of rows) seen.add(file);
				return { run, rows: rows.filter(({ file }) => canTime(file, run)) };
			},
		},
	);

	const inTree = new Set(git("ls-tree", "-r", "--name-only", MAIN));
	const readings = Map.groupBy(
		sweeps.flatMap((s) => s.rows.filter((r) => r.seconds !== null)),
		(r) => r.file,
	);
	const isWaiting = (file: string) =>
		inTree.has(file) && (readings.get(file)?.length ?? 0) < SWEEPS_JUDGED;
	return { sweeps, waiting: [...seen].filter(isWaiting).sort(), isWaiting };
}
