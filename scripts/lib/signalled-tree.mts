import { readProcessChildren } from "./admission.js";
import { pidAlive, readProcStartOf } from "./arbiter-proc.js";
import { monotonicMs } from "./clock.js";
import { GATE_ENV } from "./gate-seat.js";
import { listDescendants } from "./list-descendants.mts";
import { readEnvironVar } from "./proc-environ.js";
import { FIELD, readStatFields } from "./proc-stat.js";
import {
	carrierUnkilled,
	groupUnkilled,
	killGroup,
	SETTLE_MS,
	seconds,
	sendSignal,
} from "./suite-ceiling.js";

// guess, workflow-core#8615
const POLL_MS = 100;
const WHAT = "the gate";

interface GateTree {
	pgid: number;
	ticket: string;
}

function isOfGate(pid: string, { pgid, ticket }: GateTree): boolean {
	if (Number(readStatFields(pid)?.[FIELD.pgrp]) === pgid) return true;
	if (ticket === "") return false;
	const carried = readEnvironVar(Number(pid), GATE_ENV);
	return carried.ok && carried.value === ticket;
}

function watchTree(gate: GateTree) {
	const known = new Map<number, string>();
	const add = (pid: number) => {
		const start = readProcStartOf(pid);
		if (start !== null) known.set(pid, start);
	};
	const refresh = (children: Map<string, string[]>) => {
		for (const [pid, start] of known)
			if (readProcStartOf(pid) !== start) known.delete(pid);
		for (const pid of [...children.values()].flat())
			if (isOfGate(pid, gate)) add(Number(pid));
		const found = [gate.pgid, ...known.keys()].flatMap((root) =>
			listDescendants(String(root), children),
		);
		for (const pid of found) add(Number(pid));
	};
	return (): { vouched: number[]; isRunning: boolean; isRead: boolean } => {
		const children = readProcessChildren();
		if (children.size === 0)
			return { vouched: [], isRunning: pidAlive(-gate.pgid), isRead: false };
		refresh(children);
		return {
			vouched: [...known.keys()],
			isRunning: known.size > 0,
			isRead: true,
		};
	};
}

export function endSignalledGate({
	pgid,
	ticket,
	signal,
	say,
	graceMs = SETTLE_MS, // ruling:R8615-1
}: GateTree & {
	signal: NodeJS.Signals;
	say: (text: string) => unknown;
	graceMs?: number | undefined;
}): Promise<void> {
	const look = watchTree({ pgid, ticket });
	const said = new Set<string>();
	const sayOnce = (text: string) => {
		if (said.has(text)) return;
		said.add(text);
		say(text);
	};
	const read = () => {
		const seen = look();
		if (!seen.isRead)
			sayOnce(
				`the process table would not read, so only ${WHAT}'s own process group is watched; a descendant in another group may outlive this report.\n`,
			);
		return seen;
	};
	const kill = (pids: number[]) => {
		sayOnce(
			`part of ${WHAT} was still running ${seconds(graceMs)} after ${signal}, so what is left of it is killed; its seat is held until that has ended.\n`,
		);
		const group = killGroup(pgid);
		if (group) sayOnce(groupUnkilled(WHAT, group));
		for (const pid of pids) {
			const reason = sendSignal(pid, "SIGKILL");
			if (reason) sayOnce(carrierUnkilled(`pid ${pid}: ${reason}`, WHAT));
		}
	};
	read();
	const unsent = killGroup(pgid, signal);
	if (unsent) sayOnce(groupUnkilled(WHAT, unsent));
	const killAt = monotonicMs() + graceMs;
	return new Promise((resolve) => {
		const poll = () => {
			const { vouched, isRunning } = read();
			if (!isRunning) return resolve();
			if (monotonicMs() >= killAt) kill(vouched);
			setTimeout(poll, POLL_MS);
		};
		setTimeout(poll, POLL_MS);
	});
}
