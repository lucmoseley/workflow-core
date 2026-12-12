import { caught } from "./caught.js";
import { percentile } from "./queue-log.js";

export const READ_ISSUE = 7840;
const DAY_MS = 86_400_000;
// guess, #7744
const WINDOW_DAYS = 7;
// guess, #7744
const P10_FLOOR_MB = 600;
// guess, #7744
const MEDIAN_FLOOR_MB = 1030;
// guess, #7839
const PAIR_MS = 60_000;

export interface PowerEvent {
	id: 41 | 142;
	at: number;
	detail: string;
}
export interface LiveDump {
	name: string;
	at: number;
	flagged: string[] | null;
}
export interface Ports {
	now: () => number;
	readTrialStart: () => number | null;
	readIssueState: () => string;
	listCrashDumps: () => { path: string; at: number }[];
	readPowerEvents: (since: number) => PowerEvent[];
	listLiveDumps: () => LiveDump[];
	readWindowsAvailMb: (since: number) => number[];
	lastRecords: () => string[];
	record: (line: string) => void;
	post: (body: string) => string | null;
	removeSelf: () => string | null;
	say: (line: string) => void;
}

const iso = (ms: number) => new Date(ms).toISOString();

function pairedResets(events: PowerEvent[]): string[] {
	return events
		.filter((e) => e.id === 142)
		.flatMap((e) => {
			const reset = events.find(
				(x) => x.id === 41 && Math.abs(x.at - e.at) <= PAIR_MS,
			);
			return reset
				? [
						`Kernel-Power 41 at ${iso(reset.at)} (${reset.detail}) with 142 at ${iso(e.at)} (${e.detail})`,
					]
				: [];
		});
}

function persistentFlags(dumps: LiveDump[]): string[] {
	const found: string[] = [];
	for (const [i, d] of dumps.entries()) {
		const before = dumps[i - 1]?.flagged;
		if (!before || !d.flagged) continue;
		for (const pfn of d.flagged.filter((f) => before.includes(f)))
			found.push(
				`pfn-scan flags PFN ${pfn} in two consecutive live dumps, ${dumps[i - 1]?.name} and ${d.name}`,
			);
	}
	return found;
}

function failEvidence(ports: Ports, start: number): string[] {
	const dumps = ports
		.listCrashDumps()
		.filter((d) => d.at > start)
		.map((d) => `bugcheck dump \`${d.path}\` (${iso(d.at)})`);
	const live = ports
		.listLiveDumps()
		.filter((d) => d.at >= start)
		.sort((a, b) => a.at - b.at);
	return [
		...dumps,
		...pairedResets(ports.readPowerEvents(start)),
		...persistentFlags(live),
	];
}

type MemoryRead =
	| { state: "early"; day: number }
	| { state: "read"; p10: number; median: number; n: number };

function readMemory(ports: Ports, start: number): MemoryRead {
	const day = Math.floor((ports.now() - start) / DAY_MS);
	if (day < WINDOW_DAYS) return { state: "early", day };
	const mb = ports.readWindowsAvailMb(ports.now() - WINDOW_DAYS * DAY_MS);
	const p10 = percentile(mb, 10);
	const median = percentile(mb, 50);
	if (p10 === null || median === null)
		throw new Error(`no win_avail_mb reading in the last ${WINDOW_DAYS} days`);
	return { state: "read", p10, median, n: mb.length };
}

const memoryText = (m: MemoryRead) =>
	m.state === "early"
		? `memory unjudged until trial day ${WINDOW_DAYS} (day ${m.day})`
		: `win_avail_mb over 7 days: p10 ${m.p10} MB, median ${m.median} MB (${m.n} minutes)`;

const isStop = (m: MemoryRead) =>
	m.state === "read" && (m.p10 < P10_FLOOR_MB || m.median < MEDIAN_FLOOR_MB);

const outcomeOf = (record: string) => record.split(" ")[1];

const hasPosted = (records: string[], outcome: string, key = "") =>
	records.some((r) => outcomeOf(r) === outcome && r.includes(key));

function postOrThrow(ports: Ports, body: string): void {
	const err = ports.post(body);
	if (err !== null) throw new Error(`could not post on #${READ_ISSUE}: ${err}`);
}

function judge(ports: Ports, start: number, records: string[]): string[] {
	const evidence = failEvidence(ports, start);
	const fresh = evidence.filter((e) => !hasPosted(records, "fail", e));
	const memory = readMemory(ports, start);
	const stop = isStop(memory);
	if (fresh.length > 0)
		postOrThrow(
			ports,
			`**Trial watch: fail** (#7839): ${fresh.map((e) => `\n- ${e}`).join("")}\n\nThe trial's fail terms are met; read the event as the earlier dumps were read (#7597, #7599).`,
		);
	if (stop && !hasPosted(records, "memory-stop"))
		postOrThrow(
			ports,
			`**Trial watch: memory stop** (#7839): ${memoryText(memory)}, against the stop lines p10 ${P10_FLOOR_MB} MB and median ${MEDIAN_FLOOR_MB} MB. Undo medium: delete the \`memoryPageSize\` line from \`C:\\Users\\lucmo\\.wslconfig\`, then \`wsl --shutdown\`.`,
		);
	const lines: string[] = [];
	if (evidence.length > 0) lines.push(`fail ${evidence.join("; ")}`);
	if (stop) lines.push(`memory-stop ${memoryText(memory)}`);
	return lines.length > 0 ? lines : [`clean ${memoryText(memory)}`];
}

export function runTrialWatch(ports: Ports): 0 | 1 {
	const start = ports.readTrialStart();
	if (start === null) {
		ports.say("no trial start recorded; nothing to watch");
		return 0;
	}
	const records = ports.lastRecords();
	try {
		if (ports.readIssueState() !== "OPEN") {
			ports.say(`#${READ_ISSUE} is closed; the trial watch removes itself`);
			const err = ports.removeSelf();
			if (err === null) return 0;
			throw new Error(`could not remove the trial watch: ${err}`);
		}
		for (const line of judge(ports, start, records)) {
			ports.record(`${iso(ports.now())} ${line}`);
			ports.say(line);
		}
		return 0;
	} catch (e) {
		const why = caught(e).message;
		const wasFailing = outcomeOf(records.at(-1) ?? "") === "failed";
		ports.record(`${iso(ports.now())} failed ${why}`);
		ports.say(why);
		const err = wasFailing
			? null
			: ports.post(
					`**The trial watch run failed** (#7839): ${why}. Later failures are not posted here; each is logged to \`C:\\diag\\7744\\trial-watch.log\`, until a run succeeds.`,
				);
		if (err !== null) ports.say(`could not post on #${READ_ISSUE}: ${err}`);
		return 1;
	}
}
