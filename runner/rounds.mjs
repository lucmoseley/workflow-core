import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import burn from "../scripts/lib/burn-mode.js";
import windows from "../scripts/lib/windows-memory.js";
import { at, ensureHome } from "./home.mjs";
import { readItem } from "./item.mjs";
import { runOne } from "./run-one.mjs";
import { planUsage, seat } from "./seat.mjs";
import { heldBytes, pinnedClaude } from "./wall.mjs";

export const FLOOR_MB = 794 + 300; // docs/environment.md §6
export const AT_ONCE = 4; // guess, #8482: half the machine's 8 cores
export const OFF_LIMIT_USD = 945; // measured, #8452: 27 points of a week at about $35 each
const VOIDS_PER_RUN = 2; // guess, #8482

const keyFile = () => at("key.jsonl");
export const readKey = () =>
	fs.existsSync(keyFile())
		? fs
				.readFileSync(keyFile(), "utf8")
				.split("\n")
				.filter(Boolean)
				.map((l) => JSON.parse(l))
		: [];
const record = (row) =>
	fs.appendFileSync(
		keyFile(),
		`${JSON.stringify({ at: new Date().toISOString(), ...row })}\n`,
	);

export const finishedIds = (key) =>
	new Set(key.filter((r) => r.event === "done").map((r) => r.id));

export const offUsd = (key) =>
	key.filter((r) => r.burnOff).reduce((sum, r) => sum + (r.costUsd ?? 0), 0);

export const fits = ({ availableMb, live, limitMb }) =>
	availableMb -
		live.reduce((sum, r) => sum + Math.max(r.limitMb - r.heldMb, 0), 0) -
		limitMb >=
	FLOOR_MB;

const readAvailableMb = () =>
	Number(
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

// proc(5): a zombie keeps its /proc entry, with an empty cmdline
function isRunner(pid) {
	try {
		return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("runner");
	} catch {
		return false;
	}
}

function takeLock() {
	const lock = at("rounds.pid");
	const holder = fs.existsSync(lock)
		? Number(fs.readFileSync(lock, "utf8"))
		: 0;
	if (holder && isRunner(holder))
		throw new Error(`rounds already run as pid ${holder}`);
	fs.writeFileSync(lock, String(process.pid));
	return () => fs.rmSync(lock, { force: true });
}

function closeCutOff(budgetUsd) {
	const key = readKey();
	const ended = new Set(
		key.filter((r) => r.event !== "start").map((r) => r.name),
	);
	for (const r of key)
		if (r.event === "start" && !ended.has(r.name)) {
			for (const d of ["results", "runs"])
				fs.rmSync(at(d, r.name), { recursive: true, force: true });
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
	budgetUsd = 5,
	run = runOne,
	usage = () => planUsage(pinnedClaude()),
	say = console.log,
	pollMs = 5000,
}) {
	ensureHome();
	const unlock = takeLock();
	try {
		closeCutOff(budgetUsd);
		const rounds = [...new Set(plan.map((p) => p.round))].sort((a, b) => a - b);
		for (const round of rounds) {
			const done = finishedIds(readKey());
			const todo = shuffled(
				plan.filter((p) => p.round === round && !done.has(p.id)),
			);
			if (todo.length === 0) continue;
			const burnOn = burn.isBurnOn();
			const spent = offUsd(readKey());
			say(
				`round ${round}: ${todo.length} to run, burn mode ${burnOn ? "on" : "off"}, $${spent.toFixed(2)} spent while off`,
			);
			if (!burnOn && spent >= offLimitUsd) {
				say(
					`paused: the $${offLimitUsd} limit for usage outside burn mode is reached`,
				);
				return "limit";
			}
			const began = readKey().find(
				(r) => r.event === "start" && r.round === round && done.has(r.id),
			);
			if (began && began.seat !== seat()) {
				say(
					`paused: round ${round} began on ${began.seat}; finish it with CLAUDE_CONFIG_DIR=${began.seat}`,
				);
				return "seat";
			}
			const used = await usage();
			say(
				`plan ${seat()}: ${used.week ?? "unread"}% of its week, ${used.session ?? "unread"}% of its session`,
			);
			if (Math.max(used.week ?? 0, used.session ?? 0) >= 100) {
				say("paused: the plan is at its limit");
				return "seat";
			}
			const stopped = await runRound({
				todo,
				atOnce,
				budgetUsd,
				run,
				say,
				pollMs,
			});
			if (stopped) return stopped;
		}
		say("plan finished");
		return "finished";
	} finally {
		unlock();
	}
}

async function runRound({ todo, atOnce, budgetUsd, run, say, pollMs }) {
	const queue = todo.map((p) => ({ p, voids: 0 }));
	const live = new Map();
	let stop = null;
	let told = false;
	const start = ({ p, voids }) => {
		const item = readItem(p.item);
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
			seat: seat(),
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
		}).then((r) => {
			live.delete(name);
			record({
				event: r.status,
				name,
				id: p.id,
				burnOff: offAtStart || !burn.isBurnOn(),
				...r,
				status: undefined,
			});
			say(
				`${r.status} ${name} item ${item.n} ${r.minutes} min $${r.costUsd.toFixed(2)}${r.why ? `: ${r.why}` : ""}`,
			);
			if (r.status !== "void") return;
			if (/limit|401|authenticat/i.test(r.why)) stop = "seat";
			else if (voids + 1 >= VOIDS_PER_RUN) stop = "voids";
			else queue.push({ p, voids: voids + 1 });
		});
		live.set(name, Object.assign(me, { ending }));
	};
	while (live.size > 0 || (queue.length > 0 && !stop)) {
		const next = queue[0];
		const wanted = !stop && next && live.size < atOnce;
		const free =
			wanted &&
			!windows.windowsShortfall(windows.readWindowsMemory()) &&
			fits({
				availableMb: readAvailableMb(),
				live: [...live.values()].map((r) => ({
					limitMb: r.limitMb,
					heldMb: r.scope ? heldBytes(r.scope) / 1e6 : 0,
				})),
				limitMb: readItem(next.p.item).memoryMb,
			});
		if (free) {
			start(queue.shift());
			told = false;
			continue;
		}
		if (wanted && !told)
			say(`waiting for memory before the next run; ${live.size} running`);
		told = told || Boolean(wanted);
		await Promise.race([
			sleep(pollMs),
			...[...live.values()].map((r) => r.ending),
		]);
	}
	if (stop === "seat")
		say(
			"stopped: the plan refused a run (limit or sign-in); start the same command again later",
		);
	if (stop === "voids")
		say(
			"stopped: one run failed twice for a cause outside the agent; see key.jsonl",
		);
	return stop;
}

export const readPlan = (file) =>
	fs
		.readFileSync(path.resolve(file), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l));
