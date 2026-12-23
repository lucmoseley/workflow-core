const path = require("node:path");
const { claudeBin } = require("./claude-bin.js");
const { flagValue } = require("./cli-args");
const { dataOrThrow, readJson } = require("./file-read.js");
const { readRegisteredGuardSubjects } = require("./guard-fires.js");
const { asObject } = require("./json-shape.mts");
const { parseParts, partLines, scoreParts } = require("./removal-report.js");
const arm = require("./run-arm.js");

const MS_PER_MIN = 60_000;

/** @typedef {import("./run-arm.js").Ports} Ports */
/** @typedef {import("./removal-report.js").ArmRuns} ArmRuns */
/** @typedef {{ row: ReturnType<typeof arm.readRun>, grades: Record<string, unknown> | null }} ReadRow */
/** @typedef {{ root: string, plan: ReturnType<typeof arm.readPlan> }} Planned */

/** @param {Planned} planned */
const setupOf = ({ plan }) =>
	JSON.stringify([
		plan.model,
		plan.effort,
		plan.audit?.dir,
		[...new Set(plan.runs.map((r) => `${r.arm}=${r.rev}`))].sort(),
	]);

/**
 * @param {Planned[]} planned
 * @param {string} kept
 * @returns {string | null}
 */
function setupFault(planned, kept) {
	const loose = planned.find(({ plan }) => !plan.audit);
	if (loose)
		return `${loose.root} was planned with no --audit, so its sessions count towards no audit's stop`;
	const [first] = planned;
	const other = planned.find((p) => first && setupOf(p) !== setupOf(first));
	if (other)
		return `${other.root} differs from ${first?.root} in model, effort, audit or arms; a result holds for one of each`;
	return first?.plan.runs.some((r) => r.arm === kept)
		? null
		: `no arm is named ${kept}`;
}

/** @param {(number | null)[]} values */
function meanOf(values) {
	const known = values.filter((v) => v !== null);
	return known.length === 0
		? null
		: known.reduce((sum, v) => sum + v, 0) / known.length;
}

/** @param {ArmRuns} runs */
const totalsOf = ({ launched, runs, acceptance }) => ({
	launched,
	scored: runs.length,
	acceptance,
	meanMinutes: meanOf(runs.map((r) => r.minutes)),
	meanRefusals: meanOf(
		runs.map((r) => Object.values(r.refusals).reduce((sum, n) => sum + n, 0)),
	),
});

/** @param {number | null} n */
const oneDecimal = (n) => (n === null ? "-" : n.toFixed(1));

/** @param {string} name @param {ReturnType<typeof totalsOf>} t */
const totalsLine = (name, t) =>
	`${name}: ${t.launched} launched, ${t.scored} scored, acceptance ${t.acceptance.passed}/${t.acceptance.judged}, mean ${oneDecimal(t.meanMinutes)} minutes, mean ${oneDecimal(t.meanRefusals)} refusals`;

/**
 * @param {ReadRow[]} rows
 * @param {boolean} removed
 * @returns {ArmRuns}
 */
function armRuns(rows, removed) {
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

/**
 * @param {Ports} p
 * @param {import("./cli-args").Parsed} parsed
 */
function reportParts(p, { flags, lists }) {
	const roots = [
		...new Set((lists["--root"] ?? []).map((r) => path.resolve(r))),
	];
	const partsFile = flagValue(flags, "--parts");
	const kept = flagValue(flags, "--kept");
	if (roots.length === 0 || !partsFile || !kept)
		return arm.refuseUsage(
			p,
			arm.PARTS_USAGE,
			"parts needs --root, --parts and --kept",
		);
	const parts = parseParts(dataOrThrow(readJson(path.resolve(partsFile))));
	if (typeof parts === "string")
		return arm.refuseUsage(p, arm.PARTS_USAGE, parts);
	const planned = roots.map((root) => ({ root, plan: arm.readPlan(root) }));
	const fault = setupFault(planned, kept);
	if (fault) return arm.fail(p, fault);
	const subjects = readRegisteredGuardSubjects(p.hostRoot());
	const rows = planned.flatMap(({ root }) => {
		const recs = arm.readLaunched(root);
		const states = arm.readStatesByConfigDir(p, recs, claudeBin(p.env));
		const grades = asObject(
			dataOrThrow(readJson(path.join(root, "grades.json"))),
		);
		return recs.map((rec) => ({
			row: arm.readRun(p, rec, states, subjects),
			grades: asObject(grades?.[rec.id]),
		}));
	});
	const going = rows.filter(({ row }) => !row.ended);
	if (going.length > 0)
		return arm.fail(
			p,
			`${going.map(({ row }) => row.id).join(", ")} still going; a verdict waits for every launched run to end`,
		);
	const runsWhere = (/** @type {boolean} */ removed) =>
		armRuns(
			rows.filter(({ row }) => (row.arm !== kept) === removed),
			removed,
		);
	const arms = { kept: runsWhere(false), removed: runsWhere(true) };
	const scored = scoreParts(parts, arms);
	const [{ plan }] = /** @type {[Planned, ...Planned[]]} */ (planned);
	const batch = {
		model: plan.model,
		effort: plan.effort,
		kept: totalsOf(arms.kept),
		removed: totalsOf(arms.removed),
	};
	p.out(
		flags["--json"] === true
			? `${JSON.stringify({ batch, parts: scored }, null, 2)}\n`
			: `${[
					`${plan.model} at ${plan.effort}; the result holds for this model only`,
					totalsLine("kept", batch.kept),
					totalsLine("removed", batch.removed),
					...scored.flatMap(partLines),
				].join("\n")}\n`,
	);
	return 0;
}

module.exports = { reportParts };
