const fs = require("node:fs");
const path = require("node:path");
const { caught } = require("./caught.js");
const { readText } = require("./file-read.js");
const { asObject } = require("./json-shape.js");
const { readSeatAccount } = require("./seat-account.js");
const { sleepSync } = require("./sleep-sync.js");
const { spawnOutliving } = require("./user-scope.js");
const { writeFd } = require("./write-fd.js");

const CHROME_EXE = "/mnt/c/Program Files/Google/Chrome/Application/chrome.exe";
// #6128: measured 4-5 s from launch to a paired extension
const PAIR_WAIT_MS = 5000;

/**
 * @typedef {{usersDir: string, chromeExe: string,
 *   launch: (exe: string, args: string[]) => void,
 *   sleep: (ms: number) => void}} WakeDeps
 */

// #6128
/** @type {WakeDeps["launch"]} */
function launchOutliving(exe, args) {
	/** @param {string} why */
	const report = (why) =>
		writeFd(2, `claude-child: Chrome did not start (${why}).\n`);
	spawnOutliving(exe, args, { owner: null, ceilingS: null, stdio: "ignore" })
		.on("error", (e) => report(e.message))
		.on("exit", (code) => {
			if (code) report(`its launcher exited ${code}`);
		})
		.unref();
}

/** @type {WakeDeps} */
const DEFAULT_DEPS = {
	usersDir: process.env.BROWSER_GUARD_WINDOWS_USERS || "/mnt/c/Users",
	chromeExe:
		process.env.WFC_CHROME_EXE ||
		(process.env.VITEST ? "/nonexistent/chrome.exe" : CHROME_EXE),
	launch: launchOutliving,
	sleep: sleepSync,
};

/** @param {string} usersDir */
function readLocalStates(usersDir) {
	let users;
	try {
		users = fs.readdirSync(usersDir);
	} catch {
		return [];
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
 * @param {string} email
 * @param {string} usersDir
 * @returns {{profile: string}|{why: string}}
 */
function findChromeProfile(email, usersDir) {
	const stores = readLocalStates(usersDir);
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
	const matches = Object.entries(asObject(cache) ?? {}).filter(
		([, v]) =>
			asciiLower(String(asObject(v)?.user_name ?? "")) === asciiLower(email),
	);
	const [match] = matches;
	return match !== undefined && matches.length === 1
		? { profile: match[0] }
		: { why: `${matches.length} Chrome profiles are signed in to ${email}` };
}

/** @type {Map<string, string|null>} */
const woken = new Map();

/**
 * @param {string} seat
 * @param {WakeDeps} [deps]
 * @returns {string|null}
 */
function wakeChromeProfile(seat, deps = DEFAULT_DEPS) {
	const memo = woken.get(seat);
	if (memo !== undefined) return memo;
	const why = wakeOnce(seat, deps);
	woken.set(seat, why);
	return why;
}

/**
 * @param {string} seat
 * @param {WakeDeps} deps
 */
function wakeOnce(seat, deps) {
	// #5375
	if (!fs.existsSync(deps.chromeExe)) return null;
	const email = readSeatAccount(seat);
	if (email === null) return `${seat} names no claude.ai account`;
	const found = findChromeProfile(email, deps.usersDir);
	if ("why" in found) return found.why;
	deps.launch(deps.chromeExe, [
		`--profile-directory=${found.profile}`,
		"--no-startup-window",
	]);
	deps.sleep(PAIR_WAIT_MS);
	return null;
}

module.exports = { wakeChromeProfile };
