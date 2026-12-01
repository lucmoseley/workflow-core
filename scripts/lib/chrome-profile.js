const fs = require("node:fs");
const path = require("node:path");
const { spawnRaw } = require("./child-spawn.js");
const { caught } = require("./caught.js");
const { asObject } = require("./json-shape.js");
const { readSeatAccount } = require("./seat-account.js");

const CHROME_EXE = "/mnt/c/Program Files/Google/Chrome/Application/chrome.exe";
// guess, #6128
const LAUNCH_TIMEOUT_MS = 15_000;
// #6128: measured 4-5 s from launch to a paired extension
const PAIR_WAIT_MS = 5000;

/**
 * @typedef {{usersDir: string, chromeExe: string,
 *   launch: (exe: string, args: string[]) => {status: number|null, stderr: string},
 *   sleep: (ms: number) => void}} WakeDeps
 */

/** @param {number} ms */
const sleepSync = (ms) =>
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** @type {WakeDeps} */
const DEFAULT_DEPS = {
	usersDir: process.env.BROWSER_GUARD_WINDOWS_USERS || "/mnt/c/Users",
	chromeExe: process.env.WFC_CHROME_EXE || CHROME_EXE,
	launch: (exe, args) =>
		spawnRaw(exe, args, {
			stdio: ["ignore", "ignore", "pipe"],
			timeout: LAUNCH_TIMEOUT_MS,
		}),
	sleep: sleepSync,
};

/** @param {string} usersDir */
function localStates(usersDir) {
	let users;
	try {
		users = fs.readdirSync(usersDir);
	} catch {
		return [];
	}
	return users
		.map((u) =>
			path.join(
				usersDir,
				u,
				"AppData/Local/Google/Chrome/User Data/Local State",
			),
		)
		.filter((f) => fs.existsSync(f));
}

/**
 * @param {string} email
 * @param {string} usersDir
 * @returns {{profile: string}|{why: string}}
 */
function findChromeProfile(email, usersDir) {
	const stores = localStates(usersDir);
	const [store] = stores;
	if (store === undefined || stores.length > 1)
		return {
			why: `${stores.length} Chrome Local State files under ${usersDir}, not one`,
		};
	let cache;
	try {
		cache = asObject(
			asObject(JSON.parse(fs.readFileSync(store, "utf8")))?.profile,
		)?.info_cache;
	} catch (e) {
		return { why: `Chrome's Local State is unreadable (${caught(e).message})` };
	}
	const matches = Object.entries(asObject(cache) ?? {}).filter(
		([, v]) =>
			String(asObject(v)?.user_name ?? "").toLowerCase() ===
			email.toLowerCase(),
	);
	const [match] = matches;
	return match !== undefined && matches.length === 1
		? { profile: match[0] }
		: { why: `${matches.length} Chrome profiles are signed in to ${email}` };
}

/**
 * @param {string} seat
 * @param {WakeDeps} [deps]
 * @returns {string|null}
 */
function wakeChromeProfile(seat, deps = DEFAULT_DEPS) {
	// #5375
	if (!fs.existsSync(deps.chromeExe)) return null;
	const email = readSeatAccount(seat);
	if (email === null) return `${seat} names no claude.ai account`;
	const found = findChromeProfile(email, deps.usersDir);
	if ("why" in found) return found.why;
	const r = deps.launch(deps.chromeExe, [
		`--profile-directory=${found.profile}`,
		"--no-startup-window",
	]);
	if (r.status !== 0)
		return `chrome.exe exited ${r.status} loading ${found.profile}: ${r.stderr.trim().slice(0, 200)}`;
	deps.sleep(PAIR_WAIT_MS);
	return null;
}

module.exports = { findChromeProfile, wakeChromeProfile };
