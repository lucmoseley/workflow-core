const path = require("node:path");
const { powershellBin, toWin } = require("./windows-host.js");

const RELAY = path.join(__dirname, "desktop-session.ps1");
// guess: the interactive task's measured 5.3 s start on a paging machine, near threefold, #8302
const RELAY_MS = 15_000;

/**
 * The launch that runs a Windows command line in the desktop's session, where
 * a GUI window or UI Automation reaches the founder's screen (#8347).
 * @param {string[]} argv the Windows program, as a Windows path, then its arguments
 * @param {{ relayMs?: number }} [opts]
 * @returns {{ bin: string, args: string[] }}
 */
function inDesktopSession(argv, { relayMs = RELAY_MS } = {}) {
	return {
		bin: powershellBin(),
		args: [
			"-NoProfile",
			"-NonInteractive",
			"-ExecutionPolicy",
			"Bypass",
			"-File",
			toWin(RELAY),
			"-RelayMs",
			String(relayMs),
			"-Argv",
			Buffer.from(JSON.stringify(argv), "utf8").toString("base64"),
		],
	};
}

/**
 * The command a launch from `inDesktopSession` runs, for a fake powershell.exe.
 * @param {string[]} args
 * @returns {string[] | null}
 */
function relayedArgv(args) {
	const at = args.indexOf("-Argv");
	const encoded = at === -1 ? undefined : args[at + 1];
	if (encoded === undefined) return null;
	const argv = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
	return Array.isArray(argv) && argv.every((a) => typeof a === "string")
		? argv
		: null;
}

module.exports = { inDesktopSession, relayedArgv };
