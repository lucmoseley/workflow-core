const fs = require("node:fs");
const path = require("node:path");
const { caught } = require("./caught.js");
const { fileThrough } = require("./file-through.js");
const { findFiledLine } = require("./filed-line.js");
const { readText } = require("./file-read.js");
const { procRoot } = require("./proc-root.mts");
const { hostRoot } = require("./host-root.js");
const { runCommand } = require("./run-command.js");
const { systemctl } = require("./systemd-bins.js");
const { buildScriptFilerArgv } = require("./script-filer-argv.js");

const LOG_NAME = "wsl-compact.log";
const USERS_DIR = "/mnt/c/Users";
const SPARSE_ORIGIN = /** @type {const} */ ("disk-watch-script");

/**
 * @typedef {{usedBytes: number, sizeBytes: number}} GuestDisk
 * @typedef {{state: "absent"} | {state: "read", path: string, text: string}
 *   | {state: "unreadable", why: string}} LogRead
 */

/** @returns {string | {why: string}} */
function readKernelRelease() {
	const r = readText(path.join(procRoot(), "sys/kernel/osrelease"));
	if (r.state === "absent") return "";
	if (r.state === "unreadable") return { why: r.message };
	return r.data;
}

/** @returns {LogRead} */
function readCompactLog() {
	const named = process.env.WFC_WSL_COMPACT_LOG;
	const found = named ? { path: named } : newestLog(USERS_DIR);
	if ("why" in found) return { state: "unreadable", why: found.why };
	if (found.path === null) return { state: "absent" };
	const r = readText(found.path);
	if (r.state === "absent") return { state: "absent" };
	if (r.state === "unreadable") return { state: "unreadable", why: r.message };
	return { state: "read", path: found.path, text: r.data };
}

/**
 * @param {string} usersDir
 * @returns {{path: string | null} | {why: string}}
 */
function newestLog(usersDir) {
	let names;
	try {
		names = fs.readdirSync(usersDir);
	} catch (e) {
		return { why: `${usersDir}: ${caught(e).message}` };
	}
	let best = null;
	let bestAt = -1;
	for (const name of names) {
		const p = path.join(usersDir, name, "AppData", "Local", LOG_NAME);
		const at = fs.statSync(p, { throwIfNoEntry: false })?.mtimeMs ?? -1;
		if (at > bestAt) [best, bestAt] = [p, at];
	}
	return { path: best };
}

/** @returns {number | {why: string}} */
function readFreeGB() {
	const mount = process.env.WFC_WIN_C || "/mnt/c";
	try {
		const s = fs.statfsSync(mount);
		return (s.bavail * s.bsize) / 2 ** 30;
	} catch (e) {
		return { why: `${mount}: ${caught(e).message}` };
	}
}

/** @returns {GuestDisk | {why: string}} */
function readGuestDisk() {
	const root = process.env.WFC_GUEST_ROOT || "/";
	let usedBytes;
	try {
		const s = fs.statfsSync(root);
		usedBytes = (s.blocks - s.bfree) * s.bsize;
	} catch (e) {
		return { why: `${root}: ${caught(e).message}` };
	}
	const mountinfo = readProcLines("self/mountinfo");
	if ("why" in mountinfo) return mountinfo;
	const source = mountinfo.lines
		.filter((l) => l.split(" ")[4] === "/")
		.map((l) => l.split(" - ")[1]?.split(" ")[1])
		.at(-1);
	if (!source?.startsWith("/dev/"))
		return { why: `/ is mounted from ${source ?? "nothing"}, not a disk` };
	const name = path.basename(source);
	const partitions = readProcLines("partitions");
	if ("why" in partitions) return partitions;
	const row = partitions.lines
		.map((l) => l.trim().split(/\s+/))
		.find((f) => f[3] === name);
	if (!row) return { why: `${name} is not in /proc/partitions` };
	return { usedBytes, sizeBytes: Number(row[2]) * 1024 };
}

/** @param {string} rel @returns {{lines: string[]} | {why: string}} */
function readProcLines(rel) {
	const r = readText(path.join(procRoot(), rel));
	if (r.state === "read") return { lines: r.data.split("\n") };
	return {
		why: `/proc/${rel}: ${r.state === "absent" ? "absent" : r.message}`,
	};
}

/** @returns {number | null | {why: string}} */
function readLastTrim() {
	const r = runCommand(
		systemctl(),
		["show", "fstrim.timer", "-p", "LastTriggerUSec", "--value"],
		{ env: { ...process.env, TZ: "UTC" } },
	);
	if (r.error !== null) return { why: r.error };
	if (r.out === "" || r.out === "n/a") return null;
	const m = /^\w{3} (\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) UTC$/.exec(r.out);
	const at = m ? Date.parse(`${m[1]}T${m[2]}Z`) : Number.NaN;
	return Number.isNaN(at) ? { why: `unread timestamp: ${r.out}` } : at;
}

/** @returns {number | null} */
function readTrimFixedAt() {
	const file =
		process.env.WFC_FSTRIM_DROPIN ||
		"/etc/systemd/system/fstrim.timer.d/wsl.conf";
	return fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? null;
}

/** @param {string} file @param {string} line */
function appendCompactLog(file, line) {
	fs.appendFileSync(file, `${line}\r\n`);
}

/**
 * @param {string} title
 * @param {string} body
 * @param {(args: string[]) => import("./file-through.js").FilerRun} [spawn]
 * @returns {string | {why: string}}
 */
function fileSparseTicket(title, body, spawn) {
	const ran = fileThrough(
		buildScriptFilerArgv({
			title,
			labels: ["takes:wayfinder"],
			placement: {
				standalone:
					"the sparse watch of workflow-core#5044, whose ticket is closed",
			},
			origin: SPARSE_ORIGIN,
		}),
		body,
		hostRoot(),
		spawn,
	);
	const filed = findFiledLine(ran.stdout ?? "");
	if (filed !== null) return filed.url;
	const why = [ran.stderr, ran.error?.message]
		.map((t) => (t ?? "").trim())
		.find((t) => t !== "");
	return { why: why ?? `file-issue.js exited ${ran.status}` };
}

module.exports = {
	SPARSE_ORIGIN,
	appendCompactLog,
	fileSparseTicket,
	readCompactLog,
	readFreeGB,
	readGuestDisk,
	readKernelRelease,
	readLastTrim,
	readTrimFixedAt,
};
