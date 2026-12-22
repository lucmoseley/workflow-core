const { caught } = require("./caught.js");
const { checkRouteSetName, inRouteSet } = require("./commit-route.js");
const { armed } = require("./precommit-arm.js");

/**
 * @typedef {"commit" | "range" | "all" | "merge" | "batch"} GateSet
 * @typedef {"every" | "merge" | "batch" | "none"} Lander
 * @typedef {{ status: string, path: string }} StagedEntry
 * @typedef {{ always: true }
 *   | { pattern: RegExp, added?: (path: string) => boolean, live?: boolean, computed?: string }
 *   | { computed: string }} Arm
 * @typedef {{ exit: number, stdout: string, stderr: string }} RowResult
 * @typedef {{ routes?: string[], unlessRoutes?: string[], facts?: string[],
 *   unlessFacts?: string[] }} When
 * @typedef {{ id: string, lander?: Lander, arm: Arm, when?: When,
 *   policy: "gate" | "warn", quietPass?: boolean, perCommit?: true,
 *   needs?: string[] }} Row
 */

/**
 * @template {Row} R
 * @typedef {{
 *   staged?: () => StagedEntry[],
 *   computed?: (name: string) => string[],
 *   exists?: (rel: string) => boolean,
 *   load: (row: R) => () => RowResult | Promise<RowResult>,
 *   write: (fd: number, text: string) => void,
 *   interrupted: () => Promise<number | null>,
 *   route?: () => string | null,
 *   fact?: (name: string) => boolean,
 *   timing?: boolean,
 *   ran?: (row: R, ms: number, exit: number) => void,
 * }} Ports
 */

/** @param {string} name */
const missingPortLine = (name) =>
	`a row arms on a path, and this hook passes no ${name} port`;

const PATH_PORTS = /** @type {const} */ (["staged", "computed", "exists"]);

/**
 * @template {Function} F
 * @param {F | undefined} port
 * @returns {F}
 */
const pathPort = (port) => /** @type {F} */ (port);

/** @param {string} hook @param {string} noun */
const stoppedLine = (hook, noun) =>
	`${hook}: a signal stopped the run; no ${noun} ran after it.\n`;

/** @param {Voice} voice @param {string} id @param {string} unmet */
const notRunLine = ({ hook, noun }, id, unmet) =>
	`${hook}: not run: the ${id} ${noun}, which needs the ${unmet} ${noun} above to pass.\n`;

/** @type {Record<Lander, GateSet[]>} */
const LANDER_SETS = {
	every: ["all", "merge", "batch"],
	merge: ["all", "merge"],
	batch: ["all", "batch"],
	none: ["all"],
};

/**
 * @param {Row} row
 * @param {GateSet} gates
 */
function isInGateSet(row, gates) {
	if (gates === "commit") return row.perCommit === true;
	if (gates === "range") return row.perCommit !== true;
	return !row.lander || LANDER_SETS[row.lander].includes(gates);
}

/** @typedef {{ hook: string, noun: string }} Voice */

/** @type {Voice} */
const PRE_COMMIT = { hook: "pre-commit", noun: "gate" };

/** @param {Row} row */
const armsOnPaths = (row) => !("always" in row.arm);

/**
 * @template {Row} R
 * @param {R} row
 * @param {Ports<R>} ports
 * @param {() => string | null} route
 */
function whenHolds(row, ports, route) {
	const w = row.when;
	if (!w) return true;
	if (w.routes || w.unlessRoutes) {
		const r = route();
		if (r === null) return false;
		if (w.routes && !w.routes.some((name) => inRouteSet(name, r))) return false;
		if (w.unlessRoutes?.some((name) => inRouteSet(name, r))) return false;
	}
	const fact = (/** @type {string} */ name) => {
		if (!ports.fact)
			throw new Error(
				`row ${row.id} arms on the fact '${name}', and this hook passes no fact port`,
			);
		return ports.fact(name);
	};
	if (w.facts && !w.facts.every(fact)) return false;
	return !w.unlessFacts?.some(fact);
}

/**
 * @template {Row} R
 * @param {R} row
 * @param {StagedEntry[]} staged
 * @param {Ports<R>} ports
 * @param {Voice} voice
 * @returns {"armed" | "unarmed" | "broken"}
 */
function armingOf(row, staged, ports, voice) {
	/** @type {string[]} */
	let list = [];
	if ("computed" in row.arm && row.arm.computed !== undefined)
		try {
			list = pathPort(ports.computed)(row.arm.computed);
		} catch (e) {
			ports.write(2, crashLine(voice, row, "load", e));
			return "broken";
		}
	return armed(row.arm, staged, list, pathPort(ports.exists))
		? "armed"
		: "unarmed";
}

/**
 * @param {Voice} voice
 * @param {Row} row
 * @param {"load" | "run"} at
 * @param {unknown} e
 */
const crashLine = (voice, row, at, e) =>
	`${voice.hook}: the ${row.id} ${voice.noun} ${at === "load" ? "could not load" : "threw"}: ${caught(e).message}\n`;

/**
 * @template {Row} R
 * @param {{ rows: R[], gates: GateSet, ports: Ports<R>, voice?: Voice }} input
 * @returns {Promise<number>}
 */
async function dispatch({ rows, gates, ports, voice = PRE_COMMIT }) {
	for (const { when } of rows)
		for (const name of [...(when?.routes ?? []), ...(when?.unlessRoutes ?? [])])
			checkRouteSetName(name);
	const inSet = rows.filter((row) => isInGateSet(row, gates));
	if (!inSet.some(armsOnPaths)) return runRows(inSet, [], ports, voice);
	const read = await readStagedOrRefuse(ports, voice);
	return "exit" in read ? read.exit : runRows(inSet, read.staged, ports, voice);
}

/**
 * @template {Row} R
 * @param {R[]} rows
 * @param {StagedEntry[]} staged
 * @param {Ports<R>} ports
 * @param {Voice} voice
 * @returns {Promise<number>}
 */
async function runRows(rows, staged, ports, voice) {
	const stopped = async () => {
		const code = await ports.interrupted();
		if (code !== null) ports.write(2, stoppedLine(voice.hook, voice.noun));
		return code;
	};
	/** @type {Set<string>} */
	const refusedIds = new Set();
	const at = {
		staged,
		ports,
		voice,
		stopped,
		refusedIds,
		route: routeReader(ports, voice),
	};
	let refused = 0;
	for (const row of rows) {
		const step = await stepRow(row, at);
		if ("stop" in step) return step.stop;
		if (step.exit === 0) continue;
		refused ||= step.exit;
		refusedIds.add(row.id);
	}
	const code = await stopped();
	if (code !== null) return code;
	return refused;
}

/**
 * @template {Row} R
 * @param {R} row
 * @param {{ staged: StagedEntry[], ports: Ports<R>, voice: Voice,
 *   stopped: () => Promise<number | null>, refusedIds: Set<string>,
 *   route: () => string | null }} at
 * @returns {Promise<{ stop: number } | { exit: number }>}
 */
async function stepRow(
	row,
	{ staged, ports, voice, stopped, refusedIds, route },
) {
	if (!whenHolds(row, ports, route)) return { exit: 0 };
	const arming = armingOf(row, staged, ports, voice);
	if (arming === "unarmed") return { exit: 0 };
	const before = await stopped();
	if (before !== null) return { stop: before };
	const unmet = row.needs?.find((id) => refusedIds.has(id));
	if (unmet !== undefined) {
		ports.write(2, notRunLine(voice, row.id, unmet));
		return { exit: 0 };
	}
	const began = performance.now();
	const result =
		arming === "armed" ? await runRow(row, ports, voice) : { exit: 2 };
	ports.ran?.(row, performance.now() - began, result.exit);
	return { exit: row.policy === "warn" ? 0 : result.exit };
}

/**
 * @template {Row} R
 * @param {Ports<R>} ports
 * @param {Voice} voice
 * @returns {() => string | null}
 */
function routeReader(ports, voice) {
	/** @type {{ value: string | null } | undefined} */
	let routeRead;
	return () => {
		if (!routeRead) {
			let value = null;
			try {
				value = ports.route?.() ?? null;
			} catch (e) {
				ports.write(
					2,
					`${voice.hook}: the commit route would not read (${caught(e).message.split("\n")[0]}), so every ${voice.noun} that arms on a route stood down.\n`,
				);
			}
			routeRead = { value };
		}
		return routeRead.value;
	};
}

/**
 * @param {Omit<Ports<Row>, "load" | "ran">} ports
 * @param {Voice} voice
 * @returns {Promise<{ staged: StagedEntry[] } | { exit: number }>}
 */
async function readStagedOrRefuse(ports, voice) {
	try {
		const missing = PATH_PORTS.find((name) => !ports[name]);
		if (missing) {
			ports.write(2, `${voice.hook}: ${missingPortLine(missing)}\n`);
			return { exit: 2 };
		}
		return { staged: pathPort(ports.staged)() };
	} catch (e) {
		const code = await ports.interrupted();
		ports.write(
			2,
			code === null
				? `${voice.hook}: ${caught(e).message}\n`
				: stoppedLine(voice.hook, voice.noun),
		);
		return { exit: code ?? 1 };
	}
}

/**
 * @template {Row} R
 * @param {R} row
 * @param {Ports<R>} ports
 * @param {Voice} voice
 * @returns {Promise<{ exit: number }>}
 */
async function runRow(row, ports, voice) {
	/** @type {"load" | "run"} */
	let at = "load";
	const started = performance.now();
	let loaded = started;
	try {
		const run = ports.load(row);
		at = "run";
		loaded = performance.now();
		const { exit, stdout, stderr } = await run();
		if (row.quietPass && exit === 0 && !/WARN:/.test(stdout + stderr))
			return { exit };
		if (stdout) ports.write(1, stdout);
		if (stderr) ports.write(2, stderr);
		return { exit };
	} catch (e) {
		ports.write(2, crashLine(voice, row, at, e));
		return { exit: 2 };
	} finally {
		if (ports.timing) {
			const ended = performance.now();
			const ran = at === "run" ? ended - loaded : 0;
			const load = (at === "run" ? loaded : ended) - started;
			ports.write(
				2,
				`${voice.hook}: timing ${row.id} — load ${Math.round(load)} ms, run ${Math.round(ran)} ms\n`,
			);
		}
	}
}

/** @type {Record<string, GateSet>} */
const GATE_SET_OF = {
	commit: "commit",
	range: "range",
	all: "all",
	merge: "merge",
	batch: "batch",
	tested: "all",
};
const GATE_SET_NAMES = Object.keys(GATE_SET_OF);

/**
 * @param {string | undefined} value
 * @returns {GateSet | null}
 */
function gateSetOf(value) {
	if (value === undefined) return "commit";
	return Object.hasOwn(GATE_SET_OF, value)
		? (GATE_SET_OF[value] ?? null)
		: null;
}

module.exports = {
	dispatch,
	GATE_SET_NAMES,
	gateSetOf,
};
