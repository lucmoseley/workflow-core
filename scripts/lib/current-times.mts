import { caught } from "./caught.js";
import type { Ctx } from "./check.js";
import { fetchShared } from "./checkout-repo.js";
import type { Sweep } from "./file-ci-time.js";
import { SLOW_FILE_RULE } from "./file-ci-time.js";
import { gitOutcome } from "./git.js";
import { VERIFIED_REF } from "./landing-refs.js";
import { brokenError } from "./outcome-error.js";
import { listSuiteRuns, readRuns } from "./sweep-reports.js";

const MAIN = `refs/remotes/${VERIFIED_REF}`;

type Git = (...args: string[]) => string[];

const gitLines =
	(root: string): Git =>
	(...args) => {
		const r = gitOutcome(["-c", "core.quotePath=false", ...args], [], root);
		if (!r.ok) throw brokenError(`git ${args[0]} failed in ${root}: ${r.why}`);
		return r.out.split("\n").filter(Boolean);
	};

function refuseShallow(git: Git, root: string) {
	if (git("rev-parse", "--is-shallow-repository")[0] === "true")
		throw brokenError(
			`${root} is a shallow checkout, so git cannot say which runs are on main: run \`git fetch --unshallow\` there, or give the workflow's checkout \`fetch-depth: 0\`.`,
		);
}

function fetchMain(ctx: Ctx, root: string) {
	try {
		fetchShared(root);
	} catch (e) {
		const err = caught(e);
		ctx.skip(
			`main could not be fetched: ${(String(err.stderr ?? "") || err.message).trim()}`,
		);
	}
}

function buildIsTimeable(git: Git, shaOf: ReadonlyMap<string, string>) {
	const changedSince = new Map<string, ReadonlySet<string>>();
	const filesChangedSince = (run: string) => {
		const known = changedSince.get(run);
		if (known) return known;
		const sha = shaOf.get(run);
		if (sha === undefined) throw new Error(`run ${run} has no known commit`);
		const files = new Set(
			git(
				"log",
				"--format=",
				"--name-only",
				"--no-renames",
				"--diff-merges=combined",
				`${sha}..${MAIN}`,
			),
		);
		changedSince.set(run, files);
		return files;
	};
	return (file: string, run: string) => !filesChangedSince(run).has(file);
}

interface CurrentTimes {
	sweeps: Sweep[];
	shortOf: (readings: number) => string[];
}

export function readCurrentTimes(ctx: Ctx, root: string): CurrentTimes {
	const git = gitLines(root);
	refuseShallow(git, root);
	const listed = listSuiteRuns(ctx);
	if (!ctx.has("--reports")) fetchMain(ctx, root);
	const onMain = new Set(git("rev-list", MAIN));
	const runs = listed.filter((r) => onMain.has(r.sha));
	const isTimeable = buildIsTimeable(
		git,
		new Map(runs.map((r) => [r.id, r.sha])),
	);

	const timed = new Set<string>();
	const sweeps = readRuns(
		ctx,
		runs.map((r) => r.id),
		{
			isTimeable,
			wanted: SLOW_FILE_RULE.readings,
			trimSweep: ({ run, rows }) => {
				for (const { file, seconds } of rows)
					if (seconds !== null) timed.add(file);
				return { run, rows: rows.filter(({ file }) => isTimeable(file, run)) };
			},
		},
	);

	const inTree = new Set(git("ls-tree", "-r", "--name-only", MAIN));
	const readings = Map.groupBy(
		sweeps.flatMap((s) => s.rows.filter((r) => r.seconds !== null)),
		(r) => r.file,
	);
	const shortOf = (wanted: number) =>
		[...timed]
			.filter(
				(file) =>
					inTree.has(file) && (readings.get(file)?.length ?? 0) < wanted,
			)
			.sort();
	return { sweeps, shortOf };
}
