const { caught } = require("./caught.js");
const { checkRouteSetName, inRouteSet } = require("./commit-route.js");
const { armed } = require("./precommit-arm.js");

/**
 * @typedef {"all" | "merge" | "batch"} GateSet
 * @typedef {"every" | "merge" | "batch" | "none"} Lander
 * @typedef {{ status: string, path: string }} StagedEntry
 * @typedef {{ always: true }
 *   | { pattern: RegExp, live?: boolean, computed?: string }
 *   | { computed: string }} Arm
 * @typedef {{ exit: number, stdout: string, stderr: string }} RowResult
 * @typedef {{ routes?: string[], unlessRoutes?: string[], facts?: string[],
 *   unlessFacts?: string[] }} When
 * @typedef {{ id: string, lander?: Lander, arm: Arm, when?: When,
 *   policy: "gate" | "warn", quietPass?: boolean, indexOnly?: boolean }} Row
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
 *   stamped?: () => Set<string> | null,
 *   record?: (ids: string[]) => void,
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

/** @type {Record<Lander, GateSet[]>} */
const SETS = {
	every: ["all", "merge", "batch"],
	merge: ["all", "merge"],
	batch: ["all", "batch"],
	none: ["all"],
};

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
	const inSet = rows.filter(
		(row) => !row.lander || SETS[row.lander].includes(gates),
	);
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
	const ledger = stampLedger(ports, voice);
	const at = {
		staged,
		ports,
		voice,
		stopped,
		ledger,
		route: routeReader(ports, voice),
	};
	let refused = 0;
	for (const row of rows) {
		const step = await stepRow(row, at);
		if ("stop" in step) return step.stop;
		if (step.exit === 0) continue;
		refused = step.exit;
		break;
	}
	ledger.say();
	const code = await stopped();
	if (code !== null) return code;
	if (refused !== 0) return refused;
	ledger.record();
	return 0;
}

/**
 * @template {Row} R
 * @param {R} row
 * @param {{ staged: StagedEntry[], ports: Ports<R>, voice: Voice,
 *   stopped: () => Promise<number | null>,
 *   ledger: ReturnType<typeof stampLedger<R>>,
 *   route: () => string | null }} at
 * @returns {Promise<{ stop: number } | { exit: number }>}
 */
async function stepRow(row, { staged, ports, voice, stopped, ledger, route }) {
	if (!whenHolds(row, ports, route)) return { exit: 0 };
	const arming = armingOf(row, staged, ports, voice);
	if (arming === "unarmed") return { exit: 0 };
	const before = await stopped();
	if (before !== null) return { stop: before };
	if (arming === "armed" && ledger.takeStandDown(row)) return { exit: 0 };
	const began = performance.now();
	const result =
		arming === "armed" ? await runRow(row, ports, voice) : { exit: 2 };
	ports.ran?.(row, performance.now() - began, result.exit);
	ledger.ran(row, result.exit);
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
 * @template {Row} R
 * @param {Ports<R>} ports
 * @param {Voice} voice
 */
function stampLedger(ports, voice) {
	/** @type {Set<string> | null | undefined} */
	let stamp;
	/** @type {string[]} */
	const stood = [];
	/** @type {string[]} */
	const passed = [];
	return {
		/** @param {R} row */
		takeStandDown(row) {
			if (!row.indexOnly || !ports.stamped) return false;
			if (stamp === undefined) stamp = ports.stamped();
			if (!stamp?.has(row.id)) return false;
			stood.push(row.id);
			passed.push(row.id);
			return true;
		},
		/** @param {R} row @param {number} exit */
		ran(row, exit) {
			if (row.indexOnly && exit === 0) passed.push(row.id);
		},
		say() {
			if (stood.length > 0)
				ports.write(
					2,
					`${voice.hook}: the gate stamp matches this commit's index, HEAD and hook code, so ${stood.length} index-only ${voice.noun}(s) stood down: ${stood.join(", ")}.\n`,
				);
		},
		record() {
			ports.record?.(passed);
		},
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

/**
 * @param {string | undefined} value
 * @returns {GateSet}
 */
function gateSetOf(value) {
	if (value === "merge" || value === "batch") return value;
	return "all";
}

module.exports = {
	dispatch,
	gateSetOf,
};
