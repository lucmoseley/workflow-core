const { monotonicMs } = require("./clock.js");
const { climbClause, describeLimb, windowsSpell } = require("./gate-wait.js");
const { readAvailableMb, readTotalMb } = require("./meminfo.js");
const { queueExitLogger } = require("./queue-exit-log.js");
const { NAMED_FILES_WEIGHT } = require("./suite-bounded.js");
const { clampedClause, reachableRung, rungMb } = require("./suite-ladder.js");
const {
	gateDenies,
	queueSeat,
	readQueuesClimbMb,
} = require("./suite-queue.js");

const LANDER_ROLE = "lander";

/**
 * @typedef {{at: number, spell: import("./gate-wait.js").WindowsSpell}} QueuePlace
 * @typedef {{ok: true, spawned: () => void, release: () => void}
 *   | {ok: false, reason: string, memoryShut?: boolean, place: QueuePlace}} Admission
 */

/**
 * @param {{chargeMb: number, named?: boolean, pollMs?: number, timeoutMs?: number,
 *   gate?: (climbMb: number) => import("./gate-wait.js").GateDenial | null,
 *   memory?: () => import("./meminfo.js").MbResult,
 *   totalMb?: () => number | null, queueDir?: string, queueLog?: string | null,
 *   signals?: Parameters<typeof queueSeat>[0]["signals"],
 *   place?: QueuePlace, monoClock?: () => number}} options
 * @returns {Promise<Admission>}
 */
async function suiteSlot({
	chargeMb,
	named = false,
	pollMs,
	timeoutMs,
	gate = (climbMb) =>
		gateDenies(null, undefined, named ? NAMED_FILES_WEIGHT : null, {
			climbMb,
			memoryJudged: named,
		}),
	memory = readAvailableMb,
	totalMb = readTotalMb,
	queueDir,
	queueLog = null,
	signals = true,
	monoClock = monotonicMs,
	place = { at: Date.now(), spell: windowsSpell({ clock: monoClock }) },
}) {
	const seat = queueSeat({
		queue: { queueDir },
		join: { role: LANDER_ROLE, chargeMb, at: place.at },
		logExit: queueExitLogger({
			file: queueLog,
			kind: LANDER_ROLE,
			session: null,
			label: LANDER_ROLE,
			err: process.stderr,
			background: true,
		}),
		signals,
	});
	const reach = reachableRung(rungMb(chargeMb), totalMb());
	let mem = memory();
	let climbMb = 0;
	let memoryShut = false;
	/** @type {import("./gate-wait.js").GateDenial | null} */
	let denial = null;
	const outcome = await seat.wait({
		pollMs,
		timeoutMs,
		gate: (offRungMb) => {
			climbMb = named ? readQueuesClimbMb("all") : offRungMb;
			mem = memory();
			denial = null;
			memoryShut = !mem.ok || mem.mb - climbMb < reach.rungMb;
			if (memoryShut)
				return {
					limb: "memory",
					...(mem.ok ? { mb: mem.mb } : {}),
					...reach,
					...(climbMb > 0 ? { climbMb } : {}),
				};
			denial = gate(offRungMb);
			return denial;
		},
		label: LANDER_ROLE,
		monoClock,
		spell: place.spell,
	});
	if (outcome !== "refused")
		return { ok: true, spawned: seat.spawned, release: seat.leave };
	const memoryRead = mem.ok
		? `${mem.mb} MB available${climbClause(climbMb)} against ${reach.rungMb} MB${clampedClause(reach.ladderMb)}`
		: `memory unread: ${mem.error}`;
	return {
		ok: false,
		reason: `no suite slot by the ceiling (${denial ? describeLimb(denial) : memoryRead})`,
		memoryShut,
		place,
	};
}

module.exports = { LANDER_ROLE, suiteSlot };
