const { caught } = require("./caught.js");
const { parseOrExit } = require("./cli-args.js");
const { claudeBin } = require("./claude-bin.js");
const { ROOT_VARS } = require("./inherited-roots.js");
const { launchAuthRefusal } = require("./launch-auth.js");
const { buildOverflowLaunch } = require("./overflow-key.js");
const {
	buildSeatLabel,
	readDeclaredSeats,
	seatOfLaunch,
} = require("./refill-seats.js");
const { scriptPath } = require("./script-path.js");
const { writeFd } = require("./write-fd.js");

/**
 * @param {string} dir
 * @param {string | undefined} keyVar
 * @returns {{kind: "plan" | "overflow", label: string,
 * overflow?: {settings: string, unset: string[]}} | {why: string}}
 */
function gateOutcome(dir, keyVar) {
	const list = readDeclaredSeats();
	const seat =
		list.errors.length > 0 ? null : seatOfLaunch(list, { dir, keyVar });
	if (!seat || "why" in seat) {
		const why = seat ? [seat.why] : list.errors;
		return {
			why: `the seat file refuses (seat ${dir}):\n${why.map((w) => `  ${w}\n`).join("")}`,
		};
	}
	let env = process.env;
	/** @type {{settings: string, unset: string[]} | undefined} */
	let overflow;
	if (seat.kind === "overflow") {
		const built = buildOverflowLaunch(seat.keyVar, env);
		if ("why" in built)
			return { why: `overflow seat ${buildSeatLabel(seat)}: ${built.why}\n` };
		({ env } = built);
		overflow = { settings: built.settings, unset: built.unset };
	}
	const launchesBg = overflow === undefined;
	const auth = launchAuthRefusal({
		bin: claudeBin(env),
		env,
		cwd: process.cwd(),
		settings: overflow?.settings,
		bg: launchesBg,
	});
	if (auth) return { why: `${auth}\n` };
	return { kind: seat.kind, label: buildSeatLabel(seat), overflow };
}

/** @returns {[string, string | undefined]} */
function readArgs() {
	const [dir = "", keyVar] = parseOrExit(process.argv.slice(2), {
		usage: `usage: node ${scriptPath("lib/dispatch-gates.js")} -- <config dir> [<key var>]`,
		min: 1,
		max: 2,
	}).positionals;
	return [dir, keyVar];
}

if (require.main === module) {
	const [dir, keyVar] = readArgs();
	let outcome;
	try {
		outcome = gateOutcome(dir, keyVar || undefined);
	} catch (err) {
		outcome = {
			why: `the dispatch gates could not run (seat ${dir}):\n${caught(err)
				.message.split("\n")
				.map((l) => `  ${l}\n`)
				.join("")}`,
		};
	}
	if ("why" in outcome) {
		writeFd(2, `REFUSED: ${outcome.why}`);
		process.exit(1);
	}
	writeFd(1, `${outcome.kind}\n`);
	const unset = [...ROOT_VARS, ...(outcome.overflow?.unset ?? [])];
	writeFd(1, `${unset.join(" ")}\n${outcome.label}\n`);
}
