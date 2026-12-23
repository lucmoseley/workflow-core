import path from "node:path";
import { claudeBin } from "./claude-bin.js";
import type { Parsed } from "./cli-args.js";
import { flagValue } from "./cli-args.js";
import { dataOrThrow, readJson } from "./file-read.js";
import { readRegisteredGuardSubjects } from "./guard-fires.js";
import { asObject } from "./json-shape.mts";
import type { ArmRuns } from "./removal-report.mts";
import { parseParts, partLines, scoreParts } from "./removal-report.mts";
import type { Ports } from "./run-arm.js";
import {
	fail,
	PARTS_USAGE,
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

const buildTotals = ({ launched, runs, acceptance }: ArmRuns) => ({
	launched,
	scored: runs.length,
	acceptance,
	meanMinutes: meanOf(runs.map((r) => r.minutes)),
	meanRefusals: meanOf(
		runs.map((r) => Object.values(r.refusals).reduce((sum, n) => sum + n, 0)),
	),
});

const oneDecimal = (n: number | null) => (n === null ? "-" : n.toFixed(1));

const totalsLine = (name: string, t: ReturnType<typeof buildTotals>) =>
	`${name}: ${t.launched} launched, ${t.scored} scored, acceptance ${t.acceptance.passed}/${t.acceptance.judged}, mean ${oneDecimal(t.meanMinutes)} minutes, mean ${oneDecimal(t.meanRefusals)} refusals`;

function armRuns(rows: ReadRow[], removed: boolean): ArmRuns {
	const scored = rows.flatMap(({ row, grades }) =>
		row.score && "score" in row.score
			? [{ row, grades, score: row.score }]
			: [],
	);
	const judged = scored.filter(({ row }) => typeof row.accept === "boolean");
	return {
		launched: rows.length,
		runs: scored.map(({ row, grades, score }) => ({
			id: row.id,
			removed,
			sandbox: row.sandbox,
			grades,
			transcript: row.transcript,
			refusals: { ...score.stop, ...score.deny },
			minutes: row.wallMs === null ? null : row.wallMs / MS_PER_MIN,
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

export function reportParts(p: Ports, { flags, lists }: Parsed): number {
	const roots = new Set((lists["--root"] ?? []).map((r) => path.resolve(r)));
	const planned = [...roots].map((root) => ({ root, plan: readPlan(root) }));
	const [first] = planned;
	const partsFile = flagValue(flags, "--parts");
	const kept = flagValue(flags, "--kept");
	if (!first || !partsFile || !kept)
		return refuseUsage(
			p,
			PARTS_USAGE,
			"parts needs --root, --parts and --kept",
		);
	const parts = parseParts(dataOrThrow(readJson(path.resolve(partsFile))));
	if (typeof parts === "string") return refuseUsage(p, PARTS_USAGE, parts);
	const fault = setupFault(first, planned, kept);
	if (fault) return fail(p, fault);
	const rows = planned.flatMap(({ root }) => readRows(p, root));
	const going = rows.filter(({ row }) => !row.ended);
	if (going.length > 0)
		return fail(
			p,
			`${going.map(({ row }) => row.id).join(", ")} still going; a verdict waits for every launched run to end`,
		);
	const arms = {
		kept: armRuns(
			rows.filter(({ row }) => row.arm === kept),
			false,
		),
		removed: armRuns(
			rows.filter(({ row }) => row.arm !== kept),
			true,
		),
	};
	const { model, effort } = first.plan;
	const batch = {
		model,
		effort,
		kept: buildTotals(arms.kept),
		removed: buildTotals(arms.removed),
	};
	const scored = scoreParts(parts, arms);
	const lines = [
		`${model} at ${effort}; the result holds for this model only`,
		totalsLine("kept", batch.kept),
		totalsLine("removed", batch.removed),
		...scored.flatMap(partLines),
	];
	p.out(
		flags["--json"] === true
			? `${JSON.stringify({ batch, parts: scored }, null, 2)}\n`
			: `${lines.join("\n")}\n`,
	);
	return 0;
}
