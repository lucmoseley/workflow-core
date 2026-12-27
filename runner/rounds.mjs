import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { capTogether, SHARED_MB } from "../scorer/slice.mjs";
import burn from "../scripts/lib/burn-mode.js";
import reads from "../scripts/lib/file-read.js";
import jsonl from "../scripts/lib/jsonl.js";
import locks from "../scripts/lib/pid-lock.js";
import windows from "../scripts/lib/windows-memory.js";
import { at, ensureHome, removeTree } from "./home.mjs";
import { readItem } from "./item.mjs";
import { BUDGET_USD, runOne, TOKEN_LEFT_MS } from "./run-one.mjs";
import { readSeatUsage, readSignInLeftMs, SeatError, seat } from "./seat.mjs";
import { pinnedClaude, readHeldMb } from "./wall.mjs";

const EARLYOOM_MB = 794; // measured, #5310: 8% of the 9930 MB cap
const MARGIN_MB = 300; // guess, #2221
export const FLOOR_MB = EARLYOOM_MB + MARGIN_MB;
const AT_ONCE = 6; // measured, #8455: four live kept the processor 45% busy with no other session running
const OFF_LIMIT_USD = 945; // guess, #8452: the ruled 27 points of a week at about $35 a point
const VOIDS_PER_RUN = 2; // guess, #8482
const ROUNDS_AHEAD = 1; // guess, #8455
const POLL_MS = 5000; // guess, #8482
const LEAST_TOKEN_MS = 900_000; // guess, #8455
const LONGER_THAN_SEEN = 1.5; // guess, #8455
const LEAST_SEEN = 4; // guess, #8455: three runs of an item without a number and one with

const keyFile = () => at("key.jsonl");
export const readKey = () => jsonl.readJsonl(keyFile())?.rows ?? [];

function record(row) {
	const file = keyFile();
	const last = reads.dataOrNull(reads.readTail(file, 1))?.text;
	const torn = Boolean(last) && last !== "\n";
	fs.appendFileSync(
		file,
		`${torn ? "\n" : ""}${JSON.stringify({ at: new Date().toISOString(), ...row })}\n`,
	);
}

export function readPlan(file) {
	const read = jsonl.readJsonl(path.resolve(file));
	if (!read) throw new Error(`no run list at ${file}`);
	if (read.bad.length > 0)
		throw new Error(`${file}: line ${read.bad.join(", ")} is not JSON`);
	return read.rows;
}

export const finishedIds = (key) =>
	new Set(key.filter((r) => r.event === "done").map((r) => r.id));

export const offUsd = (key) =>
	key.filter((r) => r.burnOff).reduce((sum, r) => sum + (r.costUsd ?? 0), 0);

const isAtLimit = (limitUsd) =>
	!burn.isBurnOn() && offUsd(readKey()) >= limitUsd;

const sayAtLimit = (say, limitUsd) =>
	say(`paused: the $${limitUsd} limit for usage outside burn mode is reached`);

export function tokenNeedMs(key, { item }) {
	const like = new Set(
		key
			.filter((r) => r.event === "start" && String(r.item) === String(item))
			.map((r) => r.name),
	);
	const seen = key
		.filter(
			(r) => r.event === "done" && like.has(r.name) && r.stopMinutes !== 0,
		)
		.map((r) => r.minutes * 60_000 * LONGER_THAN_SEEN);
	if (seen.length < LEAST_SEEN) return TOKEN_LEFT_MS;
	return Math.min(TOKEN_LEFT_MS, Math.max(LEAST_TOKEN_MS, ...seen));
}

function readSignInOrLetRunSay() {
	try {
		return readSignInLeftMs();
	} catch (e) {
		if (e instanceof SeatError) return Number.POSITIVE_INFINITY;
		throw e;
	}
}

function readAtOnce() {
	try {
		const text = fs.readFileSync(at("at-once"), "utf8").trim();
		return /^\d+$/.test(text) ? Number(text) : null;
	} catch (e) {
		if (e.code === "ENOENT") return null;
		throw e;
	}
}

export function hasRoom({ freeMb, live, limitMb }) {
	const sum = (all) => all.reduce((a, b) => a + b, 0);
	const apart = sum(
		[limitMb, ...live.map((r) => r.limitMb - r.heldMb)].map((mb) =>
			Math.max(mb, 0),
		),
	);
	const together = SHARED_MB - sum(live.map((r) => r.heldMb));
	return freeMb - Math.min(apart, together) >= FLOOR_MB;
}

const readFreeMb = () =>
	windows.windowsShortfall(windows.readWindowsMemory())
		? 0
		: Number(
				fs
					.readFileSync("/proc/meminfo", "utf8")
					.match(/MemAvailable:\s+(\d+)/)?.[1],
			) / 1024;

const TIMES = 10; // ruled, R8454-3

/** The ask of a run whose goal waits on another run's gain; null while that gain is not known. */
export function askOf(p, key) {
	if (!p.tenTimes) return p.ask;
	const voided = new Set(
		key.filter((r) => r.event === "void").map((r) => r.name),
	);
	const { kept } =
		key.find(
			(r) =>
				r.event === "done" &&
				[p.tenTimes, `${p.tenTimes}-again`].includes(r.id) &&
				!voided.has(r.name) &&
				r.kept?.failures !== undefined,
		) ?? {};
	if (kept?.failures === undefined) return null;
	const goal = TIMES * (kept.failures === 0 ? Math.max(kept.gain, 1) : 1);
	const said = goal >= 100 ? goal.toFixed(0) : String(+goal.toPrecision(3));
	return `Improve this figure by ${said}x.`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function shuffled(rows) {
	const out = [...rows];
	for (let i = out.length - 1; i > 0; i--) {
		const j = crypto.randomInt(i + 1);
		[out[i], out[j]] = [out[j], out[i]];
	}
	return out;
}

function closeCutOff(budgetUsd) {
	const key = readKey();
	const ended = new Set(
		key.filter((r) => r.event !== "start").map((r) => r.name),
	);
	for (const r of key)
		if (r.event === "start" && !ended.has(r.name)) {
			fs.rmSync(at("results", r.name), { recursive: true, force: true });
			removeTree(at("runs", r.name));
			record({
				event: "void",
				name: r.name,
				id: r.id,
				why: "the runner was cut off",
				costUsd: budgetUsd,
				burnOff: r.burnOff || !burn.isBurnOn(),
			});
		}
}

export async function runRounds({
	plan,
	readPlan = () => plan,
	atOnce = AT_ONCE,
	offLimitUsd = OFF_LIMIT_USD,
	budgetUsd = BUDGET_USD,
	run = runOne,
	usage = () => readSeatUsage(pinnedClaude()),
	freeMb = readFreeMb,
	signInLeftMs = readSignInOrLetRunSay,
	say = console.log,
	pollMs = POLL_MS,
	mySeat = seat(),
	changeSeat = false,
}) {
	ensureHome();
	const items = new Map(plan.map((p) => [p.item, readItem(p.item)]));
	const lock = locks.pidLock(at("rounds.pid"), "trial.mjs");
	if (!lock.acquire())
		throw new Error(`rounds already run as pid ${lock.holder()}`);
	try {
		capTogether();
		closeCutOff(budgetUsd);
		const finished = finishedIds(readKey());
		const byRound = Map.groupBy(
			plan.filter((p) => !finished.has(p.id)),
			(p) => p.round,
		);
		const todo = [...byRound.keys()]
			.sort((a, b) => a - b)
			.flatMap((round) => shuffled(byRound.get(round)))
			.sort((a, b) => Number(a.last ?? false) - Number(b.last ?? false));
		const openRound = async (round) => {
			const key = readKey();
			say(
				`round ${round}: ${byRound.get(round)?.length ?? 0} to run, burn mode ${burn.isBurnOn() ? "on" : "off"}, $${offUsd(key).toFixed(2)} spent while off`,
			);
			if (isAtLimit(offLimitUsd)) return "limit";
			const began = key.find(
				(r) => r.event === "start" && r.round === round && finished.has(r.id),
			);
			if (began && began.seat !== mySeat && !changeSeat) {
				say(
					`paused: round ${round} began on another seat; finish it with CLAUDE_CONFIG_DIR=${began.seat}, or pass --change-seat`,
				);
				return "closed";
			}
			const used = await usage();
			say(
				`seat ${mySeat}: ${used.week ?? "unread"}% of its week, ${used.session ?? "unread"}% of its session`,
			);
			if (Math.max(used.week ?? 0, used.session ?? 0) >= 100) {
				say("paused: the seat is at its limit");
				return "closed";
			}
			return null;
		};
		const known = new Set(plan.map((p) => p.id));
		const readAdded = () => {
			const added = readPlan().filter((p) => !known.has(p.id));
			for (const p of added) {
				known.add(p.id);
				if (!items.has(p.item)) items.set(p.item, readItem(p.item));
			}
			return added;
		};
		const stopped = await runAll({
			todo,
			readAdded,
			openRound,
			items,
			mySeat,
			atOnce,
			budgetUsd,
			run,
			freeMb,
			signInLeftMs,
			offLimitUsd,
			say,
			pollMs,
		});
		if (stopped) return stopped === "closed" ? "seat" : stopped;
		say("every run is finished");
		return "finished";
	} finally {
		lock.release();
	}
}

async function runAll({
	todo,
	readAdded,
	openRound,
	items,
	mySeat,
	atOnce,
	budgetUsd,
	run,
	freeMb,
	signInLeftMs,
	offLimitUsd,
	say,
	pollMs,
}) {
	const queue = todo.map((p) => ({ p, voids: 0 }));
	const live = new Map();
	const open = new Set();
	let stop = null;
	let told = false;
	const start = ({ p, voids }) => {
		const item = items.get(p.item);
		const name = crypto.randomBytes(6).toString("hex");
		const offAtStart = !burn.isBurnOn();
		const ask = askOf(p, readKey());
		const me = { limitMb: item.memoryMb, scope: null };
		record({
			event: "start",
			name,
			id: p.id,
			round: p.round,
			item: item.n,
			arm: p.arm,
			ask,
			seat: mySeat,
			burnOff: offAtStart,
		});
		const ending = run({
			item,
			name,
			budgetUsd,
			ask,
			keepGoing: p.arm === "reasonable" && !p.review && !p.repair,
			review: p.review,
			repair: p.repair,
			keep: p.keep,
			from: p.from,
			tokenLeftMs: tokenNeedMs(readKey(), p),
			started: (scope) => {
				me.scope = scope;
			},
		}).then(({ status, ...r }) => {
			live.delete(name);
			record({
				event: status,
				name,
				id: p.id,
				burnOff: offAtStart || !burn.isBurnOn(),
				...r,
			});
			say(
				`${status} ${name} item ${item.n} ${r.minutes} min $${r.costUsd.toFixed(2)}${r.why ? `: ${r.why}` : ""}`,
			);
			if (status !== "void") return;
			if (r.cause === "seat") stop = "seat";
			else if (voids + 1 >= VOIDS_PER_RUN) stop = "voids";
			else queue.unshift({ p, voids: voids + 1 });
		});
		live.set(name, Object.assign(me, { ending, round: p.round }));
	};
	while (live.size > 0 || (queue.length > 0 && !stop)) {
		queue.unshift(...readAdded().map((p) => ({ p, voids: 0 })));
		if (!stop && queue.length > 0 && isAtLimit(offLimitUsd)) stop = "limit";
		const key = queue.some(({ p }) => p.tenTimes) ? readKey() : [];
		const ready = queue.filter(({ p }) => askOf(p, key) !== null);
		if (!stop && live.size === 0 && queue.length > 0 && ready.length === 0) {
			stop = "goal";
			break;
		}
		const wanted =
			!stop && ready.length > 0 && live.size < (readAtOnce() ?? atOnce);
		const free = wanted ? freeMb() : 0;
		const held = [...live.values()].map((r) => ({
			limitMb: r.limitMb,
			heldMb: (r.scope && readHeldMb(r.scope)) ?? 0,
		}));
		const oldest = Math.min(
			...queue.map(({ p }) => p.round),
			...[...live.values()].map((r) => r.round),
		);
		const roomy = wanted
			? ready.filter(
					({ p }) =>
						p.round <= oldest + (burn.isBurnOn() ? ROUNDS_AHEAD : 0) &&
						hasRoom({
							freeMb: free,
							live: held,
							limitMb: items.get(p.item).memoryMb,
						}),
				)
			: [];
		const signedInMs = roomy.length > 0 ? signInLeftMs() : 0;
		const fits = queue.indexOf(
			roomy.find(({ p }) => p.from || tokenNeedMs(readKey(), p) <= signedInMs),
		);
		if (fits >= 0) {
			const { round } = queue[fits].p;
			if (!open.has(round)) {
				open.add(round);
				const refused = await openRound(round);
				stop ??= refused;
				continue;
			}
			start(queue.splice(fits, 1)[0]);
			told = false;
			continue;
		}
		if (wanted && !told)
			say(
				`waiting for ${roomy.length > 0 ? `the sign-in to renew: ${Math.round(signedInMs / 60_000)} min left` : `memory: ${Math.round(free)} MB free`}, ${live.size} running, ${queue.length} runs left`,
			);
		told = told || wanted;
		await Promise.race([
			sleep(pollMs),
			...[...live.values()].map((r) => r.ending),
		]);
	}
	if (stop === "limit") sayAtLimit(say, offLimitUsd);
	if (stop === "goal")
		say(
			`stopped: ${queue.map(({ p }) => p.id).join(", ")} wait for a gain that was not measured`,
		);
	if (stop === "seat")
		say(
			"stopped: the seat refused a run (limit or sign-in); start the same command again later",
		);
	if (stop === "voids")
		say(
			"stopped: one run failed twice for a cause outside the agent; see key.jsonl",
		);
	return stop;
}
