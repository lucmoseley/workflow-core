const fs = require("node:fs");
const path = require("node:path");
const { FIELD, readAncestorsOf, readStatFields } = require("./proc-stat.js");
const { readText } = require("./file-read.js");
const { trimEndRun } = require("./trim-run.mts");

// https://man7.org/linux/man-pages/man5/proc.5.html
const USER_HZ = 100;

/**
 * @typedef {{ pid: number, ppid: number, pgid: number, startTicks: number,
 *   argv: string[] }} Proc
 */

/** @param {string} cmdline */
const parseCmdline = (cmdline) =>
	trimEndRun(cmdline, "\0").split("\0").filter(Boolean);

/** @param {string[] | null} fields */
function parseStat(fields) {
	const state = fields?.[FIELD.state];
	const ppid = Number(fields?.[FIELD.ppid]);
	const pgid = Number(fields?.[FIELD.pgrp]);
	const startTicks = Number(fields?.[FIELD.start]);
	if (
		!state ||
		!Number.isInteger(ppid) ||
		!Number.isInteger(pgid) ||
		!Number.isInteger(startTicks)
	)
		return null;
	return { state, ppid, pgid, startTicks };
}

/** @param {string} root */
function readProcTable(root) {
	let entries;
	try {
		entries = fs.readdirSync(root);
	} catch {
		return null;
	}
	/** @type {Map<number, Proc>} */
	const procs = new Map();
	let listed = 0;
	let unreadable = 0;
	for (const entry of entries) {
		if (!/^\d+$/.test(entry)) continue;
		listed++;
		const parsed = parseStat(readStatFields(entry, root));
		const cmdline = readText(path.join(root, entry, "cmdline"));
		if (!parsed || cmdline.state !== "read") {
			unreadable++;
			continue;
		}
		if (parsed.state === "Z" || parsed.state === "X") continue;
		const argv = parseCmdline(cmdline.data);
		if (argv.length === 0) continue;
		const pid = Number(entry);
		const { ppid, pgid, startTicks } = parsed;
		procs.set(pid, { pid, ppid, pgid, startTicks, argv });
	}
	return { procs, listed, unreadable };
}

/**
 * @param {string} root
 * @param {number} pid
 */
function readStartTicks(root, pid) {
	const parsed = parseStat(readStatFields(pid, root));
	return parsed && parsed.state !== "Z" ? parsed.startTicks : null;
}

/**
 * @param {number} pid
 * @param {string} [root]
 * @returns {string[]|null}
 */
function readArgv(pid, root = "/proc") {
	const read = readText(path.join(root, String(pid), "cmdline"));
	return read.state === "read" ? parseCmdline(read.data) : null;
}

/**
 * @param {number} pid
 * @param {string} [root]
 * @returns {string|null}
 */
function readCgroup(pid, root = "/proc") {
	const read = readText(path.join(root, String(pid), "cgroup"));
	if (read.state !== "read") return null;
	const line = read.data.split("\n").find((l) => l.startsWith("0::"));
	return line === undefined ? null : line.slice(3);
}

/** @param {string} root */
function readUptime(root) {
	const read = readText(path.join(root, "uptime"));
	if (read.state !== "read") return null;
	const s = Number.parseFloat(read.data);
	return Number.isFinite(s) ? s : null;
}

/**
 * @param {{ startTicks: number }} proc
 * @param {number} bootAgo
 */
const ageSeconds = (proc, bootAgo) => bootAgo - proc.startTicks / USER_HZ;

/** @param {Map<number, { ppid: number }>} procs */
function ownTree(procs) {
	const parentOf = (/** @type {number} */ pid) => procs.get(pid)?.ppid ?? 0;
	return new Set([
		process.pid,
		process.ppid,
		...readAncestorsOf(process.pid, { parentOf }).filter((pid) => pid > 1),
	]);
}

module.exports = {
	ageSeconds,
	ownTree,
	readArgv,
	readCgroup,
	readProcTable,
	readStartTicks,
	readUptime,
};
