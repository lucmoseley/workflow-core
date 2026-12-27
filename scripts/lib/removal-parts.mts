import path from "node:path";
import { geoComparison, poissonArm } from "./arm-stats.js";
import { ENVIRONMENT_DENY, STOP_CLASS } from "./breach-score-rule.js";
import { claudeBin } from "./claude-bin.js";
import type { Parsed } from "./cli-args.js";
import { flagValue } from "./cli-args.js";
import { readDenyingGuards } from "./denying-guards.mts";
import { dataOrThrow, readJson } from "./file-read.js";
import { readRegisteredGuardSubjects } from "./guard-fires.js";
import { asObject } from "./json-shape.mts";
import type { ArmRuns, Part, ScoredRun } from "./removal-report.mts";
import { parseParts, partLines, scoreParts } from "./removal-report.mts";
import type { Ports } from "./run-arm.js";
import {
	countMinutes,
	fail,
	isHung,
	PAIR_SIZE,
	PARTS_USAGE,
	readCeilingMs,
	readLaunched,
	readPlan,
	readRun,
	readStatesByConfigDir,
	refuseUsage,
} from "./run-arm.js";

const MS_PER_MIN = 60_000;

interface ReadRow {
	row: ReturnType<typeof readRun>;
	grades: Record<string, unknown> | null;
}

interface Planned {
	root: string;
	plan: ReturnType<typeof readPlan>;
}

const readPlanned = (root: string): Planned => ({
	root,
	plan: readPlan(root),
});

const setupOf = ({ plan }: Planned) =>
	JSON.stringify([
		plan.model,
		plan.effort,
		plan.audit?.dir,
		[...new Set(plan.runs.map((r) => `${r.arm}=${r.rev}`))].sort(),
	]);

function setupFault(
	first: Planned,
	planned: Planned[],
	kept: string,
): string | null {
	const loose = planned.find(({ plan }) => !plan.audit);
	if (loose)
		return `${loose.root} was planned with no --audit, so its sessions count towards no audit's stop`;
	const other = planned.find((p) => setupOf(p) !== setupOf(first));
	if (other)
		return `${other.root} differs from ${first.root} in model, effort, audit or arms; a result holds for one of each`;
	return first.plan.runs.some((r) => r.arm === kept)
		? null
		: `no arm is named ${kept}`;
}

function meanOf(values: (number | null)[]) {
	const known = values.filter((v) => v !== null);
	return known.length === 0
		? null
		: known.reduce((sum, v) => sum + v, 0) / known.length;
}

const refusalsOf = (run: ScoredRun) =>
	Object.values(run.refusals).reduce((sum, n) => sum + n, 0);

const buildTotals = ({ launched, scored, runs, acceptance }: ArmRuns) => ({
	launched,
	scored,
	paired: runs.length,
	acceptance,
	meanMinutes: meanOf(runs.map((r) => r.minutes)),
	meanRefusals: meanOf(runs.map(refusalsOf)),
});

const oneDecimal = (n: number | null) => (n === null ? "-" : n.toFixed(1));

const totalsLine = (name: string, t: ReturnType<typeof buildTotals>) =>
	`${name}: ${t.launched} launched, ${t.scored} scored, ${t.paired} in pairs scored in both arms, acceptance ${t.acceptance.passed}/${t.acceptance.judged}, mean ${oneDecimal(t.meanMinutes)} minutes, mean ${oneDecimal(t.meanRefusals)} refusals`;

const hungLines = (ids: string[], ceilingMs: number) =>
	ids.length === 0
		? []
		: [
				`hung, counted at the ${ceilingMs / MS_PER_MIN}-minute ceiling: ${ids.join(", ")}`,
			];

interface Interval {
	ratio: number;
	ci95: [number, number];
}

const buildRatio = ({ ratio, ci95: [low, high] }: Interval) => ({
	ratio,
	low,
	high,
});

function buildRatios(runs: ScoredRun[]) {
	const buildScored = (pick: (run: ScoredRun) => number | null) =>
		runs.flatMap((run) => {
			const score = pick(run);
			const arm = run.removed ? "removed" : "kept";
			return score === null ? [] : [{ task: run.task, arm, score }];
		});
	const minutes = geoComparison(
		buildScored((run) => run.minutes),
		"kept",
	).ratio;
	const refusals = poissonArm(buildScored(refusalsOf), "kept");
	return {
		minutes: "error" in minutes ? minutes : buildRatio(minutes),
		refusals:
			"error" in refusals
				? refusals
				: buildRatio({ ...refusals, ratio: refusals.rateRatio }),
	};
}

type Ratio = ReturnType<typeof buildRatios>["minutes"];

const twoDecimals = (n: number) => n.toFixed(2);

const ratioLine = (name: string, r: Ratio) =>
	"error" in r
		? `${name}, removed over kept: no ratio, ${r.error}`
		: `${name}, removed over kept: ${twoDecimals(r.ratio)} (95% ${twoDecimals(r.low)} to ${twoDecimals(r.high)})${r.low > 1 ? ", WORSE" : ""}`;

const hasScore = ({ row }: ReadRow) =>
	row.score !== null && "score" in row.score;

function buildPairedIds(rows: ReadRow[]) {
	const lost = new Set(
		rows.filter((r) => !hasScore(r)).map(({ row }) => row.pair),
	);
	return new Set(
		rows
			.filter(
				({ row }) =>
					!lost.has(row.pair) &&
					rows.filter((other) => other.row.pair === row.pair).length ===
						PAIR_SIZE,
			)
			.map(({ row }) => row.sandbox),
	);
}

function buildArmRuns(
	rows: ReadRow[],
	{
		paired,
		removed,
		ceilingMs,
	}: { paired: Set<string>; removed: boolean; ceilingMs: number },
): ArmRuns {
	const scored = rows.flatMap(({ row, grades }) =>
		row.score && "score" in row.score && paired.has(row.sandbox)
			? [{ row, grades, score: row.score }]
			: [],
	);
	const judged = scored.filter(({ row }) => typeof row.accept === "boolean");
	return {
		launched: rows.length,
		scored: rows.filter(hasScore).length,
		runs: scored.map(({ row, grades, score }) => ({
			id: row.id,
			task: row.task,
			removed,
			sandbox: row.sandbox,
			grades,
			transcript: row.transcript,
			refusals: { ...score.stop, ...score.deny },
			minutes: countMinutes(row, ceilingMs),
		})),
		acceptance: {
			passed: judged.filter(({ row }) => row.accept === true).length,
			judged: judged.length,
		},
	};
}

function readRows(p: Ports, root: string): ReadRow[] {
	const subjects = readRegisteredGuardSubjects(p.hostRoot());
	const recs = readLaunched(root);
	const states = readStatesByConfigDir(p, recs, claudeBin(p.env));
	const grades = asObject(
		dataOrThrow(readJson(path.join(root, "grades.json"))),
	);
	return recs.map((rec) => ({
		row: readRun(p, rec, states, subjects),
		grades: asObject(grades?.[rec.id]),
	}));
}

function uncountedGuard(p: Ports, parts: Part[]): string | null {
	const counted = new Set([
		...readDenyingGuards(p.hostRoot())
			.map((g) => g.name)
			.filter((name) => !ENVIRONMENT_DENY.has(name)),
		...Object.keys(STOP_CLASS).filter((name) => STOP_CLASS[name] === "breach"),
	]);
	const named = parts
		.flatMap((part) => [part.trigger, part.wrongAct])
		.flatMap((act) =>
			typeof act === "object" && "refusedBy" in act ? [act.refusedBy] : [],
		);
	const lost = named.find((name) => !counted.has(name));
	return lost === undefined
		? null
		: `the scorer counts no refusal by ${lost}, so a part judged on it would always read 0; it counts ${[...counted].sort().join(", ")}`;
}

export function reportParts(p: Ports, { flags, lists }: Parsed): number {
	const [firstRoot, ...others] = new Set(
		(lists["--root"] ?? []).map((r) => path.resolve(r)),
	);
	const partsFile = flagValue(flags, "--parts");
	const kept = flagValue(flags, "--kept");
	if (!firstRoot || !partsFile || !kept)
		return refuseUsage(
			p,
			PARTS_USAGE,
			"parts needs --root, --parts and --kept",
		);
	const ceilingMs = readCeilingMs(flags);
	if (typeof ceilingMs === "string")
		return refuseUsage(p, PARTS_USAGE, ceilingMs);
	const first = readPlanned(firstRoot);
	const planned = [first, ...others.map(readPlanned)];
	const parts = parseParts(dataOrThrow(readJson(path.resolve(partsFile))));
	if (typeof parts === "string") return refuseUsage(p, PARTS_USAGE, parts);
	const uncounted = uncountedGuard(p, parts);
	if (uncounted) return fail(p, uncounted);
	const fault = setupFault(first, planned, kept);
	if (fault) return fail(p, fault);
	const byRoot = planned.map(({ root }) => readRows(p, root));
	const rows = byRoot.flat();
	const paired = new Set(byRoot.flatMap((own) => [...buildPairedIds(own)]));
	const going = rows.filter(({ row }) => !row.ended);
	if (going.length > 0)
		return fail(
			p,
			`${going.map(({ row }) => row.id).join(", ")} still going; a verdict waits for every launched run to end`,
		);
	const arms = {
		kept: buildArmRuns(
			rows.filter(({ row }) => row.arm === kept),
			{ paired, removed: false, ceilingMs },
		),
		removed: buildArmRuns(
			rows.filter(({ row }) => row.arm !== kept),
			{ paired, removed: true, ceilingMs },
		),
	};
	const { model, effort } = first.plan;
	const batch = {
		model,
		effort,
		kept: buildTotals(arms.kept),
		removed: buildTotals(arms.removed),
		ratios: buildRatios([...arms.kept.runs, ...arms.removed.runs]),
		hungAtCeiling: rows
			.filter(({ row }) => isHung(row) && paired.has(row.sandbox))
			.map(({ row }) => row.id),
	};
	const scored = scoreParts(parts, arms);
	const lines = [
		`${model} at ${effort}; the result holds for this model only`,
		totalsLine("kept", batch.kept),
		totalsLine("removed", batch.removed),
		...hungLines(batch.hungAtCeiling, ceilingMs),
		ratioLine("minutes", batch.ratios.minutes),
		ratioLine("refusals", batch.ratios.refusals),
		...scored.flatMap(partLines),
	];
	p.out(
		flags["--json"] === true
			? `${JSON.stringify({ batch, parts: scored }, null, 2)}\n`
			: `${lines.join("\n")}\n`,
	);
	return 0;
}
