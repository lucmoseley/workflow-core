import { caught } from "./caught.js";

const TASK = "PFN watch live dump";
export const REPORT_ISSUE = 4264;
// guess, workflow-core#7600
const KEEP_CLEAN = 3;
// guess, workflow-core#7712
const POLL_MS = 10_000;
// guess, workflow-core#7712
const DUMP_WAIT_MINUTES = 30;

type DumpState = "clean" | "dirty" | "repeat" | "failed" | "unscanned";
export interface Dump {
	name: string;
	state: DumpState;
}
interface Scanned {
	report: string;
	flagged: number;
	seconds: number;
}
export interface Ports {
	now: () => number;
	sleep: (ms: number) => void;
	readLog: () => string;
	startTask: (name: string) => string | null;
	listDumps: () => Dump[];
	scan: (name: string) => Scanned;
	markFailed: (name: string, why: string) => void;
	saveEvidence: (name: string) => string;
	remove: (name: string) => void;
	lastRecord: () => string | null;
	record: (line: string) => void;
	post: (body: string) => string | null;
	say: (line: string) => void;
}

const logLines = (text: string) =>
	text
		.replace(/^﻿/, "")
		.split(/\r?\n/)
		.filter((l) => l.trim() !== "");

const isUnread = (d: Dump) => d.state === "failed" || d.state === "unscanned";

function toDelete(dumps: Dump[]): string[] {
	const keep = new Set<string>();
	for (const d of dumps.filter((x) => x.state === "clean").slice(-KEEP_CLEAN))
		keep.add(d.name);
	let lastClean: string | null = null;
	let inStreak = false;
	for (const d of dumps) {
		if (d.state === "clean") {
			lastClean = d.name;
			inStreak = false;
		}
		const firstUnread = isUnread(d) && !inStreak;
		if (isUnread(d)) inStreak = true;
		if (d.state !== "dirty" && !firstUnread) continue;
		keep.add(d.name);
		if (lastClean !== null) keep.add(lastClean);
	}
	const retry = dumps.filter(isUnread).at(-1);
	if (retry) keep.add(retry.name);
	return dumps.filter((d) => !keep.has(d.name)).map((d) => d.name);
}

function takeDump(ports: Ports): string | null {
	const before = logLines(ports.readLog()).length;
	const err = ports.startTask(TASK);
	if (err !== null) return `could not start '${TASK}': ${err}`;
	const deadline = ports.now() + DUMP_WAIT_MINUTES * 60_000;
	while (true) {
		const line = logLines(ports.readLog()).slice(before).at(-1);
		if (line !== undefined) {
			ports.say(line);
			return / ok path=/.test(line)
				? null
				: `the live dump failed: \`${line}\``;
		}
		if (ports.now() >= deadline)
			return `'${TASK}' wrote nothing to dumps.log in ${DUMP_WAIT_MINUTES} min`;
		ports.sleep(POLL_MS);
	}
}

function scanOne(
	ports: Ports,
	name: string,
): { dirty: boolean } | { problem: string } {
	let s: Scanned;
	try {
		s = ports.scan(name);
	} catch (e) {
		ports.markFailed(name, caught(e).message);
		return { problem: `the PFN scan of ${name} failed: ${caught(e).message}` };
	}
	const state = ports.listDumps().find((d) => d.name === name)?.state;
	ports.say(
		`${name}: ${s.flagged} flagged (${state}), scanned in ${s.seconds} s`,
	);
	if (state !== "dirty") return { dirty: false };
	let copied: string;
	try {
		copied = ports.saveEvidence(name);
	} catch (e) {
		copied = `Boot trace and counters not copied: ${caught(e).message}.`;
	}
	const err = ports.post(`${s.report}\n\n${copied} (workflow-core#7712's PFN watch)`);
	if (err !== null) ports.say(`could not post on #${REPORT_ISSUE}: ${err}`);
	return { dirty: true };
}

function recordOutcome(ports: Ports, dirty: string[], problems: string[]) {
	const wasFailing = ports.lastRecord()?.split(" ")[1] === "failed";
	let outcome = "clean";
	if (dirty.length > 0) outcome = "dirty";
	if (problems.length > 0) outcome = "failed";
	ports.record(
		`${new Date(ports.now()).toISOString()} ${outcome} ${[...dirty, ...problems].join("; ")}`.trim(),
	);
	for (const p of problems) ports.say(p);
	if (problems.length === 0 || wasFailing) return;
	const err = ports.post(
		`**The PFN watch run failed** (workflow-core#7712): ${problems.join("; ")}. Later failures are not posted here; each is logged to \`pfn-watch.log\` beside \`dumps.log\`, until a run succeeds.`,
	);
	if (err !== null) ports.say(`could not post on #${REPORT_ISSUE}: ${err}`);
}

export function runWatch(ports: Ports): 0 | 1 {
	const problems: string[] = [];
	const dirty: string[] = [];
	const dumped = takeDump(ports);
	if (dumped !== null) problems.push(dumped);
	for (const d of ports.listDumps().filter(isUnread)) {
		const r = scanOne(ports, d.name);
		if ("problem" in r) problems.push(r.problem);
		else if (r.dirty) dirty.push(d.name);
	}
	for (const name of toDelete(ports.listDumps())) ports.remove(name);
	recordOutcome(ports, dirty, problems);
	return problems.length > 0 ? 1 : 0;
}
