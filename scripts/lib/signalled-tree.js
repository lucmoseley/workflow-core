const { pidAlive, readProcStartOf } = require("./arbiter-proc.js");
const { monotonicMs } = require("./clock.js");
const { listDescendants } = require("./list-descendants.mts");
const { FIELD, readStatFields } = require("./proc-stat.js");
const {
	SETTLE_MS,
	carrierUnkilled,
	groupUnkilled,
	killGroup,
	seconds,
	sendSignal,
} = require("./suite-ceiling.js");

// guess, #8615
const POLL_MS = 100;

/**
 * @param {number} pgid
 * @param {() => Map<string, string[]>} readChildren
 */
function watchTree(pgid, readChildren) {
	/** @type {Map<number, string>} */
	const known = new Map();
	/** @param {number} pid */
	const add = (pid) => {
		const start = readProcStartOf(pid);
		if (start !== null) known.set(pid, start);
	};
	/** @param {Map<string, string[]>} children */
	const refresh = (children) => {
		for (const [pid, start] of known)
			if (readProcStartOf(pid) !== start) known.delete(pid);
		for (const pid of [...children.values()].flat())
			if (Number(readStatFields(pid)?.[FIELD.pgrp]) === pgid) add(Number(pid));
		const found = [pgid, ...known.keys()].flatMap((root) =>
			listDescendants(String(root), children),
		);
		for (const pid of found) add(Number(pid));
	};
	/** @returns {{ vouched: number[], isRunning: boolean, isRead: boolean }} */
	return () => {
		const children = readChildren();
		if (children.size === 0)
			return { vouched: [], isRunning: pidAlive(-pgid), isRead: false };
		refresh(children);
		return {
			vouched: [...known.keys()],
			isRunning: known.size > 0,
			isRead: true,
		};
	};
}

/**
 * @param {{ what: string, pgid: number, signal: NodeJS.Signals,
 *   readChildren: () => Map<string, string[]>, say: (text: string) => unknown,
 *   graceMs?: number }} options
 * @returns {Promise<void>}
 */
function endSignalledTree({
	what,
	pgid,
	signal,
	readChildren,
	say,
	graceMs = SETTLE_MS, // ruling:R8615-1
}) {
	const look = watchTree(pgid, readChildren);
	/** @type {Set<string>} */
	const said = new Set();
	/** @param {string} text */
	const sayOnce = (text) => {
		if (said.has(text)) return;
		said.add(text);
		say(text);
	};
	const read = () => {
		const seen = look();
		if (!seen.isRead)
			sayOnce(
				`the process table would not read, so only ${what}'s own process group is watched; a descendant in another group may outlive this report.\n`,
			);
		return seen;
	};
	/** @param {number[]} pids */
	const kill = (pids) => {
		sayOnce(
			`${what} was still running ${seconds(graceMs)} after ${signal}, so what is left of it is killed; its seat is held until that has ended.\n`,
		);
		const group = killGroup(pgid);
		if (group) sayOnce(groupUnkilled(what, group));
		for (const pid of pids) {
			const reason = sendSignal(pid, "SIGKILL");
			if (reason) sayOnce(carrierUnkilled(`pid ${pid}: ${reason}`, what));
		}
	};
	read();
	const unsent = killGroup(pgid, signal);
	if (unsent) sayOnce(groupUnkilled(what, unsent));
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

module.exports = { endSignalledTree };
