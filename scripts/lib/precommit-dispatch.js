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
 * @typedef {[fd: number, text: string]} Said
 * @typedef {{ exit: number, said: Said[], stopped: number | null }} RowRan
 * @typedef {{ heard: Said[], verdict: RowRan | { fault: string } }} RowApart
 * @typedef {(fd: number, text: string) => void} Say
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
 *   write: Say,
 *   interrupted: () => Promise<number | null>,
 *   route?: () => string | null,
 *   fact?: (name: string, say: Say) => boolean,
 *   apart?: { atOnce: number, run: (row: R) => Promise<RowApart> },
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

/** @param {string[]} ids */
const signalledLine = (ids) =>
	`pre-commit: a signal arrived while these gates ran: ${ids.join(", ")}.\n`;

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
 * @param {(say: Say) => string | null} route
 * @param {Say} say
 */
function whenHolds(row, ports, route, say) {
	const w = row.when;
	if (!w) return true;
	if (w.routes || w.unlessRoutes) {
		const r = route(say);
		if (r === null) return false;
		if (w.routes && !w.routes.some((name) => inRouteSet(name, r))) return false;
		if (w.unlessRoutes?.some((name) => inRouteSet(name, r))) return false;
	}
	const fact = (/** @type {string} */ name) => {
		if (!ports.fact)
			throw new Error(
				`row ${row.id} arms on the fact '${name}', and this hook passes no fact port`,
			);
		return ports.fact(name, say);
	};
	if (w.facts && !w.facts.every(fact)) return false;
	return !w.unlessFacts?.some(fact);
}

/**
 * @template {Row} R
 * @param {R} row
 * @param {StagedEntry[]} staged
 * @param {{ ports: Ports<R>, voice: Voice, say: Say }} at
 * @returns {"armed" | "unarmed" | "broken"}
 */
function armingOf(row, staged, { ports, voice, say }) {
	/** @type {string[]} */
	let list = [];
	if ("computed" in row.arm && row.arm.computed !== undefined)
		try {
			list = pathPort(ports.computed)(row.arm.computed);
		} catch (e) {
			say(2, crashLine(voice, row, "load", e));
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

/** @typedef {"not run" | { ms: number, heard: Said[], ran: RowRan }} SlotEnd */

/**
 * @template {Row} R
 * @typedef {{ row: R, said: Said[], end: SlotEnd | null }} Slot
 */

/**
 * @template {Row} R
 * @param {R[]} rows
 * @param {StagedEntry[]} staged
 * @param {Ports<R>} ports
 * @param {Voice} voice
 * @returns {Promise<number>}
 */
async function runRows(rows, staged, ports, voice) {
	const atOnce = ports.apart?.atOnce ?? 1;
	const route = routeReader(ports, voice);
	/** @type {Set<Promise<void>>} */
	const inFlight = new Set();
	const lane = buildReportLane(ports);
	const room = async (/** @type {number} */ held) => {
		while (inFlight.size > held) await Promise.race(inFlight);
	};
	const signalled = async () => lane.stopped() ?? (await ports.interrupted());

	for (const row of rows) {
		await room(atOnce - 1);
		const slot = lane.open(row);
		const say = (/** @type {number} */ fd, /** @type {string} */ text) => {
			slot.said.push([fd, text]);
		};
		const arming = whenHolds(row, ports, route, say)
			? armingOf(row, staged, { ports, voice, say })
			: "unarmed";
		if (arming === "unarmed") {
			lane.close(slot, "not run");
			continue;
		}
		if (row.needs) await room(0);
		if ((await signalled()) !== null) {
			lane.close(slot, "not run");
			break;
		}
		const unmet = row.needs?.find((id) => lane.refusedIds.has(id));
		if (unmet !== undefined) {
			say(2, notRunLine(voice, row.id, unmet));
			lane.close(slot, "not run");
			continue;
		}
		const began = performance.now();
		const run =
			arming === "armed"
				? runApartOrHere(row, ports, voice)
				: Promise.resolve({
						heard: [],
						ran: { exit: 2, said: [], stopped: null },
					});
		const ended = run.then((ran) => {
			lane.close(slot, { ms: performance.now() - began, ...ran });
			inFlight.delete(ended);
		});
		inFlight.add(ended);
	}
	await room(0);
	const code = await signalled();
	if (code === null) return lane.refused();
	ports.write(2, stoppedLine(voice.hook, voice.noun));
	return code;
}

/**
 * @template {Row} R
 * @param {Ports<R>} ports
 */
function buildReportLane(ports) {
	/** @type {Slot<R>[]} */
	const slots = [];
	/** @type {Set<string>} */
	const refusedIds = new Set();
	let refused = 0;
	/** @type {number | null} */
	let stopped = null;
	/** @type {Set<string>} */
	const warned = new Set();
	/** @param {string} text */
	const dropRepeatedWarnings = (text) =>
		text
			.split(/(?<=\n)/)
			.filter((line) => {
				const repeats = warned.has(line);
				if (line.startsWith("WARN ")) warned.add(line);
				return !repeats;
			})
			.join("");
	/** @param {Slot<R>} slot */
	const report = ({ row, said, end }) => {
		for (const [fd, text] of said) ports.write(fd, text);
		if (end === null || end === "not run") return;
		const { ms, heard, ran } = end;
		for (const [fd, text] of heard) {
			const fresh = dropRepeatedWarnings(text);
			if (fresh) ports.write(fd, fresh);
		}
		for (const [fd, text] of ran.said) ports.write(fd, text);
		ports.ran?.(row, ms, ran.exit);
		if (row.policy === "warn" || ran.exit === 0) return;
		refused ||= ran.exit;
		refusedIds.add(row.id);
	};
	return {
		refusedIds,
		refused: () => refused,
		stopped: () => stopped,
		/** @param {R} row */
		open(row) {
			/** @type {Slot<R>} */
			const slot = { row, said: [], end: null };
			slots.push(slot);
			return slot;
		},
		/** @param {Slot<R>} slot @param {SlotEnd} end */
		close(slot, end) {
			if (end !== "not run") stopped ??= end.ran.stopped;
			slot.end = end;
			while (slots[0]?.end) report(/** @type {Slot<R>} */ (slots.shift()));
		},
	};
}

/**
 * @template {Row} R
 * @param {R} row
 * @param {Ports<R>} ports
 * @param {Voice} voice
 * @returns {Promise<{ heard: Said[], ran: RowRan }>}
 */
async function runApartOrHere(row, ports, voice) {
	if (!ports.apart) return { heard: [], ran: await runRow(row, ports, voice) };
	const { heard, verdict } = await ports.apart.run(row);
	if ("exit" in verdict) return { heard, ran: verdict };
	const line = crashLine(voice, row, "run", new Error(verdict.fault));
	return { heard, ran: { exit: 2, said: [[2, line]], stopped: null } };
}

/**
 * @template {Row} R
 * @param {Ports<R>} ports
 * @param {Voice} voice
 * @returns {(say: Say) => string | null}
 */
function routeReader(ports, voice) {
	/** @type {{ value: string | null } | undefined} */
	let routeRead;
	return (say) => {
		if (!routeRead) {
			let value = null;
			try {
				value = ports.route?.() ?? null;
			} catch (e) {
				say(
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
 * @param {Omit<Ports<Row>, "load" | "ran" | "apart">} ports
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
 * @param {Pick<Ports<R>, "load" | "timing">} ports
 * @param {Voice} [voice]
 * @returns {Promise<RowRan>}
 */
async function runRow(row, ports, voice = PRE_COMMIT) {
	/** @type {Said[]} */
	const said = [];
	/** @type {"load" | "run"} */
	let at = "load";
	const started = performance.now();
	let loaded = started;
	let exit = 2;
	try {
		const run = ports.load(row);
		at = "run";
		loaded = performance.now();
		const result = await run();
		exit = result.exit;
		const { stdout, stderr } = result;
		if (!row.quietPass || exit !== 0 || /WARN:/.test(stdout + stderr)) {
			if (stdout) said.push([1, stdout]);
			if (stderr) said.push([2, stderr]);
		}
	} catch (e) {
		said.push([2, crashLine(voice, row, at, e)]);
	}
	if (ports.timing) {
		const ended = performance.now();
		const ran = at === "run" ? ended - loaded : 0;
		const load = (at === "run" ? loaded : ended) - started;
		said.push([
			2,
			`${voice.hook}: timing ${row.id} — load ${Math.round(load)} ms, run ${Math.round(ran)} ms\n`,
		]);
	}
	return { exit, said, stopped: null };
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
	runRow,
	signalledLine,
};
