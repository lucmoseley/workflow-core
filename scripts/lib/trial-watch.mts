import { caught } from "./caught.js";

export const READ_ISSUE = 7840;
const DAY_MS = 86_400_000;
const WINDOW_DAYS = 7;
// #7744
const P10_FLOOR_MB = 600;
// #7744
const MEDIAN_FLOOR_MB = 1030;
// #5027: 41 and 142 were written within 0.1 ms of each other; guess, #7839
const PAIR_MS = 60_000;

export interface PowerEvent {
	id: 41 | 142;
	at: number;
	detail: string;
}
export interface ScannedDump {
	name: string;
	at: number;
	flagged: string[];
}
export interface Ports {
	now: () => number;
	trialStart: () => number | null;
	readIssueState: () => string;
	crashDumps: () => { path: string; at: number }[];
	powerEvents: (since: number) => PowerEvent[];
	scannedDumps: () => ScannedDump[];
	memoryReadings: (since: number) => number[];
	lastRecords: () => string[];
	record: (line: string) => void;
	post: (body: string) => string | null;
	removeSelf: () => string | null;
	say: (line: string) => void;
}

const iso = (ms: number) => new Date(ms).toISOString();

export function percentile(values: number[], p: number): number {
	const sorted = [...values].sort((a, b) => a - b);
	return (
		sorted[Math.max(1, Math.ceil((p * sorted.length) / 100)) - 1] ?? Number.NaN
	);
}

function failEvidence(ports: Ports, start: number): string[] {
	const found: string[] = [];
	for (const d of ports.crashDumps())
		if (d.at > start) found.push(`bugcheck dump \`${d.path}\` (${iso(d.at)})`);
	const events = ports.powerEvents(start);
	for (const e of events.filter((x) => x.id === 142)) {
		const reset = events.find(
			(x) => x.id === 41 && Math.abs(x.at - e.at) <= PAIR_MS,
		);
		if (reset)
			found.push(
				`Kernel-Power 41 at ${iso(reset.at)} (${reset.detail}) with 142 at ${iso(e.at)} (${e.detail})`,
			);
	}
	const dumps = ports
		.scannedDumps()
		.filter((d) => d.at >= start)
		.sort((a, b) => a.at - b.at);
	for (const [i, d] of dumps.entries()) {
		const prev = dumps[i - 1];
		if (!prev) continue;
		for (const pfn of d.flagged.filter((f) => prev.flagged.includes(f)))
			found.push(
				`pfn-scan flags PFN ${pfn} in two consecutive live dumps, ${prev.name} and ${d.name}`,
			);
	}
	return found;
}

type MemoryRead =
	| { state: "early"; day: number }
	| { state: "read"; p10: number; median: number; n: number }
	| { state: "empty" };

function readMemory(ports: Ports, start: number): MemoryRead {
	const day = Math.floor((ports.now() - start) / DAY_MS);
	if (day < WINDOW_DAYS) return { state: "early", day };
	const mb = ports.memoryReadings(ports.now() - WINDOW_DAYS * DAY_MS);
	if (mb.length === 0) return { state: "empty" };
	return {
		state: "read",
		p10: percentile(mb, 10),
		median: percentile(mb, 50),
		n: mb.length,
	};
}

const memoryText = (m: MemoryRead) => {
	if (m.state === "early")
		return `memory unjudged until trial day ${WINDOW_DAYS} (day ${m.day})`;
	if (m.state === "empty") return "no win_avail_mb reading in 7 days";
	return `win_avail_mb over 7 days: p10 ${m.p10} MB, median ${m.median} MB (${m.n} minutes)`;
};

const isStop = (m: MemoryRead) =>
	m.state === "read" && (m.p10 < P10_FLOOR_MB || m.median < MEDIAN_FLOOR_MB);

const posted = (records: string[], outcome: string, key = "") =>
	records.some((r) => r.split(" ")[1] === outcome && r.includes(key));

function postOnce(ports: Ports, body: string): void {
	const err = ports.post(body);
	if (err !== null) ports.say(`could not post on #${READ_ISSUE}: ${err}`);
}

function judge(ports: Ports, start: number, records: string[]): string {
	const evidence = failEvidence(ports, start);
	const fresh = evidence.filter((e) => !posted(records, "fail", e));
	if (fresh.length > 0)
		postOnce(
			ports,
			`**Trial watch: fail** (#7839): ${fresh.map((e) => `\n- ${e}`).join("")}\n\nThe trial's fail terms are met; read the event as the earlier dumps were read (#7597, #7599).`,
		);
	const memory = readMemory(ports, start);
	if (memory.state === "empty")
		throw new Error(`no win_avail_mb reading in the last ${WINDOW_DAYS} days`);
	const stop = isStop(memory);
	if (stop && !posted(records, "memory-stop"))
		postOnce(
			ports,
			`**Trial watch: memory stop** (#7839): ${memoryText(memory)}, against the stop lines p10 ${P10_FLOOR_MB} MB and median ${MEDIAN_FLOOR_MB} MB. Undo medium: delete the \`memoryPageSize\` line from \`C:\\Users\\lucmo\\.wslconfig\`, then \`wsl --shutdown\`.`,
		);
	if (evidence.length > 0) return `fail ${evidence.join("; ")}`;
	if (stop) return `memory-stop ${memoryText(memory)}`;
	return `clean ${memoryText(memory)}`;
}

export function runTrialWatch(ports: Ports): 0 | 1 {
	const start = ports.trialStart();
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
		const line = judge(ports, start, records);
		ports.record(`${iso(ports.now())} ${line}`);
		ports.say(line);
		return 0;
	} catch (e) {
		const why = caught(e).message;
		const wasFailing = records.at(-1)?.split(" ")[1] === "failed";
		ports.record(`${iso(ports.now())} failed ${why}`);
		ports.say(why);
		if (!wasFailing)
			postOnce(
				ports,
				`**The trial watch run failed** (#7839): ${why}. Later failures are not posted here; each is logged to \`C:\\diag\\7744\\trial-watch.log\`, until a run succeeds.`,
			);
		return 1;
	}
}
