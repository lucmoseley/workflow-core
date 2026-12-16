const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");
const { caught } = require("./caught.js");
const { readText } = require("./file-read.js");
const { asObject } = require("./json-shape.mts");
const { readSeatAccount } = require("./seat-account.js");
const { spawnOutliving } = require("./user-scope.js");
const { CHROME_EXE } = require("./windows-host.js");

// #6128: measured 4-5 s from launch to a paired extension
const PAIR_WAIT_MS = 5000;

/**
 * @typedef {(child: import("node:child_process").ChildProcess, signal: AbortSignal) => Promise<unknown>} PairWait
 * @typedef {{usersDir: string, chromeExe: string, pairWait: PairWait}} WakeDeps
 */

/**
 * @param {string} exe
 * @param {string[]} args
 * @param {PairWait} pairWait
 * @returns {Promise<string|null>}
 */
function launchOutliving(exe, args, pairWait) {
	return new Promise((resolve) => {
		const settled = new AbortController();
		/** @param {string|null} why */
		const settle = (why) => {
			settled.abort();
			resolve(why);
		};
		// #6128
		const child = spawnOutliving(exe, args, {
			owner: null,
			ceilingS: null,
			stdio: "ignore",
		})
			.on("error", (e) => settle(`Chrome did not start (${e.message})`))
			.on("exit", (code, signal) => {
				if (code !== 0) settle(`Chrome's launcher exited ${code ?? signal}`);
			});
		child.unref();
		pairWait(child, settled.signal).then(
			() => settle(null),
			(e) =>
				settle(
					settled.signal.aborted
						? null
						: `the pairing wait failed (${caught(e).message})`,
				),
		);
	});
}

/** @type {WakeDeps} */
const DEFAULT_DEPS = {
	usersDir: process.env.BROWSER_GUARD_WINDOWS_USERS || "/mnt/c/Users",
	chromeExe:
		process.env.WFC_CHROME_EXE ||
		(process.env.VITEST ? "/nonexistent/chrome.exe" : CHROME_EXE),
	pairWait: (_child, signal) => sleep(PAIR_WAIT_MS, undefined, { signal }),
};

/**
 * @param {string} usersDir
 * @returns {string[]|{why: string}}
 */
function readLocalStates(usersDir) {
	let users;
	try {
		users = fs.readdirSync(usersDir);
	} catch (e) {
		return { why: `${usersDir} is unreadable (${caught(e).message})` };
	}
	return users.flatMap((u) => {
		const read = readText(
			path.join(
				usersDir,
				u,
				"AppData/Local/Google/Chrome/User Data/Local State",
			),
		);
		return read.state === "read" ? [read.data] : [];
	});
}

/** @param {string} s */
const asciiLower = (s) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

/**
 * @param {string} [usersDir]
 * @returns {{profiles: Record<string, unknown>}|{why: string}}
 */
function readChromeProfiles(usersDir = DEFAULT_DEPS.usersDir) {
	const stores = readLocalStates(usersDir);
	if (!Array.isArray(stores)) return stores;
	const [store] = stores;
	if (store === undefined || stores.length > 1)
		return {
			why: `${stores.length} Chrome Local State files under ${usersDir}, not one`,
		};
	let cache;
	try {
		cache = asObject(asObject(JSON.parse(store))?.profile)?.info_cache;
	} catch (e) {
		return { why: `Chrome's Local State is unreadable (${caught(e).message})` };
	}
	return { profiles: asObject(cache) ?? {} };
}

/**
 * @param {string} email
 * @param {string} usersDir
 * @returns {{profile: string}|{why: string}}
 */
function findChromeProfile(email, usersDir) {
	const read = readChromeProfiles(usersDir);
	if ("why" in read) return read;
	const matches = Object.entries(read.profiles).filter(
		([, v]) =>
			asciiLower(String(asObject(v)?.user_name ?? "")) === asciiLower(email),
	);
	const [match] = matches;
	return match !== undefined && matches.length === 1
		? { profile: match[0] }
		: { why: `${matches.length} Chrome profiles are signed in to ${email}` };
}

/**
 * @param {string} seat
 * @param {string} [usersDir]
 * @returns {string|null} the profile directory signed in to the seat's account
 */
function seatProfile(seat, usersDir = DEFAULT_DEPS.usersDir) {
	const email = readSeatAccount(seat);
	if (email === null) return null;
	const found = findChromeProfile(email, usersDir);
	return "why" in found ? null : found.profile;
}

/** @type {Map<string, Promise<string|null>>} */
const woken = new Map();

/**
 * @param {string} seat
 * @param {Partial<WakeDeps>} [over]
 * @returns {Promise<string|null>}
 */
function wakeChromeProfile(seat, over = {}) {
	const memo = woken.get(seat);
	if (memo !== undefined) return memo;
	const why = wakeOnce(seat, { ...DEFAULT_DEPS, ...over });
	woken.set(seat, why);
	return why;
}

/**
 * @param {string} seat
 * @param {WakeDeps} deps
 * @returns {Promise<string|null>}
 */
async function wakeOnce(seat, deps) {
	if (!fs.existsSync(deps.chromeExe)) return null;
	const email = readSeatAccount(seat);
	if (email === null) return `${seat} names no claude.ai account`;
	const found = findChromeProfile(email, deps.usersDir);
	if ("why" in found) return found.why;
	return launchOutliving(
		deps.chromeExe,
		[`--profile-directory=${found.profile}`, "--no-startup-window"],
		deps.pairWait,
	);
}

module.exports = { readChromeProfiles, seatProfile, wakeChromeProfile };
