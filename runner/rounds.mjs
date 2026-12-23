import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import burn from "../scripts/lib/burn-mode.js";
import reads from "../scripts/lib/file-read.js";
import jsonl from "../scripts/lib/jsonl.js";
import locks from "../scripts/lib/pid-lock.js";
import windows from "../scripts/lib/windows-memory.js";
import { at, ensureHome, removeTree } from "./home.mjs";
import { readItem } from "./item.mjs";
import { BUDGET_USD, runOne } from "./run-one.mjs";
import { readSeatUsage, seat } from "./seat.mjs";
import { pinnedClaude, readHeldMb } from "./wall.mjs";

const EARLYOOM_MB = 794; // measured, #5310: 8% of the 9930 MB cap
const MARGIN_MB = 300; // guess, #2221
export const FLOOR_MB = EARLYOOM_MB + MARGIN_MB;
const AT_ONCE = 2; // guess, #8482: 8836 MB above the floor holds two 3000 MB limits
const OFF_LIMIT_USD = 945; // guess, #8452: the ruled 27 points of a week at about $35 a point
const VOIDS_PER_RUN = 2; // guess, #8482
const POLL_MS = 5000; // guess, #8482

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

export const hasRoom = ({ freeMb, live, limitMb }) =>
	freeMb -
		live.reduce((sum, r) => sum + Math.max(r.limitMb - r.heldMb, 0), 0) -
		limitMb >=
	FLOOR_MB;

const readFreeMb = () =>
	windows.windowsShortfall(windows.readWindowsMemory())
		? 0
		: Number(
				fs
					.readFileSync("/proc/meminfo", "utf8")
					.match(/MemAvailable:\s+(\d+)/)?.[1],
			) / 1024;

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
	atOnce = AT_ONCE,
	offLimitUsd = OFF_LIMIT_USD,
	budgetUsd = BUDGET_USD,
	run = runOne,
	usage = () => readSeatUsage(pinnedClaude()),
	freeMb = readFreeMb,
	say = console.log,
	pollMs = POLL_MS,
	mySeat = seat(),
}) {
	ensureHome();
	const items = new Map(plan.map((p) => [p.item, readItem(p.item)]));
	const lock = locks.pidLock(at("rounds.pid"), "trial.mjs");
	if (!lock.acquire())
		throw new Error(`rounds already run as pid ${lock.holder()}`);
	try {
		closeCutOff(budgetUsd);
		const rounds = [...new Set(plan.map((p) => p.round))].sort((a, b) => a - b);
		for (const round of rounds) {
			const key = readKey();
			const done = finishedIds(key);
			const todo = shuffled(
				plan.filter((p) => p.round === round && !done.has(p.id)),
			);
			if (todo.length === 0) continue;
			const burnOn = burn.isBurnOn();
			const spent = offUsd(key);
			say(
				`round ${round}: ${todo.length} to run, burn mode ${burnOn ? "on" : "off"}, $${spent.toFixed(2)} spent while off`,
			);
			if (isAtLimit(offLimitUsd)) {
				sayAtLimit(say, offLimitUsd);
				return "limit";
			}
			const began = key.find(
				(r) => r.event === "start" && r.round === round && done.has(r.id),
			);
			if (began && began.seat !== mySeat) {
				say(
					`paused: round ${round} began on another seat; finish it with CLAUDE_CONFIG_DIR=${began.seat}`,
				);
				return "seat";
			}
			const used = await usage();
			say(
				`seat ${mySeat}: ${used.week ?? "unread"}% of its week, ${used.session ?? "unread"}% of its session`,
			);
			if (Math.max(used.week ?? 0, used.session ?? 0) >= 100) {
				say("paused: the seat is at its limit");
				return "seat";
			}
			const stopped = await runRound({
				todo,
				items,
				mySeat,
				atOnce,
				budgetUsd,
				run,
				freeMb,
				offLimitUsd,
				say,
				pollMs,
			});
			if (stopped) return stopped;
		}
		say("every run is finished");
		return "finished";
	} finally {
		lock.release();
	}
}

async function runRound({
	todo,
	items,
	mySeat,
	atOnce,
	budgetUsd,
	run,
	freeMb,
	offLimitUsd,
	say,
	pollMs,
}) {
	const queue = todo.map((p) => ({ p, voids: 0 }));
	const live = new Map();
	let stop = null;
	let told = false;
	const start = ({ p, voids }) => {
		const item = items.get(p.item);
		const name = crypto.randomBytes(6).toString("hex");
		const offAtStart = !burn.isBurnOn();
		const me = { limitMb: item.memoryMb, scope: null };
		record({
			event: "start",
			name,
			id: p.id,
			round: p.round,
			item: item.n,
			arm: p.arm,
			ask: p.ask,
			seat: mySeat,
			burnOff: offAtStart,
		});
		const ending = run({
			item,
			name,
			budgetUsd,
			ask: p.ask,
			keepGoing: p.arm === "reasonable",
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
			else queue.push({ p, voids: voids + 1 });
		});
		live.set(name, Object.assign(me, { ending }));
	};
	while (live.size > 0 || (queue.length > 0 && !stop)) {
		if (!stop && queue.length > 0 && isAtLimit(offLimitUsd)) stop = "limit";
		const wanted = !stop && queue.length > 0 && live.size < atOnce;
		const free = wanted ? freeMb() : 0;
		const held = [...live.values()].map((r) => ({
			limitMb: r.limitMb,
			heldMb: (r.scope && readHeldMb(r.scope)) ?? 0,
		}));
		const fits = wanted
			? queue.findIndex(({ p }) =>
					hasRoom({
						freeMb: free,
						live: held,
						limitMb: items.get(p.item).memoryMb,
					}),
				)
			: -1;
		if (fits >= 0) {
			start(queue.splice(fits, 1)[0]);
			told = false;
			continue;
		}
		if (wanted && !told)
			say(
				`waiting for memory: ${Math.round(free)} MB free, ${live.size} running, items ${queue.map(({ p }) => p.item).join(", ")} left`,
			);
		told = told || wanted;
		await Promise.race([
			sleep(pollMs),
			...[...live.values()].map((r) => r.ending),
		]);
	}
	if (stop === "limit") sayAtLimit(say, offLimitUsd);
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
