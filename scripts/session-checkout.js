#!/usr/bin/env node
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { isBackgroundJob } = require("./lib/job-paths.js");
const { caught } = require("./lib/caught.js");
const { buildWaysOut } = require("./lib/orphan-filings.js");
const { claudeBin } = require("./lib/claude-bin.js");
const { parseOrCode } = require("./lib/cli-args.js");
const { describeAge } = require("./lib/level-main.js");
const { CheckoutError } = require("./lib/checkout-repo.js");
const { attach, relink, warm } = require("./lib/dep-store.js");
const { cut, land, launchDir, reopen } = require("./lib/session-checkout.js");
const {
	readReported,
	reap,
	reportedRecordOf,
	buildRestoreSteps,
	renderSteps,
	selectChanged,
	writeReported,
} = require("./lib/worktree-reaper.js");
const { buildSeatEnv } = require("./lib/seat-claude.js");
const { REMOTE, VERIFIED_REF } = require("./lib/landing-refs.js");
const { scriptPath } = require("./lib/script-path.js");
const { childStatus } = require("./lib/signal-status.js");
const { fromEnv } = require("./lib/session-id.js");
const { noop } = require("./lib/noop.js");
const { writeFd } = require("./lib/write-fd.js");

/** @type {import("./lib/cli-args.js").CliSpec} */
const CLI = {
	usage: `usage: node ${scriptPath("session-checkout.js")} cut <session-name> | launch-dir [--no-build] [--into <worktree>] <prompt> | warm [--changes-only] | attach [<worktree>] | relink | land [--review <main-sha> <guard>…] | reap [--changes-only] | reopen <job-id>`,
	commands: {
		cut: {
			usage: `usage: node ${scriptPath("session-checkout.js")} cut <session-name>`,
			min: 1,
		},
		"launch-dir": {
			usage: `usage: node ${scriptPath("session-checkout.js")} launch-dir [--no-build] [--into <worktree>] <prompt>`,
			min: 1,
			flags: { "--no-build": "boolean", "--into": "value" },
		},
		warm: {
			usage: `usage: node ${scriptPath("session-checkout.js")} warm [--changes-only]`,
			flags: { "--changes-only": "boolean" },
		},
		attach: {
			usage: `usage: node ${scriptPath("session-checkout.js")} attach [<worktree>]`,
			max: 1,
		},
		relink: {
			usage: `usage: node ${scriptPath("session-checkout.js")} relink`,
		},
		land: {
			usage: `usage: node ${scriptPath("session-checkout.js")} land [--review <main-sha> <guard>…]`,
			max: Number.POSITIVE_INFINITY,
			flags: { "--review": "value" },
		},
		reap: {
			usage: `usage: node ${scriptPath("session-checkout.js")} reap [--changes-only]`,
			flags: { "--changes-only": "boolean" },
		},
		reopen: {
			usage: `usage: node ${scriptPath("session-checkout.js")} reopen <job-id>`,
			min: 1,
		},
	},
};

/**
 * @param {Exclude<ReturnType<typeof reap>, { busy: number | null }>} r
 * @param {string[]} cleared
 * @returns {string[]}
 */
function renderReaped(r, cleared) {
	const name = (/** @type {string} */ dir) => path.basename(dir);
	/** @type {[string[], string][]} */
	const counted = [
		[r.removed, "removed landed worktree"],
		[r.pruned, "pruned stale registration"],
		[r.strays, "removed unregistered directory"],
		[r.stores, "removed unlinked dependency store"],
		[r.landerRemoved, "removed dead lander's worktree"],
		[r.closed, "closed orphaned-edit filing"],
	];
	return [
		...(r.fetchFailed
			? [
					`fetching main and the queue refs failed, so ${VERIFIED_REF} may be stale and read more work as unlanded: ${r.fetchFailed}`,
				]
			: []),
		...counted.flatMap(([items, what]) =>
			items.length > 0
				? [
						`${what}${items.length === 1 ? "" : "s"}: ${items.map(name).join(", ")}`,
					]
				: [],
		),
		...r.archived.map(
			(a) =>
				`archived stranded worktree: ${name(a.path)} — idle ${describeAge(a.idleMs)}, its session gone and its ticket closed or unnamed; HEAD kept at ${a.ref}. Restore with \`${renderSteps(
					[
						{ program: "git", args: ["worktree", "add", a.path, a.ref] },
						...buildRestoreSteps(a.path, a),
					],
				)}\``,
		),
		...r.unfinished.map(
			(s) =>
				`stranded: ${name(s.dir)} — ${[
					s.dirty > 0
						? `${s.dirty} uncommitted path${s.dirty === 1 ? "" : "s"}`
						: "",
					s.unlanded > 0
						? `${s.unlanded} commit${s.unlanded === 1 ? "" : "s"} on neither ${VERIFIED_REF} nor its queue ref`
						: "",
				]
					.filter(Boolean)
					.join(
						", ",
					)}; idle ${describeAge(s.idleMs)}; last commit ${s.last} — ${
					s.filed
						? `its orphaned-edit issue ${s.filed} carries the decision`
						: `${s.unread ? `its ticket would not read (${s.unread}), so it is kept` : "its session is gone"}: land it with \`${buildWaysOut(s.dir).land}\`, or, judged worthless, \`${buildWaysOut(s.dir).remove}\``
				}`,
		),
		...cleared.map((dir) => `no longer stranded: ${name(dir)}`),
		...r.landerRefs.map(
			(ref) => `a dead lander's HEAD was on no ref, so it is kept at ${ref}`,
		),
		...r.landerKept.map(
			(t) =>
				`kept lander worktree: ${t.dir} — ${t.why}; look through it, then \`${buildWaysOut(t.dir).remove}\``,
		),
		...r.unregistered.map(
			(dir) =>
				`unregistered checkout: ${name(dir)} has a .git file but no registration, so git cannot read its uncommitted work — look through it, then remove it by hand`,
		),
		...(r.pressure
			? [
					`disk low: ${r.pressure}, so ended jobs' worktrees went without their 3-day keep (workflow-core#4366) and the shared compile cache was cleared (workflow-core#7836); \`node ${scriptPath("session-checkout.js")} reopen <job-id>\` rebuilds a removed one`,
				]
			: []),
		...r.failed.map((f) => `could not reap ${f}`),
	];
}

/**
 * workflow-core#7438
 * @param {string} cwd
 * @param {Exclude<ReturnType<typeof reap>, { busy: number | null }>} r
 */
function reportChanges(cwd, r) {
	const file = reportedRecordOf(cwd);
	const { reported, unreadable } = readReported(file);
	const changed = selectChanged(r, reported);
	const archived = new Set(r.archived.map((a) => a.path));
	return {
		lines: [
			...(unreadable === null
				? []
				: [
						`${file} will not parse (${unreadable}), so every stranded worktree prints again`,
					]),
			...renderReaped(
				{
					...r,
					unfinished: changed.unfinished,
					landerKept: changed.landerKept,
				},
				changed.cleared.filter((dir) => !archived.has(dir)),
			),
		],
		save: () => writeReported(file, changed.reported),
	};
}

/**
 * workflow-core#5501
 * @param {NodeJS.ProcessEnv} env
 */
function renderLandHandOff(env) {
	const wait = `node ${scriptPath("landing-status.js")} --wait`;
	return isBackgroundJob(env)
		? `In a background job, end on \`result:\`, naming these commits as queued for the lander, not on main; a drop goes to the lander's own \`Fix queue/<name>\` ticket. Only where your next step needs them on main, wait with \`${wait} --for "<that step>"\`.`
		: `Wait on its outcome with \`${wait}\`, run in the background (\`run_in_background\`): it exits the moment the lander lands or drops it, so no timer is guessed.`;
}

const WARMED = {
	built: ", built now",
	standing: "",
	building: ", which another process is building",
};

/**
 * @param {ReturnType<typeof warm>} made
 * @param {boolean} changesOnly
 * @returns {string | null}
 */
function renderWarmed(made, changesOnly) {
	if (made === null)
		return `session checkout: no lockfile on ${VERIFIED_REF}, so no store is warmed\n`;
	if (made.state === "standing" && changesOnly) return null;
	return `session checkout: ${VERIFIED_REF}'s lockfile uses ${made.store}${WARMED[made.state]}\n`;
}

/** @type {Record<string, (named: string | undefined, flags: Record<string, string | true>, positionals: string[]) => number | void>} */
const RUN = {
	cut: (named) => {
		if (named === undefined) throw new Error("cut names no session");
		writeFd(1, `${cut(process.cwd(), named, { holder: fromEnv() }).dir}\n`);
	},
	"launch-dir": (named, flags) => {
		if (named === undefined) throw new Error("launch-dir names no prompt");
		const noBuild = flags["--no-build"] === true;
		const into = flags["--into"];
		writeFd(
			1,
			`${launchDir(process.cwd(), named, {
				noBuild,
				...(typeof into === "string" ? { into } : {}),
			})}\n`,
		);
	},
	warm: (_named, flags) => {
		const line = renderWarmed(
			warm(process.cwd()),
			flags["--changes-only"] === true,
		);
		if (line !== null) writeFd(2, line);
	},
	attach: (named) => {
		const made = attach(path.resolve(named ?? process.cwd()));
		writeFd(
			2,
			made.store === null
				? `session checkout: ${made.dir} has no lockfile, so nothing is attached\n`
				: `session checkout: ${made.dir} uses ${made.store}${made.built ? ", built now" : ""}\n`,
		);
	},
	relink: () => {
		const made = relink(process.cwd());
		if (made.store !== null)
			writeFd(
				2,
				`session checkout: ${made.dir}'s lockfile changed, so it now uses ${made.store}\n`,
			);
	},
	land: (_named, flags, guards) => {
		const at = flags["--review"];
		if ((typeof at === "string") !== guards.length > 0) {
			writeFd(
				2,
				`land takes guards only with --review <main-sha>, and --review needs at least one guard\n\n${CLI.commands?.land?.usage}\n`,
			);
			return 2;
		}
		const review = typeof at === "string" ? { at, guards } : null;
		const made = land(process.cwd(), review);
		const mergedIn = review
			? `, ${review.at} merged in first with ${guards.length} row(s) re-anchored`
			: `, ${VERIFIED_REF} merged in first`;
		writeFd(
			2,
			made.pushed
				? `session checkout: pushed ${made.head} to ${made.queue}${made.merged ? mergedIn : ""}${made.rangeMs === null ? "" : `; the range run passed in ${Math.round(made.rangeMs / 1000)} s`}\n${made.lander}\nIt has not landed: the queue lander moves main to it once the full suite passes. ${renderLandHandOff(process.env)}\n`
				: `session checkout: nothing to land — every commit of ${made.dir}'s HEAD is on ${VERIFIED_REF} or ${REMOTE}/${made.queue} already\n`,
		);
		return 0;
	},
	reap: (_named, flags) => {
		const r = reap(process.cwd());
		if ("busy" in r) {
			writeFd(
				2,
				`session checkout: a reap pass is running already${r.busy ? ` (pid ${r.busy})` : ""}\n`,
			);
			return;
		}
		const report =
			flags["--changes-only"] === true
				? reportChanges(process.cwd(), r)
				: { lines: renderReaped(r, []), save: noop };
		for (const line of report.lines) writeFd(2, `session checkout: ${line}\n`);
		report.save();
		if (r.failed.length > 0)
			throw new Error(
				`${r.failed.length} item${r.failed.length === 1 ? "" : "s"} could not be reaped, named above — clear what each names; the next pass tries again`,
			);
	},
	reopen: (named) => {
		if (named === undefined) throw new Error("reopen names no job");
		const made = reopen(process.cwd(), named);
		writeFd(
			2,
			{
				standing: `session checkout: ${made.dir} is still there\n`,
				rebuilt: `session checkout: rebuilt ${made.dir} at its recorded sha\n`,
				"rebuilt with changes": `session checkout: rebuilt ${made.dir} at its recorded sha, with the uncommitted changes the reaper archived\n`,
			}[made.outcome],
		);
		const env = buildSeatEnv(process.env, made.seat);
		const r = spawnSync(claudeBin(env), ["attach", named], {
			stdio: "inherit",
			env,
		});
		if (r.error) throw r.error;
		return childStatus(r.status, r.signal, 1);
	},
};

/**
 * @param {string[]} [argv]
 * @returns {number}
 */
function main(argv = process.argv.slice(2)) {
	const parsed = parseOrCode(argv, CLI);
	if (typeof parsed === "number") return parsed;
	try {
		const command = RUN[String(parsed.command)];
		if (command === undefined)
			throw new Error(`no run for command ${parsed.command}`);
		return (
			command(parsed.positionals[0], parsed.flags, parsed.positionals) ?? 0
		);
	} catch (err) {
		const why = caught(err).message.trim();
		writeFd(
			2,
			`session checkout: ${err instanceof CheckoutError ? why : `failed: ${why}`}\n`,
		);
		return 1;
	}
}

if (require.main === module) process.exitCode = main();

module.exports = { main };
