const { spawnRaw } = require("./child-spawn.js");
const { runCommand } = require("./run-command.js");

const powershellBin = () =>
	process.env.WFC_POWERSHELL ||
	"/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";

const CHROME_EXE = "/mnt/c/Program Files/Google/Chrome/Application/chrome.exe";

/** @param {NodeJS.ProcessEnv} [env] */
const wevtutilBin = (env = process.env) =>
	env.WFC_WEVTUTIL || "/mnt/c/Windows/System32/wevtutil.exe";

// measured 0.12 s, 3.9 s on a degraded bridge, workflow-core#4081
const WINDOWS_READ_TIMEOUT_MS = 5000;

/**
 * @returns {number[]}
 */
function readWindowsBoots() {
	const res = spawnRaw(
		wevtutilBin(),
		[
			"qe",
			"System",
			"/q:*[System[Provider[@Name='Microsoft-Windows-Kernel-General'] and EventID=12]]",
			"/f:xml",
		],
		{
			timeout: WINDOWS_READ_TIMEOUT_MS,
			killSignal: "SIGKILL",
			stdio: ["ignore", "pipe", "ignore"],
		},
	);
	if (res.error || res.status !== 0) return [];
	return [...res.stdout.matchAll(/<TimeCreated SystemTime='([^']+)'/g)]
		.flatMap((m) => (m[1] ? [Date.parse(m[1])] : []))
		.filter(Number.isFinite);
}

/**
 * @param {number} since
 * @returns {{ id: 41 | 142, at: number, detail: string }[]}
 */
function readKernelPowerResets(since) {
	const res = spawnRaw(
		wevtutilBin(),
		[
			"qe",
			"System",
			`/q:*[System[Provider[@Name='Microsoft-Windows-Kernel-Power'] and (EventID=41 or EventID=142) and TimeCreated[@SystemTime>='${new Date(since).toISOString()}']]]`,
			"/f:xml",
		],
		{
			timeout: WINDOWS_READ_TIMEOUT_MS,
			killSignal: "SIGKILL",
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	if (res.error) throw new Error(`wevtutil: ${res.error.message}`);
	if (res.status !== 0)
		throw new Error(`wevtutil exited ${res.status}: ${res.stderr.trim()}`);
	/** @type {{ id: 41 | 142, at: number, detail: string }[]} */
	const events = [];
	for (const ev of res.stdout.split("</Event>")) {
		const id = Number(/<EventID>(\d+)<\/EventID>/.exec(ev)?.[1]);
		const at = Date.parse(/SystemTime='([^']+)'/.exec(ev)?.[1] ?? "");
		if (Number.isNaN(at)) continue;
		if (id === 41)
			events.push({
				id,
				at,
				detail: `BugcheckCode ${/Name='BugcheckCode'>([^<]*)</.exec(ev)?.[1] ?? "unread"}`,
			});
		if (id === 142)
			events.push({
				id,
				at,
				detail: `ResetReasonMask ${/Name='ResetReasonMask'>([^<]*)</.exec(ev)?.[1] ?? "unread"}`,
			});
	}
	return events;
}

const schtasksBin = () =>
	process.env.WFC_SCHTASKS || "/mnt/c/Windows/System32/schtasks.exe";

/**
 * @param {string} name
 * @returns {string | null}
 */
const runTask = (name) =>
	runCommand(schtasksBin(), ["/Run", "/TN", name]).error;

/** @param {string} p */
function toWin(p) {
	const r = runCommand(process.env.WFC_WSLPATH || "wslpath", ["-w", p]);
	if (r.error !== null) throw new Error(r.error);
	return r.out;
}

module.exports = {
	CHROME_EXE,
	powershellBin,
	readKernelPowerResets,
	readWindowsBoots,
	runTask,
	toWin,
	wevtutilBin,
};
